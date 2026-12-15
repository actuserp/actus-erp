// Website AI API (merged A + G).
// GET  /api/website/ai -> AI status: which keys are configured (G).
// POST /api/website/ai
//   { action: "generate", prompt } or { action: "refine", data, instruction }
//     -> Puck JSON from Groq, or the deterministic template generator when
//     no key is configured (A, the editor's generate/refine path).
//   { action: "write", text, mode } -> writing assistant (G).
//   { action: "alt-text", src, context? } -> alt text (G).
//   { action: "image", prompt? } -> placeholder hero image (G).
//   { action: "translate", text, lang, pageId } -> translation, stored on
//     the page (G, BYOK: 503 with no key, never a fake translation).
// AI writes Puck JSON, never raw HTML/CSS.

import { NextResponse } from "next/server";
import { generateWebsitePage, refineWebsitePage } from "@/lib/website/ai";
import { validatePuckData } from "@/lib/website/puck-data";
import { jsonResponse } from "@/lib/crm-server";
import { altText, groqKey, heroPlaceholder, translatePage, type WritingMode, writingAssist } from "@/lib/website/ai";
import { getDb } from "@/lib/db";
import { DB } from "@/lib/website/store";
import { requireWebsiteAdminAuth, websiteErrorResponse } from "@/lib/website";
import { authorizeRow } from "@/lib/website/access";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    await requireWebsiteAdminAuth(getDb(), request, "any");
  } catch (err) {
    return websiteErrorResponse(err);
  }
  return NextResponse.json({
    ok: true,
    groqConfigured: Boolean(await groqKey()),
    imageKeyConfigured: Boolean(process.env.AI_IMAGE_API_KEY?.trim()),
    note: "AI features are bring-your-own-key. Without a key, writing and alt text use deterministic fallbacks, images use a placeholder, and translate is not available.",
  });
}

export async function POST(request: Request) {
  let body: {
    action?: string;
    prompt?: string;
    data?: unknown;
    instruction?: string;
    text?: string;
    mode?: WritingMode;
    src?: string;
    context?: string;
    lang?: string;
    pageId?: string;
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return jsonResponse({ error: "request body must be JSON" }, 400);
  }
  let editor;
  try {
    editor = (await requireWebsiteAdminAuth(getDb(), request, "any")).editor;
  } catch (err) {
    return websiteErrorResponse(err);
  }
  try {
    // Editor generate/refine (A).
    if (body.action === "generate") {
      if (typeof body.prompt !== "string" || !body.prompt.trim()) {
        return jsonResponse({ error: "prompt required" }, 400);
      }
      const result = await generateWebsitePage(body.prompt.trim());
      return jsonResponse({ data: result.data, provider: result.provider });
    }
    if (body.action === "refine") {
      const data = validatePuckData(body.data);
      if (!data) return jsonResponse({ error: "data must be valid Puck JSON" }, 400);
      if (typeof body.instruction !== "string" || !body.instruction.trim()) {
        return jsonResponse({ error: "instruction required" }, 400);
      }
      const result = await refineWebsitePage(data, body.instruction.trim());
      return jsonResponse({ data: result.data, provider: result.provider });
    }
    // AI features 58-63 (G).
    if (body.action === "write") {
      if (!body.text || !body.mode) return NextResponse.json({ ok: false, error: "text and mode required" }, { status: 400 });
      const res = await writingAssist(body.text, body.mode);
      return NextResponse.json({ ok: true, ...res });
    }
    if (body.action === "alt-text") {
      if (!body.src) return NextResponse.json({ ok: false, error: "src required" }, { status: 400 });
      const res = await altText(body.src, body.context ?? "");
      return NextResponse.json({ ok: true, ...res });
    }
    if (body.action === "image") {
      const res = await heroPlaceholder(body.prompt ?? "Hero image", 7);
      return NextResponse.json({ ok: true, dataUri: res.dataUri, source: res.source });
    }
    if (body.action === "translate") {
      if (!body.text || !body.lang || !body.pageId) return NextResponse.json({ ok: false, error: "text, lang and pageId required" }, { status: 400 });
      const db = getDb();
      await authorizeRow(db, editor, DB.pages, body.pageId);
      const res = await translatePage(body.text, body.lang);
      if (!res.ok) return NextResponse.json({ ok: false, error: res.reason }, { status: 503 });
      await db.prepare(
        "INSERT INTO custom_values (db_key, col_id, row_id, value) VALUES (?, ?, ?, ?) " +
          "ON CONFLICT(db_key, col_id, row_id) DO UPDATE SET value = excluded.value"
      ).run(DB.pages, "i18n:" + body.lang, body.pageId, res.text ?? "");
      return NextResponse.json({ ok: true, text: res.text, lang: body.lang });
    }
    return jsonResponse({ error: 'unknown action' }, 400);
  } catch (err) {
    console.error("[website-ai] request failed:", err instanceof Error ? err.message : String(err));
    return jsonResponse({ error: "AI request failed" }, 500);
  }
}
