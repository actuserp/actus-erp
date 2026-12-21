// Drive provider connections API (Dec 21, 2026).
// GET  /api/drive/connections?entity=
//   Providers, Admin policy, and the connections this viewer may
//   see (their own user connections plus business connections).
//   Tokens never leave the server, encrypted or otherwise.
// POST /api/drive/connections { action, ... }
//   start: begin OAuth, returns the provider authorize URL.
//   disconnect: revoke where possible, delete tokens, keep records.
//   set-policy: Admin switches Google/Microsoft on or off.
//   list-remote: files Actus can see on one connection.
//   link-remote: link a provider file to Drive (link only, no bytes).
//   import-remote: copy a provider file into Actus Drive (quota).
//   export-file: copy an Actus Drive file out to the provider.
// POST multipart { file, entity, connectionId, expectedProvider }
//   upload-remote: upload bytes to the provider and link the result.
// Every call is session gated, scoped to a business the caller can
// open, and checked against Drive visibility. Writes need a writing
// role; Viewer and Contractor read only on every provider.
import crypto from "node:crypto";
import { getDb } from "@/lib/db";
import { authJson, getSessionUser, type SessionUser } from "@/lib/auth";
import { isItemVisible } from "@/lib/visibility";
import { resolveEntity } from "@/lib/ai";
import {
  DRIVE_MAX_FILE_BYTES,
  DRIVE_QUOTA_BYTES,
  cleanDriveName,
  createDriveFile,
  createExternalDriveFile,
  driveCanWrite,
  driveStorageName,
  driveTableError,
  driveUsageBytes,
  getDriveFile,
  isDriveStorageReferenced,
  logDriveEvent,
} from "@/lib/drive";
import {
  DRIVE_PROVIDERS,
  canReceivePickerToken,
  canUseConnection,
  connectionAccessToken,
  detectConflict,
  disconnectDriveConnection,
  downloadRemoteFile,
  expectedProviderMatches,
  getDriveConnection,
  getDriveProviderPolicy,
  getRemoteFile,
  isExternalProvider,
  listDriveConnections,
  listRemoteFiles,
  providerConfigured,
  publicConnection,
  setDriveProviderPolicy,
  startDriveConnect,
  uploadRemoteFile,
  validateProviderChoice,
  type DriveConnection,
} from "@/lib/drive-providers";
import { contentTypeFor, deleteFromStorage, downloadUpload, uploadToStorage } from "@/lib/uploads";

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

function isResponse<T>(value: T | Response): value is Response {
  return value instanceof Response;
}

function driveCallbackUri(request: Request): string {
  const base = (process.env.ACTUS_BASE_URL || "").trim().replace(/\/$/, "");
  const origin = base || new URL(request.url).origin;
  return origin + "/api/drive/connections/callback";
}

async function usableConnection(
  entity: string,
  session: SessionUser,
  connectionId: string
): Promise<DriveConnection | Response> {
  const db = getDb();
  const conn = await getDriveConnection(db, entity, connectionId);
  if (!conn) return authJson({ error: "That drive connection is not in this business." }, 404);
  if (!canUseConnection(conn, { entityId: entity, userId: session.userId })) {
    return authJson(
      {
        error:
          conn.state !== "connected"
            ? DRIVE_PROVIDERS[conn.provider].label + " needs reconnecting before files can load."
            : "That drive connection belongs to another person in this business.",
      },
      403
    );
  }
  const policy = await getDriveProviderPolicy(db, entity);
  const allowed = conn.provider === "google" ? policy.googleEnabled : policy.microsoftEnabled;
  if (!allowed) {
    return authJson({ error: "An Admin has switched that provider off for this business." }, 403);
  }
  return conn;
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  const gated = await gate(request, url.searchParams.get("entity"), false);
  if (isResponse(gated)) return gated;
  const { session, entity } = gated;
  const db = getDb();
  try {
    const [policy, connections] = await Promise.all([
      getDriveProviderPolicy(db, entity),
      listDriveConnections(db, entity, session.userId).catch(() => [] as DriveConnection[]),
    ]);
    return authJson({
      entity,
      canWrite: driveCanWrite(session.role),
      isAdmin: session.role === "Admin",
      policy,
      providers: [
        { id: "actus", label: "Actus Drive", configured: true, allowed: true },
        {
          id: "google",
          label: "Google Drive",
          configured: providerConfigured("google"),
          allowed: policy.googleEnabled,
        },
        {
          id: "microsoft",
          label: "Microsoft OneDrive",
          configured: providerConfigured("microsoft"),
          allowed: policy.microsoftEnabled,
        },
      ],
      connections: connections.map(publicConnection),
      googlePicker: {
        apiKey: (process.env.NEXT_PUBLIC_GOOGLE_PICKER_API_KEY || "").trim(),
        appId: (process.env.NEXT_PUBLIC_GOOGLE_PICKER_APP_ID || "").trim(),
      },
      callbackUri: driveCallbackUri(request),
    });
  } catch (err) {
    return authJson({ error: driveTableError(err) }, 500);
  }
}

async function importRemote(entity: string, session: SessionUser, conn: DriveConnection, remoteId: string) {
  const db = getDb();
  const remote = await getRemoteFile(db, conn, remoteId);
  if (remote.isFolder) return authJson({ error: "Folders cannot be imported. Pick a file." }, 400);
  if (remote.sizeBytes > DRIVE_MAX_FILE_BYTES) {
    return authJson({ error: "Files can be up to 100 MB each in Actus Drive." }, 400);
  }
  const downloaded = await downloadRemoteFile(db, conn, remote);
  if (downloaded.bytes.length <= 0 || downloaded.bytes.length > DRIVE_MAX_FILE_BYTES) {
    return authJson({ error: "That file is empty or over the 100 MB Actus Drive limit." }, 400);
  }
  const used = await driveUsageBytes(db, entity);
  if (used + downloaded.bytes.length > DRIVE_QUOTA_BYTES) {
    return authJson(
      { error: "This business has used its included 10 GB of Actus Drive storage. Purge trashed files, then try again." },
      413
    );
  }
  const name = cleanDriveName(downloaded.name) || cleanDriveName(remote.name) || "Imported file";
  const fileId = "dfile-" + crypto.randomBytes(8).toString("hex");
  const storageName = driveStorageName(fileId, 1, name);
  await uploadToStorage(storageName, downloaded.bytes, downloaded.contentType || contentTypeFor(name));
  try {
    const file = await createDriveFile(
      db,
      entity,
      {
        folderId: "",
        name,
        storageName,
        contentType: downloaded.contentType || contentTypeFor(name),
        sizeBytes: downloaded.bytes.length,
        ownerId: session.userId,
        ownerName: session.name,
      },
      fileId
    );
    await logDriveEvent(db, entity, file.id, "imported-" + conn.provider, session.name, name);
    return authJson({ file });
  } catch (err) {
    if (!(await isDriveStorageReferenced(db, storageName).catch(() => true))) await deleteFromStorage(storageName).catch(() => undefined);
    throw err;
  }
}

export async function POST(request: Request) {
  const contentType = request.headers.get("content-type") || "";
  if (contentType.includes("multipart/form-data")) {
    return uploadRemote(request);
  }
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return authJson({ error: "Invalid JSON body" }, 400);
  }
  const action = typeof body.action === "string" ? body.action : "";
  const gated = await gate(
    request,
    typeof body.entity === "string" ? body.entity : null,
    action !== "list-remote"
  );
  if (isResponse(gated)) return gated;
  const { session, entity } = gated;
  const db = getDb();
  try {
    switch (action) {
      case "start": {
        const policy = await getDriveProviderPolicy(db, entity);
        const choice = validateProviderChoice({
          provider: body.provider,
          scope: body.scope ?? "user",
          role: session.role,
          policy,
        });
        if (!choice.ok || !isExternalProvider(body.provider)) {
          return authJson({ error: choice.errors[0] || "Pick a provider to connect." }, 400);
        }
        const { authorizeUrl } = await startDriveConnect(db, {
          entityId: entity,
          userId: session.userId,
          userName: session.name,
          provider: body.provider,
          scope: body.scope === "business" ? "business" : "user",
          redirectUri: driveCallbackUri(request),
        });
        return authJson({ authorizeUrl });
      }
      case "disconnect": {
        const connectionId = typeof body.connectionId === "string" ? body.connectionId : "";
        const conn = await getDriveConnection(db, entity, connectionId);
        if (!conn) return authJson({ error: "That drive connection is not in this business." }, 404);
        const mine = conn.ownerUserId === session.userId;
        if (!mine && session.role !== "Admin") {
          return authJson({ error: "Only the person who connected this drive, or an Admin, can disconnect it." }, 403);
        }
        await disconnectDriveConnection(db, conn, session.name);
        return authJson({ disconnected: true });
      }
      case "set-policy": {
        if (session.role !== "Admin") {
          return authJson({ error: "Only an Admin can change which drive providers this business allows." }, 403);
        }
        const policy = await setDriveProviderPolicy(
          db,
          entity,
          { googleEnabled: body.googleEnabled !== false, microsoftEnabled: body.microsoftEnabled !== false },
          session.name
        );
        return authJson({ policy });
      }
      case "picker-token": {
        const conn = await usableConnection(entity, session, typeof body.connectionId === "string" ? body.connectionId : "");
        if (isResponse(conn)) return conn;
        if (conn.provider !== "google") return authJson({ error: "The file picker is for Google Drive connections." }, 400);
        // The Picker needs a raw access token in the browser, so it
        // goes to the person who connected this drive only. Other
        // writers may use a business connection through Actus, and
        // never receive the connecting Admin's token.
        if (!canReceivePickerToken(conn, session.userId)) {
          return authJson(
            { error: "Only the person who connected this Google Drive can pick files from it. Ask them to pick or link the file, or connect your own Google Drive." },
            403
          );
        }
        if (!(process.env.NEXT_PUBLIC_GOOGLE_PICKER_API_KEY || "").trim() || !(process.env.NEXT_PUBLIC_GOOGLE_PICKER_APP_ID || "").trim()) {
          return authJson({ error: "Google Picker is not configured on this install yet. An Admin adds the Picker API key and app ID to the server environment." }, 400);
        }
        // Short-lived access token only, for the Picker in this
        // authorized user's browser. Refresh tokens never leave.
        const accessToken = await connectionAccessToken(db, conn);
        return authJson({ accessToken, expiresAt: conn.accessTokenExpiresAt });
      }
      case "list-remote": {
        const conn = await usableConnection(entity, session, typeof body.connectionId === "string" ? body.connectionId : "");
        if (isResponse(conn)) return conn;
        const files = await listRemoteFiles(db, conn);
        return authJson({ files });
      }
      case "link-remote": {
        const conn = await usableConnection(entity, session, typeof body.connectionId === "string" ? body.connectionId : "");
        if (isResponse(conn)) return conn;
        const remoteId = typeof body.remoteId === "string" ? body.remoteId : "";
        if (!remoteId) return authJson({ error: "Pick a file to link." }, 400);
        const remote = await getRemoteFile(db, conn, remoteId);
        if (remote.isFolder) return authJson({ error: "Folders cannot be linked. Pick a file." }, 400);
        const file = await createExternalDriveFile(db, entity, {
          provider: conn.provider,
          connectionId: conn.id,
          remoteId: remote.remoteId,
          remoteVersion: remote.remoteVersion,
          remoteModifiedAt: remote.remoteModifiedAt,
          webUrl: remote.webUrl,
          name: cleanDriveName(remote.name) || "Linked file",
          contentType: remote.contentType,
          sizeBytes: remote.sizeBytes,
          ownerId: session.userId,
          ownerName: session.name,
        });
        return authJson({ file });
      }
      case "import-remote": {
        const conn = await usableConnection(entity, session, typeof body.connectionId === "string" ? body.connectionId : "");
        if (isResponse(conn)) return conn;
        const remoteId = typeof body.remoteId === "string" ? body.remoteId : "";
        if (!remoteId) return authJson({ error: "Pick a file to import." }, 400);
        return importRemote(entity, session, conn, remoteId);
      }
      case "export-file": {
        const conn = await usableConnection(entity, session, typeof body.connectionId === "string" ? body.connectionId : "");
        if (isResponse(conn)) return conn;
        const fileId = typeof body.fileId === "string" ? body.fileId : "";
        const file = await getDriveFile(db, entity, fileId, session.userId);
        if (!file || file.trashedAt) return authJson({ error: "File not found in this business." }, 404);
        if (file.provider !== "actus") {
          return authJson({ error: "That file already lives with a provider. Import a copy first to export it elsewhere." }, 400);
        }
        // Conflict check: a linked record for this connection whose
        // remote version moved stops the export instead of guessing.
        const found = await downloadUpload(file.storageName);
        if (!found) return authJson({ error: "The file bytes are missing from storage." }, 404);
        const remote = await uploadRemoteFile(db, conn, {
          name: file.name,
          contentType: file.contentType || found.contentType,
          bytes: found.bytes,
        });
        const linked = await createExternalDriveFile(db, entity, {
          provider: conn.provider,
          connectionId: conn.id,
          remoteId: remote.remoteId,
          remoteVersion: remote.remoteVersion,
          remoteModifiedAt: remote.remoteModifiedAt,
          webUrl: remote.webUrl,
          name: cleanDriveName(remote.name) || file.name,
          contentType: remote.contentType || file.contentType,
          sizeBytes: remote.sizeBytes || found.bytes.length,
          ownerId: session.userId,
          ownerName: session.name,
          linkKind: file.linkKind,
          linkId: file.linkId,
          linkLabel: file.linkLabel,
        });
        await logDriveEvent(db, entity, linked.id, "exported-" + conn.provider, session.name, file.name);
        return authJson({ file: linked, remote });
      }
      case "check-remote": {
        const conn = await usableConnection(entity, session, typeof body.connectionId === "string" ? body.connectionId : "");
        if (isResponse(conn)) return conn;
        const fileId = typeof body.fileId === "string" ? body.fileId : "";
        const file = await getDriveFile(db, entity, fileId, session.userId);
        if (!file || file.provider === "actus" || file.connectionId !== conn.id) {
          return authJson({ error: "That linked file is not on this connection." }, 404);
        }
        const remote = await getRemoteFile(db, conn, file.remoteId);
        return authJson({ remote, conflict: detectConflict(file, remote) });
      }
      default:
        return authJson({ error: "Unknown drive connection action." }, 400);
    }
  } catch (err) {
    return authJson({ error: driveTableError(err) }, 500);
  }
}

async function uploadRemote(request: Request) {
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return authJson({ error: "Expected a file upload." }, 400);
  }
  const gated = await gate(
    request,
    typeof form.get("entity") === "string" ? (form.get("entity") as string) : null,
    true
  );
  if (isResponse(gated)) return gated;
  const { session, entity } = gated;
  const db = getDb();
  const upload = form.get("file");
  if (!(upload instanceof File)) return authJson({ error: "Pick a file to upload." }, 400);
  const name = cleanDriveName(upload.name);
  if (!name) return authJson({ error: "Give the file a name." }, 400);
  if (upload.size <= 0 || upload.size > DRIVE_MAX_FILE_BYTES) {
    return authJson({ error: "Files can be up to 100 MB each." }, 400);
  }
  try {
    const conn = await usableConnection(
      entity,
      session,
      typeof form.get("connectionId") === "string" ? (form.get("connectionId") as string) : ""
    );
    if (isResponse(conn)) return conn;
    // The client names the provider tab the user saw. If the
    // selected connection belongs to another provider (stale tab
    // selection), refuse instead of uploading to the wrong drive.
    if (!expectedProviderMatches(conn.provider, form.get("expectedProvider"))) {
      return authJson(
        { error: "That upload was aimed at a different drive provider than the selected connection. Pick the connection again, then upload." },
        409
      );
    }
    const bytes = Buffer.from(await upload.arrayBuffer());
    const remote = await uploadRemoteFile(db, conn, {
      name,
      contentType: upload.type || contentTypeFor(name),
      bytes,
    });
    const file = await createExternalDriveFile(db, entity, {
      provider: conn.provider,
      connectionId: conn.id,
      remoteId: remote.remoteId,
      remoteVersion: remote.remoteVersion,
      remoteModifiedAt: remote.remoteModifiedAt,
      webUrl: remote.webUrl,
      name: cleanDriveName(remote.name) || name,
      contentType: remote.contentType || upload.type || contentTypeFor(name),
      sizeBytes: remote.sizeBytes || upload.size,
      ownerId: session.userId,
      ownerName: session.name,
    });
    await logDriveEvent(db, entity, file.id, "uploaded-" + conn.provider, session.name, file.name);
    return authJson({ file, remote });
  } catch (err) {
    return authJson({ error: driveTableError(err) }, 500);
  }
}
