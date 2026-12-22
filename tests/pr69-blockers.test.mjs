// PR #69 P2s: central ops Admin gate, supplier watch stop and
// invalidation, tick job isolation summaries, compileDesign caps,
// tick success flag, blank-Entity website ownership.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { register } from "node:module";
register("./ts-resolve-hooks.mjs", import.meta.url);
register("./ts-alias-hooks.mjs", import.meta.url);

const { assertOpsAdmin, compileDesign, manifestHasOpsSource, operationsSeries } =
  await import("../src/lib/operations-widget.ts");
const { queueSupplierReviews, setSupplierWatch } = await import("../src/lib/supplier-watch.ts");
const { escalateDueHandoffs } = await import("../src/lib/business-roles.ts");
const { invalidateSupplierWatch } = await import("../src/lib/widgets.ts");

test("central ops gate: any ops source requires Admin, missing role fails closed", () => {
  const ops = compileDesign({ name: "Ops board", reports: ["ops:sales"] });
  assert.equal(manifestHasOpsSource(ops), true);
  assert.throws(() => assertOpsAdmin(ops, "Manager"), /Admin/);
  assert.throws(() => assertOpsAdmin(ops, undefined), /Admin/);
  assert.doesNotThrow(() => assertOpsAdmin(ops, "Admin"));
  const plain = compileDesign({ name: "Notes board", fields: ["Note"] });
  assert.equal(manifestHasOpsSource(plain), false);
  assert.doesNotThrow(() => assertOpsAdmin(plain, "Viewer"));
});

test("compileDesign caps field count and field length", () => {
  assert.throws(
    () => compileDesign({ name: "Many", fields: Array.from({ length: 17 }, (_, i) => "Field " + i) }),
    /name, valid fields/
  );
  assert.throws(
    () => compileDesign({ name: "Long", fields: ["x".repeat(81)] }),
    /name, valid fields/
  );
  assert.ok(compileDesign({ name: "Ok", fields: Array.from({ length: 16 }, (_, i) => "Field " + i) }));
});

test("tick jobs: initial query failures return failed summaries, never throw", async () => {
  const broken = {
    prepare: () => { throw new Error("relation does not exist"); },
  };
  const supplier = await queueSupplierReviews(broken);
  assert.equal(supplier.failed, 1);
  assert.match(supplier.error, /does not exist/);
  const handoffs = await escalateDueHandoffs(broken);
  assert.equal(handoffs.failed, 1);
  assert.match(handoffs.error, /does not exist/);
});

test("supplier watch stop deletes after Admin/entity/install checks only", async () => {
  const statements = [];
  const db = {
    withTransaction: async (fn) => fn(db),
    prepare(sql) {
      statements.push(sql);
      return {
        get: async () => ({ id: "install-1" }),
        run: async () => ({ changes: 1 }),
        all: async () => [],
      };
    },
  };
  // Disabled install, changed release, no chart: stop still works
  // because watchSource is never consulted on the stop path.
  await setSupplierWatch(
    db,
    { entity: "Entity 1", installId: "install-1", releaseId: "stale-release" },
    "",
    { userId: "admin-1", role: "Admin" }
  );
  assert.ok(statements.some((sql) => sql.startsWith("DELETE FROM widget_install_bindings")));
  await assert.rejects(
    setSupplierWatch(db, { entity: "Entity 1", installId: "install-1", releaseId: "x" }, "",
      { userId: "mgr-1", role: "Manager" }),
    /Admin/
  );
  const missing = {
    withTransaction: async (fn) => fn(missing),
    prepare: () => ({ get: async () => undefined, run: async () => ({ changes: 0 }), all: async () => [] }),
  };
  await assert.rejects(
    setSupplierWatch(missing, { entity: "Entity 1", installId: "nope", releaseId: "x" }, "",
      { userId: "admin-1", role: "Admin" }),
    /not installed/
  );
});

test("tick success flag: per-entity failures without error still fail the tick", async () => {
  // Supplier watch: the initial query succeeds, then the per-watch
  // transaction fails, so failed increments with no summary error.
  const supplierDb = {
    prepare: () => ({ all: async () => [{ entity: "Entity 1", install_id: "install-1" }] }),
    withTransaction: async () => { throw new Error("watch boom"); },
  };
  const supplier = await queueSupplierReviews(supplierDb);
  assert.equal(supplier.failed, 1);
  assert.equal(supplier.error, undefined);
  // Handoffs: the entity list succeeds, then that entity fails.
  let calls = 0;
  const handoffDb = {
    prepare: () => ({
      all: async () => {
        calls++;
        if (calls === 1) return [{ entity: "Entity 1" }];
        throw new Error("handoff boom");
      },
    }),
  };
  const handoffs = await escalateDueHandoffs(handoffDb);
  assert.equal(handoffs.failed, 1);
  assert.equal(handoffs.error, undefined);
  // The tick route must turn those failed counts into errors, so
  // ok (derived from errors) is false for a partially failed tick.
  const route = readFileSync(
    new URL("../src/app/api/automations/tick/route.ts", import.meta.url), "utf8");
  assert.match(route, /else if \(summary\.failed\) errors\.handoffs =/);
  assert.match(route, /else if \(summary\.failed\) errors\.supplierReviews =/);
  assert.match(route, /ok: Object\.keys\(errors\)\.length === 0/);
});

test("website report: blank Entity rows belong to Entity 1, as in publishing", async () => {
  const body = JSON.stringify({ root: { props: {} }, content: [] });
  const tables = {
    "website:sites": {
      cols: ["Site", "Entity", "Domain", "Status"],
      rows: [["site-1", "Main", "", "main.invalid", "Published"]],
    },
    "website:pages": {
      cols: ["Title", "Slug", "Status", "Body", "Publish at", "Unpublish at", "Site", "Entity"],
      rows: [
        // Blank-Entity draft colliding with blank-Entity published
        // page on the blank-Entity site: counted and flagged.
        ["page-draft", "About", "about", "Draft", body, "", "", "site-1", "  "],
        ["page-live", "About live", "about", "Published", body, "", "", "site-1", ""],
        // Another business's draft: never in Entity 1's report.
        ["page-other", "Other", "other", "Draft", body, "", "", "site-1", "Entity 2"],
      ],
    },
    "website:posts": {
      cols: ["Title", "Slug", "Status", "Body", "Publish at", "Unpublish at", "Site", "Entity"],
      rows: [["post-draft", "Hello", "hello", "Draft", body, "", "", "site-1", ""]],
    },
  };
  const db = {
    prepare(sql) {
      return {
        get: async (key) => ({ cols: JSON.stringify(tables[key].cols.map((c) => [c])) }),
        all: async (key) => tables[key].rows.map((cells) => ({ id: cells[0], cells: JSON.stringify(cells) })),
      };
    },
  };
  assert.deepEqual(await operationsSeries(db, "Entity 1", "ops:website", "Admin"), [
    { label: "Draft pages", value: 1 },
    { label: "Check pages", value: 1 },
    { label: "Draft posts", value: 1 },
    { label: "Check posts", value: 0 },
  ]);
  // Entity 2 sees only its own draft; blank-Entity rows stay with
  // Entity 1, and its site lookup fails because the site is
  // Entity 1's, so the draft is flagged.
  assert.deepEqual(await operationsSeries(db, "Entity 2", "ops:website", "Admin"), [
    { label: "Draft pages", value: 1 },
    { label: "Check pages", value: 1 },
    { label: "Draft posts", value: 0 },
    { label: "Check posts", value: 0 },
  ]);
});

test("supplier recipients: no entity-access row keeps Entity 1 default access", () => {
  const source = readFileSync(new URL("../src/lib/supplier-watch.ts", import.meta.url), "utf8");
  assert.match(source, /grants\.length===0\)return entity==="Entity 1"/);
});

test("invalidateSupplierWatch: missing bindings table issues no DELETE", async () => {
  const statements = [];
  const db = {
    prepare(sql) {
      statements.push(sql);
      return { get: async () => ({ t: null }), run: async () => ({ changes: 1 }) };
    },
  };
  await invalidateSupplierWatch(db, "Entity 1", "install-1");
  assert.equal(statements.length, 1);
  assert.match(statements[0], /to_regclass/);
});
