// Website submissions list (builder F, features 28, 32).
import { websiteDb, listSeedRows } from "@/lib/website/store";
import { WEBSITE_DBS } from "@/lib/website/types";
import { jsonResponse } from "@/lib/crm-server";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const newsletterOnly = new URL(request.url).searchParams.get("newsletter") === "1";
  const db = await websiteDb();
  const table = await listSeedRows(db, WEBSITE_DBS.submissions);
  const rows = table.rows
    .filter((r) => !newsletterOnly || r.get("Newsletter") === "Newsletter")
    .map((r) => ({ id: r.id, form: r.get("Form"), name: r.get("Name"), email: r.get("Email"), message: r.get("Message"), created: r.get("Created"), newsletter: r.get("Newsletter"), crmDeal: r.get("CRM deal") }));
  return jsonResponse({ ok: true, rows });
}
