// Actus Drive API (Dec 18, 2026 collect item 2).
// GET  /api/drive?entity=&folderId=&search=&trashed=1
// POST /api/drive { action, ... } for folder and file operations,
// signed-upload start and finish, shares, and version uploads.
// Every call is session gated, scoped to a business the caller can
// open, and checked against the Drive visibility setting. Writes
// also need a writing role; Viewer and Contractor read only.
import crypto from "node:crypto";
import { getDb } from "@/lib/db";
import { authJson, getSessionUser, type SessionUser } from "@/lib/auth";
import { isItemVisible } from "@/lib/visibility";
import { resolveEntity } from "@/lib/ai";
import {
  DRIVE_LINK_KINDS,
  DRIVE_MAX_FILE_BYTES,
  DRIVE_QUOTA_BYTES,
  addDriveFileVersion,
  cleanDriveName,
  createDriveFile,
  createDriveFolder,
  createDriveShare,
  driveCanWrite,
  driveFolderMoveCreatesCycle,
  driveFolderPath,
  driveStorageName,
  driveTableError,
  driveUsageBytes,
  getDriveFile,
  getDriveFolder,
  isDriveStorageReferenced,
  isDriveStorageName,
  listDriveEvents,
  listDriveFiles,
  listDriveFolders,
  listDriveShares,
  listDriveVersions,
  logDriveEvent,
  purgeDriveFile,
  revokeDriveShare,
  updateDriveFile,
  updateDriveFolder,
  type DriveFile,
} from "@/lib/drive";
import {
  contentTypeFor,
  createSignedUpload,
  deleteFromStorage,
  storageConfigured,
  storageObjectInfo,
} from "@/lib/uploads";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Gate = { session: SessionUser; entity: string };

async function gate(request: Request, requestedEntity: string | null, write: boolean): Promise<Gate | Response> {
  const session = await getSessionUser(request);
  if (!session) return authJson({ error: "Not signed in" }, 401);
  const entity = resolveEntity(session, requestedEntity);
  const db = getDb();
  if (!(await isItemVisible(db, entity, "drive", session.role, session.userId))) {
    return authJson({ error: "Drive is not visible for your role." }, 403);
  }
  if (write && !driveCanWrite(session.role)) {
    return authJson({ error: "Your role can view and download files, and cannot change them." }, 403);
  }
  return { session, entity };
}

function isResponse(value: Gate | Response): value is Response {
  return value instanceof Response;
}

function linkFields(body: Record<string, unknown>): { linkKind: string; linkId: string; linkLabel: string } | null {
  const kind = typeof body.linkKind === "string" ? body.linkKind : "";
  if (!kind) return { linkKind: "", linkId: "", linkLabel: "" };
  if (!(DRIVE_LINK_KINDS as readonly string[]).includes(kind)) return null;
  const linkId = typeof body.linkId === "string" ? body.linkId.slice(0, 200) : "";
  if (!linkId) return null;
  return {
    linkKind: kind,
    linkId,
    linkLabel: typeof body.linkLabel === "string" ? body.linkLabel.slice(0, 200) : "",
  };
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  const gated = await gate(request, url.searchParams.get("entity"), false);
  if (isResponse(gated)) return gated;
  const { session, entity } = gated;
  const db = getDb();
  const trashed = url.searchParams.get("trashed") === "1";
  const folderId = url.searchParams.get("folderId") ?? "";
  const search = (url.searchParams.get("search") ?? "").slice(0, 100);
  const providerParam = url.searchParams.get("provider");
  const provider =
    providerParam === "google" || providerParam === "microsoft" || providerParam === "actus"
      ? providerParam
      : undefined;
  try {
    const [folders, allFolders, files, usageBytes, activity, pathParts] = await Promise.all([
      listDriveFolders(db, entity, { trashed }),
      listDriveFolders(db, entity),
      // Viewer scope keeps user-connection files private. On a
      // pre-0044 install the provider columns do not exist yet and
      // every file is an Actus Drive file, so fall back plainly.
      listDriveFiles(db, entity, {
        folderId: provider && provider !== "actus" ? undefined : folderId,
        trashed,
        search: search || undefined,
        provider,
        viewerUserId: session.userId,
      }).catch((err: unknown) => {
        const message = err instanceof Error ? err.message : String(err);
        if (!/relation .* does not exist|column .* does not exist|no such table/i.test(message)) throw err;
        return provider && provider !== "actus"
          ? []
          : listDriveFiles(db, entity, { folderId, trashed, search: search || undefined });
      }),
      driveUsageBytes(db, entity),
      // Activity is viewer-scoped for privacy. On error report it
      // unavailable; never retry without the viewer filter.
      listDriveEvents(db, entity, 30, session.userId)
        .then((events) => ({ events, eventsUnavailable: false }))
        .catch(() => ({ events: [] as Awaited<ReturnType<typeof listDriveEvents>>, eventsUnavailable: true })),
      folderId && !trashed ? driveFolderPath(db, entity, folderId) : Promise.resolve([]),
    ]);
    const visibleFolders = trashed || search ? folders : folders.filter((f) => f.parentId === folderId);
    return authJson({
      entity,
      provider: provider ?? "actus",
      folderId,
      path: pathParts,
      folders: visibleFolders,
      allFolders,
      files,
      usageBytes,
      quotaBytes: DRIVE_QUOTA_BYTES,
      maxFileBytes: DRIVE_MAX_FILE_BYTES,
      canWrite: driveCanWrite(session.role),
      storageConfigured: storageConfigured(),
      events: activity.events,
      eventsUnavailable: activity.eventsUnavailable,
    });
  } catch (err) {
    return authJson({ error: driveTableError(err) }, 500);
  }
}

async function checkQuota(db: ReturnType<typeof getDb>, entity: string, addBytes: number): Promise<string | null> {
  const used = await driveUsageBytes(db, entity);
  if (used + addBytes > DRIVE_QUOTA_BYTES) {
    return "This business has used its included 10 GB of Drive storage. Purge trashed files or ask about more storage, then try again.";
  }
  return null;
}

export async function POST(request: Request) {
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return authJson({ error: "Invalid JSON body" }, 400);
  }
  const gated = await gate(request, typeof body.entity === "string" ? body.entity : null, body.action !== "file-detail");
  if (isResponse(gated)) return gated;
  const { session, entity } = gated;
  const db = getDb();
  const action = typeof body.action === "string" ? body.action : "";
  const actor = session.name;
  try {
    switch (action) {
      case "create-folder": {
        const name = cleanDriveName(body.name);
        if (!name) return authJson({ error: "Give the folder a name." }, 400);
        const parentId = typeof body.parentId === "string" ? body.parentId : "";
        if (parentId && !(await getDriveFolder(db, entity, parentId))) {
          return authJson({ error: "That parent folder is not in this business." }, 400);
        }
        const folder = await createDriveFolder(db, entity, { parentId, name, createdBy: actor });
        return authJson({ folder });
      }
      case "rename-folder":
      case "move-folder":
      case "trash-folder":
      case "restore-folder": {
        const id = typeof body.id === "string" ? body.id : "";
        const folder = await getDriveFolder(db, entity, id);
        if (!folder) return authJson({ error: "Folder not found in this business." }, 404);
        if (action === "rename-folder") {
          const name = cleanDriveName(body.name);
          if (!name) return authJson({ error: "Give the folder a name." }, 400);
          return authJson({ folder: await updateDriveFolder(db, entity, id, { name }, actor) });
        }
        if (action === "move-folder") {
          const parentId = typeof body.parentId === "string" ? body.parentId : "";
          if (parentId && !(await getDriveFolder(db, entity, parentId))) {
            return authJson({ error: "That parent folder is not in this business." }, 400);
          }
          if (await driveFolderMoveCreatesCycle(db, entity, id, parentId)) {
            return authJson({ error: "A folder cannot move inside itself." }, 400);
          }
          return authJson({ folder: await updateDriveFolder(db, entity, id, { parentId }, actor) });
        }
        return authJson({
          folder: await updateDriveFolder(db, entity, id, { trashed: action === "trash-folder" }, actor),
        });
      }
      case "rename-file":
      case "move-file":
      case "trash-file":
      case "restore-file":
      case "link-file": {
        const id = typeof body.id === "string" ? body.id : "";
        const file = await getDriveFile(db, entity, id, session.userId);
        if (!file) return authJson({ error: "File not found in this business." }, 404);
        if (file.provider !== "actus" && (action === "rename-file" || action === "move-file")) {
          return authJson(
            { error: "That file lives with its provider. Rename or move it there; Actus keeps the link." },
            400
          );
        }
        if (action === "rename-file") {
          const name = cleanDriveName(body.name);
          if (!name) return authJson({ error: "Give the file a name." }, 400);
          return authJson({ file: await updateDriveFile(db, entity, id, { name }, actor) });
        }
        if (action === "move-file") {
          const folderId = typeof body.folderId === "string" ? body.folderId : "";
          if (folderId && !(await getDriveFolder(db, entity, folderId))) {
            return authJson({ error: "That folder is not in this business." }, 400);
          }
          return authJson({ file: await updateDriveFile(db, entity, id, { folderId }, actor) });
        }
        if (action === "link-file") {
          const link = linkFields(body);
          if (!link) return authJson({ error: "Pick a record to link, or clear the link." }, 400);
          return authJson({ file: await updateDriveFile(db, entity, id, link, actor) });
        }
        return authJson({
          file: await updateDriveFile(db, entity, id, { trashed: action === "trash-file" }, actor),
        });
      }
      case "purge-file": {
        const id = typeof body.id === "string" ? body.id : "";
        const storageNames = await purgeDriveFile(db, entity, id, actor, session.userId);
        if (!storageNames) return authJson({ error: "Only a trashed file can be purged." }, 400);
        for (const name of storageNames) await deleteFromStorage(name);
        return authJson({ purged: true });
      }
      case "upload-init": {
        const name = cleanDriveName(body.name);
        const sizeBytes = Number(body.sizeBytes) || 0;
        if (!name) return authJson({ error: "Give the file a name." }, 400);
        if (sizeBytes <= 0 || sizeBytes > DRIVE_MAX_FILE_BYTES) {
          return authJson({ error: "Files can be up to 100 MB each in Drive." }, 400);
        }
        const folderId = typeof body.folderId === "string" ? body.folderId : "";
        if (folderId && !(await getDriveFolder(db, entity, folderId))) {
          return authJson({ error: "That folder is not in this business." }, 400);
        }
        const quotaError = await checkQuota(db, entity, sizeBytes);
        if (quotaError) return authJson({ error: quotaError }, 413);
        const fileId = "dfile-" + crypto.randomBytes(8).toString("hex");
        const storageName = driveStorageName(fileId, 1, name);
        const signed = await createSignedUpload(storageName);
        if (!signed) return authJson({ mode: "server", fileId, storageName });
        return authJson({ mode: "signed", fileId, storageName, signedUrl: signed.signedUrl, token: signed.token });
      }
      case "upload-complete": {
        const name = cleanDriveName(body.name);
        const fileId = typeof body.fileId === "string" ? body.fileId : "";
        const storageName = typeof body.storageName === "string" ? body.storageName : "";
        if (!name || !fileId.startsWith("dfile-") || !isDriveStorageName(storageName) || !storageName.startsWith("drive-" + fileId + "-v1-")) {
          return authJson({ error: "That upload does not match a Drive upload start." }, 400);
        }
        if (await getDriveFile(db, entity, fileId, session.userId)) {
          return authJson({ error: "That upload was already finished." }, 409);
        }
        const folderId = typeof body.folderId === "string" ? body.folderId : "";
        if (folderId && !(await getDriveFolder(db, entity, folderId))) {
          return authJson({ error: "That folder is not in this business." }, 400);
        }
        const link = linkFields(body);
        if (!link) return authJson({ error: "Pick a record to link, or clear the link." }, 400);
        const info = await storageObjectInfo(storageName);
        if (!info || info.sizeBytes <= 0) {
          return authJson({ error: "The uploaded file did not land in storage. Try the upload again." }, 400);
        }
        if (info.sizeBytes > DRIVE_MAX_FILE_BYTES) {
          if (!(await isDriveStorageReferenced(db, storageName).catch(() => true))) await deleteFromStorage(storageName);
          return authJson({ error: "Files can be up to 100 MB each in Drive." }, 400);
        }
        const quotaError = await checkQuota(db, entity, info.sizeBytes);
        if (quotaError) {
          if (!(await isDriveStorageReferenced(db, storageName).catch(() => true))) await deleteFromStorage(storageName);
          return authJson({ error: quotaError }, 413);
        }
        let file;
        try {
          file = await createDriveFile(
            db,
            entity,
            {
              folderId,
              name,
              storageName,
              contentType: contentTypeFor(name),
              sizeBytes: info.sizeBytes,
              ownerId: session.userId,
              ownerName: actor,
              ...link,
            },
            fileId
          );
        } catch (err) {
          // Transactional quota check can fail after bytes landed;
          // remove the orphaned object before rethrowing.
          if (!(await isDriveStorageReferenced(db, storageName).catch(() => true))) await deleteFromStorage(storageName).catch(() => undefined);
          throw err;
        }
        return authJson({ file });
      }
      case "version-init": {
        const id = typeof body.id === "string" ? body.id : "";
        const file = await getDriveFile(db, entity, id, session.userId);
        if (!file || file.trashedAt) return authJson({ error: "File not found in this business." }, 404);
        if (file.provider !== "actus") {
          return authJson({ error: "Versions live with the provider for linked files. Import a copy to version it in Actus Drive." }, 400);
        }
        const sizeBytes = Number(body.sizeBytes) || 0;
        if (sizeBytes <= 0 || sizeBytes > DRIVE_MAX_FILE_BYTES) {
          return authJson({ error: "Files can be up to 100 MB each in Drive." }, 400);
        }
        const quotaError = await checkQuota(db, entity, sizeBytes);
        if (quotaError) return authJson({ error: quotaError }, 413);
        const storageName = driveStorageName(file.id, file.currentVersion + 1, file.name);
        const signed = await createSignedUpload(storageName);
        if (!signed) return authJson({ mode: "server", storageName });
        return authJson({ mode: "signed", storageName, signedUrl: signed.signedUrl, token: signed.token });
      }
      case "version-complete": {
        const id = typeof body.id === "string" ? body.id : "";
        const storageName = typeof body.storageName === "string" ? body.storageName : "";
        const file = await getDriveFile(db, entity, id, session.userId);
        if (!file || file.trashedAt) return authJson({ error: "File not found in this business." }, 404);
        if (file.provider !== "actus") {
          return authJson({ error: "Versions live with the provider for linked files." }, 400);
        }
        const expectedPrefix = "drive-" + file.id + "-v" + (file.currentVersion + 1) + "-";
        if (!isDriveStorageName(storageName) || !storageName.startsWith(expectedPrefix)) {
          return authJson({ error: "That upload does not match a Drive version start." }, 400);
        }
        const info = await storageObjectInfo(storageName);
        if (!info || info.sizeBytes <= 0) {
          return authJson({ error: "The uploaded file did not land in storage. Try the upload again." }, 400);
        }
        if (info.sizeBytes > DRIVE_MAX_FILE_BYTES) {
          if (!(await isDriveStorageReferenced(db, storageName).catch(() => true))) await deleteFromStorage(storageName);
          return authJson({ error: "Files can be up to 100 MB each in Drive." }, 400);
        }
        const quotaError = await checkQuota(db, entity, info.sizeBytes);
        if (quotaError) {
          if (!(await isDriveStorageReferenced(db, storageName).catch(() => true))) await deleteFromStorage(storageName);
          return authJson({ error: quotaError }, 413);
        }
        let updated;
        try {
          updated = await addDriveFileVersion(db, entity, file, {
            storageName,
            contentType: contentTypeFor(file.name),
            sizeBytes: info.sizeBytes,
            uploadedBy: actor,
          });
        } catch (err) {
          if (!(await isDriveStorageReferenced(db, storageName).catch(() => true))) await deleteFromStorage(storageName).catch(() => undefined);
          throw err;
        }
        return authJson({ file: updated });
      }
      case "file-detail": {
        const id = typeof body.id === "string" ? body.id : "";
        const file = await getDriveFile(db, entity, id, session.userId);
        if (!file) return authJson({ error: "File not found in this business." }, 404);
        const [versions, shares] = await Promise.all([
          listDriveVersions(db, entity, id),
          listDriveShares(db, entity, id),
        ]);
        return authJson({ file, versions, shares });
      }
      case "create-share": {
        const id = typeof body.id === "string" ? body.id : "";
        const file = await getDriveFile(db, entity, id, session.userId);
        if (!file || file.trashedAt) return authJson({ error: "File not found in this business." }, 404);
        if (file.provider !== "actus") {
          return authJson(
            { error: "Actus share links work for Actus Drive files. Share linked files from the provider, where its own permissions decide who can open them." },
            400
          );
        }
        const { share, token } = await createDriveShare(db, entity, file, {
          days: Number(body.days) || 7,
          createdBy: actor,
        });
        return authJson({ share, sharePath: "/api/drive/share/" + token });
      }
      case "revoke-share": {
        const id = typeof body.id === "string" ? body.id : "";
        const shareId = typeof body.shareId === "string" ? body.shareId : "";
        const revoked = await revokeDriveShare(db, entity, id, shareId, actor);
        if (!revoked) return authJson({ error: "That share link is already revoked or gone." }, 400);
        return authJson({ revoked: true });
      }
      default:
        return authJson({ error: "Unknown Drive action." }, 400);
    }
  } catch (err) {
    return authJson({ error: driveTableError(err) }, 500);
  }
}
