// /api/process-runs: executable workflows (Batch C, IDs 13-20, 32,
// 33, 36; Review B3-B6). Publish an immutable Current state
// version (alternate designs are BPIC diagnostic territory and are
// archived out of Actus), start a run bound to a picked record,
// move it step by step,
// acknowledge the frozen step's SOP, version AI skills, run the
// frozen step's skill into a reviewable draft, and save/preview the
// typed workflow trigger. Session gated and scoped to a business
// the user may access. Identity is always the session's stable user
// id; display names from the client are never trusted (B5).
import { getDb } from "@/lib/db";
import { authJson, getSessionUser, type SessionUser } from "@/lib/auth";
import { resolveConstraintEntity } from "@/lib/constraints";
import {
  ackRunSop, ackSop, actorMayTakeStep, approveSkillVersion, compareDesigns,
  createProposal, decideProposal, evaluateTrigger, frozenStepSkillPrompt,
  getDesignChoice, getRun, getVersion, getWorkflowTrigger, listProposals,
  listRuns, listSkillVersions, listVersions, lookupLinkedRecord,
  publishSkillVersion, publishVersion, recordDesignChoice,
  currentVisitKey, resolveStepOwnership, runEscalated, saveWorkflowTrigger, sopAckedFor, startRun,
  transitionRun, PHASES, type Phase, type ProcessActor, type ProcessGraph,
  type ProcessStep,
} from "@/lib/process-execution";
import {
  aiProvider, aiRequestsToday, chatWithProvider, getDecryptedApiKey,
  getSettings, getSkill, listApiKeys, logAiEvent,
} from "@/lib/ai";
import { buildAiExplanation, checkAiBudget, resolveAiSelection } from "@/lib/ai-actions";
import { loadWorkQueue } from "@/lib/work-queue";
import { listDeliveries, processOutbox, replayDelivery, rerunDelivery } from "@/lib/event-outbox";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Body = Record<string, unknown>;
const text = (b: Body, k: string) => (typeof b[k] === "string" ? (b[k] as string).trim() : "");
const isPhase = (v: string): v is Phase => (PHASES as string[]).includes(v);
const actorOf = (session: SessionUser): ProcessActor => ({
  id: session.userId, name: session.name, role: session.role,
});

/** SOP title/body from the SOP library when the step's sopId names a
 *  library row (by id or title); otherwise the id itself is shown. */
async function sopDetail(db: ReturnType<typeof getDb>, step: ProcessStep | null) {
  if (!step?.sopId) return null;
  let title = step.sopId;
  try {
    const rows = (await db.prepare("SELECT id, cells FROM seed_rows WHERE db_key=?")
      .all("workflows:sop-library-and-knowledge-base")) as { id: string; cells: string }[];
    for (const r of rows) {
      const cells = JSON.parse(r.cells) as unknown[];
      if (r.id === step.sopId || String(cells[1] ?? "") === step.sopId) {
        title = String(cells[1] ?? step.sopId);
        break;
      }
    }
  } catch { /* library unreadable: show the id */ }
  return { sopId: step.sopId, sopVersion: step.sopVersion ?? "", title };
}

export async function GET(request: Request) {
  const session = await getSessionUser(request);
  if (!session) return authJson({ error: "Not signed in" }, 401);
  const db = getDb();
  const params = new URL(request.url).searchParams;
  const entity = resolveConstraintEntity(session, params.get("entity"));
  const actor = actorOf(session);
  try {
    const runId = params.get("runId") ?? "";
    if (runId) {
      const detail = await getRun(db, entity, runId);
      if (!detail) return authJson({ error: "Run not found for this business." }, 404);
      const props = await listProposals(db, entity, runId);
      return authJson({
        ...detail, ...props,
        sop: await sopDetail(db, detail.currentStep),
        sopAcked: await sopAckedFor(db, entity, detail.currentStep, actor),
      });
    }
    const mapId = params.get("mapId") ?? "";
    const workflowId = params.get("workflowId") ?? "";
    const runRows = (await listRuns(db, entity, mapId)) as Record<string, unknown>[];
    // Enrich each run with its frozen current step, branches, SOP
    // acknowledgement state, and whether this user may take it, so
    // the panel shows the real controls for the real step (B4/B5)
    // and explicit branch buttons at a decision.
    const runs = await Promise.all(runRows.map(async (run) => {
      const version = await getVersion(db, entity, String(run.version_id)).catch(() => null);
      const node = version?.graph.nodes.find((n) => n.id === run.current_node_id);
      const step = node?.stepId
        ? version?.graph.steps.find((s) => s.id === node.stepId) ?? null : null;
      const branches = version && node
        ? version.graph.edges.filter((e) => e.from === node.id)
            .map((e) => ({ edgeId: e.id, label: e.label || e.id }))
        : [];
      const ownership = await resolveStepOwnership(db, entity, step ?? undefined);
      ownership.holderUserId = String(run.holder_user_id ?? "");
      ownership.holderBusinessRoleId = String(run.holder_business_role_id ?? "");
      const runEvents = (await db.prepare("SELECT * FROM process_step_events WHERE run_id=? ORDER BY created_at, id")
        .all(String(run.id)).catch(() => [])) as Record<string, unknown>[];
      const escalated = node ? runEscalated(runEvents, node.id) : false;
      return {
        ...run,
        versionNo: version?.version_no ?? null,
        currentNodeKind: node?.kind ?? "",
        currentNodeTitle: node?.title ?? "",
        currentStep: step,
        branches,
        sop: await sopDetail(db, step),
        sopAcked: await sopAckedFor(db, entity, step, actor),
        ownership,
        visitKey: node ? currentVisitKey(runEvents, node.id) : "",
        revision: Number(run.revision ?? 1) || 1,
        escalated,
        mayTakeStep: actorMayTakeStep(actor, ownership, escalated),
      };
    }));
    return authJson({
      entity,
      versions: mapId ? await listVersions(db, entity, mapId) : [],
      choice: mapId ? await getDesignChoice(db, entity, mapId) : null,
      trigger: workflowId ? await getWorkflowTrigger(db, entity, workflowId).catch(() => null) : null,
      deliveries: workflowId ? await listDeliveries(db, entity, workflowId) : [],
      workQueue: await loadWorkQueue(db, entity).catch(() => null),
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
  const actor = actorOf(session);
  const canManage = session.role === "Admin" || session.role === "Manager";
  try {
    if (action === "compare") {
      // Current state summary only. Any alternate-design graphs a
      // stale client sends are ignored, never echoed back.
      const graphs = (body.graphs ?? {}) as Partial<Record<Phase, ProcessGraph>>;
      return authJson({ comparison: compareDesigns({ current: graphs.current ?? null }) });
    }
    if (action === "publish") {
      if (!canManage) return authJson({ error: "Admin or Manager only" }, 403);
      const phase = text(body, "phase") || "current";
      if (!isPhase(phase) || !text(body, "mapId") || !body.graph) {
        return authJson({ error: "Actus publishes the Current state only. Send the Current state graph." }, 400);
      }
      return authJson(await publishVersion(db, entity, text(body, "mapId"), phase, body.graph as ProcessGraph, session.name));
    }
    if (action === "choose-design") {
      if (!canManage) return authJson({ error: "Admin or Manager only" }, 403);
      const phase = text(body, "phase") || "current";
      if (!isPhase(phase) || !text(body, "mapId")) {
        return authJson({ error: "Actus keeps the Current state only. Alternate designs belong to the BPIC diagnostic." }, 400);
      }
      return authJson(await recordDesignChoice(db, entity, text(body, "mapId"), phase, session.name, text(body, "note")));
    }
    if (action === "start-run") {
      if (!text(body, "versionId") || !text(body, "idempotencyKey")) {
        return authJson({ error: "Publish a version first; a run needs its version and a fresh request id." }, 400);
      }
      // Review B3: a picked record must exist; its title labels the
      // run unless the user typed their own job title. Same title,
      // different request id = a different run.
      const linkedDbKey = text(body, "linkedDbKey");
      const linkedRecordId = text(body, "linkedRecordId");
      let linkedTitle = text(body, "linkedTitle");
      if (linkedDbKey || linkedRecordId) {
        const record = await lookupLinkedRecord(db, entity, linkedDbKey, linkedRecordId);
        if (!record) return authJson({ error: "That linked record does not exist. Pick a record again." }, 400);
        if (!linkedTitle) linkedTitle = record.title;
      }
      const phase = text(body, "phase");
      return authJson(await startRun(db, entity, {
        versionId: text(body, "versionId"),
        phase: isPhase(phase) ? phase : undefined,
        linkedDbKey, linkedRecordId, linkedTitle,
        workflowId: text(body, "workflowId"),
        idempotencyKey: text(body, "idempotencyKey"),
      }, actor));
    }
    if (action === "transition") {
      if (!text(body, "runId") || !text(body, "stepAction") || !text(body, "idempotencyKey")) {
        return authJson({ error: "A step move needs the run, the move, and an idempotency key." }, 400);
      }
      return authJson(await transitionRun(db, entity, text(body, "runId"), {
        action: text(body, "stepAction"), edgeId: text(body, "edgeId"),
        note: text(body, "note"), idempotencyKey: text(body, "idempotencyKey"),
      }, actor));
    }
    if (action === "ack-sop") {
      // Review B4: with a runId the SOP comes from the run's frozen
      // current step; the client cannot name a different SOP.
      if (text(body, "runId")) {
        return authJson(await ackRunSop(db, entity, text(body, "runId"), actor));
      }
      return authJson(await ackSop(db, entity, text(body, "sopId"), text(body, "sopVersion"), actor));
    }
    if (action === "save-trigger") {
      if (!canManage) return authJson({ error: "Admin or Manager only" }, 403);
      const filter = (body.filter ?? {}) as Record<string, unknown>;
      const trigger = await saveWorkflowTrigger(db, entity, {
        workflowId: text(body, "workflowId"), mapId: text(body, "mapId"),
        eventType: text(body, "eventType"), sourceId: text(body, "sourceId"),
        filter: {
          field: typeof filter.field === "string" ? filter.field : "",
          equals: typeof filter.equals === "string" ? filter.equals : "",
          contains: typeof filter.contains === "string" ? filter.contains : "",
          conditions: Array.isArray(filter.conditions)
            ? (filter.conditions as Record<string, unknown>[])
                .filter((c) => typeof c.field === "string" && typeof c.op === "string")
                .map((c) => ({ field: String(c.field), op: String(c.op), value: c.value }))
            : undefined,
        },
        versionId: text(body, "versionId"), status: text(body, "status"),
        pausedReason: text(body, "pausedReason"),
      }, actor);
      return authJson({ trigger });
    }
    if (action === "preview-trigger") {
      // Review B6 test preview: evaluate the typed contract against
      // a sample submission. Writes nothing, consumes no event id.
      const saved = text(body, "workflowId")
        ? await getWorkflowTrigger(db, entity, text(body, "workflowId")).catch(() => null)
        : null;
      const filter = (body.filter ?? saved?.filter ?? {}) as Record<string, unknown>;
      const candidate = {
        event_type: text(body, "eventType") || saved?.event_type || "form-submitted",
        source_id: text(body, "sourceId") || saved?.source_id || "",
        status: text(body, "status") || saved?.status || "Paused",
        version_id: text(body, "versionId") || saved?.version_id || "",
        paused_reason: text(body, "pausedReason") || saved?.paused_reason || "",
        filter: {
          field: typeof filter.field === "string" ? filter.field : "",
          equals: typeof filter.equals === "string" ? filter.equals : "",
          contains: typeof filter.contains === "string" ? filter.contains : "",
          conditions: Array.isArray(filter.conditions)
            ? (filter.conditions as Record<string, unknown>[])
                .filter((c) => typeof c.field === "string" && typeof c.op === "string")
                .map((c) => ({ field: String(c.field), op: String(c.op), value: c.value }))
            : saved?.filter?.conditions,
        },
      };
      const sample = (body.sample ?? {}) as Record<string, unknown>;
      const verdict = evaluateTrigger(candidate, {
        eventId: "preview", eventType: candidate.event_type,
        sourceId: text(body, "sampleSourceId") || candidate.source_id,
        payload: sample,
      }, text(body, "workflowStatus"));
      let firstStep = "";
      let versionNo: unknown = null;
      let previousVersionNo: unknown = null;
      if (saved?.previous_version_id) {
        const prev = await getVersion(db, entity, saved.previous_version_id).catch(() => null);
        previousVersionNo = prev?.version_no ?? null;
      }
      if (candidate.version_id) {
        const version = await getVersion(db, entity, candidate.version_id).catch(() => null);
        if (version) {
          versionNo = version.version_no;
          const start = version.graph.nodes.find((n) => n.kind === "start");
          const firstEdge = start ? version.graph.edges.find((e) => e.from === start.id) : undefined;
          firstStep = version.graph.nodes.find((n) => n.id === firstEdge?.to)?.title ?? "";
        }
      }
      return authJson({
        preview: {
          ...verdict, versionId: candidate.version_id, versionNo,
          previousVersionId: saved?.previous_version_id ?? "", previousVersionNo,
          pausedReason: candidate.paused_reason, firstStep,
          eventType: candidate.event_type, sourceId: candidate.source_id,
          conditions: candidate.filter.conditions ?? [],
        },
      });
    }
    if (action === "rerun-delivery" || action === "replay-delivery") {
      if (!canManage) return authJson({ error: "Admin or Manager only" }, 403);
      const deliveryId = text(body, "deliveryId");
      if (!deliveryId) return authJson({ error: "Pick a delivery first." }, 400);
      const delivery = action === "rerun-delivery"
        ? await rerunDelivery(db, entity, deliveryId, session.name, undefined, text(body, "requestId") || text(body, "idempotencyKey"))
        : await replayDelivery(db, entity, deliveryId, session.name);
      const dispatched = await processOutbox(db, { entity, limit: 10 }).catch(() => []);
      return authJson({ delivery, dispatched });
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
      // Review B4: the skill, step, and linked record all resolve
      // server-side from the run's frozen published version. Client
      // skillId/stepId fields are ignored, so editing a future draft
      // cannot change what an existing run executes.
      const runId = text(body, "runId");
      if (!runId) return authJson({ error: "Run a skill from a run, so its frozen step picks the skill." }, 400);
      const detail = await getRun(db, entity, runId);
      if (!detail) return authJson({ error: "Run not found for this business." }, 404);
      const step = detail.currentStep;
      if (!step?.skillId) {
        return authJson({ error: "The current step of this run has no AI skill configured." }, 400);
      }
      const ownership = await resolveStepOwnership(db, entity, step);
      const escalated = detail.currentNode ? runEscalated(detail.events, detail.currentNode.id) : false;
      if (!actorMayTakeStep(actor, ownership, escalated)) {
        return authJson({ error: "This step belongs to its assignee or queue. Only they can run its skill." }, 403);
      }
      const skill = await getSkill(db, entity, step.skillId);
      if (!skill) return authJson({ error: "The current step's skill does not exist for this business." }, 404);
      const versions = await listSkillVersions(db, entity, step.skillId);
      const approved = frozenStepSkillPrompt(step, versions);
      // Linked record context: the step's own link wins, then the
      // record the run was started for.
      const linked = (step.linkDbKey && step.linkRecordId)
        ? await lookupLinkedRecord(db, entity, step.linkDbKey, step.linkRecordId)
        : await lookupLinkedRecord(db, entity, String(detail.run.linked_db_key ?? ""), String(detail.run.linked_record_id ?? ""));
      const context = [
        `Step: ${step.title}`,
        detail.run.linked_title ? `Job: ${String(detail.run.linked_title)}` : "",
        linked ? `Linked record (${linked.dbKey} ${linked.recordId}): ${linked.title}\n${linked.context}` : "",
        text(body, "input") || text(body, "beforeText"),
      ].filter(Boolean).join("\n");
      // A01: only the approved (or frozen-pinned) skill version
      // runs. The live skill text may be an unapproved draft, so a
      // missing approved version pauses visibly instead of running
      // it. A pasted draft is the safe manual alternative and is
      // labeled manual, never dressed up as model output; client
      // model/cost claims are ignored.
      const manualDraft = text(body, "draft");
      let draft = manualDraft;
      let model = manualDraft ? "manual" : "";
      let providerId = manualDraft ? "manual" : "";
      let providerKeyId = "";
      let providerKeyLabel = "";
      let error = "";
      const started = Date.now();
      const settings = await getSettings(db, entity);
      const usedToday = await aiRequestsToday(db, entity);
      if (!manualDraft) {
        if (!approved) {
          return authJson({
            error: "This skill has no approved version yet, so the AI step is paused. Approve a skill version first, or paste a manual draft for review.",
            paused: true, manualAlternative: "Paste a manual draft for review, or approve a skill version in the AI tab.",
          }, 409);
        }
        const selection = resolveAiSelection({
          entity, settings, keys: await listApiKeys(db, entity), purpose: "step",
          stepKeyId: step.aiApiKeyId, stepModel: step.aiModel,
        });
        if (selection.paused) {
          return authJson({ error: selection.reason, paused: true, manualAlternative: selection.manualAlternative, authorizedAlternative: selection.authorizedAlternative }, 409);
        }
        const budget = checkAiBudget({ requestsUsedToday: usedToday, dailyRequestBudget: settings.dailyRequestBudget });
        if (!budget.ok) return authJson({ error: budget.reason, paused: true, manualAlternative: budget.manualAlternative }, 429);
        try {
          const provider = aiProvider(selection.key.provider);
          if (!provider) throw new Error("Unknown AI provider.");
          const decrypted = await getDecryptedApiKey(db, entity, selection.key.id);
          if (!decrypted) throw new Error("The configured key could not be read, so this step is paused. No other key was substituted.");
          providerId = provider.id; providerKeyId = selection.key.id; providerKeyLabel = selection.key.label;
          model = selection.model;
          draft = await chatWithProvider(provider, { ...decrypted.key, model: selection.model }, decrypted.secret, [
            { role: "system", content: approved.system },
            { role: "user", content: context },
          ]);
        } catch (err) {
          error = err instanceof Error ? err.message : "The provider call failed.";
        }
      }
      const minutesSaved = Number(step.minutesPerRun) || 0;
      const evidence = linked ? [{ dbKey: linked.dbKey, recordId: linked.recordId, title: linked.title }] : [];
      const explanation = buildAiExplanation({
        provider: providerId, providerKeyId, providerKeyLabel, model,
        promptVersion: approved ? `skill-v${approved.versionNo}` : "manual",
        entity, owner: session.name, requestedAction: `Draft step output: ${step.title}`,
        evidence, asOf: new Date().toISOString(),
        missingEvidence: linked ? [] : ["No linked record was in scope for this step."],
        before: context, after: draft, requestsUsedToday: usedToday,
        dailyRequestBudget: settings.dailyRequestBudget, latencyMs: Date.now() - started,
      });
      const result = await createProposal(db, entity, {
        runId, nodeId: detail.currentNode?.id ?? "", stepId: step.id,
        skillId: step.skillId, skillVersion: approved ? approved.versionNo : 0,
        model, beforeText: context, afterText: draft,
        costUsd: 0, minutesSaved, error,
        provider: providerId, providerKeyId, promptVersion: explanation.promptVersion,
        evidence, owner: session.name, requestedAction: explanation.requestedAction,
        sourceRevision: String(detail.run.revision ?? ""),
        latencyMs: Date.now() - started,
        idempotencyKey: text(body, "idempotencyKey") || `run-skill-${Date.now()}`,
      }, session.name);
      // Redacted activity record: provider reference and version
      // only, never key values or draft text.
      await logAiEvent(db, session.name,
        `AI proposal ${result.created ? "created" : "already existed"} for step ${step.id} via ${providerId || "none"} ${model} ${explanation.promptVersion}${error ? " (error)" : ""}`,
        entity).catch(() => undefined);
      return authJson({
        ...result, elapsedMs: Date.now() - started, error: error || undefined,
        skillId: step.skillId, skillVersion: approved ? approved.versionNo : 0, stepId: step.id,
        explanation,
      });
    }
    if (action === "decide-proposal") {
      const decision = text(body, "decision");
      if (decision !== "approved" && decision !== "rejected") {
        return authJson({ error: "Decide approved or rejected." }, 400);
      }
      // A01: the reviewer must be able to take the proposal's step
      // (assignee or queue) or manage the business. Model output
      // grants nobody a decision right; access is rechecked now,
      // so a revoked or cross-business reviewer cannot decide.
      const listed = await listProposals(db, entity);
      const target = listed.proposals.find((pr) => String(pr.id) === text(body, "proposalId"));
      if (!target) return authJson({ error: "Proposal not found for this business." }, 404);
      if (!canManage && target.run_id) {
        const runDetail = await getRun(db, entity, String(target.run_id));
        const stepForProposal = runDetail?.currentStep;
        const own = await resolveStepOwnership(db, entity, stepForProposal ?? undefined);
        const esc = runDetail?.currentNode ? runEscalated(runDetail.events, runDetail.currentNode.id) : false;
        if (!stepForProposal || stepForProposal.id !== String(target.step_id ?? "") || !actorMayTakeStep(actor, own, esc)) {
          return authJson({ error: "Only the step assignee, its queue, or a manager can decide this proposal." }, 403);
        }
      } else if (!canManage) {
        return authJson({ error: "Only a manager can decide a proposal with no run." }, 403);
      }
      const proposal = await decideProposal(db, entity, text(body, "proposalId"), decision,
        session.name, typeof body.currentText === "string" ? body.currentText : undefined,
        new Date().toISOString(),
        { editedAfterText: typeof body.editedAfterText === "string" ? body.editedAfterText : undefined,
          currentRevision: typeof body.currentRevision === "string" ? body.currentRevision : undefined });
      await logAiEvent(db, session.name,
        `AI proposal ${text(body, "proposalId")} ${decision} by ${session.name}`, entity).catch(() => undefined);
      return authJson({ proposal });
    }
    return authJson({ error: "Unknown action: " + action }, 400);
  } catch (err) {
    return authJson({ error: err instanceof Error ? err.message : "That did not work." }, 400);
  }
}
