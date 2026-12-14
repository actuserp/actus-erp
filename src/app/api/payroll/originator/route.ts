import { getDb } from "@/lib/db";
import { authJson, getSessionUser } from "@/lib/auth";
import { jsonResponse } from "@/lib/crm-server";
import { getPayrollOriginator, liveExportBlocker, savePayrollOriginator } from "@/lib/payroll-export";
import { resolveEntity } from "@/lib/ai";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Payroll originator settings per business (Batch A P0). Admin only.
// Live NACHA export stays off until these settings exist and a bank
// test file is marked verified here.
export async function GET(request: Request) {
  const session = await getSessionUser(request);
  if (!session) return authJson({ error: "Not signed in" }, 401);
  if (session.role !== "Admin") return authJson({ error: "Admin only" }, 403);
  const entity = resolveEntity(session, new URL(request.url).searchParams.get("entity"));
  const originator = await getPayrollOriginator(getDb(), entity);
  return jsonResponse({ ok: true, entity, originator, liveExportBlocked: liveExportBlocker(originator) });
}

export async function POST(request: Request) {
  const session = await getSessionUser(request);
  if (!session) return authJson({ error: "Not signed in" }, 401);
  if (session.role !== "Admin") return authJson({ error: "Admin only" }, 403);
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return jsonResponse({ error: "Invalid JSON body" }, 400);
  }
  const entity = resolveEntity(session, typeof body.entity === "string" ? body.entity : null);
  const str = (k: string) => (typeof body[k] === "string" ? (body[k] as string) : "");
  try {
    const originator = await savePayrollOriginator(getDb(), {
      entity,
      routingNumber: str("routingNumber"),
      companyId: str("companyId"),
      bankName: str("bankName"),
      bankTestVerifiedAt: body.bankTestVerified === true ? new Date().toISOString() : str("bankTestVerifiedAt"),
      bankTestVerifiedBy: body.bankTestVerified === true ? session.name : str("bankTestVerifiedBy"),
      providerName: str("providerName"),
      providerReviewedAt: body.providerReviewed === true ? new Date().toISOString() : str("providerReviewedAt"),
      providerReviewedBy: body.providerReviewed === true ? session.name : str("providerReviewedBy"),
    });
    return jsonResponse({ ok: true, originator, liveExportBlocked: liveExportBlocker(originator) });
  } catch (err) {
    return jsonResponse({ error: err instanceof Error ? err.message : "Could not save originator settings." }, 400);
  }
}
