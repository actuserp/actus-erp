// GET /api/drive/share/[token] - external Drive share download.
// The token is random, only its hash is stored, links expire and
// can be revoked, and a trashed file stops answering. Downloads
// count and land in the Drive audit log.
import { getDb } from "@/lib/db";
import { authJson } from "@/lib/auth";
import { driveTableError, recordShareDownload, resolveDriveShare } from "@/lib/drive";
import { downloadUpload } from "@/lib/uploads";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(_request: Request, context: { params: Promise<{ token: string }> }) {
  const { token } = await context.params;
  const db = getDb();
  try {
    const resolved = await resolveDriveShare(db, token);
    if (!resolved) return authJson({ error: "This share link has expired or was revoked." }, 404);
    const { share, file } = resolved;
    const found = await downloadUpload(file.storageName);
    if (!found) return authJson({ error: "The file bytes are missing from storage." }, 404);
    await recordShareDownload(db, share, file);
    const safeName = file.name.replace(/["\r\n]/g, "_");
    return new Response(new Uint8Array(found.bytes), {
      headers: {
        "Content-Type": file.contentType || found.contentType,
        "Content-Length": String(found.bytes.length),
        "Content-Disposition": `attachment; filename="${safeName}"`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (err) {
    return authJson({ error: driveTableError(err) }, 500);
  }
}
