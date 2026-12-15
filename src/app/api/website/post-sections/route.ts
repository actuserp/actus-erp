// Post section editor save (Builder PR1). Sections address blocks by
// stable section key + block ID, never by heading text, so editing a
// hero twice adds zero blocks and never touches another page, site, or
// business. Page saves and template saves are separate: a template
// save changes layout (responsive spacing) in the template only and
// reaches bound pages through their template binding, preserving each
// page's copy. SEO fields upsert. Stale revisions refuse with 409.
import { jsonResponse } from "@/lib/crm-server";
import {
  getSeedRow,
  insertSeedRow,
  listSeedRowMetadata,
  patchSeedCells,
  websiteDb,
} from "@/lib/website/store";
import {
  assertFreshRevision,
  authorizeRow,
  entityTag,
  requireWebsiteEditor,
  revisionOf,
} from "@/lib/website/access";
import { sectionKeyOf, validatePuckDataStrict } from "@/lib/website/puck-data";
import { WebsiteHttpError } from "@/lib/website";
import type { PuckData } from "@/lib/website/types";

export const dynamic = "force-dynamic";

type SectionInput = {
  sectionKey?: string;
  blockId?: string;
  name?: string;
  heading?: string;
  text?: string;
  responsive?: Record<string, Record<string, unknown>>;
};

function parseBody(raw: string): PuckData {
  try {
    const parsed = JSON.parse(raw || "{}") as PuckData;
    if (parsed && Array.isArray(parsed.content)) return parsed;
  } catch { /* fall through */ }
  return { root: { props: {} }, content: [], zones: {} } as unknown as PuckData;
}

function applySections(
  data: PuckData,
  sections: SectionInput[],
  mode: "post" | "template"
): void {
  const seenKeys = new Set<string>();
  const seenIds = new Set<string>();
  for (const section of sections) {
    const key = String(section.sectionKey ?? "").trim();
    const blockId = String(section.blockId ?? "").trim();
    if (!key || !blockId) {
      throw new WebsiteHttpError(400, "Each section needs a stable sectionKey and blockId.");
    }
    if (seenKeys.has(key) || seenIds.has(blockId)) {
      throw new WebsiteHttpError(400, "Duplicate section key or block ID in one save.");
    }
    seenKeys.add(key);
    seenIds.add(blockId);
    const matches = data.content.filter(
      (b) => String(b.props.id ?? "") === blockId && sectionKeyOf(b as never) === key
    );
    if (matches.length !== 1) {
      throw new WebsiteHttpError(
        400,
        matches.length === 0
          ? `Section ${key} (${blockId}) was not found. Reload the editor.`
          : `Section ${key} (${blockId}) is ambiguous. Reload the editor.`
      );
    }
    const block = matches[0];
    if (section.responsive) {
      const current =
        block.props.responsive && typeof block.props.responsive === "object"
          ? (block.props.responsive as Record<string, Record<string, unknown>>)
          : {};
      const merged: Record<string, Record<string, unknown>> = { ...current };
      for (const [device, values] of Object.entries(section.responsive)) {
        merged[device] = { ...(current[device] ?? {}), ...values };
      }
      block.props.responsive = merged;
    }
    if (mode === "post") {
      // Empty heading or text never wipes saved copy.
      if (section.heading?.trim()) block.props.heading = section.heading;
      if (section.text !== undefined && section.text.trim() !== "") {
        if (block.type === "Hero" || block.type === "Features") block.props.subheading = section.text;
        else block.props.text = section.text;
      }
    }
  }
}

export async function POST(request: Request) {
  const body = (await request.json()) as {
    pageId?: string;
    scope?: "post" | "template";
    postTypeId?: string;
    templateId?: string;
    revision?: string;
    sections?: SectionInput[];
    seo?: { keyphrase?: string; seoTitle?: string; metaDescription?: string; canonicalUrl?: string; robots?: string };
  };
  if (!body.pageId) return jsonResponse({ error: "pageId required" }, 400);
  const scope = body.scope ?? "post";
  if (scope !== "post" && scope !== "template") return jsonResponse({ error: "unknown scope" }, 400);
  const db = await websiteDb();
  try {
    const editor = await requireWebsiteEditor(db, request, { scope: "pages" });
    const page = await authorizeRow(db, editor, "website:pages", body.pageId);
    const entity = entityTag(page.get("Entity"));
    const sections = body.sections ?? [];

    if (scope === "template") {
      const templateId = body.templateId || (body.postTypeId ? `${body.postTypeId}-single` : "");
      if (!templateId) return jsonResponse({ error: "templateId required for a template save" }, 400);
      const tpl = await getSeedRow(db, "website:templates", templateId);
      if (!tpl) return jsonResponse({ error: "template not found" }, 404);
      if (tpl.get("Entity") && entityTag(tpl.get("Entity")) !== entity) {
        return jsonResponse({ error: "You do not have access to that business." }, 403);
      }
      assertFreshRevision(tpl.get("Body"), body.revision);
      const tdata = parseBody(tpl.get("Body"));
      applySections(tdata, sections, "template");
      const check = validatePuckDataStrict(tdata);
      if (check.errors.length) return jsonResponse({ error: check.errors.join(" ") }, 400);
      const nextBody = JSON.stringify(tdata);
      await patchSeedCells(db, "website:templates", templateId, { Body: nextBody });
      return jsonResponse({ ok: true, pageId: body.pageId, templateId, revision: revisionOf(nextBody) });
    }

    assertFreshRevision(page.get("Body"), body.revision);
    const data = parseBody(page.get("Body"));
    applySections(data, sections, "post");
    const check = validatePuckDataStrict(data);
    if (check.errors.length) return jsonResponse({ error: check.errors.join(" ") }, 400);
    const nextBody = JSON.stringify(data);

    await db.exec("BEGIN");
    try {
      await patchSeedCells(db, "website:pages", body.pageId, { Body: nextBody });
      if (body.seo) {
        const seoMeta = await listSeedRowMetadata(db, "website:post-seo");
        const existing = seoMeta.rows.find(
          (r) => r.get("Target") === body.pageId && entityTag(r.get("Entity")) === entity
        );
        const patch: Record<string, unknown> = {};
        if (body.seo.keyphrase !== undefined) patch["Focus keyphrase"] = body.seo.keyphrase;
        if (body.seo.seoTitle !== undefined) patch["SEO title"] = body.seo.seoTitle;
        if (body.seo.metaDescription !== undefined) patch["Meta description"] = body.seo.metaDescription;
        if (body.seo.canonicalUrl !== undefined) patch["Canonical URL"] = body.seo.canonicalUrl;
        if (body.seo.robots !== undefined) patch["Robots"] = body.seo.robots;
        if (existing) {
          if (Object.keys(patch).length) await patchSeedCells(db, "website:post-seo", existing.id, patch);
        } else {
          const id = "seo-" + body.pageId.replace(/[^a-zA-Z0-9]+/g, "-");
          await insertSeedRow(db, "website:post-seo", [
            id,
            body.pageId,
            body.seo.keyphrase ?? "",
            body.seo.seoTitle ?? "",
            body.seo.metaDescription ?? "",
            body.seo.canonicalUrl ?? "",
            body.seo.robots ?? "index, follow",
            "No",
            "Yes",
            entity,
          ]);
        }
      }
      await db.exec("COMMIT");
    } catch (err) {
      await db.exec("ROLLBACK");
      throw err;
    }
    return jsonResponse({ ok: true, pageId: body.pageId, revision: revisionOf(nextBody) });
  } catch (err) {
    const e = err as { status?: number; message?: string };
    return jsonResponse({ error: e.message ?? "Save failed" }, e.status ?? 500);
  }
}
