// Team invites (Dec 13, 2026).
//
// Covers invite create, list, revoke, and renew, expiry, single
// use, role guards, business scoping, token hashing, audit
// entries without token values, accept for new and existing
// accounts, rollback after a failed accept, and joining public
// channels per role. Library tests run over a fake ActusDb. A
// live Postgres test at the end proves migration 0017 and the
// same flow on a real seeded database when one is reachable.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { register } from "node:module";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
register("./ts-resolve-hooks.mjs", import.meta.url);
register("./ts-alias-hooks.mjs", import.meta.url);

const inv = await import("../src/lib/invites.ts");
const ch = await import("../src/lib/team-channels.ts");

// --- Fake database -----------------------------------------------------------

function fakeDb(options = {}) {
  const invites = [];
  const channels = [];
  const members = [];
  const messages = [];
  const reactions = [];
  const reads = [];
  const meta = new Map([["team-channels-demo-seeded:Entity 1", "1"]]);
  const seedDbs = new Map([
    ["users:users", [["User"], ["Role", "chip"], ["Last active", "date"], ["Status", "chip"], ["Cost rate", "money"], ["Email"]]],
    ["users:entities", [["Entity"], ["Legal name"], ["Tax ID"], ["Base currency"], ["Fiscal year-end"], ["Invoice prefix"], ["Bank accounts"], ["Status", "chip"]]],
    ["users:entity-access", [["User"], ["Allowed entities"], ["Default entity"]]],
    ["users:roles-and-permissions", [["Role"], ["Members"], ["Access"], ["Notes"]]],
    ["users:audit-trail", [["Change"], ["Record"], ["By"], ["When", "date"], ["Details"]]],
    ["users:notification-feed", [["Notification"], ["When", "date"], ["Status", "chip"], ["Record"], ["Entity", "chip"]]],
  ]);
  const seedRows = new Map([
    ["users:users", [
      ["u1", "Demo Admin", "Admin", "2026-12-05", "Active", 95, "demo.admin@actusdemo.example"],
      ["u2", "Veronica Corningstone", "Manager", "2026-12-05", "Active", 85, "veronica@actusdemo.example"],
      ["u3", "Brian Fantana", "Staff", "2026-12-04", "Active", 65, "brian@actusdemo.example"],
      ["u6", "Ed Harken", "Viewer", "2026-12-05", "Active", 0, "ed@actusdemo.example"],
      ["u9", "Pat Outside", "Staff", "2026-12-05", "Active", 50, "pat@actusdemo.example"],
    ]],
    ["users:entities", [
      ["ent1", "Entity 1", "Demo Company", "", "USD", "December 31", "DEMO-", "Demo checking", "Demo"],
      ["ent2", "Entity 2", "Acme Services", "", "USD", "December 31", "ACME-", "Acme checking", "Active"],
    ]],
    ["users:entity-access", [
      ["ea1", "Demo Admin", "Entity 1, Entity 2", "Entity 1"],
      ["ea2", "Veronica Corningstone", "Entity 1", "Entity 1"],
      ["ea3", "Brian Fantana", "Entity 1", "Entity 1"],
      ["ea6", "Ed Harken", "Entity 1", "Entity 1"],
      ["ea9", "Pat Outside", "Entity 2", "Entity 2"],
    ]],
    ["users:roles-and-permissions", [
      ["ro1", "Admin", "1", "Full access", "Owner level"],
      ["ro2", "Manager", "1", "All modules", ""],
      ["ro3", "Staff", "2", "Assigned modules", ""],
      ["ro4", "Viewer", "1", "Read only", ""],
      ["ro8", "Contractor", "0", "Read only", ""],
    ]],
    ["users:audit-trail", []],
    ["users:notification-feed", []],
  ]);

  function prepare(sql) {
    const get = async (...params) => {
      if (sql.startsWith("SELECT value FROM meta")) {
        return meta.has(params[0]) ? { value: meta.get(params[0]) } : undefined;
      }
      if (sql.startsWith("SELECT key FROM seed_dbs")) {
        return seedDbs.has(params[0]) ? { key: params[0] } : undefined;
      }
      if (sql.startsWith("SELECT cols FROM seed_dbs")) {
        return seedDbs.has(params[0]) ? { cols: JSON.stringify(seedDbs.get(params[0])) } : undefined;
      }
      if (sql.includes("MAX(position)")) {
        return { m: (seedRows.get(params[0]) || []).length - 1 };
      }
      if (sql.startsWith("SELECT id, cells FROM seed_rows WHERE db_key = ? AND id = ?")) {
        const row = (seedRows.get(params[0]) || []).find((r) => r[0] === params[1]);
        return row ? { id: row[0], cells: JSON.stringify(row) } : undefined;
      }
      if (sql.includes("FROM team_invites WHERE id = ?")) {
        return invites.find((i) => i.id === params[0]);
      }
      if (sql.includes("FROM team_invites WHERE token_hash = ?")) {
        return invites.find((i) => i.token_hash === params[0]);
      }
      if (sql.includes("FROM team_channels WHERE id = ?")) {
        return channels.find((c) => c.id === params[0]);
      }
      if (sql.includes("FROM team_channel_messages WHERE id = ?")) {
        return messages.find((m) => m.id === params[0]);
      }
      throw new Error("unexpected SQL get in fake db: " + sql);
    };
    const all = async (...params) => {
      if (sql.includes("FROM team_invites LIMIT 1")) {
        if (options.noInvitesTable) throw new Error('relation "team_invites" does not exist');
        return invites.slice(0, 1).map((i) => ({ id: i.id }));
      }
      if (sql.includes("SELECT 1 FROM team_channels")) return [{ "1": 1 }];
      if (sql.startsWith("SELECT id, cells FROM seed_rows WHERE db_key = ?")) {
        return (seedRows.get(params[0]) || []).map((r) => ({ id: r[0], cells: JSON.stringify(r) }));
      }
      if (sql.includes("FROM team_invites WHERE entity = ? AND email = ?")) {
        return invites.filter((i) => i.entity === params[0] && i.email === params[1] && i.status === "pending");
      }
      if (sql.includes("FROM team_invites WHERE entity = ?")) {
        return invites.filter((i) => i.entity === params[0]);
      }
      if (sql.startsWith("SELECT id FROM team_channels WHERE entity = ?")) {
        return channels
          .filter((c) => c.entity === params[0] && c.visibility === "public" && c.archived === 0)
          .map((c) => ({ id: c.id }));
      }
      if (sql.includes("FROM team_channels WHERE entity = ?")) {
        return channels.filter((c) => c.entity === params[0]);
      }
      if (sql.startsWith("SELECT user_id, user_name FROM team_channel_members")) {
        return members.filter((m) => m.channel_id === params[0]);
      }
      if (sql.includes("FROM team_channel_messages WHERE channel_id = ?")) {
        return messages.filter((m) => m.channel_id === params[0]);
      }
      if (sql.includes("JOIN team_channel_messages")) {
        const ids = new Set(messages.filter((m) => m.channel_id === params[0]).map((m) => m.id));
        return reactions.filter((r) => ids.has(r.message_id));
      }
      if (sql.startsWith("SELECT channel_id, last_read_at FROM team_channel_reads")) {
        return reads.filter((r) => r.user_id === params[0]);
      }
      throw new Error("unexpected SQL all in fake db: " + sql);
    };
    const run = async (...params) => {
      if (sql.startsWith("INSERT INTO meta")) {
        if (!meta.has(params[0])) meta.set(params[0], params[1]);
        return { changes: 1 };
      }
      if (sql.startsWith("INSERT INTO team_invites")) {
        const [id, entity, email, role, token_hash, expiry_days, invited_by_id, invited_by_name, created_at, expires_at, last_link_at] = params;
        invites.push({
          id, entity, email, role, token_hash, status: "pending", expiry_days,
          invited_by_id, invited_by_name, created_at, expires_at, last_link_at,
          link_count: 1, accepted_at: null, accepted_user_id: "", accepted_user_name: "",
          revoked_at: null, revoked_by_name: "",
        });
        return { changes: 1 };
      }
      if (sql.startsWith("UPDATE team_invites SET status = 'revoked'")) {
        const row = invites.find((i) => i.id === params[2] && i.status === "pending");
        if (!row) return { changes: 0 };
        row.status = "revoked"; row.revoked_at = params[0]; row.revoked_by_name = params[1];
        return { changes: 1 };
      }
      if (sql.startsWith("UPDATE team_invites SET token_hash")) {
        const row = invites.find((i) => i.id === params[3] && i.status === "pending");
        if (!row) return { changes: 0 };
        row.token_hash = params[0]; row.expires_at = params[1]; row.last_link_at = params[2];
        row.link_count += 1;
        return { changes: 1 };
      }
      if (sql.startsWith("UPDATE team_invites SET status = 'accepted'")) {
        const row = invites.find(
          (i) => i.id === params[3] && i.token_hash === params[4] && i.status === "pending" && Date.parse(i.expires_at) > Date.parse(params[5])
        );
        if (!row) return { changes: 0 };
        row.status = "accepted"; row.accepted_at = params[0];
        row.accepted_user_id = params[1]; row.accepted_user_name = params[2];
        return { changes: 1 };
      }
      if (sql.startsWith("UPDATE team_invites SET status = 'pending'")) {
        const row = invites.find((i) => i.id === params[0] && i.status === "accepted");
        if (!row) return { changes: 0 };
        row.status = "pending"; row.accepted_at = null;
        row.accepted_user_id = ""; row.accepted_user_name = "";
        return { changes: 1 };
      }
      if (sql.startsWith("INSERT INTO team_channels")) {
        const [id, entity, name, topic, description, visibility, archived, linked_kind, linked_db_key, linked_record_id, linked_title, created_by_id, created_by_name, created_at, updated_at] = params;
        channels.push({ id, entity, name, topic, description, visibility, archived, linked_kind, linked_db_key, linked_record_id, linked_title, created_by_id, created_by_name, created_at, updated_at });
        return { changes: 1 };
      }
      if (sql.startsWith("INSERT INTO team_channel_members")) {
        if (members.some((m) => m.channel_id === params[0] && m.user_id === params[1])) {
          return { changes: 0 };
        }
        members.push({ channel_id: params[0], user_id: params[1], user_name: params[2], added_by: params[3] });
        return { changes: 1 };
      }
      if (sql.startsWith("INSERT INTO team_channel_messages")) {
        const [id, channel_id, entity, parent_id, author_id, author_name, body, mentions, edited_at, deleted_at, created_at] = params;
        messages.push({ id, channel_id, entity, parent_id, author_id, author_name, body, mentions, edited_at, deleted_at, created_at });
        return { changes: 1 };
      }
      if (sql.startsWith("INSERT INTO team_channel_reads")) {
        const existing = reads.find((r) => r.channel_id === params[0] && r.user_id === params[1]);
        if (existing) existing.last_read_at = params[2];
        else reads.push({ channel_id: params[0], user_id: params[1], last_read_at: params[2] });
        return { changes: 1 };
      }
      if (sql.startsWith("INSERT INTO seed_rows")) {
        if (options.failUserInsert && params[0] === "users:users") {
          throw new Error("insert failed in fake db");
        }
        const rows = seedRows.get(params[0]) || [];
        rows.push(JSON.parse(params[2]));
        seedRows.set(params[0], rows);
        return { changes: 1 };
      }
      if (sql.startsWith("UPDATE seed_rows SET cells")) {
        const rows = seedRows.get(params[1]) || [];
        const idx = rows.findIndex((r) => r[0] === params[2]);
        if (idx === -1) return { changes: 0 };
        rows[idx] = JSON.parse(params[0]);
        return { changes: 1 };
      }
      if (sql.startsWith("UPDATE seed_dbs SET cols")) {
        seedDbs.set(params[1], JSON.parse(params[0]));
        return { changes: 1 };
      }
      if (sql.startsWith("INSERT INTO record_meta")) return { changes: 1 };
      throw new Error("unexpected SQL run in fake db: " + sql);
    };
    return { get, all, run };
  }
  return {
    invites, channels, members, messages, seedRows, seedDbs,
    prepare, exec: async () => {}, query: async () => ({ rows: [], rowCount: 0 }),
  };
}

function fakeAuth(existing = {}) {
  const users = new Map(Object.entries(existing));
  const created = [];
  const deleted = [];
  return {
    users, created, deleted,
    deps: {
      findAuthUser: async (email) => (users.has(email) ? { id: users.get(email) } : null),
      createAuthUser: async (email, password, userId) => {
        if (users.has(email)) throw new Error("already exists");
        const id = "auth-" + userId;
        users.set(email, id);
        created.push({ email, password, userId });
        return { id };
      },
      deleteAuthUser: async (id) => {
        deleted.push(id);
        for (const [email, value] of users) if (value === id) users.delete(email);
      },
    },
  };
}

const admin = { userId: "u1", name: "Demo Admin", role: "Admin" };
const manager = { userId: "u2", name: "Veronica Corningstone", role: "Manager" };
const staff = { userId: "u3", name: "Brian Fantana", role: "Staff" };
const viewer = { userId: "u6", name: "Ed Harken", role: "Viewer" };
const E1 = "Entity 1";
const E2 = "Entity 2";
const T0 = new Date("2026-12-13T12:00:00Z");
const daysLater = (days) => new Date(T0.getTime() + days * 24 * 60 * 60 * 1000);

function auditText(db) {
  return (db.seedRows.get("users:audit-trail") || []).map((r) => r.join(" ")).join("\n");
}

// --- Create, list, token storage ----------------------------------------------

test("create stores only the token hash and lists without token values", async () => {
  const db = fakeDb();
  const { invite, token } = await inv.createInvite(db, admin, {
    entity: E1, email: "  New.Person@Example.com ", role: "Staff", now: T0,
  });
  assert.equal(invite.email, "new.person@example.com");
  assert.equal(invite.role, "Staff");
  assert.equal(invite.businessName, "Demo Company");
  assert.equal(invite.status, "pending");
  assert.equal(invite.expiresAt, daysLater(7).toISOString());
  assert.ok(inv.isInviteTokenShape(token));
  const stored = db.invites[0];
  assert.equal(stored.token_hash, inv.hashInviteToken(token));
  assert.notEqual(stored.token_hash, token);
  assert.ok(!JSON.stringify(stored).includes(token), "plain token never stored");

  const list = await inv.listInvites(db, admin, E1, T0);
  assert.equal(list.invites.length, 1);
  assert.equal(list.businessName, "Demo Company");
  assert.ok(list.roles.includes("Staff"));
  const listJson = JSON.stringify(list);
  assert.ok(!listJson.includes(token), "list carries no plain token");
  assert.ok(!listJson.includes(stored.token_hash), "list carries no token hash");
  assert.ok(!auditText(db).includes(token), "audit carries no token");
  assert.match(auditText(db), /Invited new\.person@example\.com to join Demo Company as Staff/);
});

test("only an admin with business access manages invites", async () => {
  const db = fakeDb();
  for (const caller of [manager, staff, viewer]) {
    await assert.rejects(
      inv.createInvite(db, caller, { entity: E1, email: "a@example.com", role: "Staff", now: T0 }),
      /Only an admin/
    );
    await assert.rejects(inv.listInvites(db, caller, E1, T0), /Only an admin/);
  }
  const { invite } = await inv.createInvite(db, admin, {
    entity: E1, email: "a@example.com", role: "Staff", now: T0,
  });
  await assert.rejects(inv.revokeInvite(db, manager, E1, invite.id, T0), /Only an admin/);
  await assert.rejects(inv.resendInvite(db, staff, E1, invite.id, T0), /Only an admin/);
  // An admin of one business has no invite rights in a business
  // outside their access. Demo Admin reaches both fixture
  // businesses, so use an admin name with access to one only.
  db.seedRows.get("users:users").push(["u7", "Acme Admin", "Admin", "2026-12-05", "Active", 90, "acme.admin@example.com"]);
  db.seedRows.get("users:entity-access").push(["ea7", "Acme Admin", "Entity 2", "Entity 2"]);
  const acmeAdmin = { userId: "u7", name: "Acme Admin", role: "Admin" };
  await assert.rejects(inv.listInvites(db, acmeAdmin, E1, T0), /do not have access/);
  await assert.rejects(
    inv.createInvite(db, acmeAdmin, { entity: E1, email: "b@example.com", role: "Staff", now: T0 }),
    /do not have access/
  );
  const own = await inv.listInvites(db, acmeAdmin, E2, T0);
  assert.equal(own.businessName, "Acme Services");
  await assert.rejects(inv.listInvites(db, admin, "Entity 99", T0), /does not exist/);
});

test("create validates email, role, expiry, duplicates, and current team", async () => {
  const db = fakeDb();
  await assert.rejects(
    inv.createInvite(db, admin, { entity: E1, email: "not-an-email", role: "Staff", now: T0 }),
    /valid email/
  );
  await assert.rejects(
    inv.createInvite(db, admin, { entity: E1, email: "a@example.com", role: "Superuser", now: T0 }),
    /Pick a role/
  );
  await assert.rejects(
    inv.createInvite(db, admin, { entity: E1, email: "a@example.com", role: "Staff", expiryDays: 3, now: T0 }),
    /expiry of 1, 7, 14, or 30/
  );
  await assert.rejects(
    inv.createInvite(db, admin, { entity: E1, email: "brian@actusdemo.example", role: "Staff", now: T0 }),
    /already on the Demo Company team/
  );
  await inv.createInvite(db, admin, { entity: E1, email: "a@example.com", role: "Staff", now: T0 });
  await assert.rejects(
    inv.createInvite(db, admin, { entity: E1, email: "a@example.com", role: "Manager", now: T0 }),
    /pending invite/
  );
  // The same email may hold a pending invite in another business.
  const other = await inv.createInvite(db, admin, { entity: E2, email: "a@example.com", role: "Viewer", now: T0 });
  assert.equal(other.invite.businessName, "Acme Services");
});

// --- Expiry, revoke, renew ------------------------------------------------------

test("expired links fail, list as expired, and renew back to life", async () => {
  const db = fakeDb();
  const auth = fakeAuth();
  const { invite, token } = await inv.createInvite(db, admin, {
    entity: E1, email: "a@example.com", role: "Staff", expiryDays: 1, now: T0,
  });
  const view = await inv.viewInvite(db, token, T0);
  assert.equal(view.businessName, "Demo Company");
  assert.equal(view.role, "Staff");
  await assert.rejects(inv.viewInvite(db, token, daysLater(2)), /expired/);
  await assert.rejects(
    inv.acceptInvite(db, token, { name: "Ann Example", password: "password-123" }, auth.deps, daysLater(2)),
    /expired/
  );
  const list = await inv.listInvites(db, admin, E1, daysLater(2));
  assert.equal(list.invites[0].status, "expired");

  const renewed = await inv.resendInvite(db, admin, E1, invite.id, daysLater(2));
  assert.notEqual(renewed.token, token);
  assert.equal(renewed.invite.status, "pending");
  assert.equal(renewed.invite.linkCount, 2);
  assert.equal(renewed.invite.expiresAt, daysLater(3).toISOString());
  await assert.rejects(inv.viewInvite(db, token, daysLater(2)), /not valid/, "old link stops working");
  const view2 = await inv.viewInvite(db, renewed.token, daysLater(2));
  assert.equal(view2.email, "a@example.com");
  assert.ok(!auditText(db).includes(renewed.token));
  assert.match(auditText(db), /Renewed the invite link for a@example\.com to join Demo Company/);
});

test("revoke kills the link and blocks renew", async () => {
  const db = fakeDb();
  const auth = fakeAuth();
  const { invite, token } = await inv.createInvite(db, admin, {
    entity: E1, email: "a@example.com", role: "Staff", now: T0,
  });
  const revoked = await inv.revokeInvite(db, admin, E1, invite.id, T0);
  assert.equal(revoked.invite.status, "revoked");
  await assert.rejects(inv.viewInvite(db, token, T0), /revoked/);
  await assert.rejects(
    inv.acceptInvite(db, token, { name: "Ann Example", password: "password-123" }, auth.deps, T0),
    /revoked/
  );
  await assert.rejects(inv.resendInvite(db, admin, E1, invite.id, T0), /revoked/);
  await assert.rejects(inv.revokeInvite(db, admin, E1, invite.id, T0), /already revoked/);
  assert.match(auditText(db), /Revoked the invite for a@example\.com to join Demo Company/);
  assert.ok(!auditText(db).includes(token));
  // A fresh invite after revoke works.
  const fresh = await inv.createInvite(db, admin, { entity: E1, email: "a@example.com", role: "Staff", now: T0 });
  assert.equal(fresh.invite.status, "pending");
});

// --- Accept ---------------------------------------------------------------------

test("accept creates the account, joins the business, and the link works once", async () => {
  const db = fakeDb();
  const auth = fakeAuth();
  await ch.createChannel(db, admin, { entity: E1, name: "general", visibility: "public" });
  await ch.createChannel(db, admin, { entity: E1, name: "owners", visibility: "private", memberIds: ["u1"] });
  const { token } = await inv.createInvite(db, admin, {
    entity: E1, email: "sam@example.com", role: "Staff", now: T0,
  });
  const result = await inv.acceptInvite(
    db, token, { name: "Sam Example", password: "password-123" }, auth.deps, T0
  );
  assert.equal(result.name, "Sam Example");
  assert.equal(result.role, "Staff");
  assert.equal(result.businessName, "Demo Company");
  assert.equal(result.passwordSet, true);
  assert.equal(result.joinedChannels, 1, "joins the public channel only");
  assert.equal(auth.created.length, 1);
  assert.equal(auth.created[0].email, "sam@example.com");

  const profile = db.seedRows.get("users:users").find((r) => r[6] === "sam@example.com");
  assert.ok(profile, "profile row created");
  assert.equal(profile[1], "Sam Example");
  assert.equal(profile[2], "Staff");
  assert.equal(profile[4], "Active");
  const access = db.seedRows.get("users:entity-access").find((r) => r[1] === "Sam Example");
  assert.equal(access[2], E1);
  assert.equal(access[3], E1);
  const staffRole = db.seedRows.get("users:roles-and-permissions").find((r) => r[1] === "Staff");
  assert.equal(staffRole[2], "3", "role member count recounts");

  // Channels per permissions: public visible and postable, private hidden.
  const caller = { userId: result.userId, name: result.name, role: result.role };
  const list = await ch.listChannels(db, caller, E1);
  assert.deepEqual(list.channels.map((c) => c.name), ["general"]);
  assert.equal(list.channels[0].isMember, true);
  assert.ok(list.team.some((p) => p.userId === result.userId), "on the business team");
  const msg = await ch.postMessage(db, caller, E1, list.channels[0].id, "Hello team");
  assert.equal(msg.authorName, "Sam Example");
  await assert.rejects(ch.listChannels(db, caller, E2), /do not have access/);

  // Single use.
  await assert.rejects(inv.viewInvite(db, token, T0), /already used/);
  await assert.rejects(
    inv.acceptInvite(db, token, { name: "Sam Example", password: "password-123" }, auth.deps, T0),
    /already used/
  );
  const listAfter = await inv.listInvites(db, admin, E1, T0);
  assert.equal(listAfter.invites[0].status, "accepted");
  assert.equal(listAfter.invites[0].acceptedUserName, "Sam Example");
  assert.match(auditText(db), /Sam Example accepted the invite and joined Demo Company as Staff/);
  assert.ok(!auditText(db).includes(token));
});

test("a Viewer invite reads channels and cannot post", async () => {
  const db = fakeDb();
  const auth = fakeAuth();
  const general = await ch.createChannel(db, admin, { entity: E1, name: "general", visibility: "public" });
  const { token } = await inv.createInvite(db, admin, {
    entity: E1, email: "val@example.com", role: "Viewer", now: T0,
  });
  const result = await inv.acceptInvite(
    db, token, { name: "Val Example", password: "password-123" }, auth.deps, T0
  );
  assert.equal(result.role, "Viewer");
  const caller = { userId: result.userId, name: result.name, role: result.role };
  const list = await ch.listChannels(db, caller, E1);
  assert.equal(list.channels.length, 1);
  await assert.rejects(ch.postMessage(db, caller, E1, general.id, "Hello"), /read channels/);
});

test("existing login keeps its password and role, gains the business", async () => {
  const db = fakeDb();
  const auth = fakeAuth({ "veronica@actusdemo.example": "auth-u2" });
  const { token } = await inv.createInvite(db, admin, {
    entity: E2, email: "veronica@actusdemo.example", role: "Staff", now: T0,
  });
  const result = await inv.acceptInvite(
    db, token, { name: "Ignored Name", password: "new-password-123" }, auth.deps, T0
  );
  assert.equal(result.passwordSet, false, "password untouched");
  assert.equal(auth.created.length, 0);
  assert.equal(result.name, "Veronica Corningstone");
  assert.equal(result.role, "Manager", "current role kept across businesses");
  assert.equal(result.businessName, "Acme Services");
  const access = db.seedRows.get("users:entity-access").find((r) => r[1] === "Veronica Corningstone");
  assert.equal(access[2], "Entity 1, Entity 2");
  assert.equal(access[3], E1, "default business unchanged");
});

test("existing profile without a login gets one and joins", async () => {
  const db = fakeDb();
  const auth = fakeAuth();
  const { token } = await inv.createInvite(db, admin, {
    entity: E2, email: "brian@actusdemo.example", role: "Staff", now: T0,
  });
  const result = await inv.acceptInvite(
    db, token, { name: "Brian Fantana", password: "password-123" }, auth.deps, T0
  );
  assert.equal(result.passwordSet, true);
  assert.equal(result.userId, "u3", "keeps the existing profile");
  assert.equal(auth.created[0].userId, "u3");
  const access = db.seedRows.get("users:entity-access").find((r) => r[1] === "Brian Fantana");
  assert.equal(access[2], "Entity 1, Entity 2");
});

test("accept validation leaves the invite pending", async () => {
  const db = fakeDb();
  const auth = fakeAuth();
  const { token } = await inv.createInvite(db, admin, {
    entity: E1, email: "sam@example.com", role: "Staff", now: T0,
  });
  await assert.rejects(
    inv.acceptInvite(db, token, { name: "Sam Example", password: "short" }, auth.deps, T0),
    /at least 8 characters/
  );
  await assert.rejects(
    inv.acceptInvite(db, token, { name: "Brian Fantana", password: "password-123" }, auth.deps, T0),
    /already uses the name/
  );
  await assert.rejects(
    inv.acceptInvite(db, "not-a-real-token-value-1234567890abcd", { name: "Sam Example", password: "password-123" }, auth.deps, T0),
    /not valid/
  );
  const list = await inv.listInvites(db, admin, E1, T0);
  assert.equal(list.invites[0].status, "pending");
  const ok = await inv.acceptInvite(
    db, token, { name: "Sam Example", password: "password-123" }, auth.deps, T0
  );
  assert.equal(ok.role, "Staff");
});

test("a failed accept rolls the claim back and removes a fresh login", async () => {
  const db = fakeDb({ failUserInsert: true });
  const auth = fakeAuth();
  const { token } = await inv.createInvite(db, admin, {
    entity: E1, email: "sam@example.com", role: "Staff", now: T0,
  });
  await assert.rejects(
    inv.acceptInvite(db, token, { name: "Sam Example", password: "password-123" }, auth.deps, T0),
    /insert failed/
  );
  assert.equal(auth.deleted.length, 1, "fresh login removed after the failure");
  assert.equal(auth.users.size, 0);
  const list = await inv.listInvites(db, admin, E1, T0);
  assert.equal(list.invites[0].status, "pending", "link still works after the cause is fixed");
  const view = await inv.viewInvite(db, token, T0);
  assert.equal(view.email, "sam@example.com");
});

// --- Scoping ----------------------------------------------------------------------

test("invites stay inside their business", async () => {
  const db = fakeDb();
  const auth = fakeAuth();
  const one = await inv.createInvite(db, admin, { entity: E1, email: "a@example.com", role: "Staff", now: T0 });
  await inv.createInvite(db, admin, { entity: E2, email: "b@example.com", role: "Staff", now: T0 });
  const listOne = await inv.listInvites(db, admin, E1, T0);
  const listTwo = await inv.listInvites(db, admin, E2, T0);
  assert.deepEqual(listOne.invites.map((i) => i.email), ["a@example.com"]);
  assert.deepEqual(listTwo.invites.map((i) => i.email), ["b@example.com"]);
  await assert.rejects(inv.revokeInvite(db, admin, E2, one.invite.id, T0), /does not exist in this business/);
  await assert.rejects(inv.resendInvite(db, admin, E2, one.invite.id, T0), /does not exist in this business/);

  const result = await inv.acceptInvite(
    db, one.token, { name: "Ann Example", password: "password-123" }, auth.deps, T0
  );
  const access = db.seedRows.get("users:entity-access").find((r) => r[1] === "Ann Example");
  assert.equal(access[2], E1, "joins only the invited business");
  assert.equal(result.businessName, "Demo Company");
});

test("a database without migration 0017 reads invites as empty", async () => {
  const db = fakeDb({ noInvitesTable: true });
  const list = await inv.listInvites(db, admin, E1, T0);
  assert.deepEqual(list.invites, []);
  await assert.rejects(
    inv.createInvite(db, admin, { entity: E1, email: "a@example.com", role: "Staff", now: T0 }),
    /latest database update/
  );
});

// --- Placement, copy, and static checks --------------------------------------------

test("placement and copy: page, plain email wording, public accept routes", () => {
  const subpages = JSON.parse(fs.readFileSync(path.join(root, "seed-data/subpages.json"), "utf8"));
  const entry = subpages.users.find((s) => s.key === "team-invites");
  assert.ok(entry, "Team invites sits under Users / roles / audit");
  assert.equal(entry.label, "Team invites");

  const crmApp = fs.readFileSync(path.join(root, "src/app/erp/crm-app.js"), "utf8");
  assert.match(crmApp, /users:team-invites/);
  assert.match(crmApp, /Actus cannot send email yet/);
  assert.match(crmApp, /Email sending arrives when Actus gets an email provider/);
  assert.match(crmApp, /Copy link/);
  assert.match(crmApp, /Pending invites/);

  const middleware = fs.readFileSync(path.join(root, "src/middleware.ts"), "utf8");
  assert.match(middleware, /\/api\/invites\/view/);
  assert.match(middleware, /\/api\/invites\/accept/);
  assert.ok(!middleware.includes('path === "/api/invites"'), "management route stays gated");

  const route = fs.readFileSync(path.join(root, "src/app/api/invites/route.ts"), "utf8");
  assert.match(route, /getSessionUser/);
  assert.match(route, /Only an admin/);

  const migration = fs.readFileSync(path.join(root, "supabase/migrations/0017_invites.sql"), "utf8");
  assert.match(migration, /CREATE TABLE IF NOT EXISTS team_invites/);
  assert.match(migration, /CREATE UNIQUE INDEX IF NOT EXISTS team_invites_token_hash_idx/);

  const backup = fs.readFileSync(path.join(root, "src/lib/backup.ts"), "utf8");
  assert.ok(!backup.includes("team_invites"), "pending invites stay out of backups");

  const acceptPage = fs.readFileSync(path.join(root, "src/app/invite/[token]/page.tsx"), "utf8");
  assert.match(acceptPage, /Accept invite and join/);
  assert.ok(!acceptPage.includes("Entity 1"), "business names, never entity numbers");
});

test("new invite copy carries no em dashes and no contrast construction", () => {
  const files = [
    "src/lib/invites.ts",
    "src/app/api/invites/route.ts",
    "src/app/api/invites/view/route.ts",
    "src/app/api/invites/accept/route.ts",
    "src/app/invite/[token]/page.tsx",
    "src/app/invite/layout.tsx",
    "docs/team-invites.md",
    "supabase/migrations/0017_invites.sql",
  ];
  for (const file of files) {
    const text = fs.readFileSync(path.join(root, file), "utf8");
    assert.ok(!text.includes("\u2014"), file + " has an em dash");
    assert.ok(!text.includes("\u2013"), file + " has an en dash");
    assert.ok(!/it'?s not [^.\n]*, it'?s/i.test(text), file + " has the contrast construction");
  }
});

// --- Live Postgres -------------------------------------------------------------------

import { findLivePostgres, setupMigratedScratchDb } from "./test-db.mjs";

const found = await findLivePostgres();
const live = found !== null;
if (!live) {
  console.log("invites: no live Postgres reachable; live tests skipped.");
}
const liveTest = live ? test : test.skip;
let scratch = null;
let liveDb = null;
let closeDb = null;

if (live) {
  scratch = await setupMigratedScratchDb(found.admin, found.url, "actus_invites", (m) =>
    console.log("invites: " + m)
  );
  process.env.DATABASE_URL = scratch.url;
  const dbMod = await import("../src/lib/db.ts");
  liveDb = dbMod.getDb();
  closeDb = dbMod.closeDb;
  const { seedDatabase } = await import("../src/lib/seed.ts");
  await seedDatabase(liveDb);
}

test.after(async () => {
  if (!live) return;
  if (closeDb) await closeDb();
  await found.admin.query(`DROP DATABASE IF EXISTS "${scratch.dbName}"`);
  await found.admin.end();
});

liveTest("live: migration 0017, invite accept, and channels on a seeded database", async () => {
  const demoAdmin = { userId: "u1", name: "Demo Admin", role: "Admin" };
  const auth = fakeAuth();
  const { invite, token } = await inv.createInvite(liveDb, demoAdmin, {
    entity: E1, email: "live.invite@example.com", role: "Staff",
  });
  assert.equal(invite.businessName, "Demo Company");
  const stored = await liveDb.prepare("SELECT token_hash FROM team_invites WHERE id = ?").get(invite.id);
  assert.equal(stored.token_hash, inv.hashInviteToken(token));

  const result = await inv.acceptInvite(
    liveDb, token, { name: "Live Invite", password: "password-123" }, auth.deps
  );
  assert.equal(result.role, "Staff");
  const profile = await liveDb
    .prepare("SELECT cells FROM seed_rows WHERE db_key = 'users:users' AND id = ?")
    .get(result.userId);
  assert.ok(profile, "profile row exists");
  const caller = { userId: result.userId, name: result.name, role: result.role };
  const list = await ch.listChannels(liveDb, caller, E1);
  assert.ok(list.channels.some((c) => c.name === "general"), "public Demo channel open");
  assert.ok(list.team.some((p) => p.userId === result.userId));

  await assert.rejects(
    inv.acceptInvite(liveDb, token, { name: "Live Invite", password: "password-123" }, auth.deps),
    /already used/
  );

  // Migration idempotence: applying the file again is a no-op.
  const sql = fs.readFileSync(path.join(root, "supabase/migrations/0017_invites.sql"), "utf8");
  await liveDb.exec(sql);
  const relist = await inv.listInvites(liveDb, demoAdmin, E1);
  assert.equal(relist.invites[0].status, "accepted");
});

test("source: claiming an invite matches the presented token hash", () => {
  const lib = fs.readFileSync(path.join(root, "src/lib/invites.ts"), "utf8");
  assert.ok(
    lib.includes("WHERE id = ? AND token_hash = ? AND status = 'pending'"),
    "a renewed link could still be claimed with the old token"
  );
});

test("source: revoke confirms in the in-app modal and toasts, with no native confirm", () => {
  // Regression (Dec 13, 2026): Revoke was the one confirmation in the
  // ERP shell using window.confirm. A suppressed native dialog returns
  // false with no message, so clicks looked dead and the invite stayed
  // Pending. The fix uses openModal like every delete, flips the row
  // from the server answer, and toasts.
  const crm = fs.readFileSync(path.join(root, "src/app/erp/crm-app.js"), "utf8");
  assert.ok(!crm.includes("window.confirm"), "crm-app.js still uses window.confirm");
  const bind = crm.slice(crm.indexOf("function bindInvitesPage()"));
  const body = bind.slice(0, bind.indexOf("function renderSubPage()"));
  assert.ok(body.includes('openModal("Revoke this invite?"'), "revoke has no in-app confirmation");
  assert.ok(body.includes('"Revoke invite"'), "revoke modal has no confirm button label");
  assert.ok(body.includes('invPost({ action: "revoke", inviteId: inviteId })'), "revoke does not post the revoke action");
  assert.ok(body.includes('toast("Invite revoked for " + label + ".")'), "revoke success has no toast");
  assert.ok(body.includes('status: "revoked"'), "revoke does not flip the row to revoked");
  assert.ok(body.includes("refreshInvites();"), "revoke does not refresh the list");
});
