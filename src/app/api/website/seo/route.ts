// Per-post SEO API (V3). Reads and writes website:post-seo, one row per
// target page/post/job (row id wd-seo-<targetId> for rows created here).
// The PostSeoPanel component and the ERP SEO screen use this; the public
// renderer reads the same rows through getMetaFor() in lib/website/seo.ts.
//
//   GET  ?targetId=wp1            -> { ok, meta, row, settings }
//   GET  (no targetId)            -> { ok, settings, postSeo: [...] }
//   POST { targetId, keyphrase, seoTitle, metaDescription, canonicalUrl,
//          robots, cornerstone, breadcrumbs } -> upsert the row, { ok, row }
//   POST { targetId, analyze: { bodyText, headings, images } }
//                                     -> { ok, meta, analysis }

import { getDb } from "@/lib/db";
import { jsonResponse } from "@/lib/crm-server";
import {
  getSeo,
  requireWebsiteAuth,
  updateSeo,
  websiteErrorResponse,
  WebsiteHttpError,
} from "@/lib/website";
import {
  getMetaFor,
  getSchemaForTarget,
  analyzeTarget,
  readPostSeo,
  readSeoSettings,
  schemaForType,
  siteName,
  POST_SEO_DB,
  SITEMAP_TYPES,
} from "@/lib/website/seo";
import { entityTag, requireWebsiteEditor } from "@/lib/website/access";
import { getSeedRow } from "@/lib/website/store";

export const dynamic = "force-dynamic";

async function allPostSeo(db: ReturnType<typeof getDb>) {
  const rows = await db.prepare("SELECT cells FROM seed_rows WHERE db_key = ? ORDER BY position ASC").all(POST_SEO_DB) as {
    cells: string;
  }[];
  return rows.map((r) => {
    const c = JSON.parse(r.cells) as unknown[];
    return {
      id: String(c[0] ?? ""),
      targetId: String(c[1] ?? ""),
      keyphrase: String(c[2] ?? ""),
      seoTitle: String(c[3] ?? ""),
      metaDescription: String(c[4] ?? ""),
      canonicalUrl: String(c[5] ?? ""),
      robots: String(c[6] ?? "index, follow"),
      cornerstone: String(c[7] ?? "").toLowerCase() === "yes",
      breadcrumbs: String(c[8] ?? "").toLowerCase() !== "no",
      entity: String(c[9] ?? ""),
    };
  });
}

export async function GET(request: Request) {
  const db = getDb();
  let editor;
  try {
    editor = await requireWebsiteEditor(db, request, { scope: "read" });
  } catch (err) {
    return websiteErrorResponse(err);
  }
  const target = new URL(request.url).searchParams.get("target");
  if (target) {
    try {
      return Response.json({ seo: await getSeo(db, target, editor.entity) });
    } catch (err) {
      return websiteErrorResponse(err);
    }
  }
  if (new URL(request.url).searchParams.get("view") === "bulk") {
    const rows = (await allPostSeo(db))
      .filter((r) => entityTag(r.entity) === editor.entity)
      .map((r) => ({ ...r, id: r.targetId }));
    return jsonResponse({ ok: true, rows });
  }
  const targetId = new URL(request.url).searchParams.get("targetId");
  const settings = await readSeoSettings(db);
  if (!targetId) {
    return jsonResponse({
      ok: true,
      settings: { siteName: siteName(settings), siteUrl: settings["site-url"] || "" },
      sitemapTypes: [...SITEMAP_TYPES],
      schemaTypes: Object.fromEntries(SITEMAP_TYPES.map((t) => [t, schemaForType(settings, t)])),
      postSeo: (await allPostSeo(db)).filter((r) => entityTag(r.entity) === editor.entity),
    });
  }
  try {
    await getSeo(db, targetId, editor.entity);
  } catch (err) {
    return websiteErrorResponse(err);
  }
  const meta = await getMetaFor(targetId, db);
  if (!meta) return jsonResponse({ error: "unknown target: " + targetId }, 404);
  return jsonResponse({ ok: true, meta, row: await readPostSeo(db, targetId), schema: await getSchemaForTarget(targetId, db), settings: { siteName: siteName(settings) } });
}

export async function POST(request: Request) {
  const body = (await request.json()) as {
    targetId?: string;
    keyphrase?: string;
    seoTitle?: string;
    metaDescription?: string;
    canonicalUrl?: string;
    robots?: string;
    cornerstone?: boolean | string;
    breadcrumbs?: boolean | string;
    entity?: string;
    analyze?: { bodyText?: string; headings?: string[]; images?: { src: string; alt: string }[] };
  };
  if (typeof body.targetId !== "string" || !body.targetId) {
    return jsonResponse({ error: "targetId required" }, 400);
  }
  const db = getDb();
  let editor;
  try {
    editor = await requireWebsiteEditor(db, request, { scope: "seo" });
    await getSeo(db, body.targetId, editor.entity);
  } catch (err) {
    return websiteErrorResponse(err);
  }
  if (body.analyze) {
    const meta = await getMetaFor(body.targetId, db);
    if (!meta) return jsonResponse({ error: "unknown target: " + body.targetId }, 404);
    const analysis = await analyzeTarget(body.targetId, {
      bodyText: body.analyze.bodyText ?? "",
      headings: body.analyze.headings ?? [],
      images: body.analyze.images ?? [],
    }, db);
    return jsonResponse({ ok: true, meta, analysis });
  }
  if (typeof body.entity === "string" && body.entity !== "" && body.entity !== editor.entity) {
    return jsonResponse({ error: "You do not have access to that business." }, 403);
  }
  const existing = await readPostSeo(db, body.targetId);
  if (existing && entityTag(existing.entity) !== editor.entity) {
    return jsonResponse({ error: "You do not have access to that business." }, 403);
  }
  const cornerstone = body.cornerstone === undefined
    ? (existing?.cornerstone ?? false)
    : body.cornerstone === true || body.cornerstone === "Yes" || body.cornerstone === "yes";
  const breadcrumbs = body.breadcrumbs === false || body.breadcrumbs === "No" || body.breadcrumbs === "no" ? false : (body.breadcrumbs ?? existing?.breadcrumbs ?? true);
  const cells: unknown[] = [
    existing ? existing.id : "wd-seo-" + body.targetId,
    body.targetId,
    body.keyphrase ?? existing?.keyphrase ?? "",
    body.seoTitle ?? existing?.seoTitle ?? "",
    body.metaDescription ?? existing?.metaDescription ?? "",
    body.canonicalUrl ?? existing?.canonicalUrl ?? "",
    body.robots ?? existing?.robots ?? "index, follow",
    cornerstone ? "Yes" : "No",
    breadcrumbs ? "Yes" : "No",
    // Entity column (evening sweep Dec 13, 2026): an edit keeps the
    // row's business tag; a new row takes the caller's tag, or stays
    // untagged (Demo-home) when none is sent.
    existing?.entity || editor.entity,
  ];
  await db.exec("BEGIN");
  try {
    if (existing) {
      await db.prepare("UPDATE seed_rows SET cells = ? WHERE db_key = ? AND id = ?").run(JSON.stringify(cells), POST_SEO_DB, existing.id);
    } else {
      const pos = await db.prepare("SELECT COALESCE(MAX(position), -1) AS m FROM seed_rows WHERE db_key = ?").get(POST_SEO_DB) as { m: number };
      await db.prepare("INSERT INTO seed_rows (db_key, id, cells, position) VALUES (?, ?, ?, ?)").run(POST_SEO_DB, String(cells[0]), JSON.stringify(cells), pos.m + 1);
    }
    await db.exec("COMMIT");
  } catch (err) {
    await db.exec("ROLLBACK");
    throw err;
  }
  return jsonResponse({ ok: true, row: await readPostSeo(db, body.targetId) });
}

// REST/MCP update (E): PUT { target, title?, description?, keyphrase?,
// schema? } with a Bearer token carrying the seo scope.
export async function PUT(request: Request) {
  try {
    const db = getDb();
    const auth = await requireWebsiteAuth(db, request, "seo");
    let body: Record<string, unknown>;
    try {
      body = (await request.json()) as Record<string, unknown>;
    } catch {
      throw new WebsiteHttpError(400, "request body must be JSON.");
    }
    if (typeof body.target !== "string" || !body.target) {
      throw new WebsiteHttpError(400, "target is required: the page or post id.");
    }
    const seo = await updateSeo(
      db,
      body.target,
      {
        title: body.title as string | undefined,
        description: body.description as string | undefined,
        keyphrase: body.keyphrase as string | undefined,
        schema: body.schema,
      },
      auth
    );
    return Response.json({ seo });
  } catch (err) {
    return websiteErrorResponse(err);
  }
}
