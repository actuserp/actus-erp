import { timingSafeEqual } from "node:crypto";
import { jsonResponse } from "@/lib/crm-server";
import { checkDueSocialPosts } from "@/lib/social-scheduler";

export const dynamic = "force-dynamic";

// Publish every due Scheduled social post (LinkedIn + Facebook). This is
// a cron route: Vercel Cron calls it on a schedule, sending the
// CRON_SECRET as the x-cron-secret header. There is no in-process timer
// anymore (the app runs serverless). Without CRON_SECRET set, or with a
// wrong secret, the route answers 401 and runs nothing. The tick itself
// never throws: failures are recorded on the row and in the summary.
//
// Vercel Cron triggers GET requests, so GET is the scheduled entry point;
// POST is kept as well, so a local run or a manual trigger can call the
// same route with the same header. Both methods share the authorization
// check. The schedule lives in vercel.json (every 5 minutes).
function cronAuthorized(request: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const given = request.headers.get("x-cron-secret");
  if (!given) return false;
  const a = Buffer.from(given, "utf8");
  const b = Buffer.from(secret, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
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
