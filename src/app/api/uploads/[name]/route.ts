import { getDb } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { downloadUpload } from "@/lib/uploads";
import {
  esignFileOwner,
  getUploadEntitlement,
  isPublicWebsiteMedia,
  signerMayDownload,
} from "@/lib/upload-entitlements";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Serve an uploaded file by name, with entitlement (audit Batch 1):
// website media is public; a private upload needs a signed-in
// profile assigned to its business; an e-sign original or signed
// PDF also opens for the signer holding that envelope's link token
// (?signer= or x-signing-token). Anything else is 401/403, and a
// name that does not exist is still a plain 404 for entitled
// callers. The name is validated inside downloadUpload, so
// traversal attempts 404.
export async function GET(request: Request, { params }: { params: Promise<{ name: string }> }) {
  const { name } = await params;
  const db = getDb();
  const signerToken =
    new URL(request.url).searchParams.get("signer") || request.headers.get("x-signing-token") || "";
  const publicMedia = await isPublicWebsiteMedia(db, name);
  if (!publicMedia) {
    const signerOk = signerToken ? await signerMayDownload(db, name, signerToken) : false;
    if (!signerOk) {
      const session = await getSessionUser(request);
      if (!session) return new Response("not signed in", { status: 401 });
      const entitlement = await getUploadEntitlement(db, name);
      const esignOwner = entitlement ? null : await esignFileOwner(db, name);
      const entity = entitlement?.entity ?? esignOwner?.entity ?? null;
      if (entity && !session.entities.includes(entity)) {
        return new Response("you do not have access to that business", { status: 403 });
      }
      // No entitlement and no envelope: a legacy upload. Signed-in
      // profiles only; new uploads always carry an entitlement.
    }
  }
  const file = await downloadUpload(name);
  if (!file) return new Response("not found", { status: 404 });
  return new Response(new Uint8Array(file.bytes), {
    headers: {
      "Content-Type": file.contentType,
      "Content-Disposition": 'inline; filename="' + name.replace(/"/g, "") + '"',
      ...(publicMedia ? {} : { "Cache-Control": "private, no-store" }),
    },
  });
}
