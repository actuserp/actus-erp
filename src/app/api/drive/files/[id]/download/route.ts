// GET /api/drive/files/[id]/download?entity=&version=&inline=1
// Streams one Drive file version to a signed-in user who can open
// the business and see Drive. inline=1 serves image and PDF
// previews in the page; anything else downloads as an attachment.
// Every download lands in the Drive audit log.
import { getDb } from "@/lib/db";
import { authJson, getSessionUser } from "@/lib/auth";
import { isItemVisible } from "@/lib/visibility";
import { resolveEntity } from "@/lib/ai";
import { driveTableError, getDriveFile, listDriveVersions, logDriveEvent } from "@/lib/drive";
import {
  canUseConnection,
  downloadRemoteFile,
  getDriveConnection,
  getDriveProviderPolicy,
  getRemoteFile,
} from "@/lib/drive-providers";
import { downloadUpload } from "@/lib/uploads";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const INLINE_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/avif",
  "application/pdf",
  "text/plain",
]);

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const session = await getSessionUser(request);
  if (!session) return authJson({ error: "Not signed in" }, 401);
  const { id } = await context.params;
  const url = new URL(request.url);
  const entity = resolveEntity(session, url.searchParams.get("entity"));
  const db = getDb();
  if (!(await isItemVisible(db, entity, "drive", session.role, session.userId))) {
    return authJson({ error: "Drive is not visible for your role." }, 403);
  }
  try {
    const file = await getDriveFile(db, entity, id, session.userId);
    if (!file) return authJson({ error: "File not found in this business." }, 404);
    if (file.provider !== "actus") {
      // Linked Google Drive / OneDrive file: bytes stream from the
      // provider through the connection this viewer may use. A
      // user-scope connection never serves another person's file.
      const conn = await getDriveConnection(db, entity, file.connectionId);
      if (!conn || !canUseConnection(conn, { entityId: entity, userId: session.userId })) {
        return authJson({ error: "That drive connection needs reconnecting before this file can download." }, 403);
      }
      const policy = await getDriveProviderPolicy(db, entity);
      if (!(conn.provider === "google" ? policy.googleEnabled : policy.microsoftEnabled)) {
        return authJson({ error: "An Admin has switched that provider off for this business." }, 403);
      }
      const remote = await getRemoteFile(db, conn, file.remoteId);
      const downloaded = await downloadRemoteFile(db, conn, remote);
      await logDriveEvent(db, entity, file.id, "downloaded-" + file.provider, session.name, file.name);
      const inlineExternal = url.searchParams.get("inline") === "1" && INLINE_TYPES.has(downloaded.contentType);
      const safeExternalName = downloaded.name.replace(/["\r\n]/g, "_");
      return new Response(new Uint8Array(downloaded.bytes), {
        headers: {
          "Content-Type": downloaded.contentType || "application/octet-stream",
          "Content-Length": String(downloaded.bytes.length),
          "Content-Disposition": `${inlineExternal ? "inline" : "attachment"}; filename="${safeExternalName}"`,
          "Cache-Control": "private, no-store",
          "X-Content-Type-Options": "nosniff",
        },
      });
    }
    const wantedVersion = Number(url.searchParams.get("version")) || file.currentVersion;
    let storageName = file.storageName;
    let contentType = file.contentType;
    if (wantedVersion !== file.currentVersion) {
      const versions = await listDriveVersions(db, entity, id);
      const version = versions.find((v) => v.version === wantedVersion);
      if (!version) return authJson({ error: "That version is not in Drive." }, 404);
      storageName = version.storageName;
      contentType = version.contentType;
    }
    const found = await downloadUpload(storageName);
    if (!found) return authJson({ error: "The file bytes are missing from storage." }, 404);
    await logDriveEvent(db, entity, file.id, "downloaded", session.name, `${file.name} v${wantedVersion}`);
    const inline = url.searchParams.get("inline") === "1" && INLINE_TYPES.has(contentType);
    const safeName = file.name.replace(/["\r\n]/g, "_");
    return new Response(new Uint8Array(found.bytes), {
      headers: {
        "Content-Type": contentType || found.contentType,
        "Content-Length": String(found.bytes.length),
        "Content-Disposition": `${inline ? "inline" : "attachment"}; filename="${safeName}"`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (err) {
    return authJson({ error: driveTableError(err) }, 500);
  }
}
