import { getDb } from "@/lib/db";
import { authJson, getSessionUser } from "@/lib/auth";
import { jsonResponse } from "@/lib/crm-server";
import { uploadToStorage } from "@/lib/uploads";
import { recordUploadEntitlement } from "@/lib/upload-entitlements";
import crypto from "node:crypto";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Store one private uploaded file in Supabase Storage (bucket
// `actus-uploads`) and return its download URL. Audit Batch 1:
// uploading needs a signed-in profile, the file is scoped to a
// business that profile is assigned to, and downloading it needs
// that business (see GET /api/uploads/[name]). Website media is the
// public path and goes through the media library instead. 10 MB cap.
export async function POST(request: Request) {
  const session = await getSessionUser(request);
  if (!session) return authJson({ error: "Not signed in" }, 401);
  if (session.role === "Viewer" || session.role === "Contractor") {
    return authJson({ error: "Your role can read files. Ask an Admin, Manager, or Staff teammate to upload." }, 403);
  }
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return jsonResponse({ error: "multipart form required" }, 400);
  }
  const file = form.get("file");
  if (!file || typeof file === "string") return jsonResponse({ error: "file field required" }, 400);
  if (file.size > 10 * 1024 * 1024) return jsonResponse({ error: "file over 10 MB" }, 400);
  const requested = form.get("entity");
  const entity = typeof requested === "string" && requested.trim() ? requested.trim() : session.defaultEntity;
  if (!session.entities.includes(entity)) {
    return authJson({ error: "You do not have access to that business." }, 403);
  }
  const safe = file.name.replace(/[^a-zA-Z0-9._-]+/g, "_").slice(0, 80) || "file";
  const name = "private-" + crypto.randomUUID() + "-" + safe;
  const buf = Buffer.from(await file.arrayBuffer());
  try {
    await uploadToStorage(name, buf);
  } catch (err) {
    return jsonResponse({ error: err instanceof Error ? err.message : "Upload failed." }, 500);
  }
  await recordUploadEntitlement(getDb(), { name, entity, ownerEmail: session.email, kind: "private" });
  return jsonResponse({ ok: true, url: "/api/uploads/" + name });
}
