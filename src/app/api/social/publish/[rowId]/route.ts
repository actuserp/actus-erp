// Publish-now endpoint used by the Social media UI and the scheduler.
// Reads the row from the Social media database (db_key
// 'marketing:social-media'), publishes through publishSocialPost, then
// writes the result back into the row's Status / Published link / Error
// cells.
//
// NOTE (Dec 8, 2026): Stream A owns src/lib/social-schema.ts, which was
// not present when this route was written. The column lookup below is a
// minimal local fallback: it resolves base columns by label through
// fullSchema from @/lib/crm-server and treats missing columns as empty.
// When social-schema lands, the coordinator can swap in ensureSocialSchema
// and the typed column accessors; this route's behavior stays the same.

import { getDb } from "@/lib/db";
import { fullSchema, jsonResponse, parseDbKey } from "@/lib/crm-server";
import { authJson, getSessionUser } from "@/lib/auth";
import { normalizeEntityTag } from "@/lib/company-access";
import { logSocialPublished } from "@/lib/audit";
import { publishSocialPost } from "@/lib/social";
import { decidePermission } from "@/lib/permission-matrix";

export const dynamic = "force-dynamic";

const DB_KEY = "marketing:social-media";

function colIndex(labels: string[], candidates: string[]): number {
  const wanted = new Set(candidates.map((c) => c.toLowerCase()));
  for (let i = 0; i < labels.length; i++) {
    if (wanted.has(labels[i].toLowerCase())) return i;
  }
  return -1;
}

function cellAt(cells: unknown[], idx: number): string {
  if (idx < 0 || idx >= cells.length) return "";
  const v = cells[idx];
  return typeof v === "string" ? v : v == null ? "" : String(v);
}

export async function POST(_request: Request, { params }: { params: Promise<{ rowId: string }> }) {
  // Session gate (Dec 10, 2026, auth gaps): publishing posts to the
  // company's public LinkedIn/Facebook accounts needs a signed-in
  // Active user. The middleware session check alone is not enough: it
  // only verifies a Supabase user exists, so a deactivated user (or a
  // Supabase user with no profile row) would still reach this handler.
  // Any Active role may publish; admin-only was not the UI's rule.
  const session = await getSessionUser(_request);
  if (!session) return authJson({ error: "Not signed in" }, 401);
  // A03 matrix: publishing is a records write; Viewer and
  // Contractor are read only even though any staff role may publish.
  if (!decidePermission({ role: session.role, action: "update", resource: "records", entityAllowed: true }).allowed) {
    return authJson({ error: "Your role is read only." }, 403);
  }
  const { rowId } = await params;
  const db = getDb();
  const parsed = await parseDbKey(db, DB_KEY);
  if (!parsed) {
    return jsonResponse({ ok: false, error: "The Social media database is not set up yet" }, 404);
  }
  const row = await db.prepare("SELECT id, cells FROM seed_rows WHERE db_key = ? AND id = ?").get(DB_KEY, rowId) as
    | { id: string; cells: string }
    | undefined;
  if (!row) {
    return jsonResponse({ ok: false, error: "Post not found" }, 404);
  }
  const labels = (await fullSchema(db, parsed)).map((c) => c.label ?? "");
  const cells = JSON.parse(row.cells) as unknown[];

  const idxStatus = colIndex(labels, ["status"]);
  const idxLink = colIndex(labels, ["published link", "published links", "post link", "link"]);
  const idxError = colIndex(labels, ["error"]);
  const idxEntity = colIndex(labels, ["entity"]);
  const linkedinText = cellAt(cells, colIndex(labels, ["linkedin text", "linkedin post", "linkedin copy", "linkedin"]));
  const facebookText = cellAt(cells, colIndex(labels, ["facebook text", "facebook post", "facebook copy", "facebook"]));
  const imagePath = cellAt(cells, colIndex(labels, ["image"]));
  const platformsRaw = cellAt(cells, colIndex(labels, ["platform", "platforms", "network", "networks"]));
  const platforms = platformsRaw
    .split(/[,;]/)
    .map((p) => p.trim())
    .filter(Boolean);

  if (!session.entities.includes(normalizeEntityTag(cellAt(cells, idxEntity)))) {
    return jsonResponse({ ok: false, error: "You do not have access to that business." }, 403);
  }
  const writeBack = async (status: string, link: string, error: string) => {
    const next = [...cells];
    const set = (idx: number, value: string) => {
      if (idx >= 0) {
        while (next.length <= idx) next.push("");
        next[idx] = value;
      }
    };
    set(idxStatus, status);
    set(idxLink, link);
    set(idxError, error);
    await db.prepare("UPDATE seed_rows SET cells = ? WHERE db_key = ? AND id = ?").run(JSON.stringify(next), DB_KEY, rowId);
  };

  const result = await publishSocialPost({
    rowId,
    linkedinText,
    facebookText,
    imagePath,
    platforms,
    entity: cellAt(cells, idxEntity),
  });
  if (!result.ok) {
    await writeBack("Failed", "", result.error);
    return jsonResponse({ ok: false, error: result.error });
  }
  const linksText = Object.entries(result.links)
    .map(([network, url]) => `${network}: ${url}`)
    .join(" · ");
  await writeBack("Published", linksText, "");
  // A successful publish is logged in the audit trail (Dec 10, 2026,
  // item 7). Best-effort: a failed entry never fails the publish. The
  // actor is the gated session above, never a fallback name.
  await logSocialPublished(db, session.name, rowId, Object.keys(result.links));
  return jsonResponse({ ok: true, links: result.links });
}
