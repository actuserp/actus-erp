import { timingSafeEqual } from "node:crypto";
import { jsonResponse } from "@/lib/crm-server";
import { checkDueSocialPosts } from "@/lib/social-scheduler";

export const dynamic = "force-dynamic";

// Publish every due Scheduled social post (LinkedIn + Facebook). This is
// a cron route: Vercel Cron calls it on a schedule, sending the
// CRON_SECRET as the Authorization Bearer token. A manual or external
// caller may send the same secret as the x-cron-secret header instead.
// There is no in-process timer anymore (the app runs serverless).
// Without CRON_SECRET set, or with a wrong secret, the route answers
// 401 and runs nothing. The tick itself never throws: failures are
// recorded on the row and in the summary.
//
// Vercel Cron triggers GET requests, so GET is the scheduled entry point;
// POST is kept as well, so a local run or a manual trigger can call the
// same route with the same header. Both methods share the authorization
// check. The schedule lives in vercel.json (daily by default, so a
// Hobby deployment passes; a paid plan can tighten it to 5 minutes).
//
// NOTE (Dec 10, 2026, auth gaps): the route used to accept only
// x-cron-secret, which Vercel Cron never sends (it sends
// Authorization: Bearer <CRON_SECRET>), and the middleware session gate
// blocked the cron outright because the route was not exempt. Both are
// fixed here: the route accepts either header form, and the middleware
// exempts the tick paths because the route validates CRON_SECRET
// itself (same shape as the Stripe webhook exemption).
function cronAuthorized(request: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const b = Buffer.from(secret, "utf8");
  const matches = (given: string | null): boolean => {
    if (!given) return false;
    const a = Buffer.from(given, "utf8");
    return a.length === b.length && timingSafeEqual(a, b);
  };
  // Vercel Cron: Authorization: Bearer <CRON_SECRET>.
  const bearer = request.headers.get("authorization");
  if (bearer && bearer.toLowerCase().startsWith("bearer ") && matches(bearer.slice(7))) return true;
  // Manual run / external scheduler: x-cron-secret: <CRON_SECRET>.
  return matches(request.headers.get("x-cron-secret"));
}

async function runTick(request: Request) {
  if (!cronAuthorized(request)) return jsonResponse({ error: "unauthorized" }, 401);
  const summary = await checkDueSocialPosts();
  return jsonResponse({ ok: true, ...summary });
}

export async function GET(request: Request) {
  return runTick(request);
}

export async function POST(request: Request) {
  return runTick(request);
}
