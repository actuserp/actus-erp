// POST /api/drive/upload - server-side Drive upload fallback.
// Signed browser-to-Storage uploads are the main path; this route
// covers installs where signed URLs are unavailable. Same session,
// business, visibility, role, size, and quota checks as the signed
// path. Form fields: file, entity, folderId, linkKind, linkId,
// linkLabel, fileId for a new version of an existing file, and
// expectedProvider: this route stores in Actus Drive only, so a
// mismatched expectation (stale provider tab) is refused.
import crypto from "node:crypto";
import { getDb } from "@/lib/db";
import { authJson, getSessionUser } from "@/lib/auth";
import { isItemVisible } from "@/lib/visibility";
import { resolveEntity } from "@/lib/ai";
import {
  DRIVE_LINK_KINDS,
  DRIVE_MAX_FILE_BYTES,
  DRIVE_QUOTA_BYTES,
  addDriveFileVersion,
  cleanDriveName,
  createDriveFile,
  driveCanWrite,
  driveStorageName,
  driveTableError,
  driveUsageBytes,
  getDriveFile,
  getDriveFolder,
  isDriveStorageReferenced,
} from "@/lib/drive";
import { expectedProviderMatches } from "@/lib/drive-providers";
import { contentTypeFor, deleteFromStorage, uploadToStorage } from "@/lib/uploads";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(request: Request) {
  const session = await getSessionUser(request);
  if (!session) return authJson({ error: "Not signed in" }, 401);
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return authJson({ error: "Expected a file upload." }, 400);
  }
  const entity = resolveEntity(session, typeof form.get("entity") === "string" ? (form.get("entity") as string) : null);
  const db = getDb();
  if (!(await isItemVisible(db, entity, "drive", session.role, session.userId))) {
    return authJson({ error: "Drive is not visible for your role." }, 403);
  }
  if (!driveCanWrite(session.role)) {
    return authJson({ error: "Your role can view and download files, and cannot change them." }, 403);
  }
  const expectedProvider = form.get("expectedProvider");
  if (expectedProvider !== null && !expectedProviderMatches("actus", expectedProvider)) {
    return authJson(
      { error: "That upload was aimed at a different drive provider than Actus Drive. Pick the connection again, then upload." },
      409
    );
  }
  const upload = form.get("file");
  if (!(upload instanceof File)) return authJson({ error: "Pick a file to upload." }, 400);
  const name = cleanDriveName(upload.name);
  if (!name) return authJson({ error: "Give the file a name." }, 400);
  if (upload.size <= 0 || upload.size > DRIVE_MAX_FILE_BYTES) {
    return authJson({ error: "Files can be up to 100 MB each in Drive." }, 400);
  }
  try {
    const used = await driveUsageBytes(db, entity);
    if (used + upload.size > DRIVE_QUOTA_BYTES) {
      return authJson(
        { error: "This business has used its included 10 GB of Drive storage. Purge trashed files or ask about more storage, then try again." },
        413
      );
    }
    const bytes = Buffer.from(await upload.arrayBuffer());
    const existingId = typeof form.get("fileId") === "string" ? (form.get("fileId") as string) : "";
    if (existingId) {
      const existing = await getDriveFile(db, entity, existingId, session.userId);
      if (!existing || existing.trashedAt) return authJson({ error: "File not found in this business." }, 404);
      const storageName = driveStorageName(existing.id, existing.currentVersion + 1, existing.name);
      await uploadToStorage(storageName, bytes, contentTypeFor(existing.name));
      let file;
      try {
        file = await addDriveFileVersion(db, entity, existing, {
          storageName,
          contentType: contentTypeFor(existing.name),
          sizeBytes: upload.size,
          uploadedBy: session.name,
        });
      } catch (err) {
        if (!(await isDriveStorageReferenced(db, storageName).catch(() => true))) await deleteFromStorage(storageName).catch(() => undefined);
        throw err;
      }
      return authJson({ file });
    }
    const folderId = typeof form.get("folderId") === "string" ? (form.get("folderId") as string) : "";
    if (folderId && !(await getDriveFolder(db, entity, folderId))) {
      return authJson({ error: "That folder is not in this business." }, 400);
    }
    const linkKind = typeof form.get("linkKind") === "string" ? (form.get("linkKind") as string) : "";
    const linkId = typeof form.get("linkId") === "string" ? (form.get("linkId") as string).slice(0, 200) : "";
    const linkLabel = typeof form.get("linkLabel") === "string" ? (form.get("linkLabel") as string).slice(0, 200) : "";
    if (linkKind && (!(DRIVE_LINK_KINDS as readonly string[]).includes(linkKind) || !linkId)) {
      return authJson({ error: "Pick a record to link, or clear the link." }, 400);
    }
    const fileId = "dfile-" + crypto.randomBytes(8).toString("hex");
    const storageName = driveStorageName(fileId, 1, name);
    await uploadToStorage(storageName, bytes, contentTypeFor(name));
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
          sizeBytes: upload.size,
          ownerId: session.userId,
          ownerName: session.name,
          linkKind,
          linkId,
          linkLabel,
        },
        fileId
      );
    } catch (err) {
      if (!(await isDriveStorageReferenced(db, storageName).catch(() => true))) await deleteFromStorage(storageName).catch(() => undefined);
      throw err;
    }
    return authJson({ file });
  } catch (err) {
    return authJson({ error: driveTableError(err) }, 500);
  }
}
