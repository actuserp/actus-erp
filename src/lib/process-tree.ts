// One process tree per business (collect items 10 and 11, Dec 16, 2026).
//
// Actus holds exactly one process tree for each business: the spine
// that shows how work flows, with Demand, Supply, and Operations
// branches. Each branch node opens a workflow, and the builder canvas
// (steps, roles, triggers, versions, runs) lives in that workflow.
// The tree itself only arranges branches and rolls up their cost.
//
// Before this change every process was its own tree card, and each
// tree carried alternate designs beside the Current state. Those
// alternate designs belong to the BPIC diagnostic, not to Actus, so
// Actus keeps the Current state only. Consolidation preserves data:
//
// - Every existing tree canvas stays exactly where it is in
//   process_maps. Its Current state graph, steps, costs, and owners
//   are untouched; it becomes the builder canvas of a workflow, and
//   a branch node on the one tree links to that workflow.
// - A tree with no workflow record gets one created for it, linked
//   to its canvas, so clicking its branch opens the workflow.
// - Alternate designs found on a tree, in published versions, or in
//   a recorded design choice are copied into process_design_archive
//   (flagged legacy, excluded from every Actus screen and API) before
//   the live columns are cleared. Nothing is deleted silently: the
//   Doctor preview names every archive, branch, and workflow it
//   would create, and a second preview is empty.
// - Branch nodes a user removes from the tree stay removed. The
//   spine graph records removed branch keys, and consolidation
//   never re-adds them.
//
// The spine itself is one process_maps row per business, marked by
// seed_key "actus:process-tree". Its graph holds a root node, the
// three category nodes, and one branch node per workflow.

import crypto from "node:crypto";
import type { ActusDb } from "./db";
import { normalizeEntityTag } from "./company-access";
import {
  PROCESS_CATEGORIES,
  SEEDED_PROCESS_CATEGORIES,
  defaultCategoryFor,
  isProcessCategory,
  type ProcessCategory,
} from "./process-categories";
import { stepMonthlyCost, type ProcessGraph, type ProcessStep } from "./process-execution";
import { deletedAuditRecords, type DeletedAuditRecord } from "./audit";

export const PROCESS_TREE_SEED_KEY = "actus:process-tree";
export const PROCESS_TREE_TITLE = "Process tree";

export function processTreeId(entity: string): string {
  const digest = crypto.createHash("sha256").update(normalizeEntityTag(entity)).digest("hex").slice(0, 16);
  return "process-tree-" + digest;
}

export function isProcessTreeSpine(row: { seedKey?: string | null; seed_key?: string | null }): boolean {
  return (row.seedKey ?? row.seed_key ?? null) === PROCESS_TREE_SEED_KEY;
}

export type BranchNode = {
  id: string;
  kind: "branch";
  title: string;
  category: ProcessCategory;
  branchKey: string;
  workflowId: string;
  mapId: string;
  owner: string;
  role: string;
  x: number;
  y: number;
};

export type SpineGraph = {
  nodes: Record<string, unknown>[];
  edges: { id: string; from: string; to: string }[];
  steps: never[];
  removedBranchKeys: string[];
};

export type LegacyDesign = { key: string; graph: unknown };

export type ConsolidationInput = {
  maps: {
    id: string;
    title: string;
    seedKey?: string | null;
    entity?: string | null;
    current: ProcessGraph | null;
    legacyDesigns?: LegacyDesign[];
  }[];
  /** workflows:process-maps list rows: [id, title, steps, owner, updated, entity]. */
  treeRows: { id: string; title: string; steps: number; owner: string; entity: string }[];
  /** workflows:workflows rows. */
  workflowRows: { id: string; title: string; role: string; entity: string }[];
  /** Category custom values by row id, for both databases. */
  categories: Record<string, string>;
  /** Workflow id to linked canvas id (the "map" custom value). */
  workflowMapLinks: Record<string, string>;
  /** Published versions whose design is not the Current state. */
  legacyVersions?: { id: string; entity: string; mapId: string; designKey: string; graph: unknown }[];
  /** Recorded design choices that are not the Current state. */
  legacyChoices?: { entity: string; mapId: string; designKey: string; note?: string }[];
  /** Archive keys already stored: "entity|mapId|designKey". */
  archivedKeys?: Set<string>;
  /** Workflows the user deleted and did not recreate (audit trail
   *  tombstones). Deleting a workflow row leaves its builder canvas
   *  and list row behind; without this, consolidation would create
   *  a fresh workflow from that orphan canvas and resurrect the
   *  deleted record (Dec 19, 2026 audit, High 1). */
  deletedWorkflows?: DeletedAuditRecord[];
};

export type ArchiveInsert = {
  entity: string;
  mapId: string;
  mapTitle: string;
  designKey: string;
  graphJson: string;
};

export type WorkflowInsert = {
  id: string;
  title: string;
  role: string;
  entity: string;
  category: ProcessCategory;
  mapId: string;
};

export type ConsolidationPlan = {
  changed: boolean;
  items: string[];
  spines: { entity: string; id: string; graph: SpineGraph; isNew: boolean }[];
  archives: ArchiveInsert[];
  clearLegacyColumns: string[];
  workflowInserts: WorkflowInsert[];
  workflowLinks: { workflowId: string; mapId: string }[];
  deleteChoices: { entity: string; mapId: string }[];
  totals: Record<string, { branches: number; steps: number; costPerMonth: number }>;
};

const LEGACY_LABELS: Record<string, string> = {
  afterA: "legacy alternate design A",
  afterB: "legacy alternate design B",
  afterC: "legacy alternate design C",
};

export function legacyDesignLabel(key: string): string {
  return LEGACY_LABELS[key] ?? "legacy alternate design";
}

type BranchSource = {
  branchKey: string;
  entity: string;
  title: string;
  category: ProcessCategory;
  workflowId: string;
  mapId: string;
  owner: string;
  role: string;
  steps: number;
  costPerMonth: number;
  needsWorkflow: boolean;
};

function graphSteps(graph: ProcessGraph | null | undefined): ProcessStep[] {
  return Array.isArray(graph?.steps) ? graph.steps : [];
}

function branchSources(input: ConsolidationInput): BranchSource[] {
  const sources: BranchSource[] = [];
  const maps = input.maps.filter((m) => !isProcessTreeSpine(m));
  const mapById = new Map(maps.map((m) => [m.id, m]));
  const mapBySeedKey = new Map(maps.filter((m) => m.seedKey).map((m) => [m.seedKey as string, m]));
  const workflowById = new Map(input.workflowRows.map((w) => [w.id, w]));
  const workflowForMap = new Map<string, string>();
  for (const [wfId, mapId] of Object.entries(input.workflowMapLinks)) {
    if (mapId && !workflowForMap.has(mapId)) workflowForMap.set(mapId, wfId);
  }
  const categoryOf = (ids: string[], title: string): ProcessCategory => {
    for (const id of ids) {
      if (isProcessCategory(input.categories[id])) return input.categories[id] as ProcessCategory;
    }
    for (const id of ids) {
      const seeded =
        SEEDED_PROCESS_CATEGORIES["workflows:process-maps"][id] ??
        SEEDED_PROCESS_CATEGORIES["workflows:workflows"][id];
      if (seeded) return seeded;
    }
    return defaultCategoryFor({ title });
  };
  const claimedWorkflows = new Set<string>();
  const claimedMaps = new Set<string>();

  const addSource = (s: BranchSource) => {
    sources.push(s);
    if (s.workflowId) claimedWorkflows.add(s.workflowId);
    if (s.mapId) claimedMaps.add(s.mapId);
  };

  // Saved canvases first: each becomes a branch whose workflow edits it.
  for (const map of maps) {
    const entity = normalizeEntityTag(map.entity);
    const generatedId = "wf-tree-" + map.id.replace(/[^A-Za-z0-9_-]/g, "-");
    const wfId = workflowForMap.get(map.id) ||
      (map.seedKey ? workflowForMap.get(map.seedKey) : undefined) ||
      (workflowById.has(generatedId) ? generatedId : "");
    const wf = wfId ? workflowById.get(wfId) : undefined;
    const treeRow = input.treeRows.find((r) => r.id === map.id || (map.seedKey && r.id === map.seedKey));
    const steps = graphSteps(map.current);
    addSource({
      branchKey: map.id,
      entity,
      title: map.title || treeRow?.title || "Workflow",
      category: categoryOf([map.id, map.seedKey ?? "", wfId], map.title),
      workflowId: wf && normalizeEntityTag(wf.entity) === entity ? wfId : "",
      mapId: map.id,
      owner: treeRow?.owner ?? "",
      role: wf?.role || steps.find((s) => s.role)?.role || "Staff",
      steps: steps.length || treeRow?.steps || 0,
      costPerMonth: steps.reduce((sum, s) => sum + stepMonthlyCost(s), 0),
      needsWorkflow: !(wf && normalizeEntityTag(wf.entity) === entity),
    });
  }

  // List rows with no saved canvas yet (seeded trees never opened).
  for (const row of input.treeRows) {
    if (claimedMaps.has(row.id) || mapById.has(row.id) || mapBySeedKey.has(row.id)) continue;
    const entity = normalizeEntityTag(row.entity);
    const generatedId = "wf-tree-" + row.id.replace(/[^A-Za-z0-9_-]/g, "-");
    const wfId = workflowForMap.get(row.id) || (workflowById.has(generatedId) ? generatedId : "");
    const wf = wfId ? workflowById.get(wfId) : undefined;
    addSource({
      branchKey: row.id,
      entity,
      title: row.title || "Workflow",
      category: categoryOf([row.id, wfId], row.title),
      workflowId: wf && normalizeEntityTag(wf.entity) === entity ? wfId : "",
      mapId: row.id,
      owner: row.owner ?? "",
      role: wf?.role || "Staff",
      steps: row.steps || 0,
      costPerMonth: 0,
      needsWorkflow: !(wf && normalizeEntityTag(wf.entity) === entity),
    });
  }

  // Workflows not linked to any canvas still sit on the tree.
  for (const wf of input.workflowRows) {
    if (claimedWorkflows.has(wf.id)) continue;
    const linkedMap = input.workflowMapLinks[wf.id] ?? "";
    if (linkedMap && claimedMaps.has(linkedMap)) continue;
    addSource({
      branchKey: "wf:" + wf.id,
      entity: normalizeEntityTag(wf.entity),
      title: wf.title || "Workflow",
      category: categoryOf([wf.id], wf.title),
      workflowId: wf.id,
      mapId: linkedMap,
      owner: "",
      role: wf.role || "Staff",
      steps: 0,
      costPerMonth: 0,
      needsWorkflow: false,
    });
  }

  // Deleted workflows stay deleted (Dec 19, 2026 audit, High 1).
  // A branch source with no workflow record would get one created
  // from its leftover canvas or list row. When the audit trail
  // shows that workflow was deleted in this business (same title,
  // or the generated id consolidation itself would reuse) and not
  // recreated, the source leaves the tree entirely: no workflow is
  // created, no branch is added, and an existing branch node is
  // removed by the caller's stale-branch pass. The orphan canvas
  // itself is left untouched. Creating a workflow with that title
  // again lifts the tombstone, so the branch can come back.
  const deleted = (input.deletedWorkflows ?? []).filter((d) => d.dbKey === "workflows:workflows");
  if (deleted.length) {
    return sources.filter((s) => {
      if (!s.needsWorkflow) return true;
      const generatedId = "wf-tree-" + s.mapId.replace(/[^A-Za-z0-9_-]/g, "-");
      return !deleted.some(
        (d) =>
          d.id === generatedId ||
          (d.title === s.title && (!d.entity || normalizeEntityTag(d.entity) === s.entity))
      );
    });
  }
  return sources;
}

function emptySpine(entity: string): SpineGraph {
  const nodes: Record<string, unknown>[] = [
    { id: "tree-root", kind: "root", title: PROCESS_TREE_TITLE, x: 60, y: 300 },
  ];
  const edges: SpineGraph["edges"] = [];
  PROCESS_CATEGORIES.forEach((category, i) => {
    nodes.push({
      id: "tree-cat-" + category.toLowerCase(),
      kind: "category",
      title: category,
      category,
      x: 340,
      y: 120 + i * 260,
    });
    edges.push({ id: "tree-edge-root-" + category.toLowerCase(), from: "tree-root", to: "tree-cat-" + category.toLowerCase() });
  });
  void entity;
  return { nodes, edges, steps: [], removedBranchKeys: [] };
}

function asSpineGraph(graph: ProcessGraph | null | undefined): SpineGraph | null {
  if (!graph || !Array.isArray(graph.nodes)) return null;
  const g = graph as unknown as SpineGraph;
  return {
    nodes: g.nodes,
    edges: Array.isArray(g.edges) ? g.edges : [],
    steps: [],
    removedBranchKeys: Array.isArray(g.removedBranchKeys) ? g.removedBranchKeys.map(String) : [],
  };
}

/**
 * Plan the consolidation. Pure: reads nothing, writes nothing. The
 * plan names every change so the Doctor preview can list it, and
 * planning again over consolidated data returns no items.
 */
export function planProcessTreeConsolidation(input: ConsolidationInput): ConsolidationPlan {
  const items: string[] = [];
  const archives: ArchiveInsert[] = [];
  const clearLegacyColumns: string[] = [];
  const workflowInserts: WorkflowInsert[] = [];
  const workflowLinks: { workflowId: string; mapId: string }[] = [];
  const deleteChoices: { entity: string; mapId: string }[] = [];
  const archived = input.archivedKeys ?? new Set<string>();
  const titleOfMap = (mapId: string) =>
    input.maps.find((m) => m.id === mapId)?.title ??
    input.treeRows.find((r) => r.id === mapId)?.title ??
    mapId;

  // Alternate designs on tree canvases: archive, then clear the live
  // columns. The archive copy is the preservation; the Current state
  // graph is never touched.
  for (const map of input.maps) {
    if (isProcessTreeSpine(map)) continue;
    const entity = normalizeEntityTag(map.entity);
    let hadLegacy = false;
    for (const design of map.legacyDesigns ?? []) {
      if (design.graph == null) continue;
      hadLegacy = true;
      const key = entity + "|" + map.id + "|" + design.key;
      if (!archived.has(key)) {
        archives.push({
          entity,
          mapId: map.id,
          mapTitle: map.title,
          designKey: design.key,
          graphJson: JSON.stringify(design.graph),
        });
        items.push(
          `Archive the ${legacyDesignLabel(design.key)} of "${map.title}" out of Actus (kept in the legacy design archive, off every screen)`
        );
      }
    }
    if (hadLegacy) clearLegacyColumns.push(map.id);
  }

  // Published versions of alternate designs: archive a copy and keep
  // the version row, so runs already bound to it keep working. The
  // API stops listing them; only Current state versions publish now.
  for (const version of input.legacyVersions ?? []) {
    const designKey = "version:" + version.id;
    const key = version.entity + "|" + version.mapId + "|" + designKey;
    if (archived.has(key)) continue;
    archives.push({
      entity: version.entity,
      mapId: version.mapId,
      mapTitle: titleOfMap(version.mapId),
      designKey,
      graphJson: JSON.stringify(version.graph ?? null),
    });
    items.push(
      `Archive a published ${legacyDesignLabel(version.designKey)} version of "${titleOfMap(version.mapId)}" out of Actus (its existing runs keep working)`
    );
  }

  // Recorded alternate design choices: archive, then remove the live
  // choice so no screen can read it back.
  for (const choice of input.legacyChoices ?? []) {
    const key = choice.entity + "|" + choice.mapId + "|choice";
    if (!archived.has(key)) {
      archives.push({
        entity: choice.entity,
        mapId: choice.mapId,
        mapTitle: titleOfMap(choice.mapId),
        designKey: "choice",
        graphJson: JSON.stringify({ designKey: choice.designKey, note: choice.note ?? "" }),
      });
      items.push(
        `Archive the recorded ${legacyDesignLabel(choice.designKey)} choice for "${titleOfMap(choice.mapId)}" out of Actus`
      );
    }
    deleteChoices.push({ entity: choice.entity, mapId: choice.mapId });
  }

  const sources = branchSources(input);
  const entities = new Set<string>();
  for (const s of sources) entities.add(s.entity);
  for (const map of input.maps) if (isProcessTreeSpine(map)) entities.add(normalizeEntityTag(map.entity));

  const spines: ConsolidationPlan["spines"] = [];
  const totals: ConsolidationPlan["totals"] = {};

  for (const entity of [...entities].sort()) {
    const existing = input.maps.find(
      (m) => isProcessTreeSpine(m) && normalizeEntityTag(m.entity) === entity
    );
    const graph = asSpineGraph(existing?.current) ?? emptySpine(entity);
    const before = JSON.stringify(graph);
    const removed = new Set(graph.removedBranchKeys);
    const entitySources = sources.filter((s) => s.entity === entity);
    const sourceKeys = new Set(entitySources.map((s) => s.branchKey));
    const branchNodes = graph.nodes.filter((n) => n.kind === "branch") as unknown as BranchNode[];
    const nodeByKey = new Map(branchNodes.map((n) => [String(n.branchKey), n]));

    // Branches whose workflow and canvas are both gone leave the tree.
    for (const node of branchNodes) {
      if (!sourceKeys.has(String(node.branchKey)) && !removed.has(String(node.branchKey))) {
        graph.nodes = graph.nodes.filter((n) => n !== (node as unknown as Record<string, unknown>));
        graph.edges = graph.edges.filter((e) => e.from !== node.id && e.to !== node.id);
        items.push(`Remove the "${node.title}" branch from the ${entity} process tree (its workflow no longer exists)`);
      }
    }

    let stepsTotal = 0;
    let costTotal = 0;
    let branchCount = 0;
    const perCategoryCount = new Map<ProcessCategory, number>();
    for (const node of graph.nodes) {
      if (node.kind === "branch" && isProcessCategory(node.category)) {
        perCategoryCount.set(node.category, (perCategoryCount.get(node.category) ?? 0) + 1);
      }
    }

    for (const source of entitySources) {
      if (removed.has(source.branchKey)) continue;
      stepsTotal += source.steps;
      costTotal += source.costPerMonth;
      branchCount += 1;

      let workflowId = source.workflowId;
      if (source.needsWorkflow) {
        workflowId = "wf-tree-" + source.mapId.replace(/[^A-Za-z0-9_-]/g, "-");
        if (!input.workflowRows.some((w) => w.id === workflowId)) {
          workflowInserts.push({
            id: workflowId,
            title: source.title,
            role: source.role || "Staff",
            entity,
            category: source.category,
            mapId: source.mapId,
          });
          items.push(
            `Create the "${source.title}" workflow in ${entity} so its branch opens the builder (steps, costs, and owner preserved)`
          );
        }
        if (input.workflowMapLinks[workflowId] !== source.mapId) {
          workflowLinks.push({ workflowId, mapId: source.mapId });
        }
      }

      if (workflowId && source.mapId && input.workflowMapLinks[workflowId] !== source.mapId &&
          !workflowLinks.some((l) => l.workflowId === workflowId)) {
        workflowLinks.push({ workflowId, mapId: source.mapId });
        items.push(`Link the "${source.title}" workflow to its builder canvas`);
      }

      const node = nodeByKey.get(source.branchKey);
      if (node) {
        // Preserve the user's branch title, category, and position.
        // Only fill in links that consolidation created.
        if (!node.workflowId && workflowId) node.workflowId = workflowId;
        if (!node.mapId && source.mapId) node.mapId = source.mapId;
        continue;
      }
      const indexInCategory = perCategoryCount.get(source.category) ?? 0;
      perCategoryCount.set(source.category, indexInCategory + 1);
      const catIndex = PROCESS_CATEGORIES.indexOf(source.category);
      const branch: BranchNode = {
        id: "branch-" + source.branchKey.replace(/[^A-Za-z0-9_-]/g, "-"),
        kind: "branch",
        title: source.title,
        category: source.category,
        branchKey: source.branchKey,
        workflowId,
        mapId: source.mapId,
        owner: source.owner,
        role: source.role,
        x: 640,
        y: 60 + catIndex * 260 + indexInCategory * 110,
      };
      graph.nodes.push(branch as unknown as Record<string, unknown>);
      graph.edges.push({
        id: "tree-edge-" + branch.id,
        from: "tree-cat-" + source.category.toLowerCase(),
        to: branch.id,
      });
      items.push(
        `Add "${source.title}" as a ${source.category} branch on the one ${entity} process tree (${source.steps} step${source.steps === 1 ? "" : "s"})`
      );
    }

    totals[entity] = {
      branches: branchCount,
      steps: stepsTotal,
      costPerMonth: Math.round(costTotal * 100) / 100,
    };

    if (!existing) {
      items.unshift(
        `Create the one process tree for ${entity} with Demand, Supply, and Operations branches`
      );
      spines.push({ entity, id: processTreeId(entity), graph, isNew: true });
    } else if (JSON.stringify(graph) !== before) {
      spines.push({ entity, id: existing.id, graph, isNew: false });
    }
  }

  const changed =
    items.length > 0 ||
    archives.length > 0 ||
    clearLegacyColumns.length > 0 ||
    workflowInserts.length > 0 ||
    workflowLinks.length > 0 ||
    deleteChoices.length > 0 ||
    spines.length > 0;
  return {
    changed,
    items,
    spines,
    archives,
    clearLegacyColumns,
    workflowInserts,
    workflowLinks,
    deleteChoices,
    totals,
  };
}

// ---------------------------------------------------------------------------
// Database side: read the install, plan, and apply inside the
// caller's transaction (the Doctor repair).
// ---------------------------------------------------------------------------

export const PROCESS_DESIGN_ARCHIVE_DDL =
  "CREATE TABLE IF NOT EXISTS process_design_archive (" +
  "id TEXT PRIMARY KEY, entity TEXT NOT NULL, map_id TEXT NOT NULL, " +
  "map_title TEXT NOT NULL DEFAULT '', design_key TEXT NOT NULL, " +
  "graph_json TEXT NOT NULL, archived_at TEXT NOT NULL DEFAULT '', " +
  "UNIQUE (entity, map_id, design_key))";

export async function ensureProcessDesignArchive(db: ActusDb): Promise<void> {
  await db.exec(PROCESS_DESIGN_ARCHIVE_DDL);
}

function parseJson(value: unknown): unknown {
  if (value == null) return null;
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function cellText(value: unknown): string {
  if (value == null) return "";
  if (typeof value === "object") {
    const v = value as Record<string, unknown>;
    return String(v.label ?? v.name ?? v.value ?? "");
  }
  return String(value);
}

export type ConsolidationDbPlan = ConsolidationPlan & { hasRevisionColumn: boolean };

export async function planProcessTreeConsolidationFromDb(
  db: ActusDb,
  extraSeedRows: { dbKey: string; id: string; cells: unknown[] }[] = [],
  opts: { entities?: string[] } = {}
): Promise<ConsolidationDbPlan> {
  // Scoped planning (security review high 2): when entities are
  // named, only those businesses' maps, list rows, workflows, and
  // legacy designs enter the plan, so a demo load or a seed can
  // never archive, clear, or rewrite another business's tree.
  // Unscoped planning is the Doctor preview, which names every
  // change before anything applies. An empty entity list plans
  // nothing.
  const scope = opts.entities ? new Set(opts.entities.map((e) => normalizeEntityTag(e))) : null;
  const inScope = (entity: unknown) => !scope || scope.has(normalizeEntityTag(entity));
  const empty: ConsolidationDbPlan = {
    changed: false,
    items: [],
    spines: [],
    archives: [],
    clearLegacyColumns: [],
    workflowInserts: [],
    workflowLinks: [],
    deleteChoices: [],
    totals: {},
    hasRevisionColumn: false,
  };
  let mapRows: Record<string, unknown>[] = [];
  try {
    mapRows = (await db
      .prepare(
        "SELECT id, title, seed_key, current_json, after_a_json, after_b_json, after_c_json, entity FROM process_maps ORDER BY id"
      )
      .all()) as Record<string, unknown>[];
  } catch (error) {
    if (typeof db.withTransaction === "function") throw error;
    return empty; // No maps table yet: nothing to consolidate.
  }
  let hasRevisionColumn = false;
  try {
    await db.prepare("SELECT revision FROM process_maps LIMIT 1").all();
    hasRevisionColumn = true;
  } catch (error) {
    if (typeof db.withTransaction === "function") throw error;
    hasRevisionColumn = false;
  }

  const readRows = async (dbKey: string) => {
    try {
      const rows = (await db
        .prepare("SELECT id, cells FROM seed_rows WHERE db_key = ? ORDER BY position ASC, id")
        .all(dbKey)) as { id: string; cells: string }[];
      return rows.map((r) => ({ id: r.id, cells: (parseJson(r.cells) as unknown[]) ?? [] }));
    } catch (error) {
      if (typeof db.withTransaction === "function") throw error;
      return [];
    }
  };
  // Rows another repair pass is about to insert or update ride along,
  // so one preview names the whole consolidation and the next is empty.
  const mergeExtras = (rows: { id: string; cells: unknown[] }[], dbKey: string) => {
    const byId = new Map(rows.map((r) => [r.id, r]));
    for (const extra of extraSeedRows) {
      if (extra.dbKey === dbKey) byId.set(extra.id, { id: extra.id, cells: extra.cells });
    }
    return [...byId.values()];
  };
  const treeSeedRows = mergeExtras(await readRows("workflows:process-maps"), "workflows:process-maps");
  const workflowSeedRows = mergeExtras(await readRows("workflows:workflows"), "workflows:workflows");

  const categories: Record<string, string> = {};
  const workflowMapLinks: Record<string, string> = {};
  try {
    const values = (await db
      .prepare(
        "SELECT db_key, col_id, row_id, value FROM custom_values WHERE col_id IN ('category', 'map')"
      )
      .all()) as { db_key: string; col_id: string; row_id: string; value: string }[];
    for (const v of values) {
      const parsed = parseJson(v.value);
      const text = typeof parsed === "string" ? parsed : cellText(parsed);
      if (v.col_id === "category" && text) categories[v.row_id] = text;
      if (v.col_id === "map" && v.db_key === "workflows:workflows" && text) {
        workflowMapLinks[v.row_id] = text;
      }
    }
  } catch (error) {
    if (typeof db.withTransaction === "function") throw error;
    /* custom values unreadable: categories fall back to defaults */
  }

  const archivedKeys = new Set<string>();
  try {
    const rows = (await db
      .prepare("SELECT entity, map_id, design_key FROM process_design_archive")
      .all()) as { entity: string; map_id: string; design_key: string }[];
    for (const r of rows) archivedKeys.add(r.entity + "|" + r.map_id + "|" + r.design_key);
  } catch (error) {
    if (typeof db.withTransaction === "function") throw error;
    /* archive table not created yet */
  }

  let legacyVersions: ConsolidationInput["legacyVersions"] = [];
  try {
    const rows = (await db
      .prepare(
        "SELECT id, entity, map_id, phase, graph_json FROM process_versions WHERE phase <> 'current' ORDER BY id"
      )
      .all()) as { id: string; entity: string; map_id: string; phase: string; graph_json: string }[];
    legacyVersions = rows.map((r) => ({
      id: r.id,
      entity: normalizeEntityTag(r.entity),
      mapId: r.map_id,
      designKey: r.phase,
      graph: parseJson(r.graph_json),
    }));
  } catch (error) {
    if (typeof db.withTransaction === "function") throw error;
    legacyVersions = [];
  }

  let legacyChoices: ConsolidationInput["legacyChoices"] = [];
  try {
    const rows = (await db
      .prepare(
        "SELECT entity, map_id, chosen_phase, note FROM process_design_choices WHERE chosen_phase <> 'current' ORDER BY entity, map_id"
      )
      .all()) as { entity: string; map_id: string; chosen_phase: string; note: string }[];
    legacyChoices = rows.map((r) => ({
      entity: normalizeEntityTag(r.entity),
      mapId: r.map_id,
      designKey: r.chosen_phase,
      note: r.note ?? "",
    }));
  } catch (error) {
    if (typeof db.withTransaction === "function") throw error;
    legacyChoices = [];
  }

  // Column positions can change when an install upgrades or adds fields.
  const reader = async (key: string, fallback: string[]) => {
    const row = await db.prepare("SELECT cols FROM seed_dbs WHERE key = ?").get(key) as { cols: string } | undefined;
    const labels = row ? (JSON.parse(row.cols) as string[][]).map(c => c[0].trim()) : fallback;
    return (cells: unknown[], label: string) => {
      const index = labels.indexOf(label);
      return index < 0 ? "" : cellText(cells[index + 1]).trim();
    };
  };
  const workflow = await reader("workflows:workflows", ["Workflow", "Trigger", "Runs", "Status", "Due", "Role", "Entity"]);
  const tree = await reader("workflows:process-maps", ["Process tree", "Steps", "Owner", "Updated", "Entity"]);
  const scopedWorkflowRows = workflowSeedRows
    .map((r) => ({
      id: r.id,
      title: workflow(r.cells, "Workflow"),
      role: workflow(r.cells, "Role"),
      entity: normalizeEntityTag(workflow(r.cells, "Entity")),
    }))
    .filter((r) => inScope(r.entity));
  const scopedWorkflowIds = new Set(scopedWorkflowRows.map((r) => r.id));
  // Audit tombstones: workflows the user deleted stay deleted, even
  // when their canvas or list row survived (High 1). Read in trail
  // order so a later recreation lifts the tombstone.
  let deletedWorkflows: DeletedAuditRecord[] = [];
  try {
    const auditRows = (await db
      .prepare("SELECT cells FROM seed_rows WHERE db_key = 'users:audit-trail' ORDER BY position ASC, id")
      .all()) as { cells: string }[];
    deletedWorkflows = deletedAuditRecords(
      auditRows.map((r) => (parseJson(r.cells) as unknown[]) ?? [])
    ).records.filter((d) => d.dbKey === "workflows:workflows" && (!d.entity || inScope(d.entity)));
  } catch (error) {
    if (typeof db.withTransaction === "function") throw error;
    deletedWorkflows = [];
  }
  const plan = planProcessTreeConsolidation({
    maps: mapRows.filter((r) => inScope(r.entity)).map((r) => ({
      id: String(r.id),
      title: String(r.title ?? ""),
      seedKey: (r.seed_key as string | null) ?? null,
      entity: (r.entity as string | null) ?? null,
      current: parseJson(r.current_json) as ProcessGraph | null,
      legacyDesigns: [
        { key: "afterA", graph: parseJson(r.after_a_json) },
        { key: "afterB", graph: parseJson(r.after_b_json) },
        { key: "afterC", graph: parseJson(r.after_c_json) },
      ],
    })),
    treeRows: treeSeedRows
      .map((r) => ({
        id: r.id,
        title: tree(r.cells, "Process tree"),
        steps: Number(tree(r.cells, "Steps")) || 0,
        owner: tree(r.cells, "Owner"),
        entity: normalizeEntityTag(tree(r.cells, "Entity")),
      }))
      .filter((r) => inScope(r.entity)),
    workflowRows: scopedWorkflowRows,
    categories,
    // A link from another business's workflow must not claim or
    // relink a canvas inside the scope.
    workflowMapLinks: scope
      ? Object.fromEntries(
          Object.entries(workflowMapLinks).filter(([wfId]) => scopedWorkflowIds.has(wfId))
        )
      : workflowMapLinks,
    legacyVersions: legacyVersions.filter((v) => inScope(v.entity)),
    legacyChoices: legacyChoices.filter((c) => inScope(c.entity)),
    archivedKeys,
    deletedWorkflows,
  });
  return { ...plan, hasRevisionColumn };
}

/**
 * Apply a consolidation plan. Runs inside the caller's transaction
 * when there is one (the Doctor repair); every write is idempotent,
 * so a second apply changes nothing.
 */
export async function applyProcessTreeConsolidation(
  db: ActusDb,
  plan: ConsolidationDbPlan,
  opts: { actor?: string; today?: string } = {}
): Promise<void> {
  if (!plan.changed) return;
  const today = opts.today || new Date().toISOString().slice(0, 10);
  const actor = opts.actor || "Actus Doctor";

  if (plan.archives.length) {
    await ensureProcessDesignArchive(db);
    for (const archive of plan.archives) {
      await db
        .prepare(
          "INSERT INTO process_design_archive (id, entity, map_id, map_title, design_key, graph_json, archived_at) " +
            "VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (entity, map_id, design_key) DO NOTHING"
        )
        .run(
          "pda-" + crypto.createHash("sha256")
            .update(archive.entity + "|" + archive.mapId + "|" + archive.designKey)
            .digest("hex").slice(0, 20),
          archive.entity,
          archive.mapId,
          archive.mapTitle,
          archive.designKey,
          archive.graphJson,
          today
        );
    }
  }
  // Live alternate-design columns clear only after the archive copy
  // above is stored in the same transaction.
  for (const mapId of plan.clearLegacyColumns) {
    await db
      .prepare(
        "UPDATE process_maps SET after_a_json = NULL, after_b_json = NULL, after_c_json = NULL WHERE id = ?"
      )
      .run(mapId);
  }
  for (const choice of plan.deleteChoices) {
    try {
      await db
        .prepare("DELETE FROM process_design_choices WHERE entity = ? AND map_id = ?")
        .run(choice.entity, choice.mapId);
    } catch (error) {
      if (typeof db.withTransaction === "function") throw error;
      /* choices table absent on this install */
    }
  }

  // Workflow records for branches that had none.
  if (plan.workflowInserts.length) {
    let cols: [string, string?][] = [
      ["Workflow"], ["Trigger", "chip"], ["Runs"], ["Status", "chip"],
      ["Due", "date"], ["Role", "chip"], ["Entity"],
    ];
    try {
      const row = (await db
        .prepare("SELECT cols FROM seed_dbs WHERE key = 'workflows:workflows'")
        .get()) as { cols: string } | undefined;
      if (row) cols = parseJson(row.cols) as [string, string?][];
    } catch (error) {
      if (typeof db.withTransaction === "function") throw error;
      /* canonical columns stand */
    }
    for (const wf of plan.workflowInserts) {
      const existing = await db
        .prepare("SELECT id FROM seed_rows WHERE db_key = 'workflows:workflows' AND id = ?")
        .get(wf.id);
      if (!existing) {
        const cells: unknown[] = [wf.id];
        for (const col of cols) {
          if (col[0] === "Workflow") cells.push(wf.title);
          else if (col[0] === "Trigger") cells.push("Manual");
          else if (col[0] === "Runs") cells.push(0);
          else if (col[0] === "Status") cells.push("Active");
          else if (col[0] === "Role") cells.push(wf.role);
          else if (col[0] === "Entity") cells.push(wf.entity);
          else if (col[0] === "Category") cells.push(wf.category);
          else cells.push("");
        }
        const pos = (await db
          .prepare("SELECT COALESCE(MAX(position), -1) AS m FROM seed_rows WHERE db_key = 'workflows:workflows'")
          .get()) as { m: number };
        await db
          .prepare("INSERT INTO seed_rows (db_key, id, cells, position) VALUES ('workflows:workflows', ?, ?, ?)")
          .run(wf.id, JSON.stringify(cells), Number(pos.m) + 1);
        try {
          await db
            .prepare(
              "INSERT INTO record_meta (db_key, row_id, created_at, created_by, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?) " +
                "ON CONFLICT (db_key, row_id) DO NOTHING"
            )
            .run("workflows:workflows", wf.id, today, actor, today, actor);
        } catch (error) {
          if (typeof db.withTransaction === "function") throw error;
          /* meta is best effort */
        }
      }
      try {
        await db
          .prepare(
            "INSERT INTO custom_values (db_key, col_id, row_id, value) VALUES ('workflows:workflows', 'category', ?, ?) " +
              "ON CONFLICT (db_key, col_id, row_id) DO NOTHING"
          )
          .run(wf.id, JSON.stringify(wf.category));
      } catch (error) {
        if (typeof db.withTransaction === "function") throw error;
        /* category column absent */
      }
    }
  }
  for (const link of plan.workflowLinks) {
    try {
      await db
        .prepare(
          "INSERT INTO custom_values (db_key, col_id, row_id, value) VALUES ('workflows:workflows', 'map', ?, ?) " +
            "ON CONFLICT (db_key, col_id, row_id) DO UPDATE SET value = EXCLUDED.value"
        )
        .run(link.workflowId, JSON.stringify(link.mapId));
    } catch (error) {
      if (typeof db.withTransaction === "function") throw error;
      /* link column absent */
    }
  }

  for (const spine of plan.spines) {
    const graphJson = JSON.stringify(spine.graph);
    if (spine.isNew) {
      if (plan.hasRevisionColumn) {
        await db
          .prepare(
            "INSERT INTO process_maps (id, title, seed_key, current_json, after_a_json, after_b_json, after_c_json, updated_at, entity, revision) " +
              "VALUES (?, ?, ?, ?, NULL, NULL, NULL, ?, ?, 1) ON CONFLICT (id) DO NOTHING"
          )
          .run(spine.id, PROCESS_TREE_TITLE, PROCESS_TREE_SEED_KEY, graphJson, today, spine.entity);
      } else {
        await db
          .prepare(
            "INSERT INTO process_maps (id, title, seed_key, current_json, after_a_json, after_b_json, after_c_json, updated_at, entity) " +
              "VALUES (?, ?, ?, ?, NULL, NULL, NULL, ?, ?) ON CONFLICT (id) DO NOTHING"
          )
          .run(spine.id, PROCESS_TREE_TITLE, PROCESS_TREE_SEED_KEY, graphJson, today, spine.entity);
      }
    } else if (plan.hasRevisionColumn) {
      await db
        .prepare(
          "UPDATE process_maps SET current_json = ?, updated_at = ?, revision = revision + 1 WHERE id = ?"
        )
        .run(graphJson, today, spine.id);
    } else {
      await db
        .prepare("UPDATE process_maps SET current_json = ?, updated_at = ? WHERE id = ?")
        .run(graphJson, today, spine.id);
    }
  }
}
