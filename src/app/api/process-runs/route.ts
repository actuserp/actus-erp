// /api/process-runs: executable workflows (Batch C, IDs 13-20, 32,
// 33, 36). Publish an immutable version, compare Current against
// Future A/B/C, record the chosen alternative, start a run bound to
// a job or order, move it step by step, version AI skills, and run
// a skill at a step into a reviewable draft proposal. Session
// gated and scoped to a business the user may access.
import { getDb } from "@/lib/db";
import { authJson, getSessionUser } from "@/lib/auth";
import { resolveConstraintEntity } from "@/lib/constraints";
import {
  ackSop, approveSkillVersion, approvedSkillPrompt, compareDesigns, createProposal, decideProposal,
  getDesignChoice, getRun, getVersion, listProposals, listRuns, listSkillVersions,
  listVersions, publishSkillVersion, publishVersion, recordDesignChoice,
  startRun, transitionRun, PHASES, type Phase, type ProcessGraph,
} from "@/lib/process-execution";
import {
  aiProvider, chatWithProvider, getApiKeyPublic, getDecryptedApiKey,
  getSettings, getSkill, listApiKeys,
} from "@/lib/ai";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Body = Record<string, unknown>;
const text = (b: Body, k: string) => (typeof b[k] === "string" ? (b[k] as string).trim() : "");
const isPhase = (v: string): v is Phase => (PHASES as string[]).includes(v);

export async function GET(request: Request) {
  const session = await getSessionUser(request);
  if (!session) return authJson({ error: "Not signed in" }, 401);
  const db = getDb();
  const params = new URL(request.url).searchParams;
  const entity = resolveConstraintEntity(session, params.get("entity"));
  try {
    const runId = params.get("runId") ?? "";
    if (runId) {
      const detail = await getRun(db, entity, runId);
      if (!detail) return authJson({ error: "Run not found for this business." }, 404);
      const props = await listProposals(db, entity, runId);
      return authJson({ ...detail, ...props });
    }
    const mapId = params.get("mapId") ?? "";
    const runRows = (await listRuns(db, entity, mapId)) as Record<string, unknown>[];
    // Enrich each run with its current node and outgoing branches
    // so the panel can offer explicit branch buttons at a decision
    // instead of a Complete button that would pick a branch.
    const runs = await Promise.all(runRows.map(async (run) => {
      const version = await getVersion(db, entity, String(run.version_id)).catch(() => null);
      const node = version?.graph.nodes.find((n) => n.id === run.current_node_id);
      const branches = version && node
        ? version.graph.edges.filter((e) => e.from === node.id)
            .map((e) => ({ edgeId: e.id, label: e.label || e.id }))
        : [];
      return { ...run, currentNodeKind: node?.kind ?? "", branches };
    }));
    return authJson({
      entity,
      versions: mapId ? await listVersions(db, entity, mapId) : [],
      choice: mapId ? await getDesignChoice(db, entity, mapId) : null,
      runs,
      ...(await listProposals(db, entity)),
    });
  } catch (err) {
    return authJson({ error: err instanceof Error ? err.message : "Could not read process runs." }, 502);
  }
}

export async function POST(request: Request) {
  const session = await getSessionUser(request);
  if (!session) return authJson({ error: "Not signed in" }, 401);
  const db = getDb();
  let body: Body;
  try { body = (await request.json()) as Body; }
  catch { return authJson({ error: "Send a JSON body with an action." }, 400); }
  const entity = resolveConstraintEntity(session, text(body, "entity") || null);
  const action = text(body, "action");
  const canManage = session.role === "Admin" || session.role === "Manager";
  try {
    if (action === "compare") {
      const graphs = (body.graphs ?? {}) as Partial<Record<Phase, ProcessGraph>>;
      return authJson({ comparison: compareDesigns(graphs) });
    }
    if (action === "publish") {
      if (!canManage) return authJson({ error: "Admin or Manager only" }, 403);
      const phase = text(body, "phase");
      if (!isPhase(phase) || !text(body, "mapId") || !body.graph) {
        return authJson({ error: "Pick a design (Current, Future A, B, or C) and send its graph." }, 400);
      }
      return authJson(await publishVersion(db, entity, text(body, "mapId"), phase, body.graph as ProcessGraph, session.name));
    }
    if (action === "choose-design") {
      if (!canManage) return authJson({ error: "Admin or Manager only" }, 403);
      const phase = text(body, "phase");
      if (!isPhase(phase) || !text(body, "mapId")) return authJson({ error: "Pick the chosen alternative." }, 400);
      return authJson(await recordDesignChoice(db, entity, text(body, "mapId"), phase, session.name, text(body, "note")));
    }
    if (action === "start-run") {
      if (!text(body, "versionId") || !text(body, "idempotencyKey")) {
        return authJson({ error: "Publish a version first; a run needs its version and an idempotency key." }, 400);
      }
      const phase = text(body, "phase");
      return authJson(await startRun(db, entity, {
        versionId: text(body, "versionId"),
        phase: isPhase(phase) ? phase : undefined,
        linkedDbKey: text(body, "linkedDbKey"), linkedRecordId: text(body, "linkedRecordId"),
        linkedTitle: text(body, "linkedTitle"), idempotencyKey: text(body, "idempotencyKey"),
      }, session.name));
    }
    if (action === "transition") {
      if (!text(body, "runId") || !text(body, "stepAction") || !text(body, "idempotencyKey")) {
        return authJson({ error: "A step move needs the run, the move, and an idempotency key." }, 400);
      }
      return authJson(await transitionRun(db, entity, text(body, "runId"), {
        action: text(body, "stepAction"), edgeId: text(body, "edgeId"),
        note: text(body, "note"), idempotencyKey: text(body, "idempotencyKey"),
      }, session.name));
    }
    if (action === "ack-sop") {
      return authJson(await ackSop(db, entity, text(body, "sopId"), text(body, "sopVersion"), session.name));
    }
    if (action === "publish-skill-version") {
      if (!canManage) return authJson({ error: "Admin or Manager only" }, 403);
      const skill = await getSkill(db, entity, text(body, "skillId"));
      if (!skill) return authJson({ error: "Skill not found for this business." }, 404);
      const examples = Array.isArray(body.examples) ? body.examples : [];
      return authJson(await publishSkillVersion(db, entity, skill.id,
        {
          name: skill.name, instructions: skill.instructions, contextNotes: skill.contextNotes,
          memoryNotes: skill.memoryNotes, examples: skill.examples, tools: skill.tools,
        },
        examples, body.approved !== false, session.name));
    }
    if (action === "approve-skill-version") {
      if (!canManage) return authJson({ error: "Admin or Manager only" }, 403);
      return authJson(await approveSkillVersion(db, entity, text(body, "skillId"), Number(body.versionNo) || 0));
    }
    if (action === "skill-versions") {
      return authJson({ versions: await listSkillVersions(db, entity, text(body, "skillId")) });
    }
    if (action === "run-skill") {
      // Run skill at a step: the output lands as a draft proposal a
      // named reviewer approves or rejects. Nothing is applied here.
      const skillId = text(body, "skillId");
      const skill = skillId ? await getSkill(db, entity, skillId) : null;
      const versions = skillId ? await listSkillVersions(db, entity, skillId) : [];
      // Execute the approved snapshot, not the live skill row: the
      // skill may have been edited since that version was approved,
      // and the proposal records the approved version number, so
      // the prompt has to be that version's text. With no approved
      // version, the live skill runs as an unapproved draft (v0)
      // and the proposal review still gates the output.
      const approved = approvedSkillPrompt(versions);
      let draft = text(body, "draft");
      let model = text(body, "model");
      let error = "";
      const started = Date.now();
      if (!draft) {
        const settings = await getSettings(db, entity);
        const keys = await listApiKeys(db, entity);
        const key = keys.find((k) => k.id === settings.defaultApiKeyId) ?? keys[0];
        if (!key) error = "Connect an AI API key first, or paste a draft to review.";
        else {
          try {
            const provider = aiProvider(key.provider);
            if (!provider) throw new Error("Unknown AI provider.");
            const decrypted = await getDecryptedApiKey(db, entity, key.id);
            if (!decrypted) throw new Error("The connected key could not be read.");
            const pub = await getApiKeyPublic(db, entity, key.id);
            model = pub?.model || provider.defaultModel;
            draft = await chatWithProvider(provider, pub ?? key, decrypted.secret, [
              { role: "system", content: approved ? approved.system
                : (skill?.instructions || "Draft the step output.") +
                  (skill?.contextNotes ? "\nContext: " + skill.contextNotes : "") },
              { role: "user", content: text(body, "input") || text(body, "beforeText") },
            ]);
          } catch (err) {
            error = err instanceof Error ? err.message : "The provider call failed.";
          }
        }
      }
      const minutesSaved = Math.max(0, Number(body.minutesSaved) || 0);
      const costUsd = Math.max(0, Number(body.costUsd) || 0);
      const result = await createProposal(db, entity, {
        runId: text(body, "runId"), nodeId: text(body, "nodeId"), stepId: text(body, "stepId"),
        skillId, skillVersion: approved ? approved.versionNo : 0,
        model, beforeText: text(body, "beforeText"), afterText: draft,
        costUsd, minutesSaved, error,
        idempotencyKey: text(body, "idempotencyKey") || `run-skill-${Date.now()}`,
      }, session.name);
      return authJson({ ...result, elapsedMs: Date.now() - started, error: error || undefined });
    }
    if (action === "decide-proposal") {
      const decision = text(body, "decision");
      if (decision !== "approved" && decision !== "rejected") {
        return authJson({ error: "Decide approved or rejected." }, 400);
      }
      return authJson({
        proposal: await decideProposal(db, entity, text(body, "proposalId"), decision,
          session.name, typeof body.currentText === "string" ? body.currentText : undefined),
      });
    }
    return authJson({ error: "Unknown action: " + action }, 400);
  } catch (err) {
    return authJson({ error: err instanceof Error ? err.message : "That did not work." }, 400);
  }
}
