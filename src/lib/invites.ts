// Team invites (Dec 13, 2026): an admin invites a team member by
// email with a role, for one business. Actus has no email provider
// yet, so the admin copies the invite link and sends it to the
// person directly. Nothing in this file sends email, and the copy
// in the app says so plainly. Email sending arrives with an email
// provider.
//
// Rules that hold everywhere in this file:
//   - Only an admin with access to the business can create, list,
//     revoke, or renew an invite for that business. The check runs
//     here on the server for every call.
//   - The link token is 32 random bytes. Only its SHA-256 hash is
//     stored, so a database read never reveals a usable link. The
//     plain token is returned once, at create and at renew, and it
//     never appears in lists or audit entries.
//   - Links expire. The admin picks 1, 7, 14, or 30 days, with 7
//     as the default. Renewing an invite mints a new token and a
//     fresh expiry, and the old link stops working at once.
//   - A link works once. Accepting claims the invite with one
//     conditional update, so two accepts of the same link cannot
//     both succeed. Revoking kills the link for good.
//   - Accepting creates the account and joins the business with
//     the invited role. The new team member joins the public
//     channels of the business. Private channels stay member
//     only, and an admin or the channel creator adds people.
//   - An email that already has a login keeps its password. The
//     accept step grants the business access and leaves the login
//     alone, so an invite link can never reset a password.
//   - Audit entries cover invite created, link renewed, invite
//     revoked, and invite accepted. Token values never enter the
//     audit trail.
//
// A database that predates migration 0016 reads invites as empty.
// The doctor applies the migration on launch.

import { createHash, randomBytes } from "node:crypto";
import type { ActusDb } from "./db";
import { logAuditEvent } from "./audit";
import { insertMeta, localToday } from "./crm-server";
import {
  ensureUsersEmailColumn,
  getUserByEmail,
  isValidEmail,
  MIN_PASSWORD_LENGTH,
  normalizeEmail,
  USERS_DB_KEY,
  ENTITY_ACCESS_DB_KEY,
} from "./auth";
import { callerEntities, listEntities } from "./team-channels";

export type InviteCaller = { userId: string; name: string; role: string };

export const INVITE_EXPIRY_DAYS = [1, 7, 14, 30] as const;
export const DEFAULT_INVITE_EXPIRY_DAYS = 7;

/** Roles offered when the roles database has no rows yet. */
export const FALLBACK_INVITE_ROLES = [
  "Admin",
  "Manager",
  "Staff",
  "Viewer",
  "Finance",
  "Field lead",
  "Showroom",
  "Contractor",
];

const ROLES_DB_KEY = "users:roles-and-permissions";
const DAY_MS = 24 * 60 * 60 * 1000;

// ---------------------------------------------------------------------------
// Tokens
// ---------------------------------------------------------------------------

/** A fresh invite token: 32 random bytes, base64url. Shown once. */
export function generateInviteToken(): string {
  return randomBytes(32).toString("base64url");
}

/** The stored form of a token. The plain token is never stored. */
export function hashInviteToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** True when the value has the shape of an invite token. */
export function isInviteTokenShape(token: string): boolean {
  return /^[A-Za-z0-9_-]{40,64}$/.test(token);
}

// ---------------------------------------------------------------------------
// Row shapes
// ---------------------------------------------------------------------------

type InviteRecord = {
  id: string;
  entity: string;
  email: string;
  role: string;
  token_hash: string;
  status: string;
  expiry_days: number;
  invited_by_id: string;
  invited_by_name: string;
  created_at: string | Date;
  expires_at: string | Date;
  last_link_at: string | Date;
  link_count: number;
  accepted_at: string | Date | null;
  accepted_user_id: string;
  accepted_user_name: string;
  revoked_at: string | Date | null;
  revoked_by_name: string;
};

export type InviteStatus = "pending" | "expired" | "accepted" | "revoked";

export type InviteSummary = {
  id: string;
  email: string;
  role: string;
  businessName: string;
  status: InviteStatus;
  invitedByName: string;
  createdAt: string;
  expiresAt: string;
  lastLinkAt: string;
  linkCount: number;
  acceptedUserName: string;
  acceptedAt: string;
};

export type PublicInvite = {
  email: string;
  role: string;
  businessName: string;
  invitedByName: string;
  expiresAt: string;
};

function toIso(value: string | Date | null | undefined): string {
  if (!value) return "";
  if (value instanceof Date) return value.toISOString();
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? String(value) : new Date(parsed).toISOString();
}

function derivedStatus(record: InviteRecord, now: Date): InviteStatus {
  if (record.status === "accepted") return "accepted";
  if (record.status === "revoked") return "revoked";
  if (Date.parse(toIso(record.expires_at)) <= now.getTime()) return "expired";
  return "pending";
}

async function tablesExist(db: ActusDb): Promise<boolean> {
  try {
    await db.prepare("SELECT id FROM team_invites LIMIT 1").all();
    return true;
  } catch {
    return false;
  }
}

const INVITE_COLUMNS =
  "id, entity, email, role, token_hash, status, expiry_days, invited_by_id, invited_by_name, " +
  "created_at, expires_at, last_link_at, link_count, accepted_at, accepted_user_id, " +
  "accepted_user_name, revoked_at, revoked_by_name";

async function loadInvite(db: ActusDb, inviteId: string): Promise<InviteRecord | null> {
  const row = (await db
    .prepare("SELECT " + INVITE_COLUMNS + " FROM team_invites WHERE id = ?")
    .get(inviteId)) as InviteRecord | undefined;
  return row ?? null;
}

async function loadInviteByToken(db: ActusDb, token: string): Promise<InviteRecord | null> {
  if (!isInviteTokenShape(token)) return null;
  const row = (await db
    .prepare("SELECT " + INVITE_COLUMNS + " FROM team_invites WHERE token_hash = ?")
    .get(hashInviteToken(token))) as InviteRecord | undefined;
  return row ?? null;
}

/** The business name people see. Entity tags stay internal. */
export async function businessNameFor(db: ActusDb, entity: string): Promise<string> {
  const entities = await listEntities(db);
  const found = entities.find((e) => e.tag === entity);
  return found && found.legalName ? found.legalName : "this business";
}

function toSummary(record: InviteRecord, businessName: string, now: Date): InviteSummary {
  return {
    id: record.id,
    email: record.email,
    role: record.role,
    businessName,
    status: derivedStatus(record, now),
    invitedByName: record.invited_by_name,
    createdAt: toIso(record.created_at),
    expiresAt: toIso(record.expires_at),
    lastLinkAt: toIso(record.last_link_at),
    linkCount: Number(record.link_count) || 1,
    acceptedUserName: record.accepted_user_name,
    acceptedAt: toIso(record.accepted_at),
  };
}

// ---------------------------------------------------------------------------
// Seed row helpers (users, entity access, roles)
// ---------------------------------------------------------------------------

type SeedRow = { id: string; cells: unknown[] };

async function readSeedRows(db: ActusDb, dbKey: string): Promise<SeedRow[]> {
  try {
    const rows = (await db.prepare("SELECT id, cells FROM seed_rows WHERE db_key = ?").all(dbKey)) as {
      id: string;
      cells: string;
    }[];
    return rows.map((r) => {
      try {
        return { id: r.id, cells: JSON.parse(r.cells) as unknown[] };
      } catch {
        return { id: r.id, cells: [r.id] };
      }
    });
  } catch {
    return [];
  }
}

async function insertSeedRow(
  db: ActusDb,
  dbKey: string,
  id: string,
  cells: unknown[],
  actor: string
): Promise<void> {
  const pos = (await db.prepare("SELECT COALESCE(MAX(position), -1) AS m FROM seed_rows WHERE db_key = ?").get(dbKey)) as {
    m: number;
  };
  await db
    .prepare("INSERT INTO seed_rows (db_key, id, cells, position) VALUES (?, ?, ?, ?)")
    .run(dbKey, id, JSON.stringify(cells), (Number(pos?.m) || 0) + 1);
  try {
    await insertMeta(db, dbKey, id, localToday(), actor);
  } catch {
    // Record meta is display data. The row itself is the record.
  }
}

async function updateSeedRow(db: ActusDb, dbKey: string, id: string, cells: unknown[]): Promise<void> {
  await db.prepare("UPDATE seed_rows SET cells = ? WHERE db_key = ? AND id = ?").run(JSON.stringify(cells), dbKey, id);
}

/** Roles an admin may invite with, from the roles database. */
export async function listInviteRoles(db: ActusDb): Promise<string[]> {
  const rows = await readSeedRows(db, ROLES_DB_KEY);
  const roles = rows.map((r) => String(r.cells[1] ?? "").trim()).filter(Boolean);
  return roles.length ? roles : [...FALLBACK_INVITE_ROLES];
}

/** Businesses a person may open, from their entity access row. */
async function accessForName(db: ActusDb, userName: string): Promise<string[]> {
  const rows = await readSeedRows(db, ENTITY_ACCESS_DB_KEY);
  for (const row of rows) {
    if (String(row.cells[1] ?? "") !== userName) continue;
    return String(row.cells[2] ?? "")
      .split(",")
      .map((e) => e.trim())
      .filter(Boolean);
  }
  return [];
}

/** Recount role members the same way the data repair counts them. */
async function recountRoleMembers(db: ActusDb): Promise<void> {
  try {
    const users = await readSeedRows(db, USERS_DB_KEY);
    const counts = new Map<string, number>();
    for (const u of users) {
      const role = String(u.cells[2] ?? "");
      if (role) counts.set(role, (counts.get(role) || 0) + 1);
    }
    const roles = await readSeedRows(db, ROLES_DB_KEY);
    for (const r of roles) {
      const want = counts.get(String(r.cells[1] ?? "")) || 0;
      if ((Number(r.cells[2]) || 0) !== want) {
        const cells = r.cells.slice();
        cells[2] = String(want);
        await updateSeedRow(db, ROLES_DB_KEY, r.id, cells);
      }
    }
  } catch {
    // Counts are display data. The data repair recounts them too.
  }
}

// ---------------------------------------------------------------------------
// Guards
// ---------------------------------------------------------------------------

/**
 * The admin gate for every invite management call. The caller must
 * be an admin and must have access to the business. Both checks
 * run on the server, whatever the page showed.
 */
export async function requireInviteAdmin(db: ActusDb, caller: InviteCaller, entity: string): Promise<void> {
  if (!entity) throw new Error("Pick a business first.");
  const entities = await listEntities(db);
  if (entities.length && !entities.some((e) => e.tag === entity)) {
    throw new Error("That business does not exist in this install.");
  }
  if (caller.role !== "Admin") {
    throw new Error("Only an admin can invite team members.");
  }
  const allowed = await callerEntities(db, caller.name);
  if (!allowed.includes(entity)) {
    throw new Error("You do not have access to that business.");
  }
}

async function auditInvite(
  db: ActusDb,
  invite: { id: string },
  actor: string,
  detail: string
): Promise<void> {
  await logAuditEvent(db, {
    detail,
    dbKey: "users:team-invites",
    dbLabel: "Team invites",
    rowId: invite.id,
    actor,
  });
}

// ---------------------------------------------------------------------------
// Create, list, revoke, renew
// ---------------------------------------------------------------------------

export type CreateInviteInput = {
  entity: string;
  email: string;
  role: string;
  expiryDays?: number;
  now?: Date;
};

export async function createInvite(
  db: ActusDb,
  caller: InviteCaller,
  input: CreateInviteInput
): Promise<{ invite: InviteSummary; token: string }> {
  const now = input.now ?? new Date();
  await requireInviteAdmin(db, caller, input.entity);
  if (!(await tablesExist(db))) {
    throw new Error("Invites need the latest database update. Restart Actus so the doctor can apply it, then try again.");
  }
  const email = normalizeEmail(input.email || "");
  if (!isValidEmail(email)) throw new Error("Enter a valid email address for the invite.");
  const roles = await listInviteRoles(db);
  if (!roles.includes(input.role)) throw new Error("Pick a role for the invite.");
  const expiryDays = input.expiryDays ?? DEFAULT_INVITE_EXPIRY_DAYS;
  if (!(INVITE_EXPIRY_DAYS as readonly number[]).includes(expiryDays)) {
    throw new Error("Pick an expiry of 1, 7, 14, or 30 days.");
  }
  const businessName = await businessNameFor(db, input.entity);

  const existingProfile = await getUserByEmail(db, email);
  if (existingProfile) {
    const access = await accessForName(db, existingProfile.name);
    if (access.includes(input.entity)) {
      throw new Error(existingProfile.name + " is already on the " + businessName + " team.");
    }
  }
  const pending = (await db
    .prepare("SELECT id FROM team_invites WHERE entity = ? AND email = ? AND status = 'pending'")
    .all(input.entity, email)) as { id: string }[];
  if (pending.length) {
    throw new Error(
      "A pending invite for " + email + " already exists in " + businessName +
        ". Renew its link from the pending list, or revoke it and invite again."
    );
  }

  const token = generateInviteToken();
  const id = "inv-" + randomBytes(8).toString("hex");
  const expiresAt = new Date(now.getTime() + expiryDays * DAY_MS);
  await db
    .prepare(
      "INSERT INTO team_invites (id, entity, email, role, token_hash, status, expiry_days, " +
        "invited_by_id, invited_by_name, created_at, expires_at, last_link_at, link_count) " +
        "VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?, 1)"
    )
    .run(
      id,
      input.entity,
      email,
      input.role,
      hashInviteToken(token),
      expiryDays,
      caller.userId,
      caller.name,
      now.toISOString(),
      expiresAt.toISOString(),
      now.toISOString()
    );
  await auditInvite(
    db,
    { id },
    caller.name,
    "Invited " + email + " to join " + businessName + " as " + input.role
  );
  const record = await loadInvite(db, id);
  if (!record) throw new Error("The invite could not be saved. Try again.");
  return { invite: toSummary(record, businessName, now), token };
}

export async function listInvites(
  db: ActusDb,
  caller: InviteCaller,
  entity: string,
  now: Date = new Date()
): Promise<{ invites: InviteSummary[]; roles: string[]; businessName: string }> {
  await requireInviteAdmin(db, caller, entity);
  const businessName = await businessNameFor(db, entity);
  const roles = await listInviteRoles(db);
  if (!(await tablesExist(db))) return { invites: [], roles, businessName };
  const records = (await db
    .prepare("SELECT " + INVITE_COLUMNS + " FROM team_invites WHERE entity = ?")
    .all(entity)) as InviteRecord[];
  const invites = records
    .map((r) => toSummary(r, businessName, now))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return { invites, roles, businessName };
}

async function loadOwnedInvite(
  db: ActusDb,
  caller: InviteCaller,
  entity: string,
  inviteId: string
): Promise<InviteRecord> {
  await requireInviteAdmin(db, caller, entity);
  if (!(await tablesExist(db))) {
    throw new Error("Invites need the latest database update. Restart Actus so the doctor can apply it, then try again.");
  }
  const record = await loadInvite(db, inviteId);
  if (!record || record.entity !== entity) {
    throw new Error("That invite does not exist in this business.");
  }
  return record;
}

export async function revokeInvite(
  db: ActusDb,
  caller: InviteCaller,
  entity: string,
  inviteId: string,
  now: Date = new Date()
): Promise<{ invite: InviteSummary }> {
  const record = await loadOwnedInvite(db, caller, entity, inviteId);
  if (record.status === "accepted") {
    throw new Error("That invite was already accepted. The person is on the team now.");
  }
  if (record.status === "revoked") {
    throw new Error("That invite is already revoked.");
  }
  const result = await db
    .prepare(
      "UPDATE team_invites SET status = 'revoked', revoked_at = ?, revoked_by_name = ? " +
        "WHERE id = ? AND status = 'pending'"
    )
    .run(now.toISOString(), caller.name, inviteId);
  if (!result.changes) throw new Error("That invite changed while you worked. Reload the list and try again.");
  const businessName = await businessNameFor(db, entity);
  await auditInvite(
    db,
    { id: inviteId },
    caller.name,
    "Revoked the invite for " + record.email + " to join " + businessName
  );
  const updated = await loadInvite(db, inviteId);
  if (!updated) throw new Error("The invite could not be read back. Reload the list.");
  return { invite: toSummary(updated, businessName, now) };
}

/**
 * Renew an invite link. A new token replaces the old hash, so the
 * old link stops working at once, and the expiry starts fresh.
 * Actus sends no email here. The admin copies the new link.
 */
export async function resendInvite(
  db: ActusDb,
  caller: InviteCaller,
  entity: string,
  inviteId: string,
  now: Date = new Date()
): Promise<{ invite: InviteSummary; token: string }> {
  const record = await loadOwnedInvite(db, caller, entity, inviteId);
  if (record.status === "accepted") {
    throw new Error("That invite was already accepted. The person is on the team now.");
  }
  if (record.status === "revoked") {
    throw new Error("That invite is revoked. Create a fresh invite for the person.");
  }
  const token = generateInviteToken();
  const expiryDays = (INVITE_EXPIRY_DAYS as readonly number[]).includes(Number(record.expiry_days))
    ? Number(record.expiry_days)
    : DEFAULT_INVITE_EXPIRY_DAYS;
  const expiresAt = new Date(now.getTime() + expiryDays * DAY_MS);
  const result = await db
    .prepare(
      "UPDATE team_invites SET token_hash = ?, expires_at = ?, last_link_at = ?, link_count = link_count + 1 " +
        "WHERE id = ? AND status = 'pending'"
    )
    .run(hashInviteToken(token), expiresAt.toISOString(), now.toISOString(), inviteId);
  if (!result.changes) throw new Error("That invite changed while you worked. Reload the list and try again.");
  const businessName = await businessNameFor(db, entity);
  await auditInvite(
    db,
    { id: inviteId },
    caller.name,
    "Renewed the invite link for " + record.email + " to join " + businessName
  );
  const updated = await loadInvite(db, inviteId);
  if (!updated) throw new Error("The invite could not be read back. Reload the list.");
  return { invite: toSummary(updated, businessName, now), token };
}

// ---------------------------------------------------------------------------
// Accept
// ---------------------------------------------------------------------------

/** The plain reason a link cannot be used, or null when it can. */
function unusableReason(record: InviteRecord | null, now: Date): string | null {
  if (!record) return "That invite link is not valid. Ask the person who invited you for a fresh link.";
  if (record.status === "accepted") {
    return "That invite link was already used. Sign in with your account, or ask an admin for a fresh invite.";
  }
  if (record.status === "revoked") {
    return "That invite was revoked. Ask an admin for a fresh invite.";
  }
  if (Date.parse(toIso(record.expires_at)) <= now.getTime()) {
    return "That invite link has expired. Ask an admin to renew the link.";
  }
  return null;
}

/** What the accept page shows before anyone types a password. */
export async function viewInvite(
  db: ActusDb,
  token: string,
  now: Date = new Date()
): Promise<PublicInvite> {
  if (!(await tablesExist(db))) {
    throw new Error("That invite link is not valid. Ask the person who invited you for a fresh link.");
  }
  const record = await loadInviteByToken(db, token);
  const reason = unusableReason(record, now);
  if (reason || !record) throw new Error(reason ?? "That invite link is not valid.");
  return {
    email: record.email,
    role: record.role,
    businessName: await businessNameFor(db, record.entity),
    invitedByName: record.invited_by_name,
    expiresAt: toIso(record.expires_at),
  };
}

export type AcceptAuthDeps = {
  /** The existing login for an email, or null. */
  findAuthUser: (email: string) => Promise<{ id: string } | null>;
  /** Create a login. Throws with a plain message on failure. */
  createAuthUser: (email: string, password: string, userId: string) => Promise<{ id: string }>;
  /** Remove a login this accept just created, after a later failure. */
  deleteAuthUser?: (id: string) => Promise<void>;
};

export type AcceptResult = {
  userId: string;
  name: string;
  email: string;
  role: string;
  businessName: string;
  /** True when this accept created the login and set the password. */
  passwordSet: boolean;
  /** Public channels of the business the person joined. */
  joinedChannels: number;
};

/** Add the person to every public channel of the business. */
async function joinPublicChannels(
  db: ActusDb,
  entity: string,
  userId: string,
  userName: string
): Promise<number> {
  try {
    const channels = (await db
      .prepare("SELECT id FROM team_channels WHERE entity = ? AND visibility = 'public' AND archived = 0")
      .all(entity)) as { id: string }[];
    let joined = 0;
    for (const channel of channels) {
      const result = await db
        .prepare(
          "INSERT INTO team_channel_members (channel_id, user_id, user_name, added_by) VALUES (?, ?, ?, ?) " +
            "ON CONFLICT (channel_id, user_id) DO NOTHING"
        )
        .run(channel.id, userId, userName, "Invite");
      if (result.changes) joined++;
    }
    return joined;
  } catch {
    // Channels predate migration 0015 on some installs. Joining the
    // business still counts, and public channels open by access.
    return 0;
  }
}

/** Grant business access in the entity access database. */
async function grantEntityAccess(db: ActusDb, userName: string, entity: string): Promise<void> {
  const rows = await readSeedRows(db, ENTITY_ACCESS_DB_KEY);
  for (const row of rows) {
    if (String(row.cells[1] ?? "") !== userName) continue;
    const allowed = String(row.cells[2] ?? "")
      .split(",")
      .map((e) => e.trim())
      .filter(Boolean);
    if (!allowed.includes(entity)) allowed.push(entity);
    const cells = row.cells.slice();
    while (cells.length < 4) cells.push("");
    cells[2] = allowed.join(", ");
    if (!String(cells[3] ?? "")) cells[3] = entity;
    await updateSeedRow(db, ENTITY_ACCESS_DB_KEY, row.id, cells);
    return;
  }
  const id = "ea-" + randomBytes(6).toString("hex");
  await insertSeedRow(db, ENTITY_ACCESS_DB_KEY, id, [id, userName, entity, entity], userName);
}

/**
 * Accept an invite. Creates the login and the team profile when
 * they are missing, joins the business with the invited role, and
 * joins the public channels. An email with an existing login
 * keeps its password and its current role when it already belongs
 * to a business, and gains access to this business.
 */
export async function acceptInvite(
  db: ActusDb,
  token: string,
  input: { name: string; password: string },
  deps: AcceptAuthDeps,
  now: Date = new Date()
): Promise<AcceptResult> {
  if (!(await tablesExist(db))) {
    throw new Error("That invite link is not valid. Ask the person who invited you for a fresh link.");
  }
  const record = await loadInviteByToken(db, token);
  const reason = unusableReason(record, now);
  if (reason || !record) throw new Error(reason ?? "That invite link is not valid.");
  const businessName = await businessNameFor(db, record.entity);
  const email = record.email;

  await ensureUsersEmailColumn(db);
  const existingProfile = await getUserByEmail(db, email);
  const existingAuth = await deps.findAuthUser(email);

  let name = existingProfile ? existingProfile.name : (input.name || "").trim();
  if (!existingProfile) {
    if (name.length < 2) throw new Error("Enter your name so the team knows who joined.");
    if (name.length > 80) throw new Error("That name is too long. Enter a shorter name.");
    const users = await readSeedRows(db, USERS_DB_KEY);
    if (users.some((u) => String(u.cells[1] ?? "") === name)) {
      throw new Error(
        "A team member already uses the name " + name + ". Add a last initial or a middle name and try again."
      );
    }
  }
  if (!existingAuth && (input.password || "").length < MIN_PASSWORD_LENGTH) {
    throw new Error("Password must be at least " + MIN_PASSWORD_LENGTH + " characters.");
  }
  if (existingProfile) {
    const access = await accessForName(db, existingProfile.name);
    if (access.includes(record.entity)) {
      throw new Error("You are already on the " + businessName + " team. Sign in to open Actus.");
    }
  }

  // Claim the invite. One conditional update, so the same link can
  // never be accepted twice, even by two people at the same time.
  // The token hash is part of the condition, so a link renewed
  // after this accept started cannot be claimed with the old token.
  const userId = existingProfile ? existingProfile.id : "u-" + randomBytes(6).toString("hex");
  const claim = await db
    .prepare(
      "UPDATE team_invites SET status = 'accepted', accepted_at = ?, accepted_user_id = ?, accepted_user_name = ? " +
        "WHERE id = ? AND token_hash = ? AND status = 'pending' AND expires_at > ?"
    )
    .run(now.toISOString(), userId, name, record.id, record.token_hash, now.toISOString());
  if (!claim.changes) {
    const fresh = await loadInvite(db, record.id);
    throw new Error(
      unusableReason(fresh, now) ?? "That invite link was already used. Sign in with your account."
    );
  }

  let createdAuthId = "";
  try {
    if (!existingAuth) {
      const created = await deps.createAuthUser(email, input.password, userId);
      createdAuthId = created.id;
    }
    if (existingProfile) {
      const rows = await readSeedRows(db, USERS_DB_KEY);
      const row = rows.find((r) => r.id === existingProfile.id);
      if (row) {
        const cells = row.cells.slice();
        while (cells.length < 7) cells.push("");
        const access = await accessForName(db, existingProfile.name);
        // The invited role applies when the person belongs to no
        // business yet. A person on another team keeps their role,
        // because one role covers every business they open.
        if (!access.length) cells[2] = record.role;
        cells[3] = localToday();
        cells[4] = "Active";
        await updateSeedRow(db, USERS_DB_KEY, row.id, cells);
      }
    } else {
      const colsRow = (await db.prepare("SELECT cols FROM seed_dbs WHERE key = ?").get(USERS_DB_KEY)) as
        | { cols: string }
        | undefined;
      const cols = colsRow ? (JSON.parse(colsRow.cols) as [string, string?][]) : [];
      const byLabel: Record<string, unknown> = {
        User: name,
        Role: record.role,
        "Last active": localToday(),
        Status: "Active",
        "Cost rate": 0,
        Email: email,
      };
      const cells: unknown[] = [userId];
      for (const col of cols) cells.push(byLabel[col[0]] ?? "");
      if (!cols.length) cells.push(name, record.role, localToday(), "Active", 0, email);
      await insertSeedRow(db, USERS_DB_KEY, userId, cells, name);
    }
    await grantEntityAccess(db, name, record.entity);
  } catch (err) {
    // Roll the claim back so the link still works after the cause
    // is fixed, and remove a login this accept just created.
    if (createdAuthId && deps.deleteAuthUser) {
      await deps.deleteAuthUser(createdAuthId).catch(() => {});
    }
    await db
      .prepare(
        "UPDATE team_invites SET status = 'pending', accepted_at = NULL, accepted_user_id = '', accepted_user_name = '' " +
          "WHERE id = ? AND status = 'accepted'"
      )
      .run(record.id)
      .catch(() => null);
    throw err;
  }

  const joinedChannels = await joinPublicChannels(db, record.entity, userId, name);
  await recountRoleMembers(db);
  const profile = await getUserByEmail(db, email);
  const role = profile ? profile.role : record.role;
  await auditInvite(
    db,
    { id: record.id },
    name,
    name + " accepted the invite and joined " + businessName + " as " + role
  );
  return {
    userId,
    name,
    email,
    role,
    businessName,
    passwordSet: !existingAuth,
    joinedChannels,
  };
}
