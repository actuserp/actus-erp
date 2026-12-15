// Audit Batch 1 acceptance tests (Dec 15, 2026): F02 F03 F05 F07
// F16 F19 F45. Each finding gets a direct check: business auth on
// accounting reports/repair with the bank join scoped to business +
// account, MCP token issuer grants and owner binding, private upload
// and signed PDF entitlement, integration secrets in the encrypted
// store and out of backups/state/AI/MCP/logs, SimpleFIN auth,
// portable templates excluding private skill notes and personal
// tabs with a secret-value scan, and test runner DB URL redaction.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { register } from "node:module";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
register("./ts-resolve-hooks.mjs", import.meta.url);
register("./ts-alias-hooks.mjs", import.meta.url);

const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");
const secrets = await import("../src/lib/integration-secrets.ts");
const templates = await import("../src/lib/portable-templates.ts");
const backup = await import("../src/lib/backup.ts");
const website = await import("../src/lib/website.ts");
const { redactDatabaseUrls } = await import("../scripts/redact-database-url.mjs");

// Minimal in-memory ActusDb for the integration secret store.
function fakeDb(seedRows = {}) {
  const store = new Map();
  const rows = new Map(Object.entries(seedRows));
  return {
    store,
    rows,
    async exec() {},
    prepare(sql) {
      return {
        async get(...params) {
          if (sql.includes("FROM integration_secrets")) {
            const row = store.get(params.join("|"));
            return row ? { encrypted_value: row.encrypted, last4: row.last4 } : undefined;
          }
          return undefined;
        },
        async all(...params) {
          if (sql.includes("FROM seed_rows")) return rows.get(params[0]) ?? [];
          return [];
        },
        async run(...params) {
          if (sql.startsWith("INSERT INTO integration_secrets")) {
            store.set(params.slice(0, 3).join("|"), { encrypted: params[3], last4: params[4] });
          }
          if (sql.startsWith("DELETE FROM integration_secrets")) store.delete(params.join("|"));
          if (sql.startsWith("UPDATE seed_rows")) {
            const [, dbKey, id] = params;
            const list = rows.get(dbKey) ?? [];
            const row = list.find((r) => r.id === id);
            if (row) row.cells = params[0];
          }
          return { changes: 1 };
        },
      };
    },
  };
}

test("F02/F03: accounting reports and repair are business-auth gated, bank join is business + account", async () => {
  const route = read("src/app/api/accounting/route.ts");
  assert.ok(route.includes("requireBusinessSession"), "reports check the session in the handler");
  assert.ok(route.includes("tag === entity && entityBankNames.has"), "bank transactions join on business and account");
  assert.ok(route.includes("entityCoaIds.has(saved)"), "bank mapping cannot point at another business chart");
  const repair = read("src/app/api/accounting/repair/route.ts");
  assert.ok(repair.includes('["Admin"]'), "repair is Admin only");
  assert.ok(repair.includes("gate.session.entities.includes(homeEntity)"), "repair checks the home business before writes");
  const { GET } = await import("../src/app/api/accounting/route.ts");
  const res = await GET(new Request("http://localhost/api/accounting?entity=Entity%202"));
  assert.equal(res.status, 401, "signed-out reports request is refused");
});

test("F05: MCP token grants are issuer-bound and owner-scoped", () => {
  const manager = { userId: "u1", name: "Mgr", email: "mgr@example.com", role: "Manager", entities: ["Entity 1"] };
  assert.throws(() => website.assertMcpGrant(manager, "Entity 2", ["read"], false), /access to that business/);
  assert.throws(() => website.assertMcpGrant(manager, "Entity 1", ["pages"], true), /publish/);
  assert.throws(() => website.assertMcpGrant(manager, "Entity 1", ["social"], false), /social/);
  assert.throws(
    () => website.assertMcpGrant({ ...manager, role: "Staff" }, "Entity 1", ["read"], false),
    /Admin or Manager/
  );
  website.assertMcpGrant(manager, "Entity 1", ["read", "pages"], false);
  const route = read("src/app/api/website/tokens/route.ts");
  assert.ok(route.includes("owner: {"), "issuer is recorded as owner");
  const lib = read("src/lib/website.ts");
  assert.ok(lib.includes("tokenOwnerStillAuthorized"), "token dies with owner access");
});

test("F05: token management routes refuse signed-out callers", async () => {
  const tokens = await import("../src/app/api/website/tokens/route.ts");
  assert.equal((await tokens.GET(new Request("http://localhost/api/website/tokens"))).status, 401);
  const post = await tokens.POST(
    new Request("http://localhost/api/website/tokens", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "x", scopes: ["read"], entity: "Entity 2" }),
    })
  );
  assert.equal(post.status, 401);
  const revoke = await import("../src/app/api/website/tokens/[id]/route.ts");
  const del = await revoke.DELETE(new Request("http://localhost/api/website/tokens/we-tok-1", { method: "DELETE" }), {
    params: Promise.resolve({ id: "we-tok-1" }),
  });
  assert.equal(del.status, 401);
});

test("F07: private uploads and signed PDFs need entitlement", async () => {
  const uploads = await import("../src/app/api/uploads/route.ts");
  const post = await uploads.POST(
    new Request("http://localhost/api/uploads", { method: "POST", body: new FormData() })
  );
  assert.equal(post.status, 401, "signed-out upload refused");
  const download = read("src/app/api/uploads/[name]/route.ts");
  assert.ok(download.includes("isPublicWebsiteMedia"), "only website media is public");
  assert.ok(download.includes("signerMayDownload"), "signer token opens its envelope file");
  assert.ok(download.includes("session.entities.includes(entity)"), "private download checks the business");
  const sign = read("src/app/api/esign/sign/route.ts");
  assert.ok(sign.includes("crypto.randomUUID()"), "signed PDF name is unpredictable");
  assert.ok(sign.includes("recordUploadEntitlement"), "signed PDF records its business entitlement");
});

test("F16: integration secrets encrypt, migrate legacy cells, and stay out of exports", async () => {
  const db = fakeDb({
    "integrations:stripe-settings": [
      { id: "st3", cells: JSON.stringify(["st3", "Secret key", "sk_live_1234567890abcd", "This computer", "Entity 1"]) },
    ],
  });
  const moved = await secrets.migrateLegacyIntegrationSecrets(db);
  assert.equal(moved, 1);
  const stored = [...db.store.values()][0];
  assert.ok(stored && !stored.encrypted.includes("sk_live"), "stored value is encrypted");
  assert.equal(
    await secrets.getIntegrationSecret(db, { entity: "Entity 1", provider: "stripe", name: "secret-key" }),
    "sk_live_1234567890abcd"
  );
  const cell = JSON.parse(db.rows.get("integrations:stripe-settings")[0].cells);
  assert.equal(cell[2], "", "legacy cell blanked");
  // State/backup scrub and backup table scrub.
  const scrubbed = secrets.scrubSecretSeedRows("integrations:stripe-settings", [
    ["st3", "Secret key", "sk_live_1234567890abcd", "", "Entity 1"],
  ]);
  assert.equal(scrubbed[0][2], "");
  const tables = {
    seed_rows: [{ db_key: "website:mcp-tokens", id: "t1", cells: ["t1", "Claude", "read", "No", "2026-12-15", "abc123hash", "Entity 1"] }],
    esign_envelopes: [{ id: "ev1", token: "plain", token_hash: "hash" }],
    payroll_originator_settings: [{ entity: "Entity 1", routing_number: "123456789" }],
  };
  backup.scrubBackupSecrets(tables);
  assert.equal(tables.seed_rows[0].cells[5], "", "token hash out of backups");
  assert.equal(tables.esign_envelopes[0].token_hash, null);
  assert.equal(tables.payroll_originator_settings[0].routing_number, "");
  assert.ok(!("integration_secrets" in backup.BACKUP_TABLES), "secret store is not backed up");
  // AI/MCP exclusion and log redaction.
  assert.ok(secrets.SECRET_DB_KEYS.has("integrations:stripe-settings"));
  const mcp = read("src/lib/mcp-tools.ts");
  assert.ok(mcp.includes("SECRET_DB_KEYS.has"), "MCP reads exclude secret databases");
  assert.ok(!secrets.redactSecretText("key sk_live_1234567890abcd end").includes("sk_live"));
  assert.ok(!secrets.redactSecretText("DATABASE_URL=postgresql://u:p@host/db").includes(":p@"));
  const state = read("src/lib/state.ts");
  assert.ok(state.includes("scrubSecretSeedRows"), "state payload scrubs secret cells");
});

test("F19: SimpleFIN routes are authenticated and business-scoped", async () => {
  for (const rel of [
    "src/app/api/simplefin/connect/route.ts",
    "src/app/api/simplefin/disconnect/route.ts",
    "src/app/api/simplefin/status/route.ts",
    "src/app/api/simplefin/sync/route.ts",
  ]) {
    assert.ok(read(rel).includes("requireBusinessSession"), rel + " checks the session in the handler");
  }
  assert.ok(read("src/app/api/simplefin/connect/route.ts").includes('["Admin"]'), "connect is Admin only");
  const status = await import("../src/app/api/simplefin/status/route.ts");
  const res = await status.GET(new Request("http://localhost/api/simplefin/status?entity=Entity%202"));
  assert.equal(res.status, 401);
  const sync = read("src/app/api/simplefin/sync/route.ts");
  assert.ok(sync.includes("source, entity)"), "synced transactions carry their business");
});

test("F45: portable templates exclude personal tabs and private skill notes, scan secret values", () => {
  const base = {
    kind: "actus-template",
    version: 1,
    id: "test-template",
    name: "Test",
    description: "",
    industry: "",
    exportedAt: "2026-12-15T00:00:00Z",
    sidebar: {
      mode: null,
      modules: [],
      tabs: [
        { id: "t1", parentKey: "crm", kind: "database", label: "Deals", target: "crm:deals", config: {} },
        {
          id: "t2",
          parentKey: "crm",
          kind: "widget",
          label: "My timer",
          target: "widget:focus-timer",
          config: { widget: { scope: "user", ownerEmail: "person@example.com" } },
        },
        { id: "t3", parentKey: "settings", kind: "database", label: "Stripe", target: "integrations:stripe-settings", config: {} },
      ],
    },
    schemas: { databases: [{ key: "integrations:stripe-settings", cols: [["Setting"]] }], userDbs: [], customCols: [], labels: [], hiddenCols: [], columnOrders: [], views: [], activeViews: [] },
    maps: [],
    setupRows: [],
    skills: [{ id: "s1", name: "Quote", instructions: "Do it", examples: "", contextNotes: "private context", memoryNotes: "private memory", tools: "" }],
    skillVersions: [],
    taskLinks: [],
    aiSettings: null,
    roles: { columnAccess: [], pageVisibility: [] },
    dashboards: { savedSearches: [], layouts: [] },
    constraintMappings: [],
  };
  const checked = templates.validateTemplate(JSON.parse(JSON.stringify(base)));
  assert.equal(checked.ok, true, checked.ok ? "" : checked.errors.join("; "));
  assert.deepEqual(checked.template.sidebar.tabs.map((t) => t.id), ["t1"], "personal and secret tabs stripped");
  assert.equal(checked.template.schemas.databases.length, 0, "secret schema stripped");
  assert.equal(checked.template.skills[0].memoryNotes, "");
  assert.equal(checked.template.skills[0].contextNotes, "");
  const withSecret = JSON.parse(JSON.stringify(base));
  withSecret.skills[0].instructions = "Use sk_live_1234567890abcd to charge";
  const refused = templates.validateTemplate(withSecret);
  assert.equal(refused.ok, false, "secret value in text refuses the template");
  assert.ok(refused.errors.join(" ").includes("secret value"));
});

test("F45: test runner redacts database URLs", () => {
  const out = redactDatabaseUrls(
    "kept on postgresql://postgres:hunter2@db.example.com:5432/postgres and DATABASE_URL=postgresql://u:p@h/db"
  );
  assert.ok(!out.includes("hunter2") && !out.includes(":p@"), out);
  const runner = read("scripts/run-tests.mjs");
  assert.ok(runner.includes("redactDatabaseUrls(scratchAdminUrl)"), "kept-database line is redacted");
  assert.ok(runner.includes("forward(child.stdout"), "child output passes the redactor");
});

test("migration 0027 creates the secret store and upload entitlements", () => {
  const migration = read("supabase/migrations/0027_audit_batch1_security.sql");
  assert.ok(migration.includes("integration_secrets"));
  assert.ok(migration.includes("upload_entitlements"));
});
