// Website builder API: client portal (feature 54) and AI (58-63).
// Portal: GET ?token=... resolves the token link and returns the
// client's invoices and projects. No passwords anywhere.
import { NextResponse } from "next/server";
import { portalInvoices, portalProjects, resolvePortalToken } from "@/lib/website/portal";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const token = new URL(request.url).searchParams.get("token") ?? "";
  if (!token) return NextResponse.json({ ok: false, error: "token required" }, { status: 400 });
  const client = await resolvePortalToken(token);
  if (!client) return NextResponse.json({ ok: false, error: "Invalid or expired portal token" }, { status: 401 });
  return NextResponse.json({
    ok: true,
    client: { company: client.companyName, companyRef: client.companyRef, expires: client.expires },
    invoices: await portalInvoices(client.companyRef, client.entity),
    projects: await portalProjects(client.companyRef, client.entity),
  });
}
