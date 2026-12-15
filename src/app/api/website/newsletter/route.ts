// Newsletter signup (builder F, feature 32).
// No live email provider is assumed: the signup is stored in
// website:form-submissions with the Newsletter flag, and the admin
// submissions list is the audience list until a provider is connected.
// PROVIDER HOOK: when an email provider is connected, subscribe the
// address there (after the insert below) and record the provider's
// subscriber id on the submission row.
import { websiteDb, insertSeedRow } from "@/lib/website/store";
import { WEBSITE_DBS, newWfId } from "@/lib/website/types";
import { jsonResponse } from "@/lib/crm-server";
import { publicSiteForRequest } from "@/lib/website/access";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const body = (await request.json()) as { name?: string; email?: string };
  const email = String(body.email ?? "").trim();
  const name = String(body.name ?? "").trim() || "Newsletter subscriber";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return jsonResponse({ error: "valid email required" }, 400);
  const db = await websiteDb();
  const site = await publicSiteForRequest(db, request);
  if (!site) return jsonResponse({ error: "site not found" }, 404);
  const id = newWfId("s");
  const today = new Date().toISOString().slice(0, 10);
  await insertSeedRow(db, WEBSITE_DBS.submissions, [id, "newsletter", name, email, "Newsletter signup", today, "Newsletter", "", site.entity], "Ron Burgundy");
  // PROVIDER HOOK (see header): subscribe `email` with the connected
  // email provider here once one exists. No provider is connected yet.
  return jsonResponse({ ok: true, submissionId: id });
}
