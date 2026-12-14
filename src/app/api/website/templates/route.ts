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
import { validatePuckData } from "@/lib/website/puck-data";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const db = getDb();
  const params = new URL(request.url).searchParams;
  const kind = params.get("kind");
  const postTypeId = params.get("postType");
  const id = params.get("id");
  let templates = await loadTemplates(db);
  if (id) templates = templates.filter((t) => t.id === id);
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
  try {
    await requireWebsiteAdminAuth(getDb(), request, "any");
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
    const ownerEntity =
      (requested && entityTags.includes(requested) ? requested : "") ||
      (entityTags.includes(template.entity) ? template.entity : "") ||
      entityTags[0] ||
      template.entity;
    let site = (await listSites()).find((s) => s.name === template.siteName);
    if (!site) {
      const id = await insertRow(DB.sites, {
        Site: template.siteName,
        Entity: ownerEntity,
        Domain: template.domain,
        Status: "Draft",
        "Staging URL": "https://staging.example.com/" + template.id,
      });
      site = { id, name: template.siteName, entity: ownerEntity, domain: template.domain, status: "Draft", stagingUrl: "" };
    } else if (!entityTags.includes(site.entity)) {
      await updateRow(DB.sites, site.id, { Entity: ownerEntity });
      site = { ...site, entity: ownerEntity };
    }
    const created: { id: string; title: string; slug: string; updated: boolean }[] = [];
    for (const page of template.pages) {
      const puck = validatePuckData(page.puck) ?? page.puck;
      const existing = (await listPages()).find((p) => p.site === template.siteName && p.slug === page.slug);
      if (existing) {
        // Re-import repairs a page stranded by an older import.
        const row = (await listRows(DB.pages)).find((r) => String(r.id) === existing.id);
        if (!entityTags.includes(String(row?.Entity ?? ""))) {
          await updateRow(DB.pages, existing.id, { Entity: ownerEntity });
        }
        await setPuck(existing.id, puck);
        created.push({ id: existing.id, title: page.title, slug: page.slug, updated: true });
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
  const db = getDb();
  if (!await getPostType(db, body.postTypeId)) return jsonResponse({ error: "unknown post type: " + body.postTypeId }, 404);
  const id = typeof body.id === "string" && body.id ? body.id : newWebsiteId("wc-tpl");
  if (!id.startsWith("wc-")) return jsonResponse({ error: "template ids are prefixed wc-" }, 400);
  await db.exec("BEGIN");
  try {
    await upsertWebsiteRow(db, "website:templates", id, [id, body.name.trim(), body.kind, body.postTypeId, "", "", JSON.stringify(body.puck)]);
    await db.exec("COMMIT");
  } catch (err) {
    await db.exec("ROLLBACK");
    throw err;
  }
  const template = (await loadTemplates(db)).find((t) => t.id === id);
  return jsonResponse({ ok: true, template });
}
