// Waitlist signups (Dec 13, 2026).
//   POST -> public. The landing page form joins the waitlist. The
//           email is stored lowercased and unique, so a repeat join
//           answers alreadyJoined and keeps one row.
//   GET  -> admin only. The signup list for the /waitlist page.
import { getDb } from "@/lib/db";
import { jsonResponse } from "@/lib/crm-server";
import { getSessionUser } from "@/lib/auth";
import { listWaitlistSignups } from "@/lib/waitlist";
import { joinWebsiteWaitlist } from "@/lib/website/waitlist";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return jsonResponse({ error: "Enter a valid email address." }, 400);
  }
  try {
    const result = await joinWebsiteWaitlist(getDb(), body.email, {
      source: body.source, page: body.page, referrer: body.referrer ?? request.headers.get("referer") ?? "",
      utmSource: body.utmSource, utmMedium: body.utmMedium, utmCampaign: body.utmCampaign,
    }, {siteId: process.env.ACTUS_WAITLIST_SITE_ID, host: new URL(request.url).hostname, name: body.name});
    return jsonResponse({ ok: true, email: result.email, alreadyJoined: !result.created });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Could not save your signup.";
    const status = /valid email/.test(message) ? 400 : 500;
    return jsonResponse(
      { error: status === 400 ? message : "Could not save your signup. Try again in a moment." },
      status
    );
  }
}

export async function GET(request: Request) {
  const session = await getSessionUser(request);
  if (!session) return jsonResponse({ error: "Not signed in" }, 401);
  if (session.role !== "Admin") {
    return jsonResponse({ error: "Only an admin can see the waitlist." }, 403);
  }
  const signups = await listWaitlistSignups(getDb());
  return jsonResponse({ ok: true, count: signups.length, signups });
}
