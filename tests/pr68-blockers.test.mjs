// PR #68 blockers: legacy personal widget leak, silent restore
// wipe of stock movements / refund reconciliations, and refund
// retry breaking the automation tick.
import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
register("./ts-resolve-hooks.mjs", import.meta.url);
register("./ts-alias-hooks.mjs", import.meta.url);
process.env.ACTUS_WIDGET_SIGNING_SECRET =
  process.env.ACTUS_WIDGET_SIGNING_SECRET || "test-only-widget-signing-key-0123456789abcdef";

const backup = await import("../src/lib/backup.ts");
const widgets = await import("../src/lib/widgets.ts");
const { composePersonalWidget } = await import("../src/lib/personal-widget.ts");
const { retryPendingRefunds } = await import("../src/lib/refund-recovery.ts");

test("B2: older backup warns by name and count for stock movements and refund reconciliations", () => {
  const tables = {};
  for (const name of Object.keys(backup.BACKUP_TABLES)) tables[name] = [];
  tables.purchase_movements = [{ entity: "Entity 1" }, { entity: "Entity 1" }, { entity: "Entity 1" }];
  tables.stripe_refund_reconciliations = [{ stripe_payment_id: "pi_1" }, { stripe_payment_id: "pi_2" }];
  const current = backup.backupCounts({
    version: backup.BACKUP_VERSION, kind: "actus-backup",
    exportedAt: "2026-12-22T00:00:00.000Z", tables,
  });
  assert.equal(current.purchaseMovements, 3);
  assert.equal(current.stripeRefundReconciliations, 2);
  const older = { ...current, purchaseMovements: 0, stripeRefundReconciliations: 1 };
  const warnings = backup.restoreWarnings(current, older);
  assert.ok(warnings.some((w) => w.includes("purchase stock movements") && w.includes("3")), warnings.join(" | "));
  assert.ok(warnings.some((w) => w.includes("pending Stripe refund reconciliations")), warnings.join(" | "));
  assert.deepEqual(backup.restoreWarnings(current, current), []);
});

test("B3: refund retry never throws on schema failure and adds pre-0046 columns idempotently", async () => {
  const broken = {
    exec: async () => { throw new Error("relation stripe_refund_reconciliations does not exist"); },
    prepare: () => { throw new Error("unreachable"); },
  };
  const deferred = await retryPendingRefunds(broken, async () => []);
  assert.equal(deferred.deferred, 1);
  assert.match(deferred.error, /does not exist/);

  const statements = [];
  const pre0046 = {
    exec: async (sql) => { statements.push(sql); },
    prepare: () => ({ get: async () => undefined }),
  };
  const summary = await retryPendingRefunds(pre0046, async () => []);
  assert.deepEqual([summary.attempted, summary.recovered, summary.deferred], [0, 0, 0]);
  for (const col of ["snapshot_seconds", "last_attempt_at", "retry_status"]) {
    assert.ok(statements.some((sql) => sql.includes(`ADD COLUMN IF NOT EXISTS ${col}`)), col);
  }

  const leaseBroken = {
    exec: async () => {},
    prepare: () => ({ get: async () => { throw new Error("column last_attempt_at does not exist"); } }),
  };
  const leaseSummary = await retryPendingRefunds(leaseBroken, async () => []);
  assert.equal(leaseSummary.deferred, 1);
  assert.match(leaseSummary.error, /last_attempt_at/);
});

function legacyDb({ installs, roster }) {
  const manifest = composePersonalWidget("Legacy tracker", "Supplier\nUnits:number");
  const row = {
    slug: manifest.slug, version: manifest.version, manifest: JSON.stringify(manifest),
    signature: widgets.signManifest(manifest), status: "private", tier: "private",
    source_url: "", owner_entity: "Entity 1", review_note: "", checks_json: "",
    screenshots_json: "", release_id: widgets.widgetReleaseId(manifest, "Entity 1"),
    checksum: widgets.manifestChecksumFull(manifest), personal_owner: "",
    created_by: "Legacy Owner", created_at: "",
  };
  return {
    manifest,
    db: {
      prepare(sql) {
        return {
          all: async () => {
            if (sql.includes("FROM widget_packages")) return [row];
            if (sql.includes("FROM widget_installs")) return installs;
            if (sql.includes("FROM widget_data")) return [];
            if (sql.includes("FROM seed_rows")) return roster;
            return [];
          },
          get: async () => sql.includes("FROM seed_dbs")
            ? { cols: JSON.stringify([["User"], ["Role"], ["Last active"], ["Status"], ["Cost rate"], ["Email"]]) }
            : undefined,
          run: async () => ({ changes: 1 }),
        };
      },
    },
  };
}
const rosterRow = (id, name, email) => ({
  id, cells: JSON.stringify([id, name, "Staff", "", "Active", 0, email]),
});

test("B1: legacy personal release resolves unique name to email and hides from business and others", async () => {
  const { db, manifest } = legacyDb({
    installs: [{ entity: "Entity 1", slug: "personal-legacy-tracker", scope: "user", owner_email: "Legacy Owner" }],
    roster: [rosterRow("u1", "Legacy Owner", "owner@example.test"), rosterRow("u2", "Other", "other@example.test")],
  });
  const slug = manifest.slug;
  const mine = await widgets.listWidgetLibrary(db, "Entity 1", "owner@example.test");
  const pkg = mine.find((p) => p.manifest.slug === slug);
  assert.ok(pkg, "owner sees legacy personal release");
  assert.equal(pkg.personal, true);
  assert.equal(pkg.personalOwner, "owner@example.test");
  assert.equal(pkg.unclaimedPersonal, false);
  for (const who of ["", "other@example.test"]) {
    const seen = await widgets.listWidgetLibrary(db, "Entity 1", who);
    assert.equal(seen.some((p) => p.manifest.slug === slug), false, `hidden from ${who || "business"}`);
  }
  // The legacy name key itself still matches (existing install).
  const byName = await widgets.listWidgetLibrary(db, "Entity 1", "Legacy Owner");
  assert.equal(byName.some((p) => p.manifest.slug === slug), true);
});

test("B1: ambiguous legacy name fails closed as unclaimed personal", async () => {
  const { db, manifest } = legacyDb({
    installs: [{ entity: "Entity 1", slug: "personal-legacy-tracker", scope: "user", owner_email: "Sam" }],
    roster: [rosterRow("u1", "Sam", "sam1@example.test"), rosterRow("u2", "Sam", "sam2@example.test")],
  });
  for (const who of ["", "sam1@example.test", "sam2@example.test"]) {
    const seen = await widgets.listWidgetLibrary(db, "Entity 1", who);
    assert.equal(seen.some((p) => p.manifest.slug === manifest.slug), false, `hidden from ${who || "business"}`);
  }
  const byStoredKey = await widgets.listWidgetLibrary(db, "Entity 1", "Sam");
  const pkg = byStoredKey.find((p) => p.manifest.slug === manifest.slug);
  assert.ok(pkg);
  assert.equal(pkg.personal, true);
  assert.equal(pkg.unclaimedPersonal, true);
});

test("B1: private release with a business install stays business visible", async () => {
  const { db, manifest } = legacyDb({
    installs: [
      { entity: "Entity 1", slug: "personal-legacy-tracker", scope: "user", owner_email: "Legacy Owner" },
      { entity: "Entity 1", slug: "personal-legacy-tracker", scope: "business", owner_email: "" },
    ],
    roster: [rosterRow("u1", "Legacy Owner", "owner@example.test")],
  });
  const seen = await widgets.listWidgetLibrary(db, "Entity 1", "");
  const pkg = seen.find((p) => p.manifest.slug === manifest.slug);
  assert.ok(pkg, "already business-installed release is not reclassified");
  assert.equal(pkg.personal, false);
});
