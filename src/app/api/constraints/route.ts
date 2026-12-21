// /api/constraints: the constraint finder analysis and its
// follow-through writes (Dec 10, 2026; Batch B Dec 14, 2026,
// scorecard IDs 21 to 30).
//
// GET returns the competing supply and demand scores, the verdict
// (supply, demand, mixed, or insufficient evidence), capacity in
// booked against available hours, stage meanings with unmapped
// stages flagged, profit unlocked, the limiting step, experiments,
// any owner-confirmed override, source status per feed, and the six
// dashboard answers. POST records a stage meaning, starts or
// completes an experiment with its baseline, or records the owner's
// confirmed cause. Every request is session gated, visibility
// checked, and scoped to a business the user may access; business
// names stay user-facing and entity tags stay internal.
import { getDb } from "@/lib/db";
import { authJson, getSessionUser } from "@/lib/auth";
import {
  analyzeConstraints,
  clearVerdictOverride,
  completeExperiment,
  createExperiment,
  deleteExperiment,
  isConstraintSource,
  isStageMeaning,
  resolveConstraintEntity,
  setStageMeaning,
  setVerdictOverride,
  type ConstraintOptions,
} from "@/lib/constraints";
import { ensureProcessCategoryColumns } from "@/lib/process-categories";
import { isItemVisible } from "@/lib/visibility";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

async function entityNameFor(db: ReturnType<typeof getDb>, entity: string): Promise<string> {
  try {
    const rows = (await db.prepare("SELECT cells FROM seed_rows WHERE db_key = 'users:entities'").all()) as { cells: string }[];
    for (const r of rows) {
      const cells = JSON.parse(r.cells) as unknown[];
      if (String(cells[1] ?? "") === entity) return String(cells[2] ?? "");
    }
  } catch {
    /* name is display only */
  }
  return "";
}

function optionsFrom(params: URLSearchParams): ConstraintOptions {
  const num = (key: string) => {
    const v = Number(params.get(key));
    return Number.isFinite(v) && v > 0 ? v : undefined;
  };
  // F2: an explicit capacity change may be zero hours, and a change
  // cost may be zero. Presence is the signal, so these two keep 0
  // instead of reading as "not entered".
  const numAllowZero = (key: string) => {
    if (!params.has(key) || params.get(key) === "") return undefined;
    const v = Number(params.get(key));
    return Number.isFinite(v) && v >= 0 ? v : undefined;
  };
  return {
    windowDays: num("windowDays"),
    targetWins: num("targetWins"),
    changeCost: numAllowZero("changeCost"),
    extraCapacityHours: numAllowZero("extraCapacityHours"),
  };
}

export async function GET(request: Request) {
  const session = await getSessionUser(request);
  if (!session) return authJson({ error: "Not signed in" }, 401);
  const db = getDb();
  const params = new URL(request.url).searchParams;
  const entity = resolveConstraintEntity(session, params.get("entity"));
  const visible = await isItemVisible(db, entity, "constraints", session.role, session.userId);
  if (!visible) return authJson({ error: "Constraints is not visible for your role." }, 403);
  try {
    await ensureProcessCategoryColumns(db);
    const analysis = await analyzeConstraints(db, entity, undefined, optionsFrom(params));
    return authJson({ ...analysis, entity, entityName: await entityNameFor(db, entity) });
  } catch (err) {
    return authJson({ error: err instanceof Error ? err.message : "Could not read the business data." }, 502);
  }
}

type Body = Record<string, unknown>;

function text(body: Body, key: string): string {
  return typeof body[key] === "string" ? (body[key] as string).trim() : "";
}

function number(body: Body, key: string): number {
  const v = Number(body[key]);
  return Number.isFinite(v) ? v : 0;
}

export async function POST(request: Request) {
  const session = await getSessionUser(request);
  if (!session) return authJson({ error: "Not signed in" }, 401);
  const db = getDb();
  let body: Body;
  try {
    body = (await request.json()) as Body;
  } catch {
    return authJson({ error: "Send a JSON body with an action." }, 400);
  }
  const entity = resolveConstraintEntity(session, text(body, "entity") || null);
  const visible = await isItemVisible(db, entity, "constraints", session.role, session.userId);
  if (!visible) return authJson({ error: "Constraints is not visible for your role." }, 403);
  const action = text(body, "action");
  const canManage = session.role === "Admin" || session.role === "Manager";
  try {
    if (action === "map-stage") {
      if (!canManage) return authJson({ error: "Admin or Manager only" }, 403);
      const source = body.source;
      const meaning = body.meaning;
      const stage = text(body, "stage");
      if (!isConstraintSource(source) || !isStageMeaning(meaning) || stage === "") {
        return authJson({ error: "Pick a source, a stage, and a meaning: open, committed, completed, or cancelled." }, 400);
      }
      await setStageMeaning(db, entity, source, stage, meaning, session.name);
    } else if (action === "create-experiment") {
      if (!canManage) return authJson({ error: "Admin or Manager only" }, 403);
      const title = text(body, "title");
      const owner = text(body, "owner");
      const targetMetric = text(body, "targetMetric");
      const reviewDate = text(body, "reviewDate");
      if (!title || !owner || !targetMetric || !reviewDate) {
        return authJson({ error: "An experiment needs a title, an owner, a target metric, and a review date." }, 400);
      }
      // Baseline is measured now, from the live analysis, so the
      // result later compares against retained numbers (ID 30).
      const before = await analyzeConstraints(db, entity);
      const baselineValue =
        targetMetric === "supply score"
          ? before.scores.supply
          : targetMetric === "demand score"
            ? before.scores.demand
            : targetMetric === "booked hours percent"
              ? // Zero net capacity with booked load outstanding has
                // no percentage; 100 is the floor, and the retained
                // baseline detail carries the explicit overload so
                // it never reads as 0 percent booked.
                before.capacity.overloaded
                ? 100
                : Math.round((before.capacity.utilization ?? 0) * 100)
              : targetMetric === "open deals"
                ? before.coverage.deals
                : number(body, "baselineValue");
      await createExperiment(
        db,
        entity,
        {
          title,
          side: text(body, "side") || before.verdict,
          bottleneckStage: text(body, "bottleneckStage") || before.bottleneck?.stage || "",
          owner,
          targetMetric,
          targetValue: number(body, "targetValue"),
          baselineValue,
          baselineDetail: JSON.stringify({
            verdict: before.verdict,
            scores: before.scores,
            bottleneck: before.bottleneck?.stage ?? null,
            capacityUtilization: before.capacity.utilization,
            capacityOverloaded: before.capacity.overloaded,
            capacityOutstandingBookedHours: before.capacity.outstandingBookedHours,
            coverage: before.coverage,
            measuredAt: before.measuredAt,
          }),
          reviewDate,
          intervention: text(body, "intervention"),
        },
        session.name
      );
    } else if (action === "complete-experiment") {
      if (!canManage) return authJson({ error: "Admin or Manager only" }, 403);
      const id = text(body, "id");
      if (!id) return authJson({ error: "Pick the experiment to complete." }, 400);
      const done = await completeExperiment(db, entity, id, number(body, "resultValue"), text(body, "resultNote"));
      if (!done) return authJson({ error: "That experiment does not belong to this business." }, 404);
    } else if (action === "delete-experiment") {
      if (!canManage) return authJson({ error: "Admin or Manager only" }, 403);
      const id = text(body, "id");
      if (!id) return authJson({ error: "Pick the experiment to delete." }, 400);
      const deleted = await deleteExperiment(db, entity, id);
      if (!deleted) return authJson({ error: "That experiment does not belong to this business." }, 404);
    } else if (action === "override") {
      if (session.role !== "Admin") return authJson({ error: "Admin only" }, 403);
      const verdict = text(body, "verdict");
      const cause = text(body, "cause");
      const evidence = text(body, "evidence");
      const reviewDate = text(body, "reviewDate");
      if (!["supply", "demand", "mixed"].includes(verdict) || !cause || !evidence || !reviewDate) {
        return authJson({ error: "A confirmed cause needs a verdict, the cause, the evidence, and a review date." }, 400);
      }
      await setVerdictOverride(
        db,
        entity,
        { verdict, cause, evidence, reviewDate, owner: text(body, "owner") || session.name },
        session.name
      );
    } else if (action === "clear-override") {
      if (session.role !== "Admin") return authJson({ error: "Admin only" }, 403);
      await clearVerdictOverride(db, entity);
    } else {
      return authJson({ error: "Unknown action." }, 400);
    }
    await ensureProcessCategoryColumns(db);
    const analysis = await analyzeConstraints(db, entity);
    return authJson({ ...analysis, entity, entityName: await entityNameFor(db, entity) });
  } catch (err) {
    return authJson({ error: err instanceof Error ? err.message : "Could not save that change." }, 502);
  }
}
