// Uploaded files live in Supabase Storage (bucket `actus-uploads`,
// created by supabase/migrations/0003_storage.sql), not on disk: the app
// runs serverless, so a file written to data/uploads on one instance
// would not be there on the next request. A dynamic download route
// (GET /api/uploads/[name]) streams them back, with a legacy fallback to
// the on-disk locations for files uploaded before this change
// (data/uploads first, then public/uploads), read-only and best effort.
//
// Storage is server-side only: the service-role key bypasses bucket RLS,
// so no public bucket policy is needed. When SUPABASE_URL (or its
// NEXT_PUBLIC_SUPABASE_URL fallback) or SUPABASE_SERVICE_ROLE_KEY is not
// set (e.g. a checkout without env), uploads throw a clear error and
// downloads fall back to disk.

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import fs from "node:fs";
import path from "node:path";
import { supabaseUrl } from "./auth";

export const UPLOADS_BUCKET = "actus-uploads";

export function uploadsDir(): string {
  return path.join(process.cwd(), "data", "uploads");
}

export function legacyUploadsDir(): string {
  return path.join(process.cwd(), "public", "uploads");
}

const CONTENT_TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".avif": "image/avif",
  ".pdf": "application/pdf",
  ".webm": "video/webm",
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".txt": "text/plain",
  ".csv": "text/csv",
  ".json": "application/json",
  ".html": "text/html",
  ".doc": "application/msword",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xls": "application/vnd.ms-excel",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".zip": "application/zip",
};

export function contentTypeFor(name: string): string {
  return CONTENT_TYPES[path.extname(name).toLowerCase()] ?? "application/octet-stream";
}

// A storage object path is a bare file name: no directories, no
// traversal. Returns null for anything unsafe.
export function safeUploadName(name: string): string | null {
  if (!name || name !== path.basename(name) || name === "." || name === "..") return null;
  return name;
}

let storageClient: SupabaseClient | null | undefined;

export function storageConfigured(): boolean {
  return Boolean(supabaseUrl() && process.env.SUPABASE_SERVICE_ROLE_KEY);
}

function getStorageClient(): SupabaseClient | null {
  if (storageClient !== undefined) return storageClient;
  if (!storageConfigured()) {
    storageClient = null;
    return null;
  }
  storageClient = createClient(supabaseUrl() as string, process.env.SUPABASE_SERVICE_ROLE_KEY as string, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  return storageClient;
}

// Upload bytes to the bucket under a bare file name. Returns the object
// path (the name itself). Throws when Storage is not configured or the
// upload fails, so the caller can answer with a clear error.
export async function uploadToStorage(name: string, bytes: Buffer | Uint8Array, contentType?: string): Promise<string> {
  const safe = safeUploadName(name);
  if (!safe) throw new Error("Invalid file name: " + name);
  const client = getStorageClient();
  if (!client) {
    throw new Error(
      "Uploads need Supabase Storage: set SUPABASE_URL (or NEXT_PUBLIC_SUPABASE_URL) and SUPABASE_SERVICE_ROLE_KEY, then run the database migrations."
    );
  }
  const { error } = await client.storage
    .from(UPLOADS_BUCKET)
    .upload(safe, bytes as Buffer, { contentType: contentType ?? contentTypeFor(safe), upsert: true });
  if (error) throw new Error("Upload to storage failed: " + error.message);
  return safe;
}

// Upload under a name that does not collide: when the name is taken,
// append -1, -2, ... before the extension, the way the old disk upload
// did. Returns the name actually stored.
export async function uploadToStorageUnique(
  name: string,
  bytes: Buffer | Uint8Array,
  contentType?: string
): Promise<string> {
  const safe = safeUploadName(name);
  if (!safe) throw new Error("Invalid file name: " + name);
  const client = getStorageClient();
  if (!client) {
    throw new Error(
      "Uploads need Supabase Storage: set SUPABASE_URL (or NEXT_PUBLIC_SUPABASE_URL) and SUPABASE_SERVICE_ROLE_KEY, then run the database migrations."
    );
  }
  const ext = path.extname(safe);
  const base = path.basename(safe, ext);
  let candidate = safe;
  for (let n = 0; n < 100; n++) {
    const { error } = await client.storage
      .from(UPLOADS_BUCKET)
      .upload(candidate, bytes as Buffer, { contentType: contentType ?? contentTypeFor(candidate), upsert: false });
    if (!error) return candidate;
    // Anything other than "already exists" is a real failure.
    if (!/already exists|duplicate/i.test(error.message)) {
      throw new Error("Upload to storage failed: " + error.message);
    }
    candidate = base + "-" + (n + 1) + ext;
  }
  throw new Error("Could not find a free file name for " + name);
}

// Actus Drive (Dec 18, 2026): a signed upload URL so the browser
// sends large files straight to Storage instead of through a
// serverless function. The server mints the URL for one exact
// object name after its own permission, size, and quota checks;
// the browser PUTs the bytes to the returned URL with the token.
// Returns null when Storage is not configured, so the caller can
// fall back to the server upload path or say so plainly.
export async function createSignedUpload(
  name: string
): Promise<{ signedUrl: string; token: string; path: string } | null> {
  const safe = safeUploadName(name);
  if (!safe) throw new Error("Invalid file name: " + name);
  const client = getStorageClient();
  if (!client) return null;
  const { data, error } = await client.storage.from(UPLOADS_BUCKET).createSignedUploadUrl(safe);
  if (error || !data) throw new Error("Could not start the upload: " + (error?.message ?? "storage refused"));
  return { signedUrl: data.signedUrl, token: data.token, path: data.path };
}

// Size and content type of one stored object, or null when it is
// not there. Drive uses this to confirm a signed upload landed and
// to meter the real bytes against the quota, never the size the
// browser claimed.
export async function storageObjectInfo(
  name: string
): Promise<{ sizeBytes: number; contentType: string } | null> {
  const safe = safeUploadName(name);
  if (!safe) return null;
  const client = getStorageClient();
  if (!client) return null;
  const { data, error } = await client.storage.from(UPLOADS_BUCKET).list("", { search: safe, limit: 100 });
  if (error || !data) return null;
  const found = data.find((item) => item.name === safe);
  if (!found) return null;
  const meta = (found.metadata ?? {}) as { size?: number; mimetype?: string };
  return {
    sizeBytes: Number(meta.size) || 0,
    contentType: typeof meta.mimetype === "string" && meta.mimetype ? meta.mimetype : contentTypeFor(safe),
  };
}

// Remove one object from the bucket. Best effort for Drive purge:
// a missing object is already the desired end state.
export async function deleteFromStorage(name: string): Promise<void> {
  const safe = safeUploadName(name);
  if (!safe) return;
  const client = getStorageClient();
  if (!client) return;
  await client.storage.from(UPLOADS_BUCKET).remove([safe]);
}

// Download one object from the bucket, or null when it is not there.
export async function downloadFromStorage(name: string): Promise<{ bytes: Buffer; contentType: string } | null> {
  const safe = safeUploadName(name);
  if (!safe) return null;
  const client = getStorageClient();
  if (!client) return null;
  const { data, error } = await client.storage.from(UPLOADS_BUCKET).download(safe);
  if (error || !data) return null;
  return { bytes: Buffer.from(await data.arrayBuffer()), contentType: data.type || contentTypeFor(safe) };
}

// Resolve an uploaded file name to an on-disk path, or null when the name
// is unsafe or the file does not exist. Traversal is rejected outright:
// the name must be a bare file name, and the resolved path must stay
// inside the uploads directory. New uploads are checked first; the legacy
// public/uploads directory is the fallback for pre-fix files.
export function resolveUploadPath(name: string): string | null {
  if (!name || name !== path.basename(name) || name === "." || name === "..") return null;
  for (const dir of [uploadsDir(), legacyUploadsDir()]) {
    const resolved = path.resolve(dir, name);
    if (!resolved.startsWith(path.resolve(dir) + path.sep)) continue;
    try {
      if (fs.statSync(resolved).isFile()) return resolved;
    } catch {
      // Not in this directory; try the next one.
    }
  }
  return null;
}

// Read an uploaded file's bytes wherever it lives: Storage first, then
// the on-disk locations, for files uploaded before the Storage move.
// Returns null when the file is nowhere to be found.
export async function readUploadBytes(name: string): Promise<Buffer | null> {
  const fromStorage = await downloadFromStorage(name);
  if (fromStorage) return fromStorage.bytes;
  const diskPath = resolveUploadPath(name);
  if (!diskPath) return null;
  try {
    return fs.readFileSync(diskPath);
  } catch {
    return null;
  }
}

// Download an uploaded file with its content type, Storage first, then
// disk. Used by GET /api/uploads/[name].
export async function downloadUpload(name: string): Promise<{ bytes: Buffer; contentType: string } | null> {
  const fromStorage = await downloadFromStorage(name);
  if (fromStorage) return fromStorage;
  const diskPath = resolveUploadPath(name);
  if (!diskPath) return null;
  try {
    return { bytes: fs.readFileSync(diskPath), contentType: contentTypeFor(name) };
  } catch {
    return null;
  }
}
