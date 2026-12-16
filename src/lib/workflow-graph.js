// Graph-backed workflow editing (Review B1/B2, Dec 16, 2026).
//
// Pure helpers shared by the workflow builder (crm-app.js), the
// process engine (process-execution.ts), and the tests, so the step
// list, the canvas, a reload, and a published run all derive order
// from the same edges instead of from array position. A move rewires
// edges atomically on a copy: on any refusal the input graph is
// untouched, so a sibling branch is never disturbed by a failed edit.

const clone = (v) => JSON.parse(JSON.stringify(v ?? null));

/**
 * Task nodes in execution order: depth-first from Start following
 * edges in their stored order (branch A fully before branch B),
 * then any unreachable tasks in node order so the list still shows
 * work that is not wired up yet.
 */
export function orderedTaskNodes(graph) {
  const nodes = graph?.nodes ?? [];
  const edges = graph?.edges ?? [];
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const out = [];
  const seen = new Set();
  const visit = (node) => {
    if (!node || seen.has(node.id)) return;
    seen.add(node.id);
    if (node.kind === "task" || node.kind === "sub-process") out.push(node);
    for (const e of edges) if (e.from === node.id) visit(byId.get(e.to));
  };
  for (const n of nodes) if (n.kind === "start") visit(n);
  for (const n of nodes) {
    if ((n.kind === "task" || n.kind === "sub-process") && !seen.has(n.id)) out.push(n);
  }
  return out;
}

/** Keep the steps array in traversal order so every reader agrees. */
export function syncStepOrder(graph) {
  const order = new Map(orderedTaskNodes(graph).map((n, i) => [n.stepId, i]));
  graph.steps = [...(graph.steps ?? [])].sort(
    (a, b) => (order.get(a.id) ?? Number.MAX_SAFE_INTEGER) - (order.get(b.id) ?? Number.MAX_SAFE_INTEGER)
  );
  return graph;
}

const branchRefusal = (what) => ({
  ok: false,
  requiresBranch: true,
  error:
    `This step sits on a branch, so moving it ${what} is ambiguous. ` +
    "Open the process tree and pick the branch connection to change; the sibling branch was left untouched.",
});

/**
 * Move one step one place up (-1) or down (+1) by swapping it with
 * its linear neighbour and rewiring the edges: predecessors of the
 * first step point at the second, the second points at the first,
 * and the first inherits the second's outgoing edges. Coordinates
 * swap too, so the canvas shows the same order as the list.
 * Branch-adjacent moves (a decision, a merge into the neighbour, or
 * several outgoing edges) refuse without mutating anything.
 */
export function moveStepInGraph(graph, stepId, dir) {
  const g = clone(graph);
  if (!g || !Array.isArray(g.nodes)) return { ok: false, error: "No process graph to move a step in." };
  const node = g.nodes.find((n) => n.stepId === stepId && (n.kind === "task" || n.kind === "sub-process"));
  if (!node) return { ok: false, error: "That step is not on the canvas." };
  const incoming = g.edges.filter((e) => e.to === node.id);
  const outgoing = g.edges.filter((e) => e.from === node.id);

  let first, second; // swap first -> second into second -> first
  if (dir > 0) {
    if (outgoing.length !== 1) return branchRefusal("down");
    second = g.nodes.find((n) => n.id === outgoing[0].to);
    if (!second || second.kind === "end") return { ok: false, error: "This is already the last step." };
    if (second.kind !== "task" && second.kind !== "sub-process") return branchRefusal("down");
    if (g.edges.filter((e) => e.to === second.id).length !== 1) return branchRefusal("down");
    first = node;
  } else {
    if (incoming.length !== 1) return branchRefusal("up");
    first = g.nodes.find((n) => n.id === incoming[0].from);
    if (!first || first.kind === "start") return { ok: false, error: "This is already the first step." };
    if (first.kind !== "task" && first.kind !== "sub-process") return branchRefusal("up");
    if (g.edges.filter((e) => e.from === first.id).length !== 1) return branchRefusal("up");
    second = node;
  }

  const preds = g.edges.filter((e) => e.to === first.id);
  const succs = g.edges.filter((e) => e.from === second.id);
  const between = g.edges.find((e) => e.from === first.id && e.to === second.id);
  g.edges = g.edges.filter((e) => e !== between && !preds.includes(e) && !succs.includes(e));
  for (const e of preds) g.edges.push({ ...e, to: second.id });
  g.edges.push({ ...(between ?? { id: `e-${second.id}-${first.id}` }), from: second.id, to: first.id });
  for (const e of succs) g.edges.push({ ...e, from: first.id });

  const tx = first.x, ty = first.y;
  first.x = second.x; first.y = second.y;
  second.x = tx; second.y = ty;
  syncStepOrder(g);
  return { ok: true, graph: g };
}

/**
 * Delete a step and reconnect every incoming edge to every outgoing
 * target (deduplicated, no self loops), so deleting on a branch
 * preserves the sibling and the merge instead of orphaning them.
 */
export function deleteStepFromGraph(graph, stepId) {
  const g = clone(graph);
  const node = g?.nodes?.find((n) => n.stepId === stepId);
  if (!node) return { ok: false, error: "That step is not on the canvas." };
  const incoming = g.edges.filter((e) => e.to === node.id);
  const outgoing = g.edges.filter((e) => e.from === node.id);
  g.nodes = g.nodes.filter((n) => n.id !== node.id);
  g.steps = (g.steps ?? []).filter((s) => s.id !== stepId);
  g.edges = g.edges.filter((e) => e.from !== node.id && e.to !== node.id);
  const have = new Set(g.edges.map((e) => `${e.from}->${e.to}`));
  for (const inc of incoming) {
    for (const out of outgoing) {
      const key = `${inc.from}->${out.to}`;
      if (inc.from === out.to || have.has(key)) continue;
      have.add(key);
      g.edges.push({ id: `e-${inc.from}-${out.to}`, from: inc.from, to: out.to, label: out.label });
    }
  }
  syncStepOrder(g);
  return { ok: true, graph: g };
}

/**
 * Where a new step appends: after the last task in traversal order
 * (never merely the last array entry), inserted before End when the
 * tail points there. Several branch tails are ambiguous and refuse.
 */
export function appendStepTarget(graph) {
  const ordered = orderedTaskNodes(graph);
  const start = (graph?.nodes ?? []).find((n) => n.kind === "start");
  const end = (graph?.nodes ?? []).find((n) => n.kind === "end");
  if (!ordered.length) return { ok: true, fromId: start?.id ?? null, endId: end?.id ?? null };
  const tails = ordered.filter((n) => {
    const outs = (graph.edges ?? []).filter((e) => e.from === n.id);
    return outs.length === 0 || outs.every((e) => {
      const t = graph.nodes.find((x) => x.id === e.to);
      return t && (t.kind === "end" || t.kind === "gateway-merge");
    });
  });
  if (tails.length > 1) {
    return {
      ok: false,
      requiresBranch: true,
      error: "This design ends in more than one branch, so a new step has no single place to append. Open the process tree and add it on the branch connection.",
    };
  }
  const from = tails[0] ?? ordered[ordered.length - 1];
  return { ok: true, fromId: from.id, endId: end?.id ?? null };
}

// --- Save sequencing (Review B2) -------------------------------------------
//
// One sequencer per map. Saves run strictly in the order edits were
// made, each carrying the last revision the server confirmed, so a
// delayed or out-of-order response can never confirm a later edit
// early or overwrite it with an older snapshot. State only reads
// "saved" after the newest queued save is revision-confirmed; a
// rejection or conflict keeps the newest draft for the caller to
// show and retry, and never reports Saved.
export function createSaveSequencer(send) {
  let chain = Promise.resolve();
  let confirmedRevision = null;
  let seq = 0;
  let latestSeq = 0;
  let state = { status: "idle", draft: null, error: null, confirmedRevision: null };
  return {
    setConfirmedRevision(revision) {
      if (typeof revision === "number" && confirmedRevision === null) {
        confirmedRevision = revision;
        state = { ...state, confirmedRevision };
      }
    },
    getState() {
      return { ...state, confirmedRevision };
    },
    save(draft) {
      const mySeq = ++seq;
      latestSeq = mySeq;
      const snapshot = clone(draft);
      state = { status: "saving", draft: snapshot, error: null, confirmedRevision };
      const task = chain.then(async () => {
        const payload = clone(snapshot);
        if (confirmedRevision !== null) payload.revision = confirmedRevision;
        let res;
        try {
          res = await send(payload);
        } catch (err) {
          res = { ok: false, error: err instanceof Error ? err.message : "Save failed." };
        }
        if (res && res.ok !== false && !res.error && typeof res.revision === "number") {
          confirmedRevision = res.revision;
          if (mySeq === latestSeq) {
            state = { status: "saved", draft: null, error: null, confirmedRevision };
          }
          return { ok: true, revision: res.revision, seq: mySeq };
        }
        const error = (res && res.error) || "The save was not confirmed by the server.";
        if (mySeq === latestSeq) {
          state = {
            status: /changed since|conflict|409/i.test(error) ? "conflict" : "error",
            draft: snapshot,
            error,
            confirmedRevision,
          };
        }
        return { ok: false, error, seq: mySeq, draft: snapshot };
      });
      chain = task.catch(() => undefined);
      return task;
    },
  };
}
