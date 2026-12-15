// Website media library: list it, or upload a file.
// Upload needs a Bearer MCP token with the media scope. Accepts either a
// multipart form (file + optional alt) or JSON { filename, data, alt }
// where data is base64, matching the MCP upload_media tool. Files land in
// Supabase Storage (bucket `actus-uploads`) and are served by the dynamic
// download route (/api/uploads/<name>), never public/uploads.

import { getDb } from "@/lib/db";
import {
  listMedia,
  requireWebsiteAuth,
  uploadWebsiteMedia,
  websiteErrorResponse,
  WebsiteHttpError,
} from "@/lib/website";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const { requireWebsiteEditor } = await import("@/lib/website/access");
    const editor = await requireWebsiteEditor(getDb(), request, { scope: "read" });
    return Response.json({ media: await listMedia(getDb(), editor.entity) });
  } catch (err) {
    return websiteErrorResponse(err);
  }
}

export async function POST(request: Request) {
  try {
    const db = getDb();
    const auth = await requireWebsiteAuth(db, request, "media");
    const contentType = request.headers.get("content-type") ?? "";
    let filename = "";
    let bytes: Buffer;
    let alt = "";
    if (contentType.includes("multipart/form-data")) {
      const form = await request.formData();
      const file = form.get("file");
      if (!file || typeof file === "string") throw new WebsiteHttpError(400, "multipart upload needs a file field.");
      filename = file.name;
      bytes = Buffer.from(await file.arrayBuffer());
      const altField = form.get("alt");
      if (typeof altField === "string") alt = altField;
    } else {
      let body: Record<string, unknown>;
      try {
        body = (await request.json()) as Record<string, unknown>;
      } catch {
        throw new WebsiteHttpError(400, "send multipart form-data with a file, or JSON { filename, data, alt }.");
      }
      if (typeof body.filename !== "string" || typeof body.data !== "string") {
        throw new WebsiteHttpError(400, "JSON upload needs filename and data (base64).");
      }
      filename = body.filename;
      bytes = Buffer.from(body.data, "base64");
      if (typeof body.alt === "string") alt = body.alt;
    }
    const media = await uploadWebsiteMedia(db, { filename, bytes, alt }, auth);
    return Response.json({ media }, { status: 201 });
  } catch (err) {
    return websiteErrorResponse(err);
  }
}
