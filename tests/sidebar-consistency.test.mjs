// Sidebar consistency (Dec 15, 2026): one sidebar on every
// signed-in page, in-app named confirmations instead of native
// dialogs, preview-bound Doctor repair, constraints hash landing,
// and MCP website Entity scoping.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { register } from "node:module";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
register("./ts-resolve-hooks.mjs", import.meta.url);
register("./ts-alias-hooks.mjs", import.meta.url);

const read = (f) => fs.readFileSync(path.join(root, f), "utf8");
const shell = read("src/components/StandaloneShell.tsx");

test("shell: standalone routes render the exact ERP shell, no lookalike", () => {
  assert.ok(shell.includes('import ErpShell from "@/app/erp/ErpShell"'), "shell does not render ErpShell");
  assert.ok(shell.includes('import "@/app/erp/crm.css"'), "shell does not import ERP CSS");
  assert.ok(shell.includes("initCrmApp("), "shell does not boot crm-app.js");
  assert.ok(shell.includes("externalPage: active"), "shell does not use external-page mode");
  assert.ok(shell.includes("createPortal(children, pageHost)"), "content does not land in pageInner");
  assert.ok(!shell.includes("MODULE_ICONS"), "lookalike module rail is back");
  const crmApp = read("src/app/erp/CrmApp.tsx");
  assert.ok(crmApp.includes("<ErpShell"), "ERP does not render the shared shell");
  const erpShell = read("src/app/erp/ErpShell.tsx");
  for (const id of ["entitySwitcher", "moduleNav", "sideBottom", "subSidebar", "pageInner"]) {
    assert.ok(erpShell.includes(`id="${id}"`), `ErpShell missing ${id}`);
  }
  const crm = read("src/app/erp/crm-app.js");
  assert.ok(crm.includes("EXTERNAL_CONTEXT"), "no external page contexts");
  for (const key of ["ai", "constraints", "usage", "backup", "audit", "health", "visibility", "onboarding", "waitlist", "templates"]) {
    assert.ok(crm.includes(key + ": { label:"), `external context missing ${key}`);
  }
  // Signed out: session check first, no state fetch, brand and sign-in only.
  assert.ok(shell.includes("fetchSession()"), "shell does not check the session");
  assert.ok(shell.includes("session === null"), "shell has no signed-out state");
});

test("shell: templates page renders the shell too", () => {
  const src = read("src/app/templates/page.tsx");
  assert.ok(src.includes('<StandaloneShell active="templates">'));
  assert.ok(src.includes("</StandaloneShell>"));
});

test("confirmations: no native window.confirm anywhere in tsx", () => {
  const walk = (dir) =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]
    );
  for (const file of walk(path.join(root, "src")).filter((f) => f.endsWith(".tsx"))) {
    const src = fs.readFileSync(file, "utf8");
    assert.ok(!src.includes("window.confirm("), `${path.relative(root, file)} still uses window.confirm`);
  }
  const crm = read("src/app/erp/crm-app.js");
  assert.ok(!/[^a-zA-Z.]confirm\(/.test(crm), "crm-app.js still uses native confirm");
});

test("confirmations: named modal used for repair, experiment, skill, key, rollback, page, template", () => {
  for (const [file, label] of [
    ["src/app/health/page.tsx", "Run repair"],
    ["src/app/constraints/page.tsx", "Delete experiment"],
    ["src/app/ai/page.tsx", "Delete skill"],
    ["src/app/ai/page.tsx", "Remove key"],
    ["src/app/audit/page.tsx", "Roll back import"],
    ["src/components/website/WebsiteEditor.tsx", "Delete page"],
    ["src/app/templates/page.tsx", "Install template"],
  ]) {
    const src = read(file);
    assert.ok(src.includes("useConfirm"), `${file} does not use the confirm modal`);
    assert.ok(src.includes(`confirmLabel: "${label}"`), `${file} missing ${label} confirmation`);
    assert.ok(src.includes("{confirmModal}"), `${file} does not render the modal`);
  }
});

test("doctor repair: preview-bound token required, stale preview refused", () => {
  const route = read("src/app/api/data-repair/route.ts");
  assert.ok(route.includes("previewToken"), "route has no preview token");
  assert.ok(route.includes("409"), "stale preview is not refused");
  assert.ok(route.includes("changed since it was confirmed"));
  const health = read("src/app/health/page.tsx");
  assert.ok(health.includes("previewToken: repair.previewToken"), "health page does not send the token");
  assert.ok(health.includes("items: repair.items"), "confirmation does not name the items");
});

test("constraints: direct hash load scrolls to the section", () => {
  const src = read("src/app/constraints/page.tsx");
  assert.ok(src.includes("window.location.hash"), "no hash handling");
  assert.ok(src.includes("scrollIntoView"), "no scroll to section");
  assert.ok(src.includes('id="experiments"'), "experiments section id missing");
});

// MCP website Entity offset: website:pages carries Entity as its
// last column; a scoped read must return only that business's
// pages, with the Entity value read from the right cell.
test("mcp: website pages scoped by Entity cell, no offset", async () => {
  const { listRecords } = await import("../src/lib/mcp-tools.ts");
  const cols = [["Page"], ["Slug"], ["Status"], ["Body"], ["Preview token"], ["Template"], ["Updated"], ["Site"], ["Publish at"], ["Unpublish at"], ["Author"], ["Category"], ["Type"], ["Entity", "chip"]];
  const row = (id, title, entity) => ({
    id,
    cells: JSON.stringify([id, title, "/" + id, "Draft", "{}", "", "", "2026-12-15", "Main", "", "", "", "", "Page", entity]),
  });
  const rows = [row("p1", "Alpha home", "Entity 6"), row("p2", "Beta home", "Entity 2")];
  const db = {
    prepare(sql) {
      return {
        all: async () => {
          if (sql.includes("custom_cols") || sql.includes("custom_values")) return [];
          if (sql.includes("seed_rows")) return rows;
          return [];
        },
        get: async () => {
          if (sql.includes("seed_dbs")) return { cols: JSON.stringify(cols) };
          return undefined;
        },
        run: async () => ({ changes: 0 }),
      };
    },
    exec: async () => {},
    query: async () => ({ rows: [], rowCount: 0 }),
  };
  const scoped = await listRecords(db, "website:pages", 10, 0, { entity: "Entity 6" });
  assert.equal(scoped.total, 1);
  assert.equal(scoped.rows[0].id, "p1");
  const entityCol = scoped.columns.find((c) => c.label === "Entity");
  assert.equal(scoped.rows[0].values[entityCol.id], "Entity 6");
  const other = await listRecords(db, "website:pages", 10, 0, { entity: "Entity 2" });
  assert.equal(other.total, 1);
  assert.equal(other.rows[0].id, "p2");
});
