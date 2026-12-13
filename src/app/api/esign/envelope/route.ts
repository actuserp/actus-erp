import { getDb } from "@/lib/db";
import { authJson } from "@/lib/auth";
import { esignCaller, requireBusinessAccess } from "@/lib/esign-access";
import {
  businessNameForEntity,
  envelopeSummary,
  expireEnvelopeIfNeeded,
  getEnvelopeById,
  getEnvelopeBySeedRow,
  getEnvelopeFields,
} from "@/lib/esign-store";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Owner view of one envelope, by envelope id or by its list row id.
// Query: ?id= or ?seedRowId=, plus ?entity= and ?asUser=. Used by
// the record panel in the app. The signing link is never returned
// here. Only the hash of each link token is stored, so a copyable
// link comes from the send and reminder responses. An envelope from
// another business reads as missing.
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const db = getDb();
  const caller = await esignCaller(request, db, params.get("asUser"));
  if (!caller) return authJson({ error: "Not signed in" }, 401);
  try {
    const entity = await requireBusinessAccess(db, caller, params.get("entity") || "");
    let envelope =
      (params.get("id") ? await getEnvelopeById(params.get("id") as string, db) : null) ||
      (params.get("seedRowId") ? await getEnvelopeBySeedRow(params.get("seedRowId") as string, db) : null);
    if (!envelope || envelope.entity !== entity) {
      return authJson({ ok: false, envelope: null, fields: [] });
    }
    envelope = await expireEnvelopeIfNeeded(envelope, db);
    const fields = await getEnvelopeFields(envelope.id, db);
    return authJson({
      ok: true,
      envelope: envelopeSummary(envelope, await businessNameForEntity(entity, db)),
      fields: fields.map((f) => ({
        id: f.id,
        type: f.type,
        page: f.page,
        x: f.x,
        y: f.y,
        width: f.width,
        height: f.height,
      })),
    });
  } catch (err) {
    return authJson(
      { error: err instanceof Error ? err.message : "Could not load that signing record." },
      400
    );
  }
}
