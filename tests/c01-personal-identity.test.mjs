// C01: personal widget tabs survive a signed-in reload, and
// review finding 4: email-keyed location grants apply to the SSR
// boot payload. Both had one root: the ERP server component built
// its caller by hand and omitted email, while personal tabs are
// owned by email (legacy rows by display name) and location
// grants are keyed by name or email.
//
// These tests pin the parity fix: one typed caller constructor
// (callerFromSession) for the SSR page, /api/state, the
// standalone shell (which fetches /api/state), workspace-tabs,
// and seed-rows; owner filtering intact; legacy email/name
// ownership preserved; a second user, including one with the
// same display name, gets only their own tabs and layout.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { register } from "node:module";

register("./ts-resolve-hooks.mjs", import.meta.url);
register("./ts-alias-hooks.mjs", import.meta.url);

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");

const columnAccess = await import("../src/lib/column-access.ts");
const personal = await import("../src/lib/personal-layout.ts");
const widgets = await import("../src/lib/widgets.ts");
const state = await import("../src/lib/state.ts");
const {
  callerFromSession,
  callerIdentityKeys,
  callerOwnsPersonal,
  isDisplayNameUnique,
  resolveActingUser,
} = columnAccess;

const ALEX = {
  userId: "u-alex",
  name: "Alex",
  role: "Staff",
  email: "alex@example.com",
  entities: ["Entity 1"],
  defaultEntity: "Entity 1",
};
const BLAKE = { ...ALEX, userId: "u-blake", name: "Blake", email: "blake@example.com" };
// Same display name as Alex, different person.
const ALEX_TWO = { ...ALEX, userId: "u-alex2", email: "alex2@example.com" };

/* ---------------- shared caller ---------------- */

test("C01: callerFromSession carries email, stable id, and assignment", () => {
  assert.deepEqual(callerFromSession(ALEX), {
    name: "Alex",
    role: "Staff",
    userId: "u-alex",
    email: "alex@example.com",
    entities: ["Entity 1"],
    defaultEntity: "Entity 1",
  });
  // Blank email stays absent, never present-but-undefined.
  const noEmail = callerFromSession({ ...ALEX, email: "  " });
  assert.equal("email" in noEmail, false);
  assert.equal(noEmail.userId, "u-alex");
});

test("C01: every boot path builds its caller the shared way", () => {
  const page = read("src/app/erp/page.tsx");
  assert.match(page, /callerFromSession\(session\)/, "SSR page uses the shared caller");
  assert.ok(!page.includes("name: session.name"), "SSR page has no hand-built caller");
  // /api/state resolves through resolveActingUser, whose session
  // branch is callerFromSession; the standalone shell boots from
  // /api/state, so it inherits the same caller.
  assert.match(read("src/app/api/state/route.ts"), /resolveActingUser\(db, session, null\)/);
  assert.match(read("src/lib/column-access.ts"), /if \(session\) return callerFromSession\(session\);/);
  assert.match(read("src/components/StandaloneShell.tsx"), /fetch\("\/api\/state"\)/);
  assert.match(read("src/app/api/workspace-tabs/route.ts"), /callerFromSession\(session\)/);
  assert.match(read("src/app/api/workspace-tabs/route.ts"), /callerOwnsPersonal\(/);
  // Finding 4: the grant lookup keys include email and stable id
  // on both list paths, and the SSR caller now supplies them.
  assert.match(read("src/lib/state.ts"), /listLocationGrants\(db, \[caller\.name, caller\.email \|\| "", caller\.userId \|\| ""\]\)/);
  assert.match(read("src/app/api/seed-rows/route.ts"), /listLocationGrants\(db, \[caller\.name, caller\.email \|\| "", caller\.userId \|\| ""\]\)/);
});

function usersDb(users) {
  return {
    prepare(sql) {
      if (sql.includes("SELECT cols FROM seed_dbs")) {
        return {
          all: async () => [],
          get: async () => ({
            cols: JSON.stringify([["User"], ["Role", "chip"], ["Last active", "date"], ["Status", "chip"], ["Cost rate", "money"], ["Email"]]),
          }),
          run: async () => ({ changes: 0 }),
        };
      }
      if (sql.includes("FROM seed_rows WHERE db_key")) {
        return {
          all: async () => users.map((u) => ({ id: u[0], cells: JSON.stringify(u) })),
          get: async () => undefined,
          run: async () => ({ changes: 0 }),
        };
      }
      throw new Error("unexpected SQL in fake db: " + sql);
    },
    exec: async () => {},
    query: async () => ({ rows: [], rowCount: 0 }),
  };
}

const ROSTER = [
  ["u-alex", "Alex", "Staff", "", "Active", 0, "alex@example.com"],
  ["u-blake", "Blake", "Staff", "", "Active", 0, "blake@example.com"],
];

test("C01: session wins; preview/actor lookup carries email and stable id", async () => {
  const db = usersDb(ROSTER);
  assert.deepEqual(await resolveActingUser(db, ALEX, "Blake"), callerFromSession(ALEX));
  // Preview-as-user narrowing keeps the previewed user's identity.
  assert.deepEqual(await resolveActingUser(db, null, "Alex"), {
    name: "Alex",
    role: "Staff",
    userId: "u-alex",
    email: "alex@example.com",
  });
  assert.equal(await resolveActingUser(db, null, "Nobody"), null);
});

test("C01: display-name uniqueness resolves legacy ownership only when unique", async () => {
  assert.equal(await isDisplayNameUnique(usersDb(ROSTER), "Alex"), true);
  assert.equal(await isDisplayNameUnique(usersDb(ROSTER), "alex"), true);
  const shared = [...ROSTER, ["u-alex2", "Alex", "Staff", "", "Active", 0, "alex2@example.com"]];
  assert.equal(await isDisplayNameUnique(usersDb(shared), "Alex"), false);
  assert.equal(await isDisplayNameUnique(usersDb(ROSTER), "Nobody"), false);
  assert.equal(await isDisplayNameUnique(usersDb([]), "Alex"), false);
});

/* ---------------- owner filtering ---------------- */

test("C01: owner filter intact, legacy email/name/id preserved, second user separate", () => {
  const alex = callerFromSession(ALEX);
  const blake = callerFromSession(BLAKE);
  const alexTwo = callerFromSession(ALEX_TWO);
  // Current email ownership, case-insensitive.
  assert.equal(callerOwnsPersonal("alex@example.com", alex, { nameUnique: true }), true);
  assert.equal(callerOwnsPersonal("ALEX@example.com", alex, { nameUnique: true }), true);
  assert.equal(callerOwnsPersonal("alex@example.com", blake, { nameUnique: true }), false);
  // Same display name, different person: email-owned tab stays separate.
  assert.equal(callerOwnsPersonal("alex@example.com", alexTwo, { nameUnique: false }), false);
  assert.equal(callerOwnsPersonal("alex2@example.com", alexTwo, { nameUnique: false }), true);
  // Legacy display-name ownership: unique name resolves, shared name fails closed.
  assert.equal(callerOwnsPersonal("Alex", alex, { nameUnique: true }), true);
  assert.equal(callerOwnsPersonal("Alex", alex, { nameUnique: false }), false);
  assert.equal(callerOwnsPersonal("Alex", alexTwo, { nameUnique: false }), false);
  assert.equal(callerOwnsPersonal("Alex", blake, { nameUnique: true }), false);
  // Stable profile id ownership survives an email change.
  assert.equal(callerOwnsPersonal("u-alex", { ...alex, email: "new@example.com" }, { nameUnique: false }), true);
  assert.equal(callerOwnsPersonal("u-alex", blake, { nameUnique: true }), false);
  // Empty owner or unidentified caller never matches.
  assert.equal(callerOwnsPersonal("", alex, { nameUnique: true }), false);
  assert.equal(callerOwnsPersonal("alex@example.com", null, { nameUnique: true }), false);
  assert.deepEqual(callerIdentityKeys(alex, { nameUnique: false }), ["alex@example.com", "u-alex"]);
  assert.deepEqual(callerIdentityKeys(alex, { nameUnique: true }), ["alex@example.com", "Alex", "u-alex"]);
});

/* ---------------- personal layout merge reads ---------------- */

test("C01: personal read keys merge legacy name rows, canonical email wins", async () => {
  assert.deepEqual(personal.personalUserKeys(ALEX, { nameUnique: true }), [
    "alex@example.com",
    "alex",
    "u-alex",
  ]);
  assert.deepEqual(personal.personalUserKeys(ALEX, { nameUnique: false }), [
    "alex@example.com",
    "u-alex",
  ]);

  const views = [
    { entity: "Entity 1", user_key: "alex", db_key: "crm:deals", view_id: "v-legacy" },
    { entity: "Entity 1", user_key: "alex@example.com", db_key: "crm:deals", view_id: "v-current" },
    { entity: "Entity 1", user_key: "alex", db_key: "crm:contacts", view_id: "v-legacy-only" },
    { entity: "Entity 1", user_key: "blake@example.com", db_key: "crm:deals", view_id: "v-blake" },
  ];
  const layouts = [
    {
      entity: "Entity 1",
      user_key: "alex",
      pinned_json: JSON.stringify([{ key: "crm:deals", label: "Deals", href: "/erp#/crm/deals", icon: "star" }]),
    },
    {
      entity: "Entity 1",
      user_key: "blake@example.com",
      pinned_json: JSON.stringify([{ key: "crm:contacts", label: "Contacts", href: "/erp#/crm/contacts", icon: "star" }]),
    },
  ];
  const db = {
    prepare(sql) {
      return {
        all: async (...params) => {
          if (sql.includes("SELECT 1 FROM user_active_views")) return [{ "1": 1 }];
          if (sql.includes("FROM user_active_views")) return views.filter((r) => params.includes(r.user_key));
          if (sql.includes("FROM user_layouts")) return layouts.filter((r) => params.includes(r.user_key));
          throw new Error("unexpected SQL in fake db: " + sql);
        },
        get: async () => undefined,
        run: async () => ({ changes: 0 }),
      };
    },
    exec: async () => {},
    query: async () => ({ rows: [], rowCount: 0 }),
  };
  const mine = await personal.listPersonalActiveViews(db, personal.personalUserKeys(ALEX, { nameUnique: true }));
  assert.equal(mine["Entity 1"]["crm:deals"], "v-current", "canonical key wins");
  assert.equal(mine["Entity 1"]["crm:contacts"], "v-legacy-only", "legacy name row preserved");
  const pins = await personal.listPersonalLayouts(db, personal.personalUserKeys(ALEX, { nameUnique: true }));
  assert.deepEqual(pins["Entity 1"].map((p) => p.key), ["crm:deals"]);
  // Blake reads only Blake's rows through the same merge.
  const blakes = await personal.listPersonalActiveViews(db, personal.personalUserKeys(BLAKE, { nameUnique: true }));
  assert.equal(blakes["Entity 1"]["crm:deals"], "v-blake");
  assert.equal(blakes["Entity 1"]["crm:contacts"], undefined);
});

/* ---------------- widget installs list ---------------- */

test("C01: widget install list shows legacy name-owned installs to the owner only", async () => {
  const installs = [
    { id: "i1", entity: "Entity 1", slug: "quick-capture", version: "1.0.0", scope: "user", owner_email: "alex@example.com", enabled: 1, tab_id: "t1", installed_by: "Alex", installed_at: "", updated_at: "" },
    { id: "i2", entity: "Entity 1", slug: "dispatch", version: "1.0.0", scope: "user", owner_email: "Alex", enabled: 1, tab_id: "t2", installed_by: "Alex", installed_at: "", updated_at: "" },
    { id: "i3", entity: "Entity 1", slug: "blakes", version: "1.0.0", scope: "user", owner_email: "blake@example.com", enabled: 1, tab_id: "t3", installed_by: "Blake", installed_at: "", updated_at: "" },
    { id: "i4", entity: "Entity 1", slug: "shared", version: "1.0.0", scope: "business", owner_email: "", enabled: 1, tab_id: "t4", installed_by: "Alex", installed_at: "", updated_at: "" },
  ];
  const db = {
    prepare(sql) {
      return {
        all: async (entity, ...keys) => {
          if (sql.includes("SELECT 1 FROM widget_installs")) return [{ "1": 1 }];
          if (sql.includes("FROM widget_installs")) {
            return installs.filter(
              (r) => r.entity === entity && (r.scope === "business" || keys.includes(r.owner_email.toLowerCase()))
            );
          }
          throw new Error("unexpected SQL in fake db: " + sql);
        },
        get: async () => undefined,
        run: async () => ({ changes: 0 }),
      };
    },
    exec: async () => {},
    query: async () => ({ rows: [], rowCount: 0 }),
  };
  const alexKeys = callerIdentityKeys(callerFromSession(ALEX), { nameUnique: true });
  assert.deepEqual(
    (await widgets.listWidgetInstalls(db, "Entity 1", alexKeys)).map((i) => i.id).sort(),
    ["i1", "i2", "i4"]
  );
  const blakeKeys = callerIdentityKeys(callerFromSession(BLAKE), { nameUnique: true });
  assert.deepEqual(
    (await widgets.listWidgetInstalls(db, "Entity 1", blakeKeys)).map((i) => i.id).sort(),
    ["i3", "i4"]
  );
  // Shared display name: the legacy name key is withheld, so the
  // name-owned install resolves to neither Alex until reconciled.
  const sharedKeys = callerIdentityKeys(callerFromSession(ALEX_TWO), { nameUnique: false });
  assert.deepEqual(
    (await widgets.listWidgetInstalls(db, "Entity 1", sharedKeys)).map((i) => i.id).sort(),
    ["i4"]
  );
});

/* ---------------- SSR boot payload (loadState) ---------------- */

function bootDb({ roster }) {
  const seedDbs = [
    { key: "users:users", cols: JSON.stringify([["User"], ["Role", "chip"], ["Last active", "date"], ["Status", "chip"], ["Cost rate", "money"], ["Email"]]) },
    { key: "accounting:invoices-and-payments", cols: JSON.stringify([["Invoice"], ["Entity", "chip"], ["Location", "chip"]]) },
  ];
  const seedRows = [
    ...roster.map((u) => ({ db_key: "users:users", cells: JSON.stringify(u) })),
    { db_key: "accounting:invoices-and-payments", cells: JSON.stringify(["inv-fm", "Fort Mill invoice", "Entity 1", "Fort Mill"]) },
    { db_key: "accounting:invoices-and-payments", cells: JSON.stringify(["inv-remote", "Remote invoice", "Entity 1", "Remote"]) },
  ];
  const tabs = [
    { id: "tab-email", entity: "Entity 1", parent_key: "", kind: "widget", label: "Quick Capture", icon: "star", target: "", config: JSON.stringify({ widget: { scope: "user", ownerEmail: "alex@example.com" } }), position: 1, visible: 1, created_by: "Alex", updated_at: "" },
    { id: "tab-legacy", entity: "Entity 1", parent_key: "", kind: "widget", label: "Dispatch Approval", icon: "star", target: "crm", config: JSON.stringify({ widget: { scope: "user", ownerEmail: "Alex" } }), position: 2, visible: 1, created_by: "Alex", updated_at: "" },
    { id: "tab-blake", entity: "Entity 1", parent_key: "", kind: "widget", label: "Blake widget", icon: "star", target: "", config: JSON.stringify({ widget: { scope: "user", ownerEmail: "blake@example.com" } }), position: 3, visible: 1, created_by: "Blake", updated_at: "" },
    { id: "tab-business", entity: "Entity 1", parent_key: "", kind: "page", label: "Team page", icon: "star", target: "", config: "{}", position: 4, visible: 1, created_by: "Alex", updated_at: "" },
  ];
  const grants = [{ entity: "Entity 1", user_key: "alex@example.com", location_name: "Fort Mill" }];
  const views = [
    { entity: "Entity 1", user_key: "alex", db_key: "crm:deals", view_id: "v-legacy" },
  ];
  const layouts = [
    {
      entity: "Entity 1",
      user_key: "alex@example.com",
      pinned_json: JSON.stringify([{ key: "custom:tab-email", label: "Quick Capture", href: "/erp#/custom/tab-email", icon: "star" }]),
    },
  ];
  return {
    prepare(sql) {
      return {
        all: async (...params) => {
          if (sql.includes("FROM seed_dbs ORDER BY")) return seedDbs;
          if (sql.includes("FROM seed_rows ORDER BY")) return seedRows;
          if (sql.includes("FROM workspace_tabs ORDER BY")) return tabs;
          if (sql.includes("FROM location_access_grants ORDER BY")) return grants;
          if (sql.includes("FROM user_active_views")) return views.filter((r) => params.includes(r.user_key));
          if (sql.includes("FROM user_layouts")) return layouts.filter((r) => params.includes(r.user_key));
          return [];
        },
        get: async () => undefined,
        run: async () => ({ changes: 0 }),
      };
    },
    exec: async () => {},
    query: async () => ({ rows: [], rowCount: 0 }),
  };
}

test("C01/finding4: SSR caller payload keeps personal tabs and applies email-keyed grants", async () => {
  const db = bootDb({ roster: ROSTER });
  // Exactly the caller the ERP page now builds for the SSR payload.
  const payload = await state.loadState(db, callerFromSession(ALEX));
  assert.deepEqual(
    payload.workspaceTabs.map((t) => t.id).sort(),
    ["tab-business", "tab-email", "tab-legacy"],
    "email-owned and legacy name-owned tabs survive; Blake's does not ship"
  );
  const invoices = payload.seed["accounting:invoices-and-payments"].rows.map((r) => r[0]);
  assert.deepEqual(invoices, ["inv-fm"], "email-keyed location grant narrows the SSR payload");
  assert.equal(payload.personalActiveViews["Entity 1"]["crm:deals"], "v-legacy");
  assert.deepEqual(payload.personalLayouts["Entity 1"].map((p) => p.key), ["custom:tab-email"]);

  // Blake's payload: only Blake's personal tab, no grant narrowing.
  const blakePayload = await state.loadState(bootDb({ roster: ROSTER }), callerFromSession(BLAKE));
  assert.deepEqual(blakePayload.workspaceTabs.map((t) => t.id).sort(), ["tab-blake", "tab-business"]);
  assert.deepEqual(
    blakePayload.seed["accounting:invoices-and-payments"].rows.map((r) => r[0]).sort(),
    ["inv-fm", "inv-remote"]
  );
  assert.deepEqual(blakePayload.personalActiveViews, {});
});

test("C01: same display name keeps email tabs separate and legacy name tab fail-closed", async () => {
  const roster = [...ROSTER, ["u-alex2", "Alex", "Staff", "", "Active", 0, "alex2@example.com"]];
  const payload = await state.loadState(bootDb({ roster }), callerFromSession(ALEX));
  assert.deepEqual(
    payload.workspaceTabs.map((t) => t.id).sort(),
    ["tab-business", "tab-email"],
    "ambiguous legacy name ownership resolves to nobody until reconciled"
  );
  const two = await state.loadState(bootDb({ roster }), callerFromSession(ALEX_TWO));
  assert.deepEqual(two.workspaceTabs.map((t) => t.id).sort(), ["tab-business"]);
});
