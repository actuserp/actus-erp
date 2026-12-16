// Future A/B/C copy purge (C02, Dec 16, 2026).
//
// Actus keeps the Current state. Future A, B, and C comparisons are
// BPIC diagnostic territory and must not be advertised on Actus
// pages. Generated copy no longer carries them (actus-site.ts);
// this module is the named, reversible repair for existing draft
// records that still carry the exact old generated items.
//
// Rules, same shape as the other website repairs:
// - Exact match only. A stored item is replaced only when it is
//   still the exact old generated object (same keys, same values).
//   Owner-edited copy that merely mentions the stale claim is a
//   named conflict and is preserved untouched. Arbitrary customer
//   text is never mass-replaced.
// - Match by stable identity: the caller scopes rows to the Actus
//   business and site and to the two slugs that carried the copy.
//   Status is never changed; nothing is published by a repair.
// - Reversible: every change carries the full before and after
//   body. Reverting applies only while the current body still
//   equals the after body; an owner edit since the repair is a
//   conflict, not an overwrite.
// - Idempotent: after the purge the exact old items are gone, so
//   a repeat preview is empty for applied entries.

export const FUTURE_COPY_REPAIR_NAME = "future-a-b-c-copy-purge";

/** Slugs whose generated copy carried the obsolete comparison. */
export const FUTURE_COPY_SLUGS = ["features/process-tree", "features/widgets"] as const;

/** Exact old generated items and their replacements. */
export const FUTURE_COPY_REPLACEMENTS: { slug: string; label: string; from: unknown; to: unknown }[] = [
  {
    slug: "features/process-tree",
    label: "Process tree feature point",
    from: { title: "Current and future", text: "Compare current state with future options A, B, and C." },
    to: {
      title: "Current state",
      text: "See how work moves through sales, delivery and operations. Open a workflow to see the steps and the roles responsible.",
    },
  },
  {
    slug: "features/widgets",
    label: "Widget showcase tabs",
    from: [
      { label: "Current state", content: "Map how work flows today." },
      { label: "Future state", content: "Design the fix, then run it." },
    ],
    to: [
      { label: "Demand", content: "See leads, quotes, and orders move toward a delivered job." },
      { label: "Operations", content: "Open a workflow to see the steps and the roles responsible." },
    ],
  },
];

/** Stale-claim detector for conflict naming (never for replacing). */
const STALE_CLAIM = /future options A, B, and C|future state|current and future/i;

export type FutureCopyRow = {
  id: string;
  slug: string;
  site: string;
  entity: string;
  status: string;
  body: string;
};

export type FutureCopyChange = {
  repair: typeof FUTURE_COPY_REPAIR_NAME;
  id: string;
  slug: string;
  site: string;
  entity: string;
  /** Publication state, carried so the preview can prove it is unchanged. */
  status: string;
  label: string;
  beforeBody: string;
  afterBody: string;
};

export type FutureCopyConflict = { id: string; slug: string; reason: string };

export type FutureCopyPlan = {
  repair: typeof FUTURE_COPY_REPAIR_NAME;
  changes: FutureCopyChange[];
  conflicts: FutureCopyConflict[];
};

function exactEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length
      && a.every((v, i) => exactEqual(v, b[i]));
  }
  if (a && b && typeof a === "object" && typeof b === "object") {
    const ka = Object.keys(a as Record<string, unknown>).sort();
    const kb = Object.keys(b as Record<string, unknown>).sort();
    return ka.length === kb.length && ka.every((k, i) => k === kb[i]
      && exactEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
  }
  return false;
}

/** Deep-replace exact objects/arrays anywhere in a parsed body
 *  (content blocks, zones, section fields). Returns count replaced. */
function replaceExact(node: unknown, from: unknown, to: unknown): { node: unknown; count: number } {
  if (exactEqual(node, from)) return { node: structuredClone(to), count: 1 };
  if (Array.isArray(node)) {
    let count = 0;
    const next = node.map((v) => {
      const r = replaceExact(v, from, to);
      count += r.count;
      return r.node;
    });
    return { node: next, count };
  }
  if (node && typeof node === "object") {
    let count = 0;
    const next: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      const r = replaceExact(v, from, to);
      count += r.count;
      next[k] = r.node;
    }
    return { node: next, count };
  }
  return { node, count: 0 };
}

/**
 * Plan the purge for rows the caller has already scoped to the
 * Actus business/site. Rows on other slugs are ignored, so BPIC
 * archives and private notes are never touched.
 */
export function planFutureCopyPurge(rows: FutureCopyRow[]): FutureCopyPlan {
  const changes: FutureCopyChange[] = [];
  const conflicts: FutureCopyConflict[] = [];
  for (const row of rows) {
    const rule = FUTURE_COPY_REPLACEMENTS.find((r) => r.slug === row.slug);
    if (!rule) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(row.body);
    } catch {
      if (STALE_CLAIM.test(row.body)) {
        conflicts.push({ id: row.id, slug: row.slug, reason: "body is not readable JSON and still carries the stale Future A/B/C claim; preserved untouched" });
      }
      continue;
    }
    const { node, count } = replaceExact(parsed, rule.from, rule.to);
    if (count > 0) {
      changes.push({
        repair: FUTURE_COPY_REPAIR_NAME,
        id: row.id, slug: row.slug, site: row.site, entity: row.entity,
        status: row.status, label: rule.label,
        beforeBody: row.body, afterBody: JSON.stringify(node),
      });
    } else if (STALE_CLAIM.test(row.body)) {
      conflicts.push({
        id: row.id, slug: row.slug,
        reason: "owner-edited copy still mentions the stale Future A/B/C comparison and no longer matches the exact generated item; preserved untouched, edit it yourself",
      });
    }
  }
  return { repair: FUTURE_COPY_REPAIR_NAME, changes, conflicts };
}

/** Preview lines naming each change and conflict. */
export function describeFutureCopyPlan(plan: FutureCopyPlan): string[] {
  return [
    ...plan.changes.map((c) =>
      `${FUTURE_COPY_REPAIR_NAME}: Actus draft "${c.slug}" (${c.id}) ${c.label} replaces the exact old Future A/B/C generated copy, status ${c.status || "Draft"} unchanged`),
    ...plan.conflicts.map((c) =>
      `Warning: ${FUTURE_COPY_REPAIR_NAME} conflict on Actus draft "${c.slug}" (${c.id}): ${c.reason}`),
  ];
}

/** Apply a plan to rows (pure). Status, site, and entity untouched. */
export function applyFutureCopyPurge(rows: FutureCopyRow[], plan: FutureCopyPlan): FutureCopyRow[] {
  const byId = new Map(plan.changes.map((c) => [c.id, c]));
  return rows.map((r) => {
    const c = byId.get(r.id);
    return c && r.body === c.beforeBody ? { ...r, body: c.afterBody } : r;
  });
}

export type FutureCopyRevertResult = {
  rows: FutureCopyRow[];
  reverted: string[];
  conflicts: FutureCopyConflict[];
};

/**
 * Reverse a previously applied purge. A row reverts only while its
 * current body still equals the repair's after body; anything else
 * (owner edit, missing row) is a named conflict, never overwritten.
 */
export function revertFutureCopyPurge(rows: FutureCopyRow[], plan: FutureCopyPlan): FutureCopyRevertResult {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const reverted: string[] = [];
  const conflicts: FutureCopyConflict[] = [];
  const next = rows.map((r) => ({ ...r }));
  for (const c of plan.changes) {
    const now = byId.get(c.id);
    if (!now) {
      conflicts.push({ id: c.id, slug: c.slug, reason: "row no longer exists; not reverted" });
    } else if (now.body === c.beforeBody) {
      // Already reverted; no change, no conflict.
    } else if (now.body !== c.afterBody) {
      conflicts.push({ id: c.id, slug: c.slug, reason: "body changed since the repair; not reverted" });
    } else {
      const target = next.find((r) => r.id === c.id) as FutureCopyRow;
      target.body = c.beforeBody;
      reverted.push(c.id);
    }
  }
  return { rows: next, reverted, conflicts };
}
