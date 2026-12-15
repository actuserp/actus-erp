// Post section editor save (Dec 15, 2026): named sections in page order
// update matching heading blocks in the page body, SEO fields update the
// post-seo row. Draft-first: status never changes here.
import { getDb } from "@/lib/db";
import { jsonResponse } from "@/lib/crm-server";
import { listSeedRows, setSeedCell, websiteDb } from "@/lib/website/store";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const body = (await request.json()) as {
    pageId?: string;
    scope?: "post" | "template";
    postTypeId?: string;
    sections?: { name: string; heading?: string; text?: string; responsive?: Record<string, Record<string, unknown>> }[];
    seo?: { keyphrase?: string; seoTitle?: string; metaDescription?: string; canonicalUrl?: string; robots?: string };
  };
  if (!body.pageId) return jsonResponse({ error: "pageId required" }, 400);
  const db = await websiteDb();
  const pages = await listSeedRows(db, "website:pages");
  const page = pages.rows.find((r) => r.id === body.pageId);
  if (!page) return jsonResponse({ error: "page not found" }, 404);
  let data: { content?: { type: string; props: Record<string, unknown> }[] } = {};
  try { data = JSON.parse(page.get("Body")); } catch { data = {}; }
  const content = Array.isArray(data.content) ? data.content : [];
  for (const section of body.sections ?? []) {
    const block = content.find((b) => String(b.props?.heading ?? "").toLowerCase() === section.name.toLowerCase())
      ?? content.find((b) => String(b.props?.heading ?? "").toLowerCase().includes(section.name.toLowerCase().split(" ")[0]));
    if (block) {
      if (section.responsive) block.props.responsive = section.responsive;
      if (section.heading?.trim()) block.props.heading = section.heading;
      if (section.text !== undefined && section.text.trim() !== "") {
        if (block.type === "Hero") block.props.subheading = section.text;
        else if (block.type === "Features") block.props.subheading = section.text;
        else block.props.text = section.text;
      }
    } else if (section.heading || section.text) {
      content.push({ type: "Text", props: { id: `Text-${Date.now().toString(36)}-${content.length}`, heading: section.heading || section.name, text: section.text ?? "" } });
    }
  }
  data.content = content;
  await setSeedCell(db, "website:pages", body.pageId, "Body", JSON.stringify(data));
  if (body.scope === "template" && body.postTypeId) {
    const templates = await listSeedRows(db, "website:templates");
    const tpl = templates.rows.find((r) => r.id === `${body.postTypeId}-single`);
    if (tpl) {
      let tdata: { content?: { type: string; props: Record<string, unknown> }[] } = {};
      try { tdata = JSON.parse(tpl.get("Body")); } catch { tdata = {}; }
      for (const section of body.sections ?? []) {
        const block = (tdata.content ?? []).find((b) => String(b.props?.heading ?? "").toLowerCase() === section.name.toLowerCase());
        if (block && section.responsive) block.props.responsive = section.responsive;
      }
      await setSeedCell(db, "website:templates", tpl.id, "Body", JSON.stringify(tdata));
    }
  }
  if (body.seo) {
    const seoRows = await listSeedRows(db, "website:post-seo");
    const row = seoRows.rows.find((r) => r.get("Target") === body.pageId);
    if (row) {
      if (body.seo.keyphrase !== undefined) await setSeedCell(db, "website:post-seo", row.id, "Focus keyphrase", body.seo.keyphrase);
      if (body.seo.seoTitle !== undefined) await setSeedCell(db, "website:post-seo", row.id, "SEO title", body.seo.seoTitle);
      if (body.seo.metaDescription !== undefined) await setSeedCell(db, "website:post-seo", row.id, "Meta description", body.seo.metaDescription);
      if (body.seo.canonicalUrl !== undefined) await setSeedCell(db, "website:post-seo", row.id, "Canonical URL", body.seo.canonicalUrl);
      if (body.seo.robots !== undefined) await setSeedCell(db, "website:post-seo", row.id, "Robots", body.seo.robots);
    }
  }
  void getDb;
  return jsonResponse({ ok: true, pageId: body.pageId });
}
