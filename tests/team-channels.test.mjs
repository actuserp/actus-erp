// Team channels (Dec 13, 2026).
//
// Covers channel CRUD, membership, private visibility, relational
// links in both directions, threads, reaction toggles, unread
// counts, search, entity scoping, permissions, mentions, the Demo
// sample, and the realtime fallback logic. Library tests run over a
// fake ActusDb. Live Postgres tests at the end prove migration 0015
// and the same flows on a real seeded database when one is
// reachable.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { register } from "node:module";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
register("./ts-resolve-hooks.mjs", import.meta.url);
register("./ts-alias-hooks.mjs", import.meta.url);

const ch = await import("../src/lib/team-channels.ts");
const crmAppSrc = fs.readFileSync(path.join(root, "src/app/erp/crm-app.js"), "utf8");
const modulesJson = JSON.parse(fs.readFileSync(path.join(root, "seed-data/modules.json"), "utf8"));
const subpages = JSON.parse(fs.readFileSync(path.join(root, "seed-data/subpages.json"), "utf8"));

// --- Fake database -----------------------------------------------------------

function fakeDb(options = {}) {
  const channels = [];
  const members = [];
  const messages = [];
  const reactions = [];
  const reads = [];
  const meta = new Map(options.demoSample ? [] : [["team-channels-demo-seeded:Entity 1", "1"]]);
  const seedDbs = new Map([
    ["users:users", [["User"], ["Role", "chip"], ["Last active", "date"], ["Status", "chip"], ["Cost rate", "money"], ["Email"]]],
    ["users:entities", [["Entity"], ["Legal name"], ["Tax ID"], ["Base currency"], ["Fiscal year-end"], ["Invoice prefix"], ["Bank accounts"], ["Status", "chip"]]],
    ["users:entity-access", [["User"], ["Allowed entities"], ["Default entity"]]],
    ["users:audit-trail", [["Change"], ["Record"], ["By"], ["When", "date"], ["Details"]]],
    ["users:notification-feed", [["Notification"], ["When", "date"], ["Status", "chip"], ["Record"], ["Entity", "chip"]]],
    ["projects:projects", [["Project"], ["Company"], ["Status", "chip"], ["Due", "date"], ["Location", "chip"], ["Department", "chip"], ["Budget", "money"], ["Entity"]]],
    ["projects:jobs", [["Job"], ["Company"], ["Status", "chip"], ["Scheduled", "date"], ["Ends", "date"], ["Site address", "place"], ["Location", "chip"], ["Department", "chip"], ["Entity"]]],
    ["projects:tasks", [["Task"], ["Status", "chip"], ["Due", "date"], ["Priority", "chip"], ["Assigned to"], ["Entity"]]],
    ["workflows:workflows", [["Workflow"], ["Trigger", "chip"], ["Runs"], ["Status", "chip"], ["Due", "date"], ["Role", "chip"], ["Entity"]]],
    ["workflows:process-maps", [["Process tree"], ["Steps"], ["Owner"], ["Updated", "date"], ["Entity"]]],
  ]);
  const seedRows = new Map([
    ["users:users", [
      ["u1", "Demo Admin", "Admin", "2026-12-05", "Active", 95, "demo.admin@actusdemo.example"],
      ["u2", "Veronica Corningstone", "Manager", "2026-12-05", "Active", 85, "veronica@actusdemo.example"],
      ["u3", "Brian Fantana", "Staff", "2026-12-04", "Active", 65, "brian@actusdemo.example"],
      ["u4", "Brick Tamland", "Staff", "2026-12-04", "Active", 60, "brick@actusdemo.example"],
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
      ["ea4", "Brick Tamland", "Entity 1", "Entity 1"],
      ["ea6", "Ed Harken", "Entity 1", "Entity 1"],
      ["ea9", "Pat Outside", "Entity 2", "Entity 2"],
    ]],
    ["users:audit-trail", []],
    ["users:notification-feed", []],
    ["projects:projects", [
      ["pj1", "Kitchen remodel project", "@co:co1", "In progress", "2026-12-19", "Fort Mill", "Delivery/Operations", 18500, "Entity 1"],
      ["pj9", "Acme rollout", "@co:co9", "Planning", "2027-01-10", "Fort Mill", "Delivery/Operations", 9000, "Entity 2"],
    ]],
    ["projects:jobs", [["j1", "Kitchen remodel, Gibbons home", "@co:co1", "In progress", "2026-12-08", "2026-12-12", "", "Fort Mill", "Delivery/Operations", "Entity 1"]]],
    ["projects:tasks", [["t1", "Order drawer slides", "To do", "2026-12-10", "Medium", "Brian Fantana", "Entity 1"]]],
    ["workflows:workflows", [["wf1", "New lead follow up", "Form submitted", 132, "Active", "2026-12-09", "Staff", "Entity 1"]]],
    ["workflows:process-maps", [["pm1", "Lead to paid invoice", "14", "Veronica Corningstone", "2026-12-02", "Entity 1"]]],
  ]);
  const crmRecords = new Map([
    ["companies:co1", { id: "co1", name: "Initech", entity: "Entity 1" }],
    ["deals:d1", { id: "d1", name: "Kitchen remodel package", entity: "Entity 1" }],
    ["companies:co9", { id: "co9", name: "Acme Client", entity: "Entity 2" }],
  ]);
  const processMaps = new Map([["map1", { title: "Quote to cash", entity: "Entity 1" }]]);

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
        const rows = seedRows.get(params[0]) || [];
        return { m: rows.length - 1 };
      }
      if (sql.startsWith("SELECT id, cells FROM seed_rows WHERE db_key = ? AND id = ?")) {
        const row = (seedRows.get(params[0]) || []).find((r) => r[0] === params[1]);
        return row ? { id: row[0], cells: JSON.stringify(row) } : undefined;
      }
      if (sql.startsWith("SELECT data FROM crm_records")) {
        const data = crmRecords.get(params[0] + ":" + params[1]);
        return data ? { data: JSON.stringify(data) } : undefined;
      }
      if (sql.startsWith("SELECT title, entity FROM process_maps")) {
        return processMaps.get(params[0]);
      }
      if (sql.includes("FROM team_channels WHERE id = ?")) {
        return channels.find((c) => c.id === params[0]);
      }
      if (sql.includes("FROM team_channel_messages WHERE id = ?")) {
        return messages.find((m) => m.id === params[0]);
      }
      if (sql.startsWith("SELECT message_id FROM team_channel_reactions")) {
        return reactions.find(
          (r) => r.message_id === params[0] && r.user_id === params[1] && r.reaction === params[2]
        );
      }
      throw new Error("unexpected SQL get in fake db: " + sql);
    };
    const all = async (...params) => {
      if (sql.includes("SELECT 1 FROM team_channels")) return [{ "1": 1 }];
      if (sql.startsWith("SELECT id, cells FROM seed_rows WHERE db_key = ?")) {
        return (seedRows.get(params[0]) || []).map((r) => ({ id: r[0], cells: JSON.stringify(r) }));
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
      if (sql.includes("FROM team_channel_messages WHERE entity = ?")) {
        return messages.filter((m) => m.entity === params[0]);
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
      if (sql.startsWith("INSERT INTO team_channels")) {
        const [id, entity, name, topic, description, visibility, archived, linked_kind, linked_db_key, linked_record_id, linked_title, created_by_id, created_by_name, created_at, updated_at] = params;
        channels.push({ id, entity, name, topic, description, visibility, archived, linked_kind, linked_db_key, linked_record_id, linked_title, created_by_id, created_by_name, created_at, updated_at });
        return { changes: 1 };
      }
      if (sql.startsWith("UPDATE team_channels")) {
        const c = channels.find((x) => x.id === params[6]);
        if (c) {
          c.name = params[0]; c.topic = params[1]; c.description = params[2];
          c.visibility = params[3]; c.archived = params[4]; c.updated_at = params[5];
        }
        return { changes: c ? 1 : 0 };
      }
      if (sql.startsWith("DELETE FROM team_channels")) {
        const i = channels.findIndex((c) => c.id === params[0]);
        if (i >= 0) channels.splice(i, 1);
        return { changes: i >= 0 ? 1 : 0 };
      }
      if (sql.startsWith("INSERT INTO team_channel_members")) {
        if (!members.some((m) => m.channel_id === params[0] && m.user_id === params[1])) {
          members.push({ channel_id: params[0], user_id: params[1], user_name: params[2], added_by: params[3], added_at: params[4] });
        }
        return { changes: 1 };
      }
      if (sql.startsWith("DELETE FROM team_channel_members WHERE channel_id = ? AND user_id = ?")) {
        const i = members.findIndex((m) => m.channel_id === params[0] && m.user_id === params[1]);
        if (i >= 0) members.splice(i, 1);
        return { changes: i >= 0 ? 1 : 0 };
      }
      if (sql.startsWith("DELETE FROM team_channel_members")) {
        for (let i = members.length - 1; i >= 0; i--) if (members[i].channel_id === params[0]) members.splice(i, 1);
        return { changes: 1 };
      }
      if (sql.startsWith("INSERT INTO team_channel_messages")) {
        const [id, channel_id, entity, parent_id, author_id, author_name, body, mentions, edited_at, deleted_at, created_at] = params;
        messages.push({ id, channel_id, entity, parent_id, author_id, author_name, body, mentions, edited_at, deleted_at, created_at });
        return { changes: 1 };
      }
      if (sql.startsWith("UPDATE team_channel_messages SET body = ?, edited_at")) {
        const m = messages.find((x) => x.id === params[2]);
        if (m) { m.body = params[0]; m.edited_at = params[1]; }
        return { changes: m ? 1 : 0 };
      }
      if (sql.startsWith("UPDATE team_channel_messages SET body = ?, deleted_at")) {
        const m = messages.find((x) => x.id === params[2]);
        if (m) { m.body = params[0]; m.deleted_at = params[1]; }
        return { changes: m ? 1 : 0 };
      }
      if (sql.startsWith("DELETE FROM team_channel_messages")) {
        for (let i = messages.length - 1; i >= 0; i--) if (messages[i].channel_id === params[0]) messages.splice(i, 1);
        return { changes: 1 };
      }
      if (sql.startsWith("INSERT INTO team_channel_reactions")) {
        if (!reactions.some((r) => r.message_id === params[0] && r.user_id === params[1] && r.reaction === params[3])) {
          reactions.push({ message_id: params[0], user_id: params[1], user_name: params[2], reaction: params[3], created_at: params[4] });
        }
        return { changes: 1 };
      }
      if (sql.startsWith("DELETE FROM team_channel_reactions WHERE message_id = ? AND user_id = ?")) {
        const i = reactions.findIndex((r) => r.message_id === params[0] && r.user_id === params[1] && r.reaction === params[2]);
        if (i >= 0) reactions.splice(i, 1);
        return { changes: i >= 0 ? 1 : 0 };
      }
      if (sql.startsWith("DELETE FROM team_channel_reactions")) {
        for (let i = reactions.length - 1; i >= 0; i--) if (reactions[i].message_id === params[0]) reactions.splice(i, 1);
        return { changes: 1 };
      }
      if (sql.startsWith("INSERT INTO team_channel_reads")) {
        const existing = reads.find((r) => r.channel_id === params[0] && r.user_id === params[1]);
        if (existing) existing.last_read_at = params[2];
        else reads.push({ channel_id: params[0], user_id: params[1], last_read_at: params[2] });
        return { changes: 1 };
      }
      if (sql.startsWith("DELETE FROM team_channel_reads")) {
        for (let i = reads.length - 1; i >= 0; i--) if (reads[i].channel_id === params[0]) reads.splice(i, 1);
        return { changes: 1 };
      }
      if (sql.startsWith("INSERT INTO seed_rows")) {
        const rows = seedRows.get(params[0]) || [];
        rows.push(JSON.parse(params[2]));
        seedRows.set(params[0], rows);
        return { changes: 1 };
      }
      if (sql.startsWith("INSERT INTO record_meta")) return { changes: 1 };
      throw new Error("unexpected SQL run in fake db: " + sql);
    };
    return { get, all, run };
  }
  return {
    channels, members, messages, reactions, reads, meta, seedRows, crmRecords,
    prepare, exec: async () => {}, query: async () => ({ rows: [], rowCount: 0 }),
  };
}

const admin = { userId: "u1", name: "Demo Admin", role: "Admin" };
const manager = { userId: "u2", name: "Veronica Corningstone", role: "Manager" };
const staff = { userId: "u3", name: "Brian Fantana", role: "Staff" };
const staffB = { userId: "u4", name: "Brick Tamland", role: "Staff" };
const viewer = { userId: "u6", name: "Ed Harken", role: "Viewer" };
const outsider = { userId: "u9", name: "Pat Outside", role: "Staff" };
const E1 = "Entity 1";
const E2 = "Entity 2";

// --- Placement and starter workspace -----------------------------------------

test("placement: Channels module exists and stays out of the starter set", () => {
  const mod = modulesJson.find((m) => m.id === "channels");
  assert.ok(mod, "channels module in modules.json");
  assert.equal(mod.label, "Channels");
  assert.equal(subpages.channels[0].key, "team-channels");
  assert.equal(subpages.channels[0].label, "Team channels");
  // The starter set is unchanged, so Channels starts hidden there
  // and comes back from Add or hide tabs or as a link tab.
  assert.match(crmAppSrc, /var STARTER_MODULES = \{ crm: true, workflows: true, projects: true, reporting: true, website: true \}/);
  assert.ok(!crmAppSrc.includes('channels: { "team-channels": true }'), "channels must not join the starter set");
  assert.match(crmAppSrc, /dbKey === "channels:team-channels"/);
  assert.match(crmAppSrc, /Add or hide tabs/);
  assert.match(crmAppSrc, /state\.module === "channels" && state\.sub === "team-channels"/, "hidden starter tab still opens from a link");
});

test("client wiring: sidebar badge, search, record section, connection label", () => {
  assert.match(crmAppSrc, /CH\.unreadTotal/);
  assert.match(crmAppSrc, /kind: "channel"/);
  assert.match(crmAppSrc, /appendRecordChannelSection\(recordChannelKind\(dbKey\), id/);
  assert.match(crmAppSrc, /injectRecordChannelStrip\("workflow"/);
  assert.match(crmAppSrc, /injectRecordChannelStrip\("process-tree"/);
  assert.match(crmAppSrc, /Live\. New messages appear as they are posted\./);
  assert.match(crmAppSrc, /Checking for new messages every few seconds\./);
  assert.match(crmAppSrc, /createSupabaseClient/);
  assert.match(crmAppSrc, /channel-change/);
});

// --- Channel CRUD and membership ----------------------------------------------

test("channel CRUD: create, rename, archive, restore, delete", async () => {
  const db = fakeDb();
  const created = await ch.createChannel(db, manager, {
    entity: E1, name: "Delivery Updates!", topic: "Trucks and windows", description: "Daily delivery talk",
  });
  assert.equal(created.name, "delivery-updates");
  assert.equal(created.visibility, "public");
  assert.ok(created.members.some((m) => m.userId === "u2"), "creator is a member");
  assert.ok(created.members.some((m) => m.userId === "u3"), "public channel starts with the team");
  assert.ok(!created.members.some((m) => m.userId === "u9"), "other business team stays out");

  const renamed = await ch.updateChannel(db, manager, E1, created.id, { name: "deliveries", topic: "New topic" });
  assert.equal(renamed.name, "deliveries");
  assert.equal(renamed.topic, "New topic");

  const archived = await ch.updateChannel(db, admin, E1, created.id, { archived: true });
  assert.equal(archived.archived, true);
  await assert.rejects(ch.postMessage(db, staff, E1, created.id, "hello"), /archived/);
  const restored = await ch.updateChannel(db, admin, E1, created.id, { archived: false });
  assert.equal(restored.archived, false);

  const out = await ch.deleteChannel(db, admin, E1, created.id);
  assert.equal(out.name, "deliveries");
  const { channels } = await ch.listChannels(db, admin, E1);
  assert.ok(!channels.some((c) => c.id === created.id));
});

test("membership: add, remove, leave, and private last member guard", async () => {
  const db = fakeDb();
  const priv = await ch.createChannel(db, manager, {
    entity: E1, name: "leads-only", visibility: "private", memberIds: ["u2"],
  });
  assert.deepEqual(priv.members.map((m) => m.userId), ["u2"]);
  let members = await ch.addChannelMember(db, manager, E1, priv.id, "u3");
  assert.deepEqual(members.map((m) => m.userId).sort(), ["u2", "u3"]);
  members = await ch.removeChannelMember(db, staff, E1, priv.id, "u3");
  assert.deepEqual(members.map((m) => m.userId), ["u2"]);
  await assert.rejects(ch.removeChannelMember(db, manager, E1, priv.id, "u2"), /at least one member/);
  await assert.rejects(ch.addChannelMember(db, manager, E1, priv.id, "u9"), /not on this business team/);
});

test("private channels are member only, admins included", async () => {
  const db = fakeDb();
  const priv = await ch.createChannel(db, manager, {
    entity: E1, name: "quiet-room", visibility: "private", memberIds: ["u2", "u3"],
  });
  await ch.postMessage(db, manager, E1, priv.id, "Private plan for Friday");
  const staffList = await ch.listChannels(db, staff, E1);
  assert.ok(staffList.channels.some((c) => c.id === priv.id));
  const adminList = await ch.listChannels(db, admin, E1);
  assert.ok(!adminList.channels.some((c) => c.id === priv.id), "admin outside the channel cannot see it");
  await assert.rejects(ch.getChannelMessages(db, admin, E1, priv.id), /private/);
  const search = await ch.searchMessages(db, admin, E1, "Private plan");
  assert.equal(search.results.length, 0, "search never leaks private messages");
});

// --- Relational links -----------------------------------------------------------

test("relational: link to a project, read back from the record, broken link safe", async () => {
  const db = fakeDb();
  const created = await ch.createChannel(db, manager, {
    entity: E1, name: "kitchen-remodel", linkedKind: "project", linkedRecordId: "pj1",
  });
  assert.equal(created.linkedKind, "project");
  assert.equal(created.linkedTitle, "Kitchen remodel project");
  assert.equal(created.linkedExists, true);

  await ch.postMessage(db, staff, E1, created.id, "Cabinets arrive Thursday");
  const fromRecord = await ch.channelForRecord(db, manager, E1, "project", "pj1");
  assert.equal(fromRecord.channel.id, created.id);
  assert.equal(fromRecord.recent.length, 1);
  assert.equal(fromRecord.recent[0].body, "Cabinets arrive Thursday");

  await assert.rejects(
    ch.createChannel(db, manager, { entity: E1, name: "second", linkedKind: "project", linkedRecordId: "pj1" }),
    /already has a channel/
  );
  await assert.rejects(
    ch.createChannel(db, manager, { entity: E1, name: "cross", linkedKind: "project", linkedRecordId: "pj9" }),
    /does not exist in this business/
  );

  // Delete the record. The channel stays and names the snapshot.
  const rows = db.seedRows.get("projects:projects");
  db.seedRows.set("projects:projects", rows.filter((r) => r[0] !== "pj1"));
  const { channels } = await ch.listChannels(db, manager, E1);
  const after = channels.find((c) => c.id === created.id);
  assert.equal(after.linkedExists, false);
  assert.equal(after.linkedTitle, "Kitchen remodel project");
});

test("relational: company, deal, task, workflow, and process tree links resolve", async () => {
  const db = fakeDb();
  for (const [kind, id, title] of [
    ["company", "co1", "Initech"],
    ["deal", "d1", "Kitchen remodel package"],
    ["task", "t1", "Order drawer slides"],
    ["workflow", "wf1", "New lead follow up"],
    ["process-tree", "pm1", "Lead to paid invoice"],
    ["process-tree", "map1", "Quote to cash"],
    ["job", "j1", "Kitchen remodel, Gibbons home"],
  ]) {
    const resolved = await ch.resolveLinkedRecord(db, E1, kind, id);
    assert.equal(resolved.exists, true, kind + " " + id);
    assert.equal(resolved.title, title, kind + " " + id);
    const cross = await ch.resolveLinkedRecord(db, E2, kind, id);
    assert.equal(cross.exists, false, kind + " must not resolve across entities");
  }
});

// --- Messages, threads, reactions ------------------------------------------------

test("messages: post, edit own, delete own, admin delete, edited marker", async () => {
  const db = fakeDb();
  const channel = await ch.createChannel(db, manager, { entity: E1, name: "general-talk" });
  const msg = await ch.postMessage(db, staff, E1, channel.id, "First draft of the plan");
  assert.equal(msg.authorName, "Brian Fantana");
  assert.equal(msg.editedAt, null);

  const edited = await ch.editMessage(db, staff, E1, msg.id, "Final plan is ready");
  assert.equal(edited.body, "Final plan is ready");
  assert.ok(edited.editedAt, "edited marker time is set");
  await assert.rejects(ch.editMessage(db, manager, E1, msg.id, "Hijack"), /your own messages/);
  await assert.rejects(ch.deleteMessage(db, manager, E1, msg.id), /your own messages/);

  const deleted = await ch.deleteMessage(db, admin, E1, msg.id);
  assert.equal(deleted.channelId, channel.id);
  const { messages } = await ch.getChannelMessages(db, manager, E1, channel.id);
  assert.equal(messages[0].deleted, true);
  assert.equal(messages[0].body, "");
});

test("threads: reply count, last reply, thread panel data", async () => {
  const db = fakeDb();
  const channel = await ch.createChannel(db, manager, { entity: E1, name: "thread-room" });
  const parent = await ch.postMessage(db, manager, E1, channel.id, "Delivery moved to Friday");
  await ch.postMessage(db, staff, E1, channel.id, "Schedule updated", parent.id);
  await ch.postMessage(db, staffB, E1, channel.id, "Customer confirmed", parent.id);

  const { messages } = await ch.getChannelMessages(db, manager, E1, channel.id);
  assert.equal(messages.length, 1, "replies stay out of the main list");
  assert.equal(messages[0].threadCount, 2);
  assert.ok(messages[0].lastReplyAt);

  const thread = await ch.getChannelMessages(db, manager, E1, channel.id, parent.id);
  assert.equal(thread.threadParent.id, parent.id);
  assert.deepEqual(thread.messages.map((m) => m.body), ["Schedule updated", "Customer confirmed"]);

  const reply = thread.messages[0];
  await assert.rejects(
    ch.postMessage(db, staff, E1, channel.id, "Nested", reply.id),
    /thread does not exist/
  );
});

test("reactions: thumbs up and down toggle per person with names", async () => {
  const db = fakeDb();
  const channel = await ch.createChannel(db, manager, { entity: E1, name: "react-room" });
  const msg = await ch.postMessage(db, manager, E1, channel.id, "Ship it Friday");
  let out = await ch.toggleReaction(db, staff, E1, msg.id, "thumbs-up");
  let up = out.reactions.find((r) => r.reaction === "thumbs-up");
  assert.equal(up.count, 1);
  assert.deepEqual(up.names, ["Brian Fantana"]);
  assert.equal(up.mine, true);

  out = await ch.toggleReaction(db, staffB, E1, msg.id, "thumbs-down");
  assert.equal(out.reactions.find((r) => r.reaction === "thumbs-down").count, 1);

  out = await ch.toggleReaction(db, staff, E1, msg.id, "thumbs-up");
  up = out.reactions.find((r) => r.reaction === "thumbs-up");
  assert.equal(up.count, 0, "second tap removes the reaction");
  assert.equal(up.mine, false);
});

// --- Unread, search, mentions -------------------------------------------------------

test("unread counts per person and mark read", async () => {
  const db = fakeDb();
  const channel = await ch.createChannel(db, manager, { entity: E1, name: "unread-room" });
  await ch.postMessage(db, manager, E1, channel.id, "One");
  await ch.postMessage(db, manager, E1, channel.id, "Two");

  let list = await ch.listChannels(db, staff, E1);
  assert.equal(list.channels.find((c) => c.id === channel.id).unread, 2);
  assert.equal(list.unreadTotal, 2);
  list = await ch.listChannels(db, manager, E1);
  assert.equal(list.channels.find((c) => c.id === channel.id).unread, 0, "own messages never count");

  await ch.markChannelRead(db, staff, E1, channel.id);
  list = await ch.listChannels(db, staff, E1);
  assert.equal(list.channels.find((c) => c.id === channel.id).unread, 0);
  assert.ok(list.channels.find((c) => c.id === channel.id).lastMessage.preview.includes("Two"));
});

test("search finds messages across readable channels in the entity", async () => {
  const db = fakeDb();
  const a = await ch.createChannel(db, manager, { entity: E1, name: "alpha" });
  const b = await ch.createChannel(db, manager, { entity: E1, name: "beta" });
  await ch.postMessage(db, staff, E1, a.id, "The cabinet delivery is Thursday");
  await ch.postMessage(db, staffB, E1, b.id, "Cabinet hardware is in stock");
  await ch.postMessage(db, staff, E1, b.id, "Unrelated note");

  const { results } = await ch.searchMessages(db, manager, E1, "cabinet");
  assert.equal(results.length, 2);
  assert.deepEqual(results.map((r) => r.channelName).sort(), ["alpha", "beta"]);
  const none = await ch.searchMessages(db, manager, E1, "x");
  assert.equal(none.results.length, 0, "one character searches nothing");
});

test("mentions parse names and write a notification feed entry", async () => {
  const db = fakeDb();
  const team = await ch.entityTeam(db, E1);
  assert.deepEqual(
    ch.parseMentions("@Brian Fantana please check, and @Ed Harken too.", team).sort(),
    ["u3", "u6"]
  );
  const channel = await ch.createChannel(db, manager, { entity: E1, name: "mention-room" });
  const msg = await ch.postMessage(db, manager, E1, channel.id, "@Brian Fantana the samples arrived");
  assert.deepEqual(msg.mentions, ["u3"]);
  const feed = db.seedRows.get("users:notification-feed");
  assert.equal(feed.length, 1);
  assert.match(feed[0][1], /Brian Fantana/);
  assert.match(feed[0][1], /mentioned you in #mention-room/);
  assert.equal(feed[0][3], "Unread");
});

// --- Permissions and entity scoping ---------------------------------------------------

test("permissions: viewer reads, editor posts, admin and creator manage", async () => {
  const db = fakeDb();
  const channel = await ch.createChannel(db, manager, { entity: E1, name: "perm-room" });
  const msg = await ch.postMessage(db, manager, E1, channel.id, "Hello team");

  const viewerList = await ch.listChannels(db, viewer, E1);
  assert.ok(viewerList.channels.some((c) => c.id === channel.id), "viewer can read public channels");
  await assert.rejects(ch.postMessage(db, viewer, E1, channel.id, "Hi"), /read channels/);
  await assert.rejects(ch.toggleReaction(db, viewer, E1, msg.id, "thumbs-up"), /read channels/);
  await assert.rejects(ch.createChannel(db, viewer, { entity: E1, name: "viewer-room" }), /read channels/);

  await assert.rejects(ch.updateChannel(db, staff, E1, channel.id, { name: "taken-over" }), /admin or the channel creator/);
  await assert.rejects(ch.deleteChannel(db, staff, E1, channel.id), /admin or the channel creator/);
  const byCreator = await ch.updateChannel(db, manager, E1, channel.id, { topic: "Creator edit" });
  assert.equal(byCreator.topic, "Creator edit");
  const byAdmin = await ch.updateChannel(db, admin, E1, channel.id, { topic: "Admin edit" });
  assert.equal(byAdmin.topic, "Admin edit");
  assert.equal(ch.canPost("Viewer"), false);
  assert.equal(ch.canPost("Contractor"), false);
  assert.equal(ch.canPost("Staff"), true);
});

test("entity scoping: channels and messages never cross entities", async () => {
  const db = fakeDb();
  const channel = await ch.createChannel(db, manager, { entity: E1, name: "demo-only" });
  await ch.postMessage(db, manager, E1, channel.id, "Demo secret sauce");

  await assert.rejects(ch.listChannels(db, outsider, E1), /do not have access/);
  await assert.rejects(ch.getChannelMessages(db, admin, E2, channel.id), /does not exist in this business/);
  await assert.rejects(ch.postMessage(db, admin, E2, channel.id, "Cross post"), /does not exist in this business/);
  const other = await ch.listChannels(db, outsider, E2);
  assert.ok(!other.channels.some((c) => c.id === channel.id));
  const search = await ch.searchMessages(db, outsider, E2, "secret sauce");
  assert.equal(search.results.length, 0);
});

test("audit events cover channel changes and never carry message content", async () => {
  const db = fakeDb();
  const channel = await ch.createChannel(db, manager, { entity: E1, name: "audit-room" });
  await ch.postMessage(db, manager, E1, channel.id, "Sensitive pricing detail here");
  await ch.addChannelMember(db, manager, E1, channel.id, "u6");
  await ch.updateChannel(db, manager, E1, channel.id, { archived: true });
  const trail = db.seedRows.get("users:audit-trail").map((r) => r[1]).join("\n");
  assert.match(trail, /Created channel #audit-room/);
  assert.match(trail, /Added Ed Harken to channel #audit-room/);
  assert.match(trail, /Archived channel #audit-room/);
  assert.ok(!trail.includes("Sensitive pricing"), "message content stays out of the audit trail");
});

// --- Demo sample -----------------------------------------------------------------------

test("demo sample: three channels once, one linked, no resurrection", async () => {
  const db = fakeDb({ demoSample: true });
  const first = await ch.listChannels(db, admin, E1);
  const names = first.channels.map((c) => c.name);
  assert.ok(names.includes("general"));
  // Sample ids read as the business name. The internal entity tag
  // stays in the entity column and the API, never in the channel id
  // a link carries.
  for (const c of first.channels) {
    assert.match(c.id, /^ch-demo-demo-company-/, c.id);
    assert.doesNotMatch(c.id, /entity-\d/);
  }
  assert.ok(names.includes("wins-and-thanks"));
  const linked = first.channels.find((c) => c.linkedKind === "project");
  assert.ok(linked, "one sample channel links to a Demo project");
  assert.equal(linked.linkedTitle, "Kitchen remodel project");
  const { messages } = await ch.getChannelMessages(db, admin, E1, linked.id);
  assert.ok(messages.length >= 2);
  assert.ok(messages.some((m) => m.threadCount > 0), "sample shows a thread");
  assert.ok(first.unreadTotal > 0, "sample shows unread counts");

  const second = await ch.listChannels(db, admin, E1);
  assert.equal(second.channels.length, first.channels.length, "sample runs once");

  for (const c of [...second.channels]) {
    await ch.deleteChannel(db, admin, E1, c.id).catch(async () => {
      // Sample channels were created by the admin in this fixture.
      throw new Error("sample delete failed for " + c.name);
    });
  }
  const third = await ch.listChannels(db, admin, E1);
  assert.equal(third.channels.length, 0, "deleted sample channels stay deleted");

  const other = await ch.listChannels(db, outsider, E2);
  assert.equal(other.channels.length, 0, "non Demo businesses get no sample");
});

// --- Realtime fallback --------------------------------------------------------------------

test("realtime fallback logic: live only when subscribed, polling otherwise", () => {
  assert.equal(ch.realtimeMode("SUBSCRIBED"), "live");
  assert.equal(ch.realtimeMode("CHANNEL_ERROR"), "polling");
  assert.equal(ch.realtimeMode("TIMED_OUT"), "polling");
  assert.equal(ch.realtimeMode(null), "polling");
  assert.equal(ch.pollIntervalMs("polling", true), 4000);
  assert.equal(ch.pollIntervalMs("polling", false), 15000);
  assert.equal(ch.pollIntervalMs("live", true), 60000);
  assert.match(ch.connectionLabel("live"), /^Live\./);
  assert.match(ch.connectionLabel("polling"), /Checking for new messages/);
  const payload = ch.broadcastPayload(E1, "ch-1", "post");
  assert.deepEqual(payload, { entity: E1, channelId: "ch-1", kind: "post" });
  assert.ok(!JSON.stringify(payload).includes("body"), "ping carries no message content");
});

test("broadcast ping posts to the Realtime endpoint and fails soft", async () => {
  const db = fakeDb();
  const saved = { ...process.env };
  process.env.SUPABASE_URL = "http://127.0.0.1:54321";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-key";
  try {
    let seen = null;
    const fakeFetch = async (url, init) => {
      seen = { url, init };
      return { ok: true, status: 202 };
    };
    const out = await ch.broadcastChannelChange(db, E1, "ch-9", "post", fakeFetch);
    assert.equal(out.sent, true);
    assert.equal(seen.url, "http://127.0.0.1:54321/realtime/v1/api/broadcast");
    const body = JSON.parse(seen.init.body);
    assert.equal(body.messages[0].event, "channel-change");
    assert.deepEqual(body.messages[0].payload, { entity: E1, channelId: "ch-9", kind: "post" });
    assert.ok(body.messages[0].topic.startsWith("actus-channels-"));

    const down = await ch.broadcastChannelChange(db, E1, "ch-9", "post", async () => {
      throw new Error("socket down");
    });
    assert.equal(down.sent, false, "a failed ping never throws");

    delete process.env.SUPABASE_URL;
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    const unconfigured = await ch.broadcastChannelChange(db, E1, "ch-9", "post", fakeFetch);
    assert.equal(unconfigured.sent, false);
    assert.match(unconfigured.reason, /poll/);
  } finally {
    process.env = saved;
  }
});

test("migration 0015 is idempotent and backs up with the install", () => {
  const sql = fs.readFileSync(path.join(root, "supabase/migrations/0015_team_channels.sql"), "utf8");
  for (const table of ["team_channels", "team_channel_members", "team_channel_messages", "team_channel_reactions", "team_channel_reads"]) {
    assert.match(sql, new RegExp("CREATE TABLE IF NOT EXISTS " + table));
  }
  const backup = fs.readFileSync(path.join(root, "src/lib/backup.ts"), "utf8");
  assert.match(backup, /team_channels: \{/);
  assert.match(backup, /team_channel_messages: \{/);
  const route = fs.readFileSync(path.join(root, "src/app/api/channels/route.ts"), "utf8");
  assert.match(route, /broadcastChannelChange/);
});

// --- Live Postgres ---------------------------------------------------------------------------

import { findLivePostgres, setupMigratedScratchDb } from "./test-db.mjs";

const found = await findLivePostgres();
const live = found !== null;
if (!live) {
  console.log("team-channels: no live Postgres reachable; live tests skipped.");
}
const liveTest = live ? test : test.skip;
let scratch = null;
let liveDb = null;
let closeDb = null;

if (live) {
  scratch = await setupMigratedScratchDb(found.admin, found.url, "actus_team_channels", (m) =>
    console.log("team-channels: " + m)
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

liveTest("live: migration 0015, Demo sample, and channel flows on a seeded database", async () => {
  const demoAdmin = { userId: "u1", name: "Demo Admin", role: "Admin" };
  const staffLive = { userId: "u3", name: "Brian Fantana", role: "Staff" };
  const before = await liveDb.prepare("SELECT COUNT(*) AS c FROM seed_rows").get();

  const list = await ch.listChannels(liveDb, demoAdmin, E1);
  const names = list.channels.map((c) => c.name);
  assert.ok(names.includes("general"), "Demo sample general channel");
  assert.ok(names.includes("wins-and-thanks"), "Demo sample wins channel");
  assert.ok(list.channels.some((c) => c.linkedKind === "project"), "Demo sample linked channel");

  const created = await ch.createChannel(liveDb, demoAdmin, {
    entity: E1, name: "live-room", topic: "Live check", linkedKind: "job", linkedRecordId: "j1",
  });
  assert.equal(created.linkedExists, true);
  const msg = await ch.postMessage(liveDb, staffLive, E1, created.id, "Live message from the test");
  await ch.postMessage(liveDb, demoAdmin, E1, created.id, "Thread reply", msg.id);
  const reacted = await ch.toggleReaction(liveDb, demoAdmin, E1, msg.id, "thumbs-up");
  assert.equal(reacted.reactions.find((r) => r.reaction === "thumbs-up").count, 1);
  const { messages } = await ch.getChannelMessages(liveDb, demoAdmin, E1, created.id);
  assert.equal(messages[0].threadCount, 1);

  const after = await liveDb.prepare("SELECT COUNT(*) AS c FROM seed_rows").get();
  assert.ok(after.c >= before.c, "seed rows only grow by audit and notification entries");

  // Migration idempotence: applying the file again is a no-op.
  const sql = fs.readFileSync(path.join(root, "supabase/migrations/0015_team_channels.sql"), "utf8");
  await liveDb.exec(sql);
  const relist = await ch.listChannels(liveDb, demoAdmin, E1);
  assert.ok(relist.channels.some((c) => c.id === created.id));
});
