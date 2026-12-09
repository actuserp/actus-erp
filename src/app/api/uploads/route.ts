import { jsonResponse } from "@/lib/crm-server";
import { uploadToStorage } from "@/lib/uploads";
import crypto from "node:crypto";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Store one uploaded file in Supabase Storage (bucket `actus-uploads`)
// and return its download URL, served by GET /api/uploads/[name]. 10 MB
// limit. The file name is a random UUID plus the sanitized original
// name, so two uploads of the same file never collide.
export async function POST(request: Request) {
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return jsonResponse({ error: "multipart form required" }, 400);
  }
  const file = form.get("file");
  if (!file || typeof file === "string") return jsonResponse({ error: "file field required" }, 400);
  if (file.size > 10 * 1024 * 1024) return jsonResponse({ error: "file over 10 MB" }, 400);
  const safe = file.name.replace(/[^a-zA-Z0-9._-]+/g, "_").slice(0, 80) || "file";
  const name = crypto.randomUUID() + "-" + safe;
  const buf = Buffer.from(await file.arrayBuffer());
  try {
    await uploadToStorage(name, buf);
  } catch (err) {
    return jsonResponse({ error: err instanceof Error ? err.message : "Upload failed." }, 500);
  }
  return jsonResponse({ ok: true, url: "/api/uploads/" + name });
}
