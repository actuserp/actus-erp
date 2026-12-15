// Website submissions list (builder F, features 28, 32).
import { websiteDb, listSeedRows } from "@/lib/website/store";
import { WEBSITE_DBS } from "@/lib/website/types";
import { jsonResponse } from "@/lib/crm-server";
import { entityTag, requireWebsiteEditor } from "@/lib/website/access";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const newsletterOnly = new URL(request.url).searchParams.get("newsletter") === "1";
  const db = await websiteDb();
  let editor;
  try { editor = await requireWebsiteEditor(db, request, { scope: "read" }); }
  catch (err) { const e = err as { status?: number; message?: string }; return jsonResponse({ ok: false, error: e.message ?? "Unauthorized" }, e.status ?? 401); }
  const table = await listSeedRows(db, WEBSITE_DBS.submissions);
  const rows = table.rows
    .filter((r) => entityTag(r.get("Entity")) === editor.entity)
    .filter((r) => !newsletterOnly || r.get("Newsletter") === "Newsletter")
    .map((r) => ({ id: r.id, form: r.get("Form"), name: r.get("Name"), email: r.get("Email"), message: r.get("Message"), created: r.get("Created"), newsletter: r.get("Newsletter"), crmDeal: r.get("CRM deal") }));
  return jsonResponse({ ok: true, rows });
}
