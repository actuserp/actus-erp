// Public query API for the QueryListing block (Dynamic Posts model).
// GET /api/website/query?postType=<id|dbKey>&category=&tag=&status=
//   &author=&dateFrom=&dateTo=&search=&field_<colId>=&limit=&offset=
// Returns { items, total, facets } where each item carries its public
// URL and resolved display values. The filterable-grid skin calls this
// route on every filter change (AJAX, no page reload).

import { getDb } from "@/lib/db";
import { jsonResponse } from "@/lib/crm-server";
import { getPostType, isPublicPostItem, listPostItems, listingFacets, publicPostFields } from "@/lib/website/post-types";
import type { QueryFilter } from "@/lib/website/types";
import { entityTag, publicSiteForRequest } from "@/lib/website/access";
import { listSeedRows } from "@/lib/website/store";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const ref = params.get("postType");
  if (!ref) return jsonResponse({ error: "postType required" }, 400);
  const db = getDb();
  const postType = await getPostType(db, ref);
  if (!postType || !postType.public) return jsonResponse({ error: "unknown post type: " + ref }, 404);
  const field: Record<string, string> = {};
  for (const [k, v] of params.entries()) {
    if (k.startsWith("field_")) field[k.slice("field_".length)] = v;
  }
  const filter: QueryFilter = {
    category: params.get("category") ?? undefined,
    tag: params.get("tag") ?? undefined,
    status: undefined, // public route: caller status ignored, published only below
    author: params.get("author") ?? undefined,
    dateFrom: params.get("dateFrom") ?? undefined,
    dateTo: params.get("dateTo") ?? undefined,
    search: params.get("search") ?? undefined,
    field: Object.keys(field).length ? field : undefined,
    limit: params.get("limit") ? Number(params.get("limit")) : undefined,
    offset: params.get("offset") ? Number(params.get("offset")) : undefined,
  };
  const site = await publicSiteForRequest(db, request);
  if (!site) return jsonResponse({ ok: true, postType: { id: postType.id, label: postType.label, dbKey: postType.dbKey }, total: 0, facets: { categories: [], tags: [], authors: [], statuses: [] }, items: [] });
  const listed = await listPostItems(db, postType, { ...filter, limit: 10000, offset: 0 });
  const publicItems = listed.items
    .filter(isPublicPostItem)
    .filter((it) => entityTag(it.fields.entity ?? it.display.entity) === site.entity);
  // Declared public fields only: field groups for this post type and
  // business name the fields a visitor may see.
  const declared = new Set<string>();
  try {
    const groups = await listSeedRows(db, "website:field-groups");
    for (const g of groups.rows) {
      if (g.get("Post type") !== postType.id && g.get("Post type") !== postType.dbKey) continue;
      if (entityTag(g.get("Entity")) !== site.entity) continue;
      try {
        const fields = JSON.parse(g.get("Fields") || "[]") as { id?: string; label?: string; public?: boolean }[];
        for (const f of fields) if (f.public !== false) { if (f.id) declared.add(f.id); if (f.label) declared.add(f.label.toLowerCase().replace(/[^a-z0-9]+/g, "")); }
      } catch { /* ignore malformed group */ }
    }
  } catch { /* no field groups */ }
  const allowed = declared.size ? [...declared] : undefined;
  const offset = Math.max(0, filter.offset ?? 0);
  const items = publicItems.slice(offset, offset + Math.min(filter.limit ?? publicItems.length, 500));
  const total = publicItems.length;
  const facetValues = (pick: (it: (typeof publicItems)[number]) => unknown) =>
    [...new Set(publicItems.map((it) => String(pick(it) ?? "")).filter(Boolean))].sort();
  const facets = {
    categories: facetValues((it) => it.fields.category),
    tags: [...new Set(publicItems.flatMap((it) => String(it.fields.tags ?? "").split(",").map((t) => t.trim()).filter(Boolean)))].sort(),
    authors: facetValues((it) => it.author),
    statuses: facetValues((it) => it.status),
  };
  return jsonResponse({
    ok: true,
    postType: { id: postType.id, label: postType.label, dbKey: postType.dbKey },
    total,
    facets,
    items: items.map((it) => ({
      id: it.id,
      slug: it.slug,
      title: it.title,
      url: it.url,
      date: it.date,
      status: it.status,
      author: it.author,
      excerpt: String(publicPostFields(it, allowed).description ?? publicPostFields(it, allowed).detail ?? ""),
      fields: publicPostFields(it, allowed),
    })),
  });
}
