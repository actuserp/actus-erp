// PR #69 P2s: central ops Admin gate, supplier watch stop and
// invalidation, tick job isolation summaries, compileDesign caps.
import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
register("./ts-resolve-hooks.mjs", import.meta.url);
register("./ts-alias-hooks.mjs", import.meta.url);

const { assertOpsAdmin, compileDesign, manifestHasOpsSource } =
  await import("../src/lib/operations-widget.ts");
const { queueSupplierReviews, setSupplierWatch } = await import("../src/lib/supplier-watch.ts");
const { escalateDueHandoffs } = await import("../src/lib/business-roles.ts");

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
