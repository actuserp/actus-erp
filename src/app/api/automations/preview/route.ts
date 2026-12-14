// POST /api/automations/preview: evaluate a rule's typed conditions
// against a test record and return the exact writes it would make,
// without writing anything (Batch C, ID 38).
import { getDb } from "@/lib/db";
import { authJson, getSessionUser } from "@/lib/auth";
import { loadRules, previewRule } from "@/lib/automation";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(request: Request) {
  const session = await getSessionUser(request);
  if (!session) return authJson({ error: "Not signed in" }, 401);
  let body: Record<string, unknown>;
  try { body = (await request.json()) as Record<string, unknown>; }
  catch { return authJson({ error: "Send a JSON body." }, 400); }
  const testRecord = (body.testRecord ?? {}) as Record<string, unknown>;
  if (typeof body.ruleId === "string" && body.ruleId) {
    const rule = (await loadRules(getDb())).find((r) => r.id === body.ruleId);
    if (!rule) return authJson({ error: "Rule not found." }, 404);
    return authJson(previewRule(rule, testRecord));
  }
  return authJson(previewRule({
    name: String(body.name ?? "Draft rule"), trigger: String(body.trigger ?? ""),
    condition: (body.condition ?? {}) as Record<string, unknown>,
    actionType: String(body.actionType ?? ""),
  }, testRecord));
}
