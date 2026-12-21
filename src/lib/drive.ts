// Actus Drive (Dec 18, 2026 collect item 2): a file manager on the
// existing Supabase Storage uploads foundation. Bytes live in the
// actus-uploads bucket under bare object names (src/lib/uploads.ts);
// this module owns the metadata: folders, files, versions, expiring
// external share links, and the Drive audit log, all scoped to one
// business (entity_id). A file may link to one record (client,
// project, job, task, channel, invoice) so it lives with the work,
// the same pattern team channels use. Permissions: the business
// scope plus the caller's role decide access, and a linked file
// inherits that same business scope, so a file never crosses into a
// business the caller cannot open. Viewer and Contractor roles
// read and download; everyone else on the team may write. External
// share links carry a random token; only its SHA-256 hash is
// stored, links expire, and an admin or the creator can revoke.
//
// Quota: 10 GB included per business, the number the usage page
// already states. Every stored version counts, and trashed files
// count until purged, so the meter matches the bytes in Storage.
// Per-file cap is 100 MB, up from the 10 MB media upload cap, and
// large files go browser to Storage on a signed URL.

import crypto from "node:crypto";
import path from "node:path";
import type { ActusDb } from "./db";
import { READ_ONLY_ROLES } from "./write-guards";

export const DRIVE_QUOTA_BYTES = 10 * 1024 * 1024 * 1024;
export const DRIVE_MAX_FILE_BYTES = 100 * 1024 * 1024;
export const DRIVE_LINK_KINDS = ["client", "project", "job", "task", "channel", "invoice"] as const;
export type DriveLinkKind = (typeof DRIVE_LINK_KINDS)[number];

/** Database key each link kind searches, for the record picker. */
export const DRIVE_LINK_DB_KEYS: Record<Exclude<DriveLinkKind, "channel">, string> = {
  client: "crm:companies",
  project: "projects:projects",
  job: "projects:jobs",
  task: "projects:tasks",
  invoice: "accounting:invoices-and-payments",
};

export type DriveFolder = {
  id: string;
  entityId: string;
  parentId: string;
  name: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  trashedAt: string;
};

export type DriveProviderId = "actus" | "google" | "microsoft";

export type DriveFile = {
  id: string;
  entityId: string;
  folderId: string;
  name: string;
  storageName: string;
  // Provider choice (migration 0044). Actus Drive rows keep
  // provider "actus" and a storage object. Google/OneDrive rows are
  // link records: bytes stay with the provider, storageName is
  // empty, and connectionId + remoteId + webUrl point at the file.
  provider: DriveProviderId;
  connectionId: string;
  remoteId: string;
  remoteVersion: string;
  remoteModifiedAt: string;
  webUrl: string;
  contentType: string;
  sizeBytes: number;
  ownerId: string;
  ownerName: string;
  linkKind: string;
  linkId: string;
  linkLabel: string;
  currentVersion: number;
  createdAt: string;
  updatedAt: string;
  trashedAt: string;
};

export type DriveVersion = {
  id: string;
  fileId: string;
  version: number;
  storageName: string;
  contentType: string;
  sizeBytes: number;
  uploadedBy: string;
  createdAt: string;
};

export type DriveShare = {
  id: string;
  fileId: string;
  expiresAt: string;
  createdBy: string;
  createdAt: string;
  revokedAt: string;
  downloadCount: number;
};

export type DriveEvent = {
  id: string;
  fileId: string;
  action: string;
  actor: string;
  detail: string;
  createdAt: string;
};

function newId(prefix: string): string {
  return prefix + "-" + crypto.randomBytes(8).toString("hex");
}

function text(value: unknown): string {
  return value == null ? "" : String(value);
}

function num(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

export function driveCanWrite(role: string): boolean {
  return !READ_ONLY_ROLES.has(role);
}

/** Clean a display file or folder name; empty means invalid. */
export function cleanDriveName(raw: unknown): string {
  const name = text(raw).replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 200);
  if (!name || name === "." || name === "..") return "";
  return name;
}

/** Storage object name for one Drive version. Bare name, no folders. */
export function driveStorageName(fileId: string, version: number, displayName: string): string {
  const ext = path.extname(displayName).toLowerCase().replace(/[^a-z0-9.]/g, "").slice(0, 12);
  const nonce = crypto.randomBytes(3).toString("hex");
  return `drive-${fileId.replace(/[^a-z0-9-]/gi, "")}-v${version}-${nonce}${ext}`;
}

export function isDriveStorageName(name: string): boolean {
  return /^drive-[a-z0-9-]+-v\d+-[a-f0-9]{6}(\.[a-z0-9]+)?$/i.test(name);
}

function folderFromRow(row: Record<string, unknown>): DriveFolder {
  return {
    id: text(row.id),
    entityId: text(row.entity_id),
    parentId: text(row.parent_id),
    name: text(row.name),
    createdBy: text(row.created_by),
    createdAt: text(row.created_at),
    updatedAt: text(row.updated_at),
    trashedAt: text(row.trashed_at),
  };
}

function fileFromRow(row: Record<string, unknown>): DriveFile {
  return {
    id: text(row.id),
    entityId: text(row.entity_id),
    folderId: text(row.folder_id),
    name: text(row.name),
    storageName: text(row.storage_name),
    provider: (["google", "microsoft"].includes(text(row.provider)) ? text(row.provider) : "actus") as DriveProviderId,
    connectionId: text(row.connection_id),
    remoteId: text(row.remote_id),
    remoteVersion: text(row.remote_version),
    remoteModifiedAt: text(row.remote_modified_at),
    webUrl: text(row.web_url),
    contentType: text(row.content_type),
    sizeBytes: num(row.size_bytes),
    ownerId: text(row.owner_id),
    ownerName: text(row.owner_name),
    linkKind: text(row.link_kind),
    linkId: text(row.link_id),
    linkLabel: text(row.link_label),
    currentVersion: Math.max(1, num(row.current_version) || 1),
    createdAt: text(row.created_at),
    updatedAt: text(row.updated_at),
    trashedAt: text(row.trashed_at),
  };
}

export async function logDriveEvent(
  db: ActusDb,
  entityId: string,
  fileId: string,
  action: string,
  actor: string,
  detail: string
): Promise<void> {
  try {
    await db
      .prepare(
        "INSERT INTO drive_events (id, entity_id, file_id, action, actor, detail, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
      )
      .run(newId("dev"), entityId, fileId, action, actor, detail.slice(0, 300), new Date().toISOString());
  } catch {
    // The audit log never blocks the action it records. A missing
    // table means migration 0043 has not run yet; Drive routes
    // surface that plainly on their own reads.
  }
}

export async function listDriveEvents(
  db: ActusDb,
  entityId: string,
  limit = 50,
  viewerUserId?: string
): Promise<DriveEvent[]> {
  // File events follow file visibility: a private user-connection
  // file's name and activity stay private to its owner. Events for
  // purged files (no file row left to check) stay hidden rather
  // than leaking a name; folder and provider events have no file.
  const viewerClause =
    viewerUserId === undefined
      ? ""
      : " AND (file_id = '' OR file_id IN (SELECT id FROM drive_files WHERE entity_id = ? AND " +
        "(COALESCE(NULLIF(provider, ''), 'actus') = 'actus' OR connection_id IN " +
        "(SELECT id FROM drive_connections WHERE entity_id = ? AND (scope = 'business' OR owner_user_id = ?)))))";
  const params: (string | number)[] =
    viewerUserId === undefined
      ? [entityId, Math.min(200, Math.max(1, limit))]
      : [entityId, entityId, entityId, viewerUserId, Math.min(200, Math.max(1, limit))];
  const rows = (await db
    .prepare(`SELECT * FROM drive_events WHERE entity_id = ?${viewerClause} ORDER BY created_at DESC LIMIT ?`)
    .all(...params)) as Record<string, unknown>[];
  return rows.map((row) => ({
    id: text(row.id),
    fileId: text(row.file_id),
    action: text(row.action),
    actor: text(row.actor),
    detail: text(row.detail),
    createdAt: text(row.created_at),
  }));
}

/** Bytes stored for one business: every version, trashed included. */
export async function driveUsageBytes(db: ActusDb, entityId: string): Promise<number> {
  const row = (await db
    .prepare("SELECT COALESCE(SUM(size_bytes), 0) AS total FROM drive_file_versions WHERE entity_id = ?")
    .get(entityId)) as { total?: unknown } | undefined;
  return num(row?.total);
}

export async function listDriveFolders(
  db: ActusDb,
  entityId: string,
  options: { trashed?: boolean } = {}
): Promise<DriveFolder[]> {
  const rows = (await db
    .prepare(
      options.trashed
        ? "SELECT * FROM drive_folders WHERE entity_id = ? AND trashed_at <> '' ORDER BY name ASC"
        : "SELECT * FROM drive_folders WHERE entity_id = ? AND trashed_at = '' ORDER BY name ASC"
    )
    .all(entityId)) as Record<string, unknown>[];
  return rows.map(folderFromRow);
}

export async function getDriveFolder(db: ActusDb, entityId: string, id: string): Promise<DriveFolder | null> {
  if (!id) return null;
  const row = (await db
    .prepare("SELECT * FROM drive_folders WHERE entity_id = ? AND id = ?")
    .get(entityId, id)) as Record<string, unknown> | undefined;
  return row ? folderFromRow(row) : null;
}

export async function createDriveFolder(
  db: ActusDb,
  entityId: string,
  input: { parentId?: string; name: string; createdBy: string }
): Promise<DriveFolder> {
  const now = new Date().toISOString();
  const folder: DriveFolder = {
    id: newId("dfolder"),
    entityId,
    parentId: input.parentId ?? "",
    name: input.name,
    createdBy: input.createdBy,
    createdAt: now,
    updatedAt: now,
    trashedAt: "",
  };
  await db
    .prepare(
      "INSERT INTO drive_folders (id, entity_id, parent_id, name, created_by, created_at, updated_at, trashed_at) VALUES (?, ?, ?, ?, ?, ?, ?, '')"
    )
    .run(folder.id, entityId, folder.parentId, folder.name, folder.createdBy, now, now);
  await logDriveEvent(db, entityId, "", "folder-created", input.createdBy, folder.name);
  return folder;
}

/** Folder ids from the root down to this folder, for breadcrumbs. */
export async function driveFolderPath(db: ActusDb, entityId: string, folderId: string): Promise<DriveFolder[]> {
  const pathParts: DriveFolder[] = [];
  let current = folderId;
  for (let depth = 0; depth < 50 && current; depth++) {
    const folder = await getDriveFolder(db, entityId, current);
    if (!folder) break;
    pathParts.unshift(folder);
    current = folder.parentId;
  }
  return pathParts;
}

/** True when moving folderId under newParentId would make a cycle. */
export async function driveFolderMoveCreatesCycle(
  db: ActusDb,
  entityId: string,
  folderId: string,
  newParentId: string
): Promise<boolean> {
  let current = newParentId;
  for (let depth = 0; depth < 50 && current; depth++) {
    if (current === folderId) return true;
    const folder = await getDriveFolder(db, entityId, current);
    if (!folder) return false;
    current = folder.parentId;
  }
  return false;
}

export async function updateDriveFolder(
  db: ActusDb,
  entityId: string,
  id: string,
  patch: { name?: string; parentId?: string; trashed?: boolean },
  actor: string
): Promise<DriveFolder | null> {
  const folder = await getDriveFolder(db, entityId, id);
  if (!folder) return null;
  const now = new Date().toISOString();
  const next: DriveFolder = {
    ...folder,
    name: patch.name ?? folder.name,
    parentId: patch.parentId ?? folder.parentId,
    trashedAt: patch.trashed === undefined ? folder.trashedAt : patch.trashed ? now : "",
    updatedAt: now,
  };
  await db
    .prepare("UPDATE drive_folders SET name = ?, parent_id = ?, trashed_at = ?, updated_at = ? WHERE entity_id = ? AND id = ?")
    .run(next.name, next.parentId, next.trashedAt, now, entityId, id);
  const action =
    patch.trashed === true ? "folder-trashed" : patch.trashed === false ? "folder-restored" : "folder-updated";
  await logDriveEvent(db, entityId, "", action, actor, next.name);
  return next;
}

export async function listDriveFiles(
  db: ActusDb,
  entityId: string,
  options: {
    folderId?: string;
    trashed?: boolean;
    search?: string;
    linkKind?: string;
    linkId?: string;
    provider?: DriveProviderId;
    // When set, external files on a user-scope connection are only
    // visible to that connection's owner. Business-scope external
    // files and Actus Drive files are visible business-wide.
    viewerUserId?: string;
  } = {}
): Promise<DriveFile[]> {
  const clauses = ["entity_id = ?"];
  const params: (string | number)[] = [entityId];
  if (options.trashed) {
    clauses.push("trashed_at <> ''");
  } else {
    clauses.push("trashed_at = ''");
    if (options.folderId !== undefined && !options.search) {
      clauses.push("folder_id = ?");
      params.push(options.folderId);
    }
  }
  if (options.search) {
    clauses.push("name ILIKE ?");
    params.push("%" + options.search.replace(/[\\%_]/g, (c) => "\\" + c) + "%");
  }
  if (options.linkKind && options.linkId) {
    clauses.push("link_kind = ? AND link_id = ?");
    params.push(options.linkKind, options.linkId);
  }
  if (options.provider) {
    clauses.push("COALESCE(NULLIF(provider, ''), 'actus') = ?");
    params.push(options.provider);
  }
  if (options.viewerUserId !== undefined) {
    clauses.push(
      "(COALESCE(NULLIF(provider, ''), 'actus') = 'actus' OR connection_id IN " +
        "(SELECT id FROM drive_connections WHERE entity_id = ? AND (scope = 'business' OR owner_user_id = ?)))"
    );
    params.push(entityId, options.viewerUserId);
  }
  const rows = (await db
    .prepare(`SELECT * FROM drive_files WHERE ${clauses.join(" AND ")} ORDER BY name ASC LIMIT 500`)
    .all(...params)) as Record<string, unknown>[];
  return rows.map(fileFromRow);
}

export async function getDriveFile(
  db: ActusDb,
  entityId: string,
  id: string,
  viewerUserId?: string
): Promise<DriveFile | null> {
  if (!id) return null;
  const row = (await db
    .prepare("SELECT * FROM drive_files WHERE entity_id = ? AND id = ?")
    .get(entityId, id)) as Record<string, unknown> | undefined;
  if (!row) return null;
  const file = fileFromRow(row);
  if (viewerUserId !== undefined && file.provider !== "actus") {
    const conn = (await db
      .prepare("SELECT scope, owner_user_id FROM drive_connections WHERE entity_id = ? AND id = ?")
      .get(entityId, file.connectionId)) as { scope?: unknown; owner_user_id?: unknown } | undefined;
    if (!conn) return null;
    if (text(conn.scope) !== "business" && text(conn.owner_user_id) !== viewerUserId) return null;
  }
  return file;
}

/** True when a committed file or version row references this storage object. Cleanup must preserve referenced objects: a duplicate completion race can fail after the winner commits. */
export async function isDriveStorageReferenced(db: ActusDb, storageName: string): Promise<boolean> {
  if (!storageName) return false;
  const row = (await db
    .prepare(
      "SELECT 1 AS found FROM drive_files WHERE storage_name = ? UNION ALL SELECT 1 AS found FROM drive_file_versions WHERE storage_name = ? LIMIT 1"
    )
    .get(storageName, storageName)) as { found?: unknown } | undefined;
  return Boolean(row);
}

export type DriveUploadRecord = {
  folderId: string;
  name: string;
  storageName: string;
  contentType: string;
  sizeBytes: number;
  ownerId: string;
  ownerName: string;
  linkKind?: string;
  linkId?: string;
  linkLabel?: string;
};

/** Register a stored upload as a new Drive file at version 1. */
export async function createDriveFile(
  db: ActusDb,
  entityId: string,
  input: DriveUploadRecord,
  fileId?: string
): Promise<DriveFile> {
  const now = new Date().toISOString();
  const file: DriveFile = {
    id: fileId || newId("dfile"),
    entityId,
    folderId: input.folderId,
    name: input.name,
    storageName: input.storageName,
    provider: "actus",
    connectionId: "",
    remoteId: "",
    remoteVersion: "",
    remoteModifiedAt: "",
    webUrl: "",
    contentType: input.contentType,
    sizeBytes: input.sizeBytes,
    ownerId: input.ownerId,
    ownerName: input.ownerName,
    linkKind: input.linkKind ?? "",
    linkId: input.linkId ?? "",
    linkLabel: input.linkLabel ?? "",
    currentVersion: 1,
    createdAt: now,
    updatedAt: now,
    trashedAt: "",
  };
  await db.withTransaction(async (tx) => {
    const usage = await tx.prepare("SELECT COALESCE(SUM(size_bytes), 0) AS total FROM drive_file_versions WHERE entity_id = ?").get(entityId) as { total?: unknown } | undefined;
    const quota = driveQuotaCheck({ usedBytes: num(usage?.total), incomingBytes: input.sizeBytes });
    if (!quota.ok) throw new Error(quota.reason === "Drive quota exceeded" ? "Drive is full for this business. Purge trashed files or raise the quota." : "That file is too large for Drive.");
    await tx
      .prepare(
        "INSERT INTO drive_files (id, entity_id, folder_id, name, storage_name, content_type, size_bytes, owner_id, owner_name, link_kind, link_id, link_label, current_version, created_at, updated_at, trashed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, '')"
      )
      .run(
        file.id, entityId, file.folderId, file.name, file.storageName, file.contentType, file.sizeBytes,
        file.ownerId, file.ownerName, file.linkKind, file.linkId, file.linkLabel, now, now
      );
    await tx
      .prepare(
        "INSERT INTO drive_file_versions (id, file_id, entity_id, version, storage_name, content_type, size_bytes, uploaded_by, created_at) VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?)"
      )
      .run(newId("dver"), file.id, entityId, file.storageName, file.contentType, file.sizeBytes, file.ownerName, now);
  });
  await logDriveEvent(db, entityId, file.id, "uploaded", file.ownerName, file.name);
  return file;
}

export type ExternalDriveFileRecord = {
  provider: Exclude<DriveProviderId, "actus">;
  connectionId: string;
  remoteId: string;
  remoteVersion?: string;
  remoteModifiedAt?: string;
  webUrl?: string;
  name: string;
  contentType: string;
  sizeBytes: number;
  ownerId: string;
  ownerName: string;
  linkKind?: string;
  linkId?: string;
  linkLabel?: string;
};

/**
 * Register a Google Drive or OneDrive file as a linked Drive record.
 * No version row and no storage object: the bytes stay with the
 * provider, so the file uses none of the included 10 GB. Linking
 * the same remote file on the same connection twice returns the
 * existing record instead of duplicating it.
 */
export async function createExternalDriveFile(
  db: ActusDb,
  entityId: string,
  input: ExternalDriveFileRecord
): Promise<DriveFile> {
  const existing = (await db
    .prepare("SELECT * FROM drive_files WHERE entity_id = ? AND connection_id = ? AND remote_id = ?")
    .get(entityId, input.connectionId, input.remoteId)) as Record<string, unknown> | undefined;
  if (existing) {
    const file = fileFromRow(existing);
    if (!file.trashedAt) return file;
    const restored = await updateDriveFile(db, entityId, file.id, { trashed: false }, input.ownerName);
    return restored ?? file;
  }
  const now = new Date().toISOString();
  const file: DriveFile = {
    id: newId("dfile"),
    entityId,
    folderId: "",
    name: input.name,
    storageName: "",
    provider: input.provider,
    connectionId: input.connectionId,
    remoteId: input.remoteId,
    remoteVersion: input.remoteVersion ?? "",
    remoteModifiedAt: input.remoteModifiedAt ?? "",
    webUrl: input.webUrl ?? "",
    contentType: input.contentType,
    sizeBytes: input.sizeBytes,
    ownerId: input.ownerId,
    ownerName: input.ownerName,
    linkKind: input.linkKind ?? "",
    linkId: input.linkId ?? "",
    linkLabel: input.linkLabel ?? "",
    currentVersion: 1,
    createdAt: now,
    updatedAt: now,
    trashedAt: "",
  };
  await db
    .prepare(
      "INSERT INTO drive_files (id, entity_id, folder_id, name, storage_name, provider, connection_id, remote_id, remote_version, remote_modified_at, web_url, content_type, size_bytes, owner_id, owner_name, link_kind, link_id, link_label, current_version, created_at, updated_at, trashed_at) VALUES (?, ?, '', ?, '', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, '') ON CONFLICT (entity_id, connection_id, remote_id) WHERE remote_id <> '' DO NOTHING"
    )
    .run(
      file.id, entityId, file.name, file.provider, file.connectionId, file.remoteId, file.remoteVersion,
      file.remoteModifiedAt, file.webUrl, file.contentType, file.sizeBytes, file.ownerId, file.ownerName,
      file.linkKind, file.linkId, file.linkLabel, now, now
    );
  const stored = await getDriveFile(db, entityId, file.id);
  if (!stored) {
    // A concurrent link won the unique index; return that record.
    const winner = (await db
      .prepare("SELECT * FROM drive_files WHERE entity_id = ? AND connection_id = ? AND remote_id = ?")
      .get(entityId, input.connectionId, input.remoteId)) as Record<string, unknown> | undefined;
    if (winner) return fileFromRow(winner);
    throw new Error("That file could not be linked. Try again.");
  }
  await logDriveEvent(db, entityId, file.id, "linked-" + file.provider, file.ownerName, file.name);
  return stored;
}

/** Add a new version to an existing file; older versions stay. */
export async function addDriveFileVersion(
  db: ActusDb,
  entityId: string,
  file: DriveFile,
  input: { storageName: string; contentType: string; sizeBytes: number; uploadedBy: string }
): Promise<DriveFile> {
  if (file.provider !== "actus") {
    throw new Error("Versions live with the provider for Google Drive and OneDrive files. Import a copy into Actus Drive to version it here.");
  }
  const now = new Date().toISOString();
  const version = await db.withTransaction(async (tx) => {
    const current = await tx.prepare("SELECT current_version, trashed_at FROM drive_files WHERE entity_id=? AND id=? FOR UPDATE")
      .get(entityId, file.id) as {current_version:number; trashed_at:string} | undefined;
    if (!current || current.trashed_at || file.entityId !== entityId) throw new Error("File unavailable for version upload.");
    const usage = await tx.prepare("SELECT COALESCE(SUM(size_bytes), 0) AS total FROM drive_file_versions WHERE entity_id = ?").get(entityId) as { total?: unknown } | undefined;
    const quota = driveQuotaCheck({ usedBytes: num(usage?.total), incomingBytes: input.sizeBytes });
    if (!quota.ok) throw new Error(quota.reason === "Drive quota exceeded" ? "Drive is full for this business. Purge trashed files or raise the quota." : "That file is too large for Drive.");
    const version = Number(current.current_version) + 1;
    await tx
      .prepare(
        "INSERT INTO drive_file_versions (id, file_id, entity_id, version, storage_name, content_type, size_bytes, uploaded_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
      )
      .run(newId("dver"), file.id, entityId, version, input.storageName, input.contentType, input.sizeBytes, input.uploadedBy, now);
    await tx
      .prepare(
        "UPDATE drive_files SET storage_name = ?, content_type = ?, size_bytes = ?, current_version = ?, updated_at = ? WHERE entity_id = ? AND id = ?"
      )
      .run(input.storageName, input.contentType, input.sizeBytes, version, now, entityId, file.id);
    return version;
  });
  await logDriveEvent(db, entityId, file.id, "version-uploaded", input.uploadedBy, `${file.name} v${version}`);
  return { ...file, storageName: input.storageName, contentType: input.contentType, sizeBytes: input.sizeBytes, currentVersion: version, updatedAt: now };
}

export async function listDriveVersions(db: ActusDb, entityId: string, fileId: string): Promise<DriveVersion[]> {
  const rows = (await db
    .prepare("SELECT * FROM drive_file_versions WHERE entity_id = ? AND file_id = ? ORDER BY version DESC")
    .all(entityId, fileId)) as Record<string, unknown>[];
  return rows.map((row) => ({
    id: text(row.id),
    fileId: text(row.file_id),
    version: num(row.version),
    storageName: text(row.storage_name),
    provider: (["google", "microsoft"].includes(text(row.provider)) ? text(row.provider) : "actus") as DriveProviderId,
    connectionId: text(row.connection_id),
    remoteId: text(row.remote_id),
    remoteVersion: text(row.remote_version),
    remoteModifiedAt: text(row.remote_modified_at),
    webUrl: text(row.web_url),
    contentType: text(row.content_type),
    sizeBytes: num(row.size_bytes),
    uploadedBy: text(row.uploaded_by),
    createdAt: text(row.created_at),
  }));
}

export async function updateDriveFile(
  db: ActusDb,
  entityId: string,
  id: string,
  patch: {
    name?: string;
    folderId?: string;
    trashed?: boolean;
    linkKind?: string;
    linkId?: string;
    linkLabel?: string;
  },
  actor: string
): Promise<DriveFile | null> {
  const file = await getDriveFile(db, entityId, id);
  if (!file) return null;
  const now = new Date().toISOString();
  const next: DriveFile = {
    ...file,
    name: patch.name ?? file.name,
    folderId: patch.folderId ?? file.folderId,
    trashedAt: patch.trashed === undefined ? file.trashedAt : patch.trashed ? now : "",
    linkKind: patch.linkKind ?? file.linkKind,
    linkId: patch.linkId ?? file.linkId,
    linkLabel: patch.linkLabel ?? file.linkLabel,
    updatedAt: now,
  };
  await db
    .prepare(
      "UPDATE drive_files SET name = ?, folder_id = ?, trashed_at = ?, link_kind = ?, link_id = ?, link_label = ?, updated_at = ? WHERE entity_id = ? AND id = ?"
    )
    .run(next.name, next.folderId, next.trashedAt, next.linkKind, next.linkId, next.linkLabel, now, entityId, id);
  const action =
    patch.trashed === true
      ? "trashed"
      : patch.trashed === false
        ? "restored"
        : patch.linkKind !== undefined
          ? "linked"
          : patch.folderId !== undefined
            ? "moved"
            : "renamed";
  await logDriveEvent(db, entityId, id, action, actor, next.name);
  return next;
}

/** Permanently remove a trashed file's metadata; returns storage names to delete. */
export async function purgeDriveFile(
  db: ActusDb,
  entityId: string,
  id: string,
  actor: string,
  viewerUserId?: string
): Promise<string[] | null> {
  const file = await getDriveFile(db, entityId, id, viewerUserId);
  if (!file || !file.trashedAt) return null;
  const versions = await listDriveVersions(db, entityId, id);
  await db.withTransaction(async (tx) => {
    await tx.prepare("DELETE FROM drive_shares WHERE entity_id = ? AND file_id = ?").run(entityId, id);
    await tx.prepare("DELETE FROM drive_file_versions WHERE entity_id = ? AND file_id = ?").run(entityId, id);
    await tx.prepare("DELETE FROM drive_files WHERE entity_id = ? AND id = ?").run(entityId, id);
  });
  await logDriveEvent(db, entityId, id, "purged", actor, file.name);
  return versions.map((v) => v.storageName);
}

function shareFromRow(row: Record<string, unknown>): DriveShare {
  return {
    id: text(row.id),
    fileId: text(row.file_id),
    expiresAt: text(row.expires_at),
    createdBy: text(row.created_by),
    createdAt: text(row.created_at),
    revokedAt: text(row.revoked_at),
    downloadCount: num(row.download_count),
  };
}

export function hashShareToken(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}

/** Create an expiring external share link. The token returns once. */
export async function createDriveShare(
  db: ActusDb,
  entityId: string,
  file: DriveFile,
  input: { days: number; createdBy: string }
): Promise<{ share: DriveShare; token: string }> {
  if (file.provider !== "actus") {
    throw new Error("Actus share links work for Actus Drive files. Share Google Drive and OneDrive files from the provider, where its own permissions decide who can open them.");
  }
  const days = Math.min(90, Math.max(1, Math.floor(input.days) || 7));
  const token = crypto.randomBytes(32).toString("base64url");
  const now = new Date();
  const share: DriveShare = {
    id: newId("dshare"),
    fileId: file.id,
    expiresAt: new Date(now.getTime() + days * 24 * 60 * 60 * 1000).toISOString(),
    createdBy: input.createdBy,
    createdAt: now.toISOString(),
    revokedAt: "",
    downloadCount: 0,
  };
  await db
    .prepare(
      "INSERT INTO drive_shares (id, file_id, entity_id, token_hash, expires_at, created_by, created_at, revoked_at, download_count) VALUES (?, ?, ?, ?, ?, ?, ?, '', 0)"
    )
    .run(share.id, file.id, entityId, hashShareToken(token), share.expiresAt, share.createdBy, share.createdAt);
  await logDriveEvent(db, entityId, file.id, "shared", input.createdBy, `${file.name} for ${days} days`);
  return { share, token };
}

export async function listDriveShares(db: ActusDb, entityId: string, fileId: string): Promise<DriveShare[]> {
  const rows = (await db
    .prepare("SELECT * FROM drive_shares WHERE entity_id = ? AND file_id = ? ORDER BY created_at DESC")
    .all(entityId, fileId)) as Record<string, unknown>[];
  return rows.map(shareFromRow);
}

export async function revokeDriveShare(
  db: ActusDb,
  entityId: string,
  fileId: string,
  shareId: string,
  actor: string
): Promise<boolean> {
  const result = await db
    .prepare("UPDATE drive_shares SET revoked_at = ? WHERE entity_id = ? AND file_id = ? AND id = ? AND revoked_at = ''")
    .run(new Date().toISOString(), entityId, fileId, shareId);
  if (result.changes > 0) await logDriveEvent(db, entityId, fileId, "share-revoked", actor, shareId);
  return result.changes > 0;
}

/** Resolve an external share token to its file, or null when invalid. */
export async function resolveDriveShare(
  db: ActusDb,
  token: string
): Promise<{ share: DriveShare; file: DriveFile } | null> {
  if (!token || token.length < 20 || token.length > 200) return null;
  const row = (await db
    .prepare("SELECT * FROM drive_shares WHERE token_hash = ?")
    .get(hashShareToken(token))) as Record<string, unknown> | undefined;
  if (!row) return null;
  const share = shareFromRow(row);
  if (share.revokedAt) return null;
  if (!(Date.parse(share.expiresAt) > Date.now())) return null;
  const file = await getDriveFile(db, text(row.entity_id), share.fileId);
  if (!file || file.trashedAt || file.provider !== "actus") return null;
  return { share, file };
}

export async function recordShareDownload(db: ActusDb, share: DriveShare, file: DriveFile): Promise<void> {
  await db
    .prepare("UPDATE drive_shares SET download_count = download_count + 1 WHERE id = ?")
    .run(share.id)
    .catch(() => undefined);
  await logDriveEvent(db, file.entityId, file.id, "share-downloaded", "Share link", file.name);
}

export function driveTableError(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  if (/relation .* does not exist|no such table/i.test(message) || (err as { code?: string })?.code === "42P01") {
    return "Drive tables are not set up yet. Run the database migrations with the Doctor, then try again.";
  }
  return message;
}

// A-plan 18 guards (Dec 20, 2026): digest binding, quota, share
// revocation, and orphan reconciliation as pure decisions the routes
// and recovery checks share.

/** SHA-256 of stored bytes. A version is only the bytes whose digest
 * matches the digest recorded for that version. */
export function driveDigest(bytes: Uint8Array): string {
  return crypto.createHash("sha256").update(bytes).digest("hex");
}
export function verifyDriveVersion(input: {
  bytes: Uint8Array; expectedDigest: string; expectedSize?: number;
}) {
  const digest = driveDigest(input.bytes);
  const sizeOk = input.expectedSize === undefined || input.expectedSize === input.bytes.byteLength;
  return { ok: sizeOk && /^[0-9a-f]{64}$/i.test(input.expectedDigest) && digest === input.expectedDigest.toLowerCase(), digest, sizeBytes: input.bytes.byteLength };
}

/** Quota decision: every version counts, trashed included, and the
 * per-file cap applies before the business quota. */
export function driveQuotaCheck(input: { usedBytes: number; incomingBytes: number; quotaBytes?: number }) {
  const quota = input.quotaBytes ?? DRIVE_QUOTA_BYTES;
  const used = Math.max(0, Math.floor(input.usedBytes) || 0);
  const incoming = Math.floor(input.incomingBytes);
  if (!Number.isFinite(incoming) || incoming < 0) return { ok: false, reason: "invalid size", usedBytes: used, quotaBytes: quota, remainingBytes: Math.max(0, quota - used) };
  if (incoming > DRIVE_MAX_FILE_BYTES) return { ok: false, reason: "file exceeds the per-file cap", usedBytes: used, quotaBytes: quota, remainingBytes: Math.max(0, quota - used) };
  if (used + incoming > quota) return { ok: false, reason: "Drive quota exceeded", usedBytes: used, quotaBytes: quota, remainingBytes: Math.max(0, quota - used) };
  return { ok: true, reason: "within quota", usedBytes: used, quotaBytes: quota, remainingBytes: quota - used - incoming };
}

/** External share decision at download time. Revoke, trash, a
 * membership change, or the exact expiry moment each deny; a
 * previously downloaded copy is outside this check by definition. */
export function driveShareAccess(input: {
  share: { revokedAt: string; expiresAt: string };
  file: { trashedAt: string; entityId: string };
  now: string;
  memberEntityIds?: string[];
}) {
  const now = Date.parse(input.now);
  const expiry = Date.parse(input.share.expiresAt);
  if (input.share.revokedAt) return { allowed: false, reason: "share revoked" };
  if (input.file.trashedAt) return { allowed: false, reason: "file trashed" };
  if (!Number.isFinite(now) || !Number.isFinite(expiry) || now >= expiry) return { allowed: false, reason: "share expired" };
  if (input.memberEntityIds && !input.memberEntityIds.includes(input.file.entityId)) return { allowed: false, reason: "membership revoked" };
  return { allowed: true, reason: "share active" };
}

/** Reconcile metadata against storage object names after an
 * interrupted upload or a bucket restore: orphans are bytes with no
 * version row, missing are version rows with no bytes. */
export function reconcileDriveObjects(input: { versionStorageNames: string[]; storageObjectNames: string[] }) {
  const versions = new Set(input.versionStorageNames);
  const objects = new Set(input.storageObjectNames);
  const orphans = [...objects].filter((n) => !versions.has(n)).sort();
  const missing = [...versions].filter((n) => !objects.has(n)).sort();
  const duplicates = input.storageObjectNames.length - objects.size;
  return { ok: orphans.length === 0 && missing.length === 0 && duplicates === 0, orphans, missing, duplicates };
}
