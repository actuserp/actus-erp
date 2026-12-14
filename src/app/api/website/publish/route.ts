// Publish / unpublish for website pages and posts.
// POST /api/website/publish { dbKey, id, action: "publish" | "unpublish" }
// Publish guards, so a bad publish fails loudly instead of shipping a
// broken public page:
//   - the row must exist and carry a non-empty, well-formed slug
//   - the Body must parse as Puck JSON (see src/lib/website/puck-data.ts)
//   - the slug must not already be live on another published page or post
//     (pages win a slug collision on the public route, so the second
//     record can never go live under the same slug)
// Unpublish just flips the status back to Draft. The generic record panel
// can also flip Status directly, but it skips these guards; the panel's
// Publish button calls this route. Slug changes themselves are handled by
// the cell route, which writes the redirect record.
import { getDb } from "@/lib/db";
import { jsonResponse, touchMeta } from "@/lib/crm-server";
import { parsePuckBody } from "@/lib/website/puck-data";
import { WEBSITE_DBS } from "@/lib/website/data";
import { requireWebsiteAdminAuth, websiteErrorResponse } from "@/lib/website";
import { getSessionUser } from "@/lib/auth";
import { resolveActingUser } from "@/lib/column-access";
import { actorName } from "@/lib/audit";

export const dynamic = "force-dynamic";

const PUBLISHABLE: Record<string, { statusIdx: number; slugIdx: number; bodyIdx: number }> = {
  [WEBSITE_DBS.pages]: { statusIdx: 3, slugIdx: 2, bodyIdx: 4 },
  [WEBSITE_DBS.posts]: { statusIdx: 5, slugIdx: 2, bodyIdx: 9 },
};

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export async function POST(request: Request) {
  // Publish/unpublish flips a page or post live, so it needs a token with
  // publish permission, or a same-origin request from the admin UI (the
  // record-panel Publish button in crm-app.js calls this with no token).
  try {
    await requireWebsiteAdminAuth(getDb(), request, "publish");
  } catch (err) {
    return websiteErrorResponse(err);
  }
  const body = (await request.json()) as { dbKey?: string; id?: string; action?: string; actor?: string };
  if (typeof body.dbKey !== "string" || typeof body.id !== "string" || typeof body.action !== "string") {
    return jsonResponse({ error: "dbKey, id and action required" }, 400);
  }
  const spec = PUBLISHABLE[body.dbKey];
  if (!spec) return jsonResponse({ error: "only website:pages and website:posts can be published here" }, 400);
  if (body.action !== "publish" && body.action !== "unpublish") {
    return jsonResponse({ error: "action must be publish or unpublish" }, 400);
  }
  const db = getDb();
  const row = await db.prepare("SELECT cells FROM seed_rows WHERE db_key = ? AND id = ?").get(body.dbKey, body.id) as
    | { cells: string }
    | undefined;
  if (!row) return jsonResponse({ error: "row not found" }, 404);
  const cells = JSON.parse(row.cells) as unknown[];
  const slug = String(cells[spec.slugIdx] ?? "");

  if (body.action === "publish") {
    if (!slug || !SLUG_RE.test(slug)) {
      return jsonResponse({ error: "set a slug first (lowercase letters, numbers and hyphens only)" }, 400);
    }
    const parsed = parsePuckBody(String(cells[spec.bodyIdx] ?? ""));
    if (!parsed) {
      return jsonResponse({ error: "the Body is not valid Puck JSON; fix it before publishing" }, 400);
    }
    // Slug collision: another published page or post already live here.
    for (const otherKey of [WEBSITE_DBS.pages, WEBSITE_DBS.posts]) {
      const others = await db
        .prepare("SELECT id, cells FROM seed_rows WHERE db_key = ?")
        .all(otherKey) as { id: string; cells: string }[];
      for (const o of others) {
        if (o.id === body.id && otherKey === body.dbKey) continue;
        const oc = JSON.parse(o.cells) as unknown[];
        if (String(oc[2] ?? "") === slug && String(oc[otherKey === WEBSITE_DBS.pages ? 3 : 5] ?? "") === "Published") {
          return jsonResponse({ error: `slug "${slug}" is already live on another published ${otherKey === WEBSITE_DBS.pages ? "page" : "post"}` }, 409);
        }
      }
    }
    cells[spec.statusIdx] = "Published";
  } else {
    cells[spec.statusIdx] = "Draft";
  }
  await db.prepare("UPDATE seed_rows SET cells = ? WHERE db_key = ? AND id = ?").run(
    JSON.stringify(cells),
    body.dbKey,
    body.id
  );
  const actor = actorName(await resolveActingUser(db, await getSessionUser(request), body.actor), body.actor);
  await touchMeta(db, body.dbKey, body.id, actor);
  return jsonResponse({ ok: true, slug, url: "/site/" + slug });
}
