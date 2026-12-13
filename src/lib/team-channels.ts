// Team channels (Dec 13, 2026): Slack-style channels inside Actus,
// written as Actus's own implementation. Channels only, no direct
// messages. Threads and thumbs up / thumbs down reactions. A channel
// may link to one record (project, job, company, deal, task,
// workflow, or process tree) and the record page shows the channel
// back, so the conversation stays with the work.
//
// Rules that hold everywhere in this file:
//   - A channel belongs to one entity. Every read and write checks
//     the caller's entity access first, and channel rows carry the
//     entity tag, so channels and messages never cross entities.
//   - Public channels are readable by the whole entity team.
//     Private channels are readable by members only, admins
//     included: an admin who is not a member cannot read one.
//   - Viewer and Contractor roles read. Every other role posts and
//     reacts. Channel management (rename, topic, archive, delete,
//     members) belongs to admins and the channel creator.
//   - Audit events cover channel create, rename, archive, delete,
//     and member changes. Message content is never copied into the
//     audit trail.
//   - Mentions write a notification feed row for the person named,
//     the same feed automations use.
//
// Real time: Supabase Realtime broadcast. After a change the API
// route asks broadcastChannelChange to send a content free ping
// (entity, channel id, change kind) on a per-install topic that only
// signed-in callers learn. The browser subscribes with the public
// anon key and refetches through the permission checked API, so a
// ping never carries a message and a private channel never leaks
// through the socket. Broadcast needs no table publication and no
// row level security policy, which keeps these tables closed to the
// anon key. When the socket is unavailable the client polls, and
// realtimeMode / pollIntervalMs below spell out that fallback in one
// place for the client and the tests.
//
// A database that predates migration 0015 reads as no channels. The
// doctor applies the migration on launch.

import { randomBytes } from "node:crypto";
import type { ActusDb } from "./db";
import { logAuditEvent } from "./audit";
import { localToday } from "./crm-server";

export type ChannelCaller = { userId: string; name: string; role: string };
export type ChannelVisibility = "public" | "private";
export type LinkedKind = "project" | "job" | "company" | "deal" | "task" | "workflow" | "process-tree";

export const LINKED_KINDS: Record<LinkedKind, { dbKey: string; label: string }> = {
  project: { dbKey: "projects:projects", label: "Project" },
  job: { dbKey: "projects:jobs", label: "Job" },
  company: { dbKey: "crm:companies", label: "Company" },
  deal: { dbKey: "crm:deals", label: "Deal" },
  task: { dbKey: "projects:tasks", label: "Task" },
  workflow: { dbKey: "workflows:workflows", label: "Workflow" },
  "process-tree": { dbKey: "workflows:process-maps", label: "Process tree" },
};

export const REACTIONS = ["thumbs-up", "thumbs-down"] as const;
export type ReactionKind = (typeof REACTIONS)[number];

const VIEWER_ROLES = ["Viewer", "Contractor"];

export function isLinkedKind(value: unknown): value is LinkedKind {
  return typeof value === "string" && value in LINKED_KINDS;
}

export function isReaction(value: unknown): value is ReactionKind {
  return value === "thumbs-up" || value === "thumbs-down";
}

/** Viewer roles read. Every other known role posts and reacts. */
export function canPost(role: string): boolean {
  return role !== "" && !VIEWER_ROLES.includes(role);
}

export function isAdmin(role: string): boolean {
  return role === "Admin";
}

/** Channel management: admins, plus the person who created it. */
export function canManageChannel(
  channel: { createdById: string },
  caller: ChannelCaller
): boolean {
  return isAdmin(caller.role) || (caller.userId !== "" && channel.createdById === caller.userId);
}

export function slugifyChannelName(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
}

/** Names mentioned in a message body, matched against the team list. */
export function parseMentions(body: string, team: { userId: string; name: string }[]): string[] {
  const found: string[] = [];
  for (const person of team) {
    if (!person.name) continue;
    const needle = "@" + person.name;
    let idx = body.indexOf(needle);
    while (idx !== -1) {
      const after = body.charAt(idx + needle.length);
      if (after === "" || /[\s.,;:!?)]/.test(after)) {
        if (!found.includes(person.userId)) found.push(person.userId);
        break;
      }
      idx = body.indexOf(needle, idx + 1);
    }
  }
  return found;
}

// ---------------------------------------------------------------------------
// Real-time fallback logic, shared by the client and the tests
// ---------------------------------------------------------------------------

export type RealtimeMode = "live" | "polling";

/** Only a joined socket counts as live. Everything else polls. */
export function realtimeMode(socketStatus: string | null | undefined): RealtimeMode {
  return socketStatus === "SUBSCRIBED" ? "live" : "polling";
}

/**
 * How often the client refetches. Polling mode checks every few
 * seconds so messages still arrive without a refresh. Live mode
 * keeps one slow safety check, because a broadcast ping can be
 * missed while a laptop sleeps.
 */
export function pollIntervalMs(mode: RealtimeMode, channelsPageOpen: boolean): number {
  if (mode === "live") return 60000;
  return channelsPageOpen ? 4000 : 15000;
}

export function connectionLabel(mode: RealtimeMode): string {
  return mode === "live"
    ? "Live. New messages appear as they are posted."
    : "Checking for new messages every few seconds.";
}

/** The broadcast ping. It carries no message content, ever. */
export function broadcastPayload(entity: string, channelId: string, kind: string) {
  return { entity, channelId, kind };
}

// ---------------------------------------------------------------------------
// Row shapes
// ---------------------------------------------------------------------------

type ChannelRecord = {
  id: string;
  entity: string;
  name: string;
  topic: string;
  description: string;
  visibility: string;
  archived: number;
  linked_kind: string;
  linked_db_key: string;
  linked_record_id: string;
  linked_title: string;
  created_by_id: string;
  created_by_name: string;
  created_at: string | Date;
  updated_at: string | Date;
};

type MessageRecord = {
  id: string;
  channel_id: string;
  entity: string;
  parent_id: string;
  author_id: string;
  author_name: string;
  body: string;
  mentions: string;
  edited_at: string | Date | null;
  deleted_at: string | Date | null;
  created_at: string | Date;
};

export type TeamPerson = { userId: string; name: string; role: string };

export type ChannelSummary = {
  id: string;
  entity: string;
  name: string;
  topic: string;
  description: string;
  visibility: ChannelVisibility;
  archived: boolean;
  linkedKind: string;
  linkedDbKey: string;
  linkedRecordId: string;
  linkedTitle: string;
  linkedExists: boolean;
  createdById: string;
  createdByName: string;
  members: TeamPerson[];
  isMember: boolean;
  canManage: boolean;
  unread: number;
  lastMessage: { authorName: string; preview: string; createdAt: string } | null;
};

export type ChannelMessage = {
  id: string;
  channelId: string;
  parentId: string;
  authorId: string;
  authorName: string;
  body: string;
  mentions: string[];
  editedAt: string | null;
  deleted: boolean;
  createdAt: string;
  threadCount: number;
  lastReplyAt: string | null;
  reactions: { reaction: ReactionKind; count: number; names: string[]; mine: boolean }[];
};

function toIso(value: string | Date | null | undefined): string | null {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString();
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? String(value) : new Date(parsed).toISOString();
}

let idCounter = 0;
function newId(prefix: string): string {
  idCounter += 1;
  return prefix + "-" + Date.now().toString(36) + "-" + idCounter.toString(36) + randomBytes(3).toString("hex");
}

async function tablesExist(db: ActusDb): Promise<boolean> {
  try {
    await db.prepare("SELECT 1 FROM team_channels LIMIT 1").all();
    return true;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// People, entities, and access
// ---------------------------------------------------------------------------

type SeedRow = { id: string; cells: string };

async function seedRows(db: ActusDb, dbKey: string): Promise<unknown[][]> {
  try {
    const rows = (await db.prepare("SELECT id, cells FROM seed_rows WHERE db_key = ?").all(dbKey)) as SeedRow[];
    return rows.map((r) => {
      try {
        return JSON.parse(r.cells) as unknown[];
      } catch {
        return [r.id];
      }
    });
  } catch {
    return [];
  }
}

export async function listUsers(db: ActusDb): Promise<TeamPerson[]> {
  const rows = await seedRows(db, "users:users");
  return rows
    .map((cells) => ({
      userId: String(cells[0] ?? ""),
      name: String(cells[1] ?? ""),
      role: String(cells[2] ?? ""),
      status: String(cells[4] ?? ""),
    }))
    .filter((u) => u.userId && u.name && u.status !== "Inactive")
    .map(({ userId, name, role }) => ({ userId, name, role }));
}

/** Entities a person may open, from users:entity-access by name. */
export async function callerEntities(db: ActusDb, userName: string): Promise<string[]> {
  const rows = await seedRows(db, "users:entity-access");
  for (const cells of rows) {
    if (String(cells[1] ?? "") !== userName) continue;
    const entities = String(cells[2] ?? "")
      .split(",")
      .map((e) => e.trim())
      .filter(Boolean);
    if (entities.length) return entities;
    return [String(cells[3] ?? "") || "Entity 1"];
  }
  return ["Entity 1"];
}

export type EntityInfo = { tag: string; legalName: string; status: string };

export async function listEntities(db: ActusDb): Promise<EntityInfo[]> {
  const rows = await seedRows(db, "users:entities");
  return rows.map((cells) => ({
    tag: String(cells[1] ?? ""),
    legalName: String(cells[2] ?? ""),
    status: String(cells[8] ?? ""),
  }));
}

async function requireEntityAccess(db: ActusDb, caller: ChannelCaller, entity: string): Promise<void> {
  if (!entity) throw new Error("Pick a business first.");
  const entities = await listEntities(db);
  if (entities.length && !entities.some((e) => e.tag === entity)) {
    throw new Error("That business does not exist in this install.");
  }
  const allowed = await callerEntities(db, caller.name);
  if (!allowed.includes(entity)) {
    throw new Error("You do not have access to that business.");
  }
}

/** The entity team: people whose access includes this entity. */
export async function entityTeam(db: ActusDb, entity: string): Promise<TeamPerson[]> {
  const users = await listUsers(db);
  const accessRows = await seedRows(db, "users:entity-access");
  const accessByName = new Map<string, string[]>();
  for (const cells of accessRows) {
    accessByName.set(
      String(cells[1] ?? ""),
      String(cells[2] ?? "")
        .split(",")
        .map((e) => e.trim())
        .filter(Boolean)
    );
  }
  return users.filter((u) => {
    const allowed = accessByName.get(u.name);
    if (!allowed) return entity === "Entity 1";
    return allowed.includes(entity);
  });
}

// ---------------------------------------------------------------------------
// Linked records
// ---------------------------------------------------------------------------

export type LinkedRecord = { title: string; exists: boolean };

/**
 * Resolve a linked record inside one entity. A record in another
 * entity reads as missing, so a channel can never point across the
 * entity boundary. A deleted record reads as missing with the
 * snapshot title kept on the channel.
 */
export async function resolveLinkedRecord(
  db: ActusDb,
  entity: string,
  kind: LinkedKind,
  recordId: string
): Promise<LinkedRecord> {
  const dbKey = LINKED_KINDS[kind].dbKey;
  if (kind === "company" || kind === "deal") {
    const dbName = kind === "company" ? "companies" : "deals";
    try {
      const row = (await db
        .prepare("SELECT data FROM crm_records WHERE db = ? AND id = ?")
        .get(dbName, recordId)) as { data: string } | undefined;
      if (!row) return { title: "", exists: false };
      const data = JSON.parse(row.data) as Record<string, unknown>;
      const recEntity = String(data.entity ?? "") || "Entity 1";
      if (recEntity !== entity) return { title: "", exists: false };
      return { title: String(data.name ?? ""), exists: true };
    } catch {
      return { title: "", exists: false };
    }
  }
  try {
    const row = (await db
      .prepare("SELECT id, cells FROM seed_rows WHERE db_key = ? AND id = ?")
      .get(dbKey, recordId)) as SeedRow | undefined;
    if (row) {
      const cells = JSON.parse(row.cells) as unknown[];
      const colsRow = (await db.prepare("SELECT cols FROM seed_dbs WHERE key = ?").get(dbKey)) as
        | { cols: string }
        | undefined;
      let recEntity = "Entity 1";
      if (colsRow) {
        const cols = JSON.parse(colsRow.cols) as [string, string?][];
        const idx = cols.findIndex((c) => c[0] === "Entity");
        if (idx >= 0) recEntity = String(cells[idx + 1] ?? "") || "Entity 1";
      }
      if (recEntity !== entity) return { title: "", exists: false };
      return { title: String(cells[1] ?? ""), exists: true };
    }
  } catch {
    // Fall through to the process tree canvas table below.
  }
  if (kind === "process-tree") {
    try {
      const map = (await db
        .prepare("SELECT title, entity FROM process_maps WHERE id = ?")
        .get(recordId)) as { title: string; entity: string | null } | undefined;
      if (map && (map.entity || "Entity 1") === entity) {
        return { title: map.title, exists: true };
      }
    } catch {
      // No canvas table yet: the record reads as missing.
    }
  }
  return { title: "", exists: false };
}

// ---------------------------------------------------------------------------
// Channel loading helpers
// ---------------------------------------------------------------------------

async function loadChannel(db: ActusDb, channelId: string): Promise<ChannelRecord | null> {
  const row = (await db
    .prepare(
      "SELECT id, entity, name, topic, description, visibility, archived, linked_kind, linked_db_key, linked_record_id, linked_title, created_by_id, created_by_name, created_at, updated_at FROM team_channels WHERE id = ?"
    )
    .get(channelId)) as ChannelRecord | undefined;
  return row ?? null;
}

async function loadMembers(db: ActusDb, channelId: string): Promise<TeamPerson[]> {
  const rows = (await db
    .prepare("SELECT user_id, user_name FROM team_channel_members WHERE channel_id = ?")
    .all(channelId)) as { user_id: string; user_name: string }[];
  const users = await listUsers(db);
  const roleById = new Map(users.map((u) => [u.userId, u.role]));
  return rows
    .map((r) => ({ userId: r.user_id, name: r.user_name, role: roleById.get(r.user_id) ?? "" }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

function channelVisibleTo(channel: ChannelRecord, memberIds: Set<string>, caller: ChannelCaller): boolean {
  if (channel.visibility === "private") return memberIds.has(caller.userId);
  return true;
}

async function requireChannel(
  db: ActusDb,
  caller: ChannelCaller,
  entity: string,
  channelId: string
): Promise<{ channel: ChannelRecord; members: TeamPerson[] }> {
  await requireEntityAccess(db, caller, entity);
  const channel = await loadChannel(db, channelId);
  if (!channel || channel.entity !== entity) {
    throw new Error("That channel does not exist in this business.");
  }
  const members = await loadMembers(db, channelId);
  if (!channelVisibleTo(channel, new Set(members.map((m) => m.userId)), caller)) {
    throw new Error("That channel is private. Ask a member to add you.");
  }
  return { channel, members };
}

async function loadMessages(db: ActusDb, channelId: string): Promise<MessageRecord[]> {
  const rows = (await db
    .prepare(
      "SELECT id, channel_id, entity, parent_id, author_id, author_name, body, mentions, edited_at, deleted_at, created_at FROM team_channel_messages WHERE channel_id = ?"
    )
    .all(channelId)) as MessageRecord[];
  return rows.sort((a, b) => String(toIso(a.created_at)).localeCompare(String(toIso(b.created_at))));
}

async function loadReactions(
  db: ActusDb,
  channelId: string
): Promise<{ message_id: string; user_id: string; user_name: string; reaction: string }[]> {
  return (await db
    .prepare(
      "SELECT r.message_id AS message_id, r.user_id AS user_id, r.user_name AS user_name, r.reaction AS reaction FROM team_channel_reactions r JOIN team_channel_messages m ON m.id = r.message_id WHERE m.channel_id = ?"
    )
    .all(channelId)) as { message_id: string; user_id: string; user_name: string; reaction: string }[];
}

function toChannelMessage(
  record: MessageRecord,
  all: MessageRecord[],
  reactions: { message_id: string; user_id: string; user_name: string; reaction: string }[],
  caller: ChannelCaller
): ChannelMessage {
  const replies = all.filter((m) => m.parent_id === record.id && !m.deleted_at);
  let mentions: string[] = [];
  try {
    const parsed = JSON.parse(record.mentions || "[]") as unknown;
    if (Array.isArray(parsed)) mentions = parsed.filter((x): x is string => typeof x === "string");
  } catch {
    mentions = [];
  }
  return {
    id: record.id,
    channelId: record.channel_id,
    parentId: record.parent_id || "",
    authorId: record.author_id,
    authorName: record.author_name,
    body: record.deleted_at ? "" : record.body,
    mentions,
    editedAt: toIso(record.edited_at),
    deleted: Boolean(record.deleted_at),
    createdAt: toIso(record.created_at) ?? "",
    threadCount: replies.length,
    lastReplyAt: replies.length ? toIso(replies[replies.length - 1].created_at) : null,
    reactions: REACTIONS.map((reaction) => {
      const mine = reactions.filter((r) => r.message_id === record.id && r.reaction === reaction);
      return {
        reaction,
        count: mine.length,
        names: mine.map((r) => r.user_name).sort((a, b) => a.localeCompare(b)),
        mine: mine.some((r) => r.user_id === caller.userId),
      };
    }),
  };
}

async function auditChannel(
  db: ActusDb,
  caller: ChannelCaller,
  channel: { id: string; entity: string; name: string },
  detail: string
): Promise<void> {
  await logAuditEvent(db, {
    detail,
    dbKey: "channels:team-channels",
    dbLabel: "Channels",
    rowId: channel.id,
    title: channel.name,
    actor: caller.name,
    entity: channel.entity,
  });
}

// ---------------------------------------------------------------------------
// Demo sample channels
// ---------------------------------------------------------------------------

const DEMO_MARKER_PREFIX = "team-channels-demo-seeded:";

/**
 * Sample channels for a Demo business, created once. A marker row
 * records that the sample ran, so deleting every sample channel
 * never brings them back. Other businesses are untouched, and the
 * sample lives in the channel tables, so seed row counts and the
 * accounting anchors do not move.
 */
export async function ensureDemoChannels(db: ActusDb, entity: string): Promise<boolean> {
  if (!(await tablesExist(db))) return false;
  const entities = await listEntities(db);
  const info = entities.find((e) => e.tag === entity);
  if (!info || info.status !== "Demo") return false;
  const marker = DEMO_MARKER_PREFIX + entity;
  const existing = (await db.prepare("SELECT value FROM meta WHERE key = ?").get(marker)) as
    | { value: string }
    | undefined;
  if (existing) return false;
  const team = await entityTeam(db, entity);
  if (!team.length) return false;
  await db
    .prepare("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO NOTHING")
    .run(marker, "1");

  const byRole = (role: string) => team.find((u) => u.role === role);
  const admin = byRole("Admin") ?? team[0];
  const manager = byRole("Manager") ?? team[1] ?? admin;
  const staff = team.filter((u) => u.role === "Staff");
  const staffA = staff[0] ?? manager;
  const staffB = staff[1] ?? staffA;
  // The sample channel ids carry the business name, never the
  // internal entity tag, so a channel link reads as the business.
  const slug = slugifyChannelName(info.legalName || "") || "demo";
  const now = Date.now();
  const at = (hoursAgo: number) => new Date(now - hoursAgo * 3600 * 1000).toISOString();

  // Link one channel to a real Demo project when one exists.
  let linked: { kind: LinkedKind; recordId: string; title: string } | null = null;
  for (const kind of ["project", "job"] as LinkedKind[]) {
    const rows = await seedRows(db, LINKED_KINDS[kind].dbKey);
    for (const cells of rows) {
      const recordId = String(cells[0] ?? "");
      if (!recordId) continue;
      const resolved = await resolveLinkedRecord(db, entity, kind, recordId);
      if (resolved.exists) {
        linked = { kind, recordId, title: resolved.title };
        break;
      }
    }
    if (linked) break;
  }

  const samples: {
    id: string;
    name: string;
    topic: string;
    description: string;
    linked: typeof linked;
    messages: { author: TeamPerson; body: string; hoursAgo: number; thread?: { author: TeamPerson; body: string }[]; thumbsUp?: TeamPerson[] }[];
  }[] = [
    {
      id: "ch-demo-" + slug + "-general",
      name: "general",
      topic: "Day to day team talk",
      description: "The whole team channel for " + (info.legalName || "this business") + ".",
      linked: null,
      messages: [
        {
          author: admin,
          body: "Welcome to Channels. This is where the team talks day to day, next to the work itself.",
          hoursAgo: 50,
          thumbsUp: [manager, staffA],
        },
        {
          author: manager,
          body: "Morning all. The delivery window for Friday moved to 9am, and the customer already confirmed.",
          hoursAgo: 26,
          thread: [
            { author: staffA, body: "Thanks, I updated the job schedule to match." },
            { author: manager, body: "Perfect. Shout here if the truck runs late." },
          ],
        },
        {
          author: staffB,
          body: "@" + manager.name + " the showroom samples arrived. They are on the back shelf with labels on.",
          hoursAgo: 5,
        },
      ],
    },
    {
      id: "ch-demo-" + slug + "-wins",
      name: "wins-and-thanks",
      topic: "Good news and shout outs",
      description: "Finished jobs, happy customers, and thanks for the team.",
      linked: null,
      messages: [
        {
          author: staffA,
          body: "The kitchen install wrapped a day early and the customer left a five star review.",
          hoursAgo: 30,
          thumbsUp: [admin, manager, staffB],
        },
        {
          author: admin,
          body: "Great work. That review is already on the referrals page.",
          hoursAgo: 29,
        },
      ],
    },
  ];
  if (linked) {
    samples.push({
      id: "ch-demo-" + slug + "-linked",
      name: slugifyChannelName(linked.title) || "project-talk",
      topic: "Talk about " + linked.title,
      description: "This channel is linked to the " + LINKED_KINDS[linked.kind].label.toLowerCase() + " record, so the conversation stays with the work.",
      linked,
      messages: [
        {
          author: manager,
          body: "Kicking off the thread for " + linked.title + ". Updates, questions, and decisions land here.",
          hoursAgo: 20,
        },
        {
          author: staffA,
          body: "Materials are ordered and the first delivery is booked.",
          hoursAgo: 8,
          thread: [{ author: manager, body: "Thanks. Add the delivery date to the record when it confirms." }],
          thumbsUp: [manager],
        },
      ],
    });
  }

  for (const sample of samples) {
    const already = await loadChannel(db, sample.id);
    if (already) continue;
    await db
      .prepare(
        "INSERT INTO team_channels (id, entity, name, topic, description, visibility, archived, linked_kind, linked_db_key, linked_record_id, linked_title, created_by_id, created_by_name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
      )
      .run(
        sample.id,
        entity,
        sample.name,
        sample.topic,
        sample.description,
        "public",
        0,
        sample.linked ? sample.linked.kind : "",
        sample.linked ? LINKED_KINDS[sample.linked.kind].dbKey : "",
        sample.linked ? sample.linked.recordId : "",
        sample.linked ? sample.linked.title : "",
        admin.userId,
        admin.name,
        at(72),
        at(1)
      );
    for (const person of team) {
      await db
        .prepare(
          "INSERT INTO team_channel_members (channel_id, user_id, user_name, added_by, added_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (channel_id, user_id) DO NOTHING"
        )
        .run(sample.id, person.userId, person.name, admin.name, at(72));
    }
    let n = 0;
    for (const message of sample.messages) {
      n += 1;
      const messageId = sample.id + "-m" + n;
      const mentions = parseMentions(message.body, team);
      await db
        .prepare(
          "INSERT INTO team_channel_messages (id, channel_id, entity, parent_id, author_id, author_name, body, mentions, edited_at, deleted_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
        )
        .run(messageId, sample.id, entity, "", message.author.userId, message.author.name, message.body, JSON.stringify(mentions), null, null, at(message.hoursAgo));
      let r = 0;
      for (const reply of message.thread ?? []) {
        r += 1;
        await db
          .prepare(
            "INSERT INTO team_channel_messages (id, channel_id, entity, parent_id, author_id, author_name, body, mentions, edited_at, deleted_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
          )
          .run(messageId + "-r" + r, sample.id, entity, messageId, reply.author.userId, reply.author.name, reply.body, "[]", null, null, at(Math.max(1, message.hoursAgo - r)));
      }
      for (const person of message.thumbsUp ?? []) {
        await db
          .prepare(
            "INSERT INTO team_channel_reactions (message_id, user_id, user_name, reaction, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (message_id, user_id, reaction) DO NOTHING"
          )
          .run(messageId, person.userId, person.name, "thumbs-up", at(Math.max(1, message.hoursAgo - 1)));
      }
    }
  }
  return true;
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

export async function listChannels(
  db: ActusDb,
  caller: ChannelCaller,
  entity: string
): Promise<{ channels: ChannelSummary[]; team: TeamPerson[]; unreadTotal: number }> {
  await requireEntityAccess(db, caller, entity);
  const team = await entityTeam(db, entity);
  if (!(await tablesExist(db))) return { channels: [], team, unreadTotal: 0 };
  await ensureDemoChannels(db, entity);
  const records = (await db
    .prepare(
      "SELECT id, entity, name, topic, description, visibility, archived, linked_kind, linked_db_key, linked_record_id, linked_title, created_by_id, created_by_name, created_at, updated_at FROM team_channels WHERE entity = ?"
    )
    .all(entity)) as ChannelRecord[];
  const reads = (await db
    .prepare("SELECT channel_id, last_read_at FROM team_channel_reads WHERE user_id = ?")
    .all(caller.userId)) as { channel_id: string; last_read_at: string | Date }[];
  const readByChannel = new Map(reads.map((r) => [r.channel_id, toIso(r.last_read_at) ?? ""]));

  const channels: ChannelSummary[] = [];
  for (const record of records) {
    const members = await loadMembers(db, record.id);
    const memberIds = new Set(members.map((m) => m.userId));
    if (!channelVisibleTo(record, memberIds, caller)) continue;
    const messages = await loadMessages(db, record.id);
    const live = messages.filter((m) => !m.deleted_at);
    const lastRead = readByChannel.get(record.id) ?? "";
    const unread = live.filter(
      (m) => m.author_id !== caller.userId && String(toIso(m.created_at)) > lastRead
    ).length;
    const last = live.length ? live[live.length - 1] : null;
    let linkedExists = false;
    let linkedTitle = record.linked_title;
    if (record.linked_kind && isLinkedKind(record.linked_kind) && record.linked_record_id) {
      const resolved = await resolveLinkedRecord(db, entity, record.linked_kind, record.linked_record_id);
      linkedExists = resolved.exists;
      if (resolved.exists && resolved.title) linkedTitle = resolved.title;
    }
    channels.push({
      id: record.id,
      entity: record.entity,
      name: record.name,
      topic: record.topic,
      description: record.description,
      visibility: record.visibility === "private" ? "private" : "public",
      archived: record.archived !== 0,
      linkedKind: record.linked_kind,
      linkedDbKey: record.linked_db_key,
      linkedRecordId: record.linked_record_id,
      linkedTitle,
      linkedExists,
      createdById: record.created_by_id,
      createdByName: record.created_by_name,
      members,
      isMember: memberIds.has(caller.userId),
      canManage: canManageChannel({ createdById: record.created_by_id }, caller),
      unread: record.archived !== 0 ? 0 : unread,
      lastMessage: last
        ? {
            authorName: last.author_name,
            preview: last.body.length > 90 ? last.body.slice(0, 90) + "..." : last.body,
            createdAt: toIso(last.created_at) ?? "",
          }
        : null,
    });
  }
  channels.sort((a, b) => Number(a.archived) - Number(b.archived) || a.name.localeCompare(b.name));
  return { channels, team, unreadTotal: channels.reduce((sum, c) => sum + c.unread, 0) };
}

export async function getChannelMessages(
  db: ActusDb,
  caller: ChannelCaller,
  entity: string,
  channelId: string,
  threadParentId = ""
): Promise<{ messages: ChannelMessage[]; threadParent: ChannelMessage | null }> {
  const { channel } = await requireChannel(db, caller, entity, channelId);
  void channel;
  const all = await loadMessages(db, channelId);
  const reactions = await loadReactions(db, channelId);
  if (threadParentId) {
    const parent = all.find((m) => m.id === threadParentId && !m.parent_id);
    if (!parent) throw new Error("That thread does not exist in this channel.");
    return {
      threadParent: toChannelMessage(parent, all, reactions, caller),
      messages: all
        .filter((m) => m.parent_id === threadParentId)
        .map((m) => toChannelMessage(m, all, reactions, caller)),
    };
  }
  return {
    threadParent: null,
    messages: all.filter((m) => !m.parent_id).map((m) => toChannelMessage(m, all, reactions, caller)),
  };
}

export async function searchMessages(
  db: ActusDb,
  caller: ChannelCaller,
  entity: string,
  query: string
): Promise<{ results: { message: ChannelMessage; channelId: string; channelName: string }[] }> {
  const needle = query.trim().toLowerCase();
  if (needle.length < 2) return { results: [] };
  const { channels } = await listChannels(db, caller, entity);
  const visible = new Map(channels.map((c) => [c.id, c]));
  const rows = (await db
    .prepare(
      "SELECT id, channel_id, entity, parent_id, author_id, author_name, body, mentions, edited_at, deleted_at, created_at FROM team_channel_messages WHERE entity = ?"
    )
    .all(entity)) as MessageRecord[];
  const hits = rows
    .filter((m) => !m.deleted_at && visible.has(m.channel_id) && m.body.toLowerCase().includes(needle))
    .sort((a, b) => String(toIso(b.created_at)).localeCompare(String(toIso(a.created_at))))
    .slice(0, 50);
  const results = [];
  for (const hit of hits) {
    const all = await loadMessages(db, hit.channel_id);
    const reactions = await loadReactions(db, hit.channel_id);
    results.push({
      message: toChannelMessage(hit, all, reactions, caller),
      channelId: hit.channel_id,
      channelName: visible.get(hit.channel_id)?.name ?? "",
    });
  }
  return { results };
}

/** The channel linked to one record, with its recent messages. */
export async function channelForRecord(
  db: ActusDb,
  caller: ChannelCaller,
  entity: string,
  kind: LinkedKind,
  recordId: string
): Promise<{ channel: ChannelSummary | null; recent: ChannelMessage[] }> {
  const { channels } = await listChannels(db, caller, entity);
  const channel =
    channels.find((c) => c.linkedKind === kind && c.linkedRecordId === recordId && !c.archived) ?? null;
  if (!channel) return { channel: null, recent: [] };
  const { messages } = await getChannelMessages(db, caller, entity, channel.id);
  return { channel, recent: messages.filter((m) => !m.deleted).slice(-3) };
}

// ---------------------------------------------------------------------------
// Writes
// ---------------------------------------------------------------------------

export type CreateChannelInput = {
  entity: string;
  name: string;
  topic?: string;
  description?: string;
  visibility?: ChannelVisibility;
  memberIds?: string[];
  linkedKind?: string;
  linkedRecordId?: string;
};

export async function createChannel(
  db: ActusDb,
  caller: ChannelCaller,
  input: CreateChannelInput
): Promise<ChannelSummary> {
  await requireEntityAccess(db, caller, input.entity);
  if (!canPost(caller.role)) {
    throw new Error("Your role can read channels. Ask an admin or a teammate to create one.");
  }
  if (!(await tablesExist(db))) {
    throw new Error("Channels need migration 0015. Run the doctor, then try again.");
  }
  const name = slugifyChannelName(input.name || "");
  if (!name) throw new Error("Give the channel a name first.");
  const visibility: ChannelVisibility = input.visibility === "private" ? "private" : "public";
  const team = await entityTeam(db, input.entity);
  const teamById = new Map(team.map((u) => [u.userId, u]));

  let linkedKind = "";
  let linkedDbKey = "";
  let linkedRecordId = "";
  let linkedTitle = "";
  if (input.linkedKind || input.linkedRecordId) {
    if (!isLinkedKind(input.linkedKind) || !input.linkedRecordId) {
      throw new Error("Pick the record this channel links to.");
    }
    const resolved = await resolveLinkedRecord(db, input.entity, input.linkedKind, input.linkedRecordId);
    if (!resolved.exists) {
      throw new Error("That record does not exist in this business, so the channel cannot link to it.");
    }
    const { channels } = await listChannels(db, caller, input.entity);
    const existing = channels.find(
      (c) => c.linkedKind === input.linkedKind && c.linkedRecordId === input.linkedRecordId && !c.archived
    );
    if (existing) {
      throw new Error("This record already has a channel: #" + existing.name + ". Open it instead of creating a second one.");
    }
    linkedKind = input.linkedKind;
    linkedDbKey = LINKED_KINDS[input.linkedKind].dbKey;
    linkedRecordId = input.linkedRecordId;
    linkedTitle = resolved.title;
  }

  const memberIds = new Set<string>([caller.userId]);
  for (const id of input.memberIds ?? []) {
    if (teamById.has(id)) memberIds.add(id);
  }
  if (visibility === "public" && !(input.memberIds && input.memberIds.length)) {
    for (const person of team) memberIds.add(person.userId);
  }

  const id = newId("ch");
  const now = new Date().toISOString();
  await db
    .prepare(
      "INSERT INTO team_channels (id, entity, name, topic, description, visibility, archived, linked_kind, linked_db_key, linked_record_id, linked_title, created_by_id, created_by_name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
    )
    .run(
      id,
      input.entity,
      name,
      (input.topic ?? "").trim().slice(0, 200),
      (input.description ?? "").trim().slice(0, 1000),
      visibility,
      0,
      linkedKind,
      linkedDbKey,
      linkedRecordId,
      linkedTitle,
      caller.userId,
      caller.name,
      now,
      now
    );
  for (const userId of memberIds) {
    const person = teamById.get(userId);
    await db
      .prepare(
        "INSERT INTO team_channel_members (channel_id, user_id, user_name, added_by, added_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (channel_id, user_id) DO NOTHING"
      )
      .run(id, userId, person ? person.name : caller.name, caller.name, now);
  }
  await auditChannel(db, caller, { id, entity: input.entity, name }, "Created channel #" + name);
  const { channels } = await listChannels(db, caller, input.entity);
  const created = channels.find((c) => c.id === id);
  if (!created) throw new Error("The channel was created and then could not be read back.");
  return created;
}

export async function updateChannel(
  db: ActusDb,
  caller: ChannelCaller,
  entity: string,
  channelId: string,
  patch: { name?: string; topic?: string; description?: string; visibility?: ChannelVisibility; archived?: boolean }
): Promise<ChannelSummary> {
  const { channel } = await requireChannel(db, caller, entity, channelId);
  if (!canManageChannel({ createdById: channel.created_by_id }, caller)) {
    throw new Error("Only an admin or the channel creator can change this channel.");
  }
  const name = patch.name !== undefined ? slugifyChannelName(patch.name) : channel.name;
  if (!name) throw new Error("Give the channel a name first.");
  const visibility =
    patch.visibility === "private" || patch.visibility === "public" ? patch.visibility : channel.visibility;
  const archived = patch.archived !== undefined ? (patch.archived ? 1 : 0) : channel.archived;
  const wasArchived = channel.archived !== 0;
  const oldName = channel.name;
  const now = new Date().toISOString();
  await db
    .prepare(
      "UPDATE team_channels SET name = ?, topic = ?, description = ?, visibility = ?, archived = ?, updated_at = ? WHERE id = ?"
    )
    .run(
      name,
      patch.topic !== undefined ? patch.topic.trim().slice(0, 200) : channel.topic,
      patch.description !== undefined ? patch.description.trim().slice(0, 1000) : channel.description,
      visibility,
      archived,
      now,
      channelId
    );
  if (patch.archived === true && !wasArchived) {
    await auditChannel(db, caller, { id: channelId, entity, name }, "Archived channel #" + name);
  } else if (patch.archived === false && wasArchived) {
    await auditChannel(db, caller, { id: channelId, entity, name }, "Restored channel #" + name + " from the archive");
  } else if (name !== oldName) {
    await auditChannel(db, caller, { id: channelId, entity, name }, "Renamed channel #" + oldName + " to #" + name);
  }
  const { channels } = await listChannels(db, caller, entity);
  const updated = channels.find((c) => c.id === channelId);
  if (!updated) throw new Error("That channel does not exist in this business.");
  return updated;
}

export async function deleteChannel(
  db: ActusDb,
  caller: ChannelCaller,
  entity: string,
  channelId: string
): Promise<{ deletedId: string; name: string }> {
  const { channel } = await requireChannel(db, caller, entity, channelId);
  if (!canManageChannel({ createdById: channel.created_by_id }, caller)) {
    throw new Error("Only an admin or the channel creator can delete this channel.");
  }
  const messages = await loadMessages(db, channelId);
  for (const message of messages) {
    await db.prepare("DELETE FROM team_channel_reactions WHERE message_id = ?").run(message.id);
  }
  await db.prepare("DELETE FROM team_channel_messages WHERE channel_id = ?").run(channelId);
  await db.prepare("DELETE FROM team_channel_members WHERE channel_id = ?").run(channelId);
  await db.prepare("DELETE FROM team_channel_reads WHERE channel_id = ?").run(channelId);
  await db.prepare("DELETE FROM team_channels WHERE id = ?").run(channelId);
  await auditChannel(db, caller, { id: channelId, entity, name: channel.name }, "Deleted channel #" + channel.name);
  return { deletedId: channelId, name: channel.name };
}

export async function addChannelMember(
  db: ActusDb,
  caller: ChannelCaller,
  entity: string,
  channelId: string,
  userId: string
): Promise<TeamPerson[]> {
  const { channel } = await requireChannel(db, caller, entity, channelId);
  const joiningSelf = userId === caller.userId && channel.visibility === "public";
  if (!joiningSelf && !canManageChannel({ createdById: channel.created_by_id }, caller)) {
    throw new Error("Only an admin or the channel creator can change members.");
  }
  const team = await entityTeam(db, entity);
  const person = team.find((u) => u.userId === userId);
  if (!person) throw new Error("That person is not on this business team.");
  await db
    .prepare(
      "INSERT INTO team_channel_members (channel_id, user_id, user_name, added_by, added_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (channel_id, user_id) DO NOTHING"
    )
    .run(channelId, person.userId, person.name, caller.name, new Date().toISOString());
  if (!joiningSelf) {
    await auditChannel(
      db,
      caller,
      { id: channelId, entity, name: channel.name },
      "Added " + person.name + " to channel #" + channel.name
    );
  }
  return loadMembers(db, channelId);
}

export async function removeChannelMember(
  db: ActusDb,
  caller: ChannelCaller,
  entity: string,
  channelId: string,
  userId: string
): Promise<TeamPerson[]> {
  const { channel, members } = await requireChannel(db, caller, entity, channelId);
  const leavingSelf = userId === caller.userId;
  if (!leavingSelf && !canManageChannel({ createdById: channel.created_by_id }, caller)) {
    throw new Error("Only an admin or the channel creator can change members.");
  }
  if (channel.visibility === "private" && members.length <= 1 && members.some((m) => m.userId === userId)) {
    throw new Error("A private channel needs at least one member. Add someone first, or delete the channel.");
  }
  const person = members.find((m) => m.userId === userId);
  await db
    .prepare("DELETE FROM team_channel_members WHERE channel_id = ? AND user_id = ?")
    .run(channelId, userId);
  if (person && !leavingSelf) {
    await auditChannel(
      db,
      caller,
      { id: channelId, entity, name: channel.name },
      "Removed " + person.name + " from channel #" + channel.name
    );
  }
  return loadMembers(db, channelId);
}

async function notifyMention(
  db: ActusDb,
  entity: string,
  channelName: string,
  authorName: string,
  person: TeamPerson
): Promise<void> {
  try {
    const feed = (await db.prepare("SELECT key FROM seed_dbs WHERE key = ?").get("users:notification-feed")) as
      | { key: string }
      | undefined;
    if (!feed) return;
    const pos = (await db
      .prepare("SELECT COALESCE(MAX(position), -1) AS m FROM seed_rows WHERE db_key = ?")
      .get("users:notification-feed")) as { m: number };
    const id = newId("nf");
    const text = "For " + person.name + ": " + authorName + " mentioned you in #" + channelName;
    await db
      .prepare("INSERT INTO seed_rows (db_key, id, cells, position) VALUES (?, ?, ?, ?)")
      .run("users:notification-feed", id, JSON.stringify([id, text, localToday(), "Unread", "", entity]), pos.m + 1);
  } catch {
    // A mention notification is best effort. The message still posts.
  }
}

export async function postMessage(
  db: ActusDb,
  caller: ChannelCaller,
  entity: string,
  channelId: string,
  body: string,
  parentId = "",
  mentionIds: string[] = []
): Promise<ChannelMessage> {
  const { channel, members } = await requireChannel(db, caller, entity, channelId);
  if (!canPost(caller.role)) {
    throw new Error("Your role can read channels. Posting needs an editor role.");
  }
  if (channel.archived !== 0) {
    throw new Error("This channel is archived. Restore it before posting.");
  }
  const text = body.trim().slice(0, 4000);
  if (!text) throw new Error("Write a message first.");
  if (parentId) {
    const parent = (await db
      .prepare(
        "SELECT id, channel_id, entity, parent_id, author_id, author_name, body, mentions, edited_at, deleted_at, created_at FROM team_channel_messages WHERE id = ?"
      )
      .get(parentId)) as MessageRecord | undefined;
    if (!parent || parent.channel_id !== channelId || parent.parent_id) {
      throw new Error("That thread does not exist in this channel.");
    }
  }
  // Posting in a public channel joins it, so unread counts follow.
  if (!members.some((m) => m.userId === caller.userId)) {
    await addChannelMember(db, caller, entity, channelId, caller.userId);
  }
  const team = await entityTeam(db, entity);
  const memberIds = new Set((await loadMembers(db, channelId)).map((m) => m.userId));
  const mentioned = new Set<string>([
    ...parseMentions(text, team),
    ...mentionIds.filter((id) => team.some((u) => u.userId === id)),
  ]);
  // Only people who can read the channel get a mention.
  const reachable = [...mentioned].filter(
    (id) => id !== caller.userId && (channel.visibility === "public" || memberIds.has(id))
  );
  const id = newId("msg");
  const now = new Date().toISOString();
  await db
    .prepare(
      "INSERT INTO team_channel_messages (id, channel_id, entity, parent_id, author_id, author_name, body, mentions, edited_at, deleted_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
    )
    .run(id, channelId, entity, parentId || "", caller.userId, caller.name, text, JSON.stringify(reachable), null, null, now);
  for (const userId of reachable) {
    const person = team.find((u) => u.userId === userId);
    if (person) await notifyMention(db, entity, channel.name, caller.name, person);
  }
  await markChannelRead(db, caller, entity, channelId);
  const all = await loadMessages(db, channelId);
  const reactions = await loadReactions(db, channelId);
  const record = all.find((m) => m.id === id);
  if (!record) throw new Error("The message was posted and then could not be read back.");
  return toChannelMessage(record, all, reactions, caller);
}

async function loadOwnMessage(
  db: ActusDb,
  caller: ChannelCaller,
  entity: string,
  messageId: string
): Promise<MessageRecord> {
  const record = (await db
    .prepare(
      "SELECT id, channel_id, entity, parent_id, author_id, author_name, body, mentions, edited_at, deleted_at, created_at FROM team_channel_messages WHERE id = ?"
    )
    .get(messageId)) as MessageRecord | undefined;
  if (!record || record.entity !== entity) {
    throw new Error("That message does not exist in this business.");
  }
  await requireChannel(db, caller, entity, record.channel_id);
  return record;
}

export async function editMessage(
  db: ActusDb,
  caller: ChannelCaller,
  entity: string,
  messageId: string,
  body: string
): Promise<ChannelMessage> {
  const record = await loadOwnMessage(db, caller, entity, messageId);
  if (record.author_id !== caller.userId) {
    throw new Error("You can edit your own messages. This one belongs to " + record.author_name + ".");
  }
  if (record.deleted_at) throw new Error("That message was deleted.");
  const text = body.trim().slice(0, 4000);
  if (!text) throw new Error("Write a message first.");
  await db
    .prepare("UPDATE team_channel_messages SET body = ?, edited_at = ? WHERE id = ?")
    .run(text, new Date().toISOString(), messageId);
  const all = await loadMessages(db, record.channel_id);
  const reactions = await loadReactions(db, record.channel_id);
  const updated = all.find((m) => m.id === messageId);
  if (!updated) throw new Error("That message does not exist in this business.");
  return toChannelMessage(updated, all, reactions, caller);
}

export async function deleteMessage(
  db: ActusDb,
  caller: ChannelCaller,
  entity: string,
  messageId: string
): Promise<{ deletedId: string; channelId: string }> {
  const record = await loadOwnMessage(db, caller, entity, messageId);
  if (record.author_id !== caller.userId && !isAdmin(caller.role)) {
    throw new Error("You can delete your own messages. An admin can delete any message.");
  }
  await db
    .prepare("UPDATE team_channel_messages SET body = ?, deleted_at = ? WHERE id = ?")
    .run("", new Date().toISOString(), messageId);
  return { deletedId: messageId, channelId: record.channel_id };
}

export async function toggleReaction(
  db: ActusDb,
  caller: ChannelCaller,
  entity: string,
  messageId: string,
  reaction: ReactionKind
): Promise<ChannelMessage> {
  if (!canPost(caller.role)) {
    throw new Error("Your role can read channels. Reacting needs an editor role.");
  }
  const record = await loadOwnMessage(db, caller, entity, messageId);
  if (record.deleted_at) throw new Error("That message was deleted.");
  const existing = (await db
    .prepare("SELECT message_id FROM team_channel_reactions WHERE message_id = ? AND user_id = ? AND reaction = ?")
    .get(messageId, caller.userId, reaction)) as { message_id: string } | undefined;
  if (existing) {
    await db
      .prepare("DELETE FROM team_channel_reactions WHERE message_id = ? AND user_id = ? AND reaction = ?")
      .run(messageId, caller.userId, reaction);
  } else {
    await db
      .prepare(
        "INSERT INTO team_channel_reactions (message_id, user_id, user_name, reaction, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (message_id, user_id, reaction) DO NOTHING"
      )
      .run(messageId, caller.userId, caller.name, reaction, new Date().toISOString());
  }
  const all = await loadMessages(db, record.channel_id);
  const reactions = await loadReactions(db, record.channel_id);
  return toChannelMessage(record, all, reactions, caller);
}

export async function markChannelRead(
  db: ActusDb,
  caller: ChannelCaller,
  entity: string,
  channelId: string
): Promise<void> {
  await requireChannel(db, caller, entity, channelId);
  await db
    .prepare(
      "INSERT INTO team_channel_reads (channel_id, user_id, last_read_at) VALUES (?, ?, ?) ON CONFLICT (channel_id, user_id) DO UPDATE SET last_read_at = EXCLUDED.last_read_at"
    )
    .run(channelId, caller.userId, new Date().toISOString());
}

// ---------------------------------------------------------------------------
// Supabase Realtime broadcast
// ---------------------------------------------------------------------------

const TOPIC_META_KEY = "team-channels-realtime-topic";

/** The per-install broadcast topic. Only signed-in callers learn it. */
export async function realtimeTopic(db: ActusDb): Promise<string> {
  try {
    const row = (await db.prepare("SELECT value FROM meta WHERE key = ?").get(TOPIC_META_KEY)) as
      | { value: string }
      | undefined;
    if (row && row.value) return row.value;
    const topic = "actus-channels-" + randomBytes(12).toString("hex");
    await db
      .prepare("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO NOTHING")
      .run(TOPIC_META_KEY, topic);
    const again = (await db.prepare("SELECT value FROM meta WHERE key = ?").get(TOPIC_META_KEY)) as
      | { value: string }
      | undefined;
    return again && again.value ? again.value : topic;
  } catch {
    return "";
  }
}

export type RealtimeConfig = { url: string; anonKey: string; topic: string };

/**
 * What the browser needs to join the broadcast topic: the public
 * Supabase URL and anon key from the environment, plus the topic.
 * Null when Supabase is not configured, which puts the client in
 * polling mode with a plain label.
 */
export async function realtimeConfig(db: ActusDb): Promise<RealtimeConfig | null> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL || "";
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || process.env.SUPABASE_ANON_KEY || "";
  if (!url || !anonKey) return null;
  const topic = await realtimeTopic(db);
  if (!topic) return null;
  return { url, anonKey, topic };
}

/**
 * Send the content free ping through the Realtime broadcast REST
 * endpoint. Best effort by design: a failed ping never fails the
 * change that triggered it, and the polling fallback covers the gap.
 */
export async function broadcastChannelChange(
  db: ActusDb,
  entity: string,
  channelId: string,
  kind: string,
  fetchImpl: typeof fetch = fetch
): Promise<{ sent: boolean; reason: string }> {
  try {
    const url = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || "";
    const key =
      process.env.SUPABASE_SERVICE_ROLE_KEY ||
      process.env.SUPABASE_ANON_KEY ||
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
      "";
    if (!url || !key) return { sent: false, reason: "Supabase is not configured, so clients poll." };
    const topic = await realtimeTopic(db);
    if (!topic) return { sent: false, reason: "No broadcast topic yet, so clients poll." };
    const res = await fetchImpl(url.replace(/\/$/, "") + "/realtime/v1/api/broadcast", {
      method: "POST",
      headers: {
        apikey: key,
        Authorization: "Bearer " + key,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        messages: [
          { topic, event: "channel-change", private: false, payload: broadcastPayload(entity, channelId, kind) },
        ],
      }),
    });
    if (!res.ok) return { sent: false, reason: "Realtime answered " + res.status + ", so clients poll." };
    return { sent: true, reason: "Ping sent on the install topic." };
  } catch (err) {
    return { sent: false, reason: err instanceof Error ? err.message : "Broadcast failed, so clients poll." };
  }
}
