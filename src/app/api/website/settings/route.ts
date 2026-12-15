// Website builder API: design settings (features 34-38, 44, 56, 64).
// GET returns tokens, CSS, header/footer, menu, announcement, cookie
// banner, Chatwoot URL, and the website role map in one payload.
// POST { section, ... } updates one section.
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { requireWebsiteAdminAuth, websiteErrorResponse } from "@/lib/website";
import {
  getAnnouncement,
  getChatwootUrl,
  getCookieBannerText,
  getFooterTemplate,
  getGlobalCss,
  getHeaderTemplate,
  getMegaMenu,
  getTokens,
  setAnnouncement,
  setChatwootUrl,
  setCookieBannerText,
  setFooterTemplate,
  setGlobalCss,
  setHeaderTemplate,
  setMegaMenu,
  setTokens,
  tokensToCss,
} from "@/lib/website/tokens";
import { actusRoles, roleMap } from "@/lib/website/workflow";
import { logActivity } from "@/lib/website/store";

export const dynamic = "force-dynamic";

export async function GET() {
  const tokens = await getTokens();
  return NextResponse.json({
    ok: true,
    tokens,
    tokensCss: tokensToCss(tokens),
    globalCss: await getGlobalCss(),
    header: await getHeaderTemplate(),
    footer: await getFooterTemplate(),
    menu: await getMegaMenu(),
    announcement: await getAnnouncement(),
    cookieBanner: await getCookieBannerText(),
    chatwootUrl: await getChatwootUrl(),
    roles: await roleMap(),
    actusRoles: await actusRoles(),
  });
}

export async function POST(request: Request) {
  // Admin write (design tokens, global CSS, header/footer, menu,
  // announcement, cookie banner, Chatwoot): a valid MCP token or a
  // same-origin request from the admin UI. GET stays open: it is a read,
  // and the design values it returns are visible on the public site anyway.
  try {
    await requireWebsiteAdminAuth(getDb(), request, "any");
  } catch (err) {
    return websiteErrorResponse(err);
  }
  const body = (await request.json()) as Record<string, unknown>;
  const section = String(body.section ?? "");
  try {
    if (section === "tokens") {
      await setTokens(body.tokens as Parameters<typeof setTokens>[0]);
      await logActivity("Changed design tokens", "Ron Burgundy", "Website");
      return NextResponse.json({ ok: true });
    }
    if (section === "globalCss") {
      const res = await setGlobalCss(String(body.css ?? ""));
      await logActivity("Changed global CSS", "Ron Burgundy", "Website");
      return NextResponse.json({ ok: true, removed: res.removed });
    }
    if (section === "header") {
      await setHeaderTemplate(body.header as Parameters<typeof setHeaderTemplate>[0]);
      return NextResponse.json({ ok: true });
    }
    if (section === "footer") {
      await setFooterTemplate(body.footer as Parameters<typeof setFooterTemplate>[0]);
      return NextResponse.json({ ok: true });
    }
    if (section === "menu") {
      await setMegaMenu(body.menu as Parameters<typeof setMegaMenu>[0]);
      return NextResponse.json({ ok: true });
    }
    if (section === "announcement") {
      await setAnnouncement(String(body.text ?? ""));
      return NextResponse.json({ ok: true });
    }
    if (section === "cookie") {
      await setCookieBannerText(String(body.text ?? ""));
      return NextResponse.json({ ok: true });
    }
    if (section === "headerFooter") {
      // Site-wide header/footer (Dec 15, 2026): write the design fields
      // into every website page root, across all post types.
      const { listSeedRows, setSeedCell, websiteDb } = await import("@/lib/website/store");
      const db = await websiteDb();
      const design = (body.design ?? {}) as Record<string, unknown>;
      const pages = await listSeedRows(db, "website:pages");
      let pagesUpdated = 0;
      for (const page of pages.rows) {
        let data: { root?: { props?: Record<string, unknown> } } = {};
        try { data = JSON.parse(page.get("Body")); } catch { continue; }
        data.root = data.root ?? { props: {} };
        data.root.props = data.root.props ?? {};
        const current = (data.root.props.design ?? {}) as Record<string, unknown>;
        data.root.props.design = { ...current, ...design };
        await setSeedCell(db, "website:pages", page.id, "Body", JSON.stringify(data));
        pagesUpdated += 1;
      }
      await logActivity("Changed header and footer site-wide", "Ron Burgundy", "Website");
      return NextResponse.json({ ok: true, pagesUpdated });
    }
    if (section === "chatwoot") {
      await setChatwootUrl(String(body.url ?? ""));
      return NextResponse.json({ ok: true });
    }
    return NextResponse.json({ ok: false, error: "Unknown section" }, { status: 400 });
  } catch (err) {
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : "Failed" }, { status: 400 });
  }
}
