// Shared social publishing contract (Stream C implements against this).
//
// publishSocialPost is the single entry point for posting a row from the
// Social media database: it resolves the connected accounts, enforces the
// per-network character limits, publishes to each requested network, and
// returns per-network links. Text-only is the core path; image is optional.
// If Both is selected and one network has no connected account, the whole
// call fails before anything is posted, so a post never goes out to one
// network only. If an image upload fails, the whole post fails too: the
// post is never silently downgraded to text-only.

import fs from "node:fs";
import path from "node:path";
import { getDb } from "./db";
import { decryptToken } from "./social-crypto";
import { publishToLinkedIn } from "./social/linkedin";
import { publishToFacebook } from "./social/facebook";
import { readUploadBytes } from "./uploads";

export const LINKEDIN_CHAR_LIMIT = 3000;
export const FACEBOOK_CHAR_LIMIT = 63206;

export type SocialConnectionRow = {
  id: string;
  network: string;
  label: string;
  author_type: string | null;
  author_urn: string | null;
  page_id: string | null;
  encrypted_token: string;
  expires_at: string | null;
  created_at: string;
};

export async function listSocialConnections(): Promise<SocialConnectionRow[]> {
  const db = getDb();
  return await db
    .prepare("SELECT * FROM social_connections ORDER BY created_at ASC")
    .all() as SocialConnectionRow[];
}

async function connectionFor(network: string): Promise<SocialConnectionRow | undefined> {
  const rows = (await listSocialConnections()).filter((c) => c.network === network);
  // Facebook keeps two kinds of rows: the user-token row (no page_id, used
  // only to list Pages) and one row per Page. Publishing needs a Page row.
  if (network === "facebook") return rows.find((c) => c.page_id) ?? rows[0];
  return rows[0];
}

// Resolve an image reference to bytes. imagePath is either a public URL
// (fetched over HTTPS) or a file in Supabase Storage / the legacy uploads
// directories, given as a bare file name, an /api/uploads/{name} URL, or
// a relative path. Anything that cannot be resolved fails with a clear error.
async function resolveImage(imagePath: string): Promise<{ buffer: Buffer; filename: string }> {
  if (/^https?:\/\//i.test(imagePath)) {
    const res = await fetch(imagePath);
    if (!res.ok) throw new Error(`Could not download the image from ${imagePath} (${res.status})`);
    const buffer = Buffer.from(await res.arrayBuffer());
    if (buffer.length === 0) throw new Error(`The image at ${imagePath} is empty`);
    return { buffer, filename: path.basename(new URL(imagePath).pathname) || "image.jpg" };
  }
  const name = imagePath.replace(/^\/api\/uploads\//, "");
  const fromUploads = await readUploadBytes(path.basename(name));
  if (fromUploads) {
    return { buffer: fromUploads, filename: path.basename(name) };
  }
  // Relative path under the project (e.g. public/uploads/name.jpg), kept
  // inside the project so a traversal cannot escape it.
  const candidate = path.resolve(process.cwd(), name);
  if (candidate.startsWith(process.cwd() + path.sep) && fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
    return { buffer: fs.readFileSync(candidate), filename: path.basename(candidate) };
  }
  throw new Error(`Could not find the image "${imagePath}". Upload it again or remove it from the post.`);
}

export async function publishSocialPost(post: {
  rowId: string;
  linkedinText: string;
  facebookText: string;
  imagePath: string;
  platforms: string[];
  entity: string;
}): Promise<{ ok: true; links: Record<string, string> } | { ok: false; error: string }> {
  const wantsLinkedIn = post.platforms.some((p) => p.toLowerCase().includes("linkedin"));
  const wantsFacebook = post.platforms.some((p) => p.toLowerCase().includes("facebook"));
  if (!wantsLinkedIn && !wantsFacebook) {
    return { ok: false, error: "Pick LinkedIn, Facebook, or Both before publishing" };
  }
  if (wantsLinkedIn && post.linkedinText.length > LINKEDIN_CHAR_LIMIT) {
    return { ok: false, error: `LinkedIn posts are limited to ${LINKEDIN_CHAR_LIMIT} characters` };
  }
  if (wantsFacebook && post.facebookText.length > FACEBOOK_CHAR_LIMIT) {
    return { ok: false, error: `Facebook posts are limited to ${FACEBOOK_CHAR_LIMIT} characters` };
  }

  // Resolve connections BEFORE posting anything, so a missing account
  // fails the whole call instead of posting to one network only.
  const linkedinConn = wantsLinkedIn ? await connectionFor("linkedin") : undefined;
  if (wantsLinkedIn && !linkedinConn) {
    return { ok: false, error: "Connect a LinkedIn account first" };
  }
  if (wantsLinkedIn && linkedinConn && !linkedinConn.author_urn) {
    return { ok: false, error: "Connect a LinkedIn account first" };
  }
  const facebookConn = wantsFacebook ? await connectionFor("facebook") : undefined;
  if (wantsFacebook && !facebookConn) {
    return { ok: false, error: "Connect a Facebook Page first" };
  }
  if (wantsFacebook && facebookConn && !facebookConn.page_id) {
    return { ok: false, error: "Pick a Facebook Page first" };
  }

  let image: { buffer: Buffer; filename: string } | undefined;
  if (post.imagePath.trim()) {
    try {
      image = await resolveImage(post.imagePath.trim());
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : "Could not load the image" };
    }
  }

  const links: Record<string, string> = {};
  try {
    if (wantsLinkedIn && linkedinConn) {
      const token = decryptToken(linkedinConn.encrypted_token);
      const result = await publishToLinkedIn({
        accessToken: token,
        authorUrn: linkedinConn.author_urn as string,
        text: post.linkedinText,
        imageBuffer: image?.buffer,
        imageFilename: image?.filename,
      });
      links.linkedin = result.postUrl;
    }
    if (wantsFacebook && facebookConn) {
      const token = decryptToken(facebookConn.encrypted_token);
      const result = await publishToFacebook({
        pageAccessToken: token,
        pageId: facebookConn.page_id as string,
        text: post.facebookText,
        imageBuffer: image?.buffer,
        imageFilename: image?.filename,
      });
      links.facebook = result.postUrl;
    }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Publishing failed" };
  }
  return { ok: true, links };
}
