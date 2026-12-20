import { getDb } from "@/lib/db";
import { authJson, getSessionUser } from "@/lib/auth";
import { jsonResponse } from "@/lib/crm-server";
import { reverseJournalEntry } from "@/lib/journal-posting";
import { seedRowCells } from "@/lib/write-guards";
import { normalizeEntityTag } from "@/lib/company-access";
import { decidePermission } from "@/lib/permission-matrix";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Correct a posted journal entry with a linked reversal (Batch A
// P0). The original is never edited. The reversal date must fall in
// an open period for that business.
export async function POST(request: Request) {
  const session = await getSessionUser(request);
  if (!session) return authJson({ error: "Not signed in" }, 401);
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return jsonResponse({ error: "Invalid JSON body" }, 400);
  }
  const entryId = typeof body.entryId === "string" ? body.entryId : "";
  const date = typeof body.date === "string" ? body.date : "";
  if (!entryId || !date) return jsonResponse({ error: "entryId and date are required" }, 400);
  const db = getDb();
  const entry = await seedRowCells(db, "accounting:journal-entries", entryId);
  if (!entry) return jsonResponse({ error: "That journal entry does not exist." }, 404);
  if (!session.entities.includes(normalizeEntityTag(entry[4]))) {
    return jsonResponse({ error: "You do not have access to that business." }, 403);
  }
  // A03 matrix: reversing a posted entry is an accounting write
  // (Admin, Owner, Manager, or Finance), never Viewer/Staff.
  if (!decidePermission({ role: session.role, action: "update", resource: "accounting", entityAllowed: true }).allowed) {
    return jsonResponse({ error: "Your role cannot reverse journal entries." }, 403);
  }
  try {
    const posted = await reverseJournalEntry(db, {
      entryId,
      date,
      memo: typeof body.memo === "string" ? body.memo : undefined,
    });
    return jsonResponse({ ok: true, ...posted });
  } catch (err) {
    const status = (err as { status?: number }).status ?? 400;
    return jsonResponse({ error: err instanceof Error ? err.message : "Reversal failed." }, status);
  }
}
