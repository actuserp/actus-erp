import { getDb } from "@/lib/db";
import { authJson } from "@/lib/auth";
import { esignCaller, requireBusinessAccess } from "@/lib/esign-access";
import { businessNameForEntity, envelopeSummary, listReminders } from "@/lib/esign-store";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// The reminders list for one business: signing records still waiting
// on the signer, plus expired ones that need a fresh link. Each row
// carries the last reminded date. The copyable link comes from the
// remind route, because only the hash of each link is stored.
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const db = getDb();
  const caller = await esignCaller(request, db, params.get("asUser"));
  if (!caller) return authJson({ error: "Not signed in" }, 401);
  try {
    const entity = await requireBusinessAccess(db, caller, params.get("entity") || "");
    const businessName = await businessNameForEntity(entity, db);
    const reminders = await listReminders(entity, db);
    return authJson({
      ok: true,
      businessName,
      reminders: reminders.map((r) => ({
        ...envelopeSummary(r.envelope, businessName),
        status: r.status,
        daysWaiting: r.daysWaiting,
      })),
    });
  } catch (err) {
    return authJson(
      { error: err instanceof Error ? err.message : "Could not load the reminders list." },
      400
    );
  }
}
