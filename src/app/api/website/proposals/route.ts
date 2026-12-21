// Website approval queue (Dec 14, 2026).
// GET lists proposals for the caller's business. POST creates AI
// draft proposals, conversion proposals, and constraint website
// actions, or records the owner's approve or reject decision.
// Approval creates an unpublished draft. Nothing here publishes.
import { getDb } from "@/lib/db";
import { authJson, getSessionUser } from "@/lib/auth";
import { analyzeConstraints, resolveConstraintEntity } from "@/lib/constraints";
import {
  ensureActusStarterDraft, ensureActusSiteDrafts,
  decideWebsiteProposal,
  listWebsiteProposals,
  proposeAiDraft,
  proposeConstraintActions,
  proposeConversionChecks,
} from "@/lib/website/builder-server";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

async function businessName(db: ReturnType<typeof getDb>, entity: string): Promise<string> {
  try {
    const rows = (await db.prepare("SELECT cells FROM seed_rows WHERE db_key = 'users:entities'").all()) as { cells: string }[];
    for (const r of rows) {
      const cells = JSON.parse(r.cells) as unknown[];
      if (String(cells[1] ?? "") === entity) return String(cells[2] ?? "") || "Business";
    }
  } catch {
    /* display only */
  }
  return "Business";
}

export async function GET(request: Request) {
  const session = await getSessionUser(request);
  if (!session) return authJson({ error: "Not signed in" }, 401);
  const db = getDb();
  const entity = resolveConstraintEntity(session, new URL(request.url).searchParams.get("entity"));
  if (!session.entities.includes(entity)) return authJson({ error: "You do not have access to that business." }, 403);
  const proposals = await listWebsiteProposals(db, entity);
  return authJson({ proposals, businessName: await businessName(db, entity) });
}

export async function POST(request: Request) {
  const session = await getSessionUser(request);
  if (!session) return authJson({ error: "Not signed in" }, 401);
  const db = getDb();
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return authJson({ error: "request body must be JSON" }, 400);
  }
  const entity = resolveConstraintEntity(session, typeof body.entity === "string" ? body.entity : null);
  if (!session.entities.includes(entity)) return authJson({ error: "You do not have access to that business." }, 403);
  const name = await businessName(db, entity);
  const actor = session.name || session.email || "Owner";
  const action = String(body.action ?? "");
  try {
    if (action === "ai-draft") {
      const instruction = String(body.instruction ?? "").trim();
      if (!instruction) return authJson({ error: "instruction required" }, 400);
      const proposal = await proposeAiDraft(db, { entity, businessName: name, instruction, actor });
      return authJson({ proposal });
    }
    if (action === "conversion") {
      const pageId = String(body.pageId ?? "");
      if (!pageId) return authJson({ error: "pageId required" }, 400);
      const proposals = await proposeConversionChecks(db, { entity, pageId, actor });
      return authJson({ proposals });
    }
    if (action === "constraint") {
      const analysis = await analyzeConstraints(db, entity);
      const proposals = await proposeConstraintActions(db, {
        entity,
        businessName: name,
        verdict: analysis.verdict,
        bottleneckStage: analysis.bottleneck?.stage,
        // Overloaded zero net capacity has no percentage; pass the
        // 100 floor so spare-capacity actions are never proposed
        // into a week with no net hours left.
        capacityBookedPct: analysis.capacity?.overloaded
          ? 100
          : analysis.capacity?.utilization != null
            ? analysis.capacity.utilization * 100
            : undefined,
        signalIds: analysis.signals.map((s) => s.id),
        actor,
      });
      return authJson({ proposals, verdict: analysis.verdict });
    }
    if (action === "actus-starter") {
      // Existing installs get the Actus starter as an unpublished
      // draft in their own business, once: a repeat call returns
      // the existing draft instead of a suffixed copy.
      const page = await ensureActusStarterDraft(db, { entity, actor });
      return authJson({ page });
    }
    if (action === "actus-site") {
      const site = await ensureActusSiteDrafts(db, { entity, actor });
      return authJson({ site });
    }
    if (action === "decide") {
      const id = String(body.id ?? "");
      if (!id) return authJson({ error: "id required" }, 400);
      const proposal = await decideWebsiteProposal(db, {
        id,
        entity,
        approve: body.approve === true,
        actor,
        siteName: "Main site",
        owner: actor,
      });
      return authJson({ proposal });
    }
    return authJson({ error: "action must be ai-draft, conversion, constraint, actus-starter, or decide" }, 400);
  } catch (err) {
    return authJson({ error: err instanceof Error ? err.message : "Proposal failed." }, 400);
  }
}
