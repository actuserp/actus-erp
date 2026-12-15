// Website builder API: sites (feature 68) and starter templates (33).
import { NextResponse } from "next/server";
import { DB, insertRow, listSites, logActivity } from "@/lib/website/store";
import { getDb } from "@/lib/db";
import { requireWebsiteAdminAuth, websiteErrorResponse } from "@/lib/website";
import { entityTag } from "@/lib/website/access";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const { editor } = await requireWebsiteAdminAuth(getDb(), request, "any");
    const sites = (await listSites()).filter((site) => editor.entities.includes(entityTag(site.entity)));
    return NextResponse.json({ ok: true, sites });
  } catch (err) {
    return websiteErrorResponse(err);
  }
}

export async function POST(request: Request) {
  let editor;
  try {
    editor = (await requireWebsiteAdminAuth(getDb(), request, "any")).editor;
  } catch (err) {
    return websiteErrorResponse(err);
  }
  const body = (await request.json()) as { name?: string; entity?: string; domain?: string };
  if (!body.name) return NextResponse.json({ ok: false, error: "name required" }, { status: 400 });
  if (body.entity && !editor.entities.includes(body.entity)) {
    return NextResponse.json({ ok: false, error: "You do not have access to that business." }, { status: 403 });
  }
  body.entity = body.entity || editor.entity;
  const id = await insertRow(DB.sites, {
    Site: body.name,
    Entity: body.entity,
    Domain: body.domain ?? "",
    Status: "Draft",
    "Staging URL": "https://staging.example.com/" + body.name.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
  });
  await logActivity("Created site", "Ron Burgundy", body.name);
  return NextResponse.json({ ok: true, id });
}
