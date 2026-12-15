// Website admin API: templates (Theme Builder + starter templates).
// Merged C (saved theme templates) + G (starter template import).
// GET  /api/website/templates?kind=&postType=&id= -> { templates: saved }
//      plus { starters: [...] } (starter template catalog).
// POST /api/website/templates
//   { id?, name, kind: "single"|"archive", postTypeId, puck } -> save a
//     template's Puck data (C).
//   { templateId } -> import a starter template: creates the site row and
//     one website:pages row per template page (G).
// Canonical website:templates cells:
// [id, Template, Kind, Post type, Description, Updated, Body].

import { getDb } from "@/lib/db";
import { jsonResponse } from "@/lib/crm-server";
import { getPostType, loadTemplates } from "@/lib/website/post-types";
import { isPuckData } from "@/lib/website/types";
import { newWebsiteId, upsertWebsiteRow } from "@/lib/website/admin";
import { getTemplate, STARTER_TEMPLATES } from "@/lib/website/templates";
import { DB, insertRow, listPages, listRows, listSites, logActivity, setPuck, updateRow } from "@/lib/website/store";
import { localToday } from "@/lib/crm-server";
import { requireWebsiteAdminAuth, websiteErrorResponse } from "@/lib/website";
import { validatePuckData, validatePuckDataStrict } from "@/lib/website/puck-data";
import { entityTag, revisionOf } from "@/lib/website/access";
import { getSeedRow, insertSeedRow, listSeedRowMetadata, patchSeedCells } from "@/lib/website/store";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const db = getDb();
  let editor;
  try {
    editor = (await requireWebsiteAdminAuth(db, request, "any")).editor;
  } catch (err) {
    return websiteErrorResponse(err);
  }
  const params = new URL(request.url).searchParams;
  const kind = params.get("kind");
  const postTypeId = params.get("postType");
  const id = params.get("id");
  // List reads are metadata only; a body loads for one template by ID.
  const meta = await listSeedRowMetadata(db, "website:templates");
  const ownIds = new Set(
    meta.rows.filter((r) => !r.get("Entity") || entityTag(r.get("Entity")) === editor.entity).map((r) => r.id)
  );
  let templates = (await loadTemplates(db)).filter((t) => ownIds.has(t.id));
  if (id) templates = templates.filter((t) => t.id === id);
  else templates = templates.map((t) => ({ ...t, puck: { root: { props: {} }, content: [], zones: {} } }));
  if (kind) templates = templates.filter((t) => t.kind === kind);
  if (postTypeId) templates = templates.filter((t) => t.postTypeId === postTypeId);
  return jsonResponse({
    ok: true,
    templates,
    starters: STARTER_TEMPLATES.map((t) => ({ id: t.id, name: t.name, blurb: t.blurb, pages: t.pages.length })),
  });
}

export async function POST(request: Request) {
  // Saving a theme template or importing a starter template (which
  // creates site + pages rows) is an admin write: a valid MCP token or a
  // same-origin request from the admin UI (the Import button on
  // /website-admin calls this with no token). GET stays open: it is a
  // read, like the pages/posts list endpoints.
  let editor;
  try {
    editor = (await requireWebsiteAdminAuth(getDb(), request, "any")).editor;
  } catch (err) {
    return websiteErrorResponse(err);
  }
  const body = (await request.json()) as {
    id?: string;
    name?: string;
    kind?: string;
    postTypeId?: string;
    puck?: unknown;
    templateId?: string;
    entity?: string;
  };
  // Starter-template import (G): { templateId }.
  if (typeof body.templateId === "string" && body.templateId) {
    const template = await getTemplate(body.templateId);
    if (!template) return jsonResponse({ ok: false, error: "Unknown template" }, 400);
    // Owning business: the caller's active business when it exists
    // on this install, else the template's business when that
    // exists, else the first business. Pages imported with a blank
    // Entity read as Entity 1, so on an install where Entity 1 was
    // deleted they showed on the unscoped dashboard and in no
    // business's editor or Pages table.
    const entityRows = await listRows("users:entities").catch(() => []);
    const entityTags = entityRows.map((r) => String(r.Entity ?? "")).filter(Boolean);
    const requested = typeof body.entity === "string" ? body.entity.trim() : "";
    if (requested && !editor.entities.includes(requested)) {
      return jsonResponse({ ok: false, error: "You do not have access to that business." }, 403);
    }
    const ownerEntity = requested || editor.entity;
    let site = (await listSites()).find((s) => s.name === template.siteName && entityTag(s.entity) === ownerEntity);
    const foreignSite = (await listSites()).find((s) => s.name === template.siteName && entityTag(s.entity) !== ownerEntity);
    if (!site && foreignSite) {
      return jsonResponse({ ok: false, error: "A site with that name belongs to another business." }, 403);
    }
    if (!site) {
      const id = await insertRow(DB.sites, {
        Site: template.siteName,
        Entity: ownerEntity,
        Domain: template.domain,
        Status: "Draft",
        "Staging URL": "https://staging.example.com/" + template.id,
      });
      site = { id, name: template.siteName, entity: ownerEntity, domain: template.domain, status: "Draft", stagingUrl: "" };
    }
    const created: { id: string; title: string; slug: string; updated: boolean }[] = [];
    for (const page of template.pages) {
      const puck = validatePuckData(page.puck) ?? page.puck;
      const existing = (await listPages()).find(
        (p) => p.site === template.siteName && p.slug === page.slug && entityTag(p.entity) === ownerEntity
      );
      if (existing) {
        // Re-import never overwrites an existing page body, status, or
        // ownership. It reports the page as already present.
        created.push({ id: existing.id, title: page.title, slug: page.slug, updated: false });
        continue;
      }
      const id = await insertRow(DB.pages, {
        Page: page.title,
        Slug: page.slug,
        Site: template.siteName,
        Status: "Draft",
        Entity: ownerEntity,
        Type: page.type,
        Updated: localToday(),
      });
      await setPuck(id, puck);
      created.push({ id, title: page.title, slug: page.slug, updated: false });
    }
    await logActivity("Imported starter template", "Ron Burgundy", template.name + " -> " + template.siteName);
    return jsonResponse({ ok: true, site: site.name, entity: ownerEntity, pages: created });
  }
  // Saved theme template (C): { name, kind, postTypeId, puck }.
  if (typeof body.name !== "string" || !body.name.trim()) return jsonResponse({ error: "name required" }, 400);
  if (body.kind !== "single" && body.kind !== "archive") return jsonResponse({ error: "kind must be single or archive" }, 400);
  if (typeof body.postTypeId !== "string" || !body.postTypeId) return jsonResponse({ error: "postTypeId required" }, 400);
  if (!isPuckData(body.puck)) return jsonResponse({ error: "puck must be Puck JSON { root, content, zones }" }, 400);
  const strict = validatePuckDataStrict(body.puck);
  if (strict.errors.length) return jsonResponse({ error: strict.errors.join(" ") }, 400);
  const db = getDb();
  if (!await getPostType(db, body.postTypeId)) return jsonResponse({ error: "unknown post type: " + body.postTypeId }, 404);
  const id = typeof body.id === "string" && body.id ? body.id : newWebsiteId("wc-tpl");
  if (!id.startsWith("wc-")) return jsonResponse({ error: "template ids are prefixed wc-" }, 400);
  const existing = await getSeedRow(db, "website:templates", id);
  if (existing?.get("Entity") && entityTag(existing.get("Entity")) !== editor.entity) {
    return jsonResponse({ ok: false, error: "You do not have access to that business." }, 403);
  }
  const nextBody = JSON.stringify(body.puck);
  if (existing) {
    // Patch named cells only: description and ownership survive.
    await patchSeedCells(db, "website:templates", id, {
      Template: body.name.trim(),
      Kind: body.kind,
      "Post type": body.postTypeId,
      Updated: localToday(),
      Body: nextBody,
    });
  } else {
    await insertSeedRow(db, "website:templates", [id, body.name.trim(), body.kind, body.postTypeId, "", localToday(), nextBody]);
  }
  const template = (await loadTemplates(db)).find((t) => t.id === id);
  return jsonResponse({ ok: true, template, version: revisionOf(nextBody) });
}
