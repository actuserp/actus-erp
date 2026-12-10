// Website builder API: sites (feature 68) and starter templates (33).
import { NextResponse } from "next/server";
import { DB, insertRow, listSites, logActivity } from "@/lib/website/store";

export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json({ ok: true, sites: await listSites() });
}

export async function POST(request: Request) {
  const body = (await request.json()) as { name?: string; entity?: string; domain?: string };
  if (!body.name || !body.entity) return NextResponse.json({ ok: false, error: "name and entity required" }, { status: 400 });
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
