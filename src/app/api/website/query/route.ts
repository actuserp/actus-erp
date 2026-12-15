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
  const listed = await listPostItems(db, postType, { ...filter, limit: 10000, offset: 0 });
  const publicItems = listed.items.filter(isPublicPostItem);
  const offset = Math.max(0, filter.offset ?? 0);
  const items = publicItems.slice(offset, offset + Math.min(filter.limit ?? publicItems.length, 500));
  const total = publicItems.length;
  const facets = await listingFacets(db, postType);
  facets.statuses = facets.statuses.filter((st) => isPublicPostItem({ status: st } as never));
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
      excerpt: String(publicPostFields(it).description ?? publicPostFields(it).detail ?? ""),
      fields: publicPostFields(it),
    })),
  });
}
