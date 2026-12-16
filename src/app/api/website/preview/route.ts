// Website draft preview tokens (builder F, feature 3).
// POST mints a token for a page/post; GET validates one. The public
// renderer accepts ?preview=<token> and serves the draft with no login.
import { websiteDb } from "@/lib/website/store";
import { createPreviewToken, revokePreviewTokens, validatePreviewToken } from "@/lib/website/content";
import type { ContentKind } from "@/lib/website/types";
import { jsonResponse } from "@/lib/crm-server";
import { requireWebsiteAdminAuth, websiteErrorResponse } from "@/lib/website";
import { authorizeRow, entityTag, loadSites, resolveSite } from "@/lib/website/access";
import { WEBSITE_DBS } from "@/lib/website/types";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const body = (await request.json()) as { kind?: string; id?: string };
  if ((body.kind !== "pages" && body.kind !== "posts") || !body.id) {
    return jsonResponse({ error: "kind (pages|posts) and id required" }, 400);
  }
  // Minting a preview token hands out draft access, so it needs a token
  // with the matching scope (pages or posts), or a same-origin request
  // from the admin UI (the Preview link button in admin.tsx calls this
  // with no token). GET stays open by design: the preview token itself
  // is the credential that validates the request.
  const db = await websiteDb();
  let editor;
  try {
    editor = (await requireWebsiteAdminAuth(db, request, body.kind)).editor;
  } catch (err) {
    return websiteErrorResponse(err);
  }
  let row;
  try {
    row = await authorizeRow(db, editor, body.kind === "pages" ? WEBSITE_DBS.pages : WEBSITE_DBS.posts, body.id);
  } catch (err) {
    return websiteErrorResponse(err);
  }
  const site = resolveSite(await loadSites(db), { siteId: row.get("Site") })
    ?? resolveSite(await loadSites(db), { siteName: row.get("Site"), entity: entityTag(row.get("Entity")) });
  const token = await createPreviewToken(db, body.kind as ContentKind, body.id, {
    siteId: site?.id ?? "",
    entity: entityTag(row.get("Entity")),
  });
  return jsonResponse({ ok: true, token, param: `preview=${token}`, siteId: site?.id ?? "", expiresInDays: 7 });
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  const token = url.searchParams.get("token") ?? "";
  const kind = url.searchParams.get("kind") ?? "";
  const id = url.searchParams.get("id") ?? "";
  if (!token || (kind !== "pages" && kind !== "posts") || !id) {
    return jsonResponse({ ok: false }, 400);
  }
  const db = await websiteDb();
  const siteId = url.searchParams.get("siteId") ?? undefined;
  const entity = url.searchParams.get("entity") ?? undefined;
  return jsonResponse({ ok: await validatePreviewToken(db, token, kind as ContentKind, id, { siteId, entity }) });
}

export async function DELETE(request: Request) {
  const body = (await request.json().catch(() => ({}))) as { kind?: string; id?: string };
  if ((body.kind !== "pages" && body.kind !== "posts") || !body.id) {
    return jsonResponse({ error: "kind (pages|posts) and id required" }, 400);
  }
  const db = await websiteDb();
  let editor;
  try {
    editor = (await requireWebsiteAdminAuth(db, request, body.kind)).editor;
  } catch (err) {
    return websiteErrorResponse(err);
  }
  try {
    await authorizeRow(db, editor, body.kind === "pages" ? WEBSITE_DBS.pages : WEBSITE_DBS.posts, body.id);
  } catch (err) {
    return websiteErrorResponse(err);
  }
  const revoked = await revokePreviewTokens(db, body.kind as ContentKind, body.id);
  return jsonResponse({ ok: true, revoked });
}
