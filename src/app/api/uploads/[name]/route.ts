import { downloadUpload } from "@/lib/uploads";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Serve an uploaded file by name: Supabase Storage first, with a
// read-only fallback to the on-disk locations (data/uploads, then
// public/uploads) for files uploaded before the storage move. The name
// is validated inside downloadUpload, so traversal attempts (../,
// absolute paths, nested paths) 404.
export async function GET(_request: Request, { params }: { params: Promise<{ name: string }> }) {
  const { name } = await params;
  const file = await downloadUpload(name);
  if (!file) return new Response("not found", { status: 404 });
  return new Response(new Uint8Array(file.bytes), {
    headers: {
      "Content-Type": file.contentType,
      "Content-Disposition": 'inline; filename="' + name.replace(/"/g, "") + '"',
    },
  });
}
