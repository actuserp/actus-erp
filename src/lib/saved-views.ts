// Saved views and personal workspace shaping (P01, Dec 16, 2026).
//
// Three layers stay separate, resolved in this order on the server:
//   1. Business module toggle (the business offers the module at all)
//   2. Role permission (this person may open it)
//   3. Personal preference (hide / order / pin / rename for myself)
// A personal preference can never widen 1 or 2. Saved views persist
// column order, widths, filters, sort, group and default by user,
// business and source database, carry a revision for second-browser
// conflict handling, and recheck fields and row access per viewer:
// a removed field becomes an unavailable filter with a warning and
// the view is blocked rather than silently widened.

export type SavedViewFilter = { field: string; op: string; value: string };

export type SavedView = {
  id: string;
  name: string;
  ownerKey: string;
  entity: string;
  sourceDbKey: string;
  columns: string[];
  columnWidths: Record<string, number>;
  filters: SavedViewFilter[];
  sort: { field: string; dir: "asc" | "desc" } | null;
  groupBy: string;
  isDefault: boolean;
  sharedWithTeam: boolean;
  teamDefault: boolean;
  revision: number;
};

export class SavedViewError extends Error {
  status: number;
  constructor(message: string, status = 409) {
    super(message);
    this.name = "SavedViewError";
    this.status = status;
  }
}

export function duplicateSavedView(view: SavedView, input: { id: string; ownerKey: string; name?: string }): SavedView {
  return {
    ...view,
    id: input.id,
    ownerKey: input.ownerKey,
    name: (input.name ?? `Copy of ${view.name}`).slice(0, 80),
    columns: [...view.columns],
    columnWidths: { ...view.columnWidths },
    filters: view.filters.map((f) => ({ ...f })),
    sort: view.sort ? { ...view.sort } : null,
    isDefault: false,
    sharedWithTeam: false,
    teamDefault: false,
    revision: 1,
  };
}

/** Share with team; a team default needs an authorized editor. */
export function shareSavedView(
  view: SavedView,
  input: { actorKey: string; canEditTeamLayout: boolean; teamDefault?: boolean }
): SavedView {
  if (view.ownerKey !== input.actorKey && !input.canEditTeamLayout) {
    throw new SavedViewError("Only the view owner or a team layout editor can share this view.", 403);
  }
  if (input.teamDefault && !input.canEditTeamLayout) {
    throw new SavedViewError("Only a team layout editor can set the team default view.", 403);
  }
  return { ...view, sharedWithTeam: true, teamDefault: Boolean(input.teamDefault), revision: view.revision + 1 };
}

/** Second-browser edit guard: stale revision is an explicit conflict. */
export function assertViewRevision(view: SavedView, expectedRevision: number): void {
  if (view.revision !== expectedRevision) {
    throw new SavedViewError(
      `This view changed in another browser (revision ${view.revision}, you edited ${expectedRevision}). Reload before saving.`
    );
  }
}

export type ResolvedSavedView = {
  view: SavedView;
  /** True when a filter/sort/group field no longer exists: results
   *  must not be shown widened; show the warning instead. */
  blocked: boolean;
  warnings: string[];
  visibleColumns: string[];
};

/**
 * Recheck a view for one viewer. `availableFields` is the source's
 * current field set after column-access rules for this viewer;
 * `canReadSource` is row access to the source database itself.
 */
export function resolveSavedViewForViewer(
  view: SavedView,
  input: { viewerKey: string; availableFields: string[]; canReadSource: boolean }
): ResolvedSavedView {
  if (!input.canReadSource) {
    throw new SavedViewError("You do not have access to this list.", 403);
  }
  if (view.ownerKey !== input.viewerKey && !view.sharedWithTeam) {
    throw new SavedViewError("This view is private to its owner.", 403);
  }
  const available = new Set(input.availableFields);
  const warnings: string[] = [];
  let blocked = false;
  for (const f of view.filters) {
    if (!available.has(f.field)) {
      blocked = true;
      warnings.push(`Filter field "${f.field}" is no longer available, so this view cannot run until it is fixed. Results are not widened.`);
    }
  }
  if (view.sort && !available.has(view.sort.field)) {
    warnings.push(`Sort field "${view.sort.field}" is no longer available; the list opens unsorted.`);
  }
  if (view.groupBy && !available.has(view.groupBy)) {
    blocked = true;
    warnings.push(`Group field "${view.groupBy}" is no longer available, so this view cannot run until it is fixed.`);
  }
  const visibleColumns = view.columns.filter((c) => available.has(c));
  for (const c of view.columns) {
    if (!available.has(c)) warnings.push(`Column "${c}" is no longer available and is hidden.`);
  }
  return { view, blocked, warnings, visibleColumns };
}

/* ---------------- personal tab shaping ---------------- */

export type PersonalTabPref = {
  tabId: string;
  sectionId: string;
  hidden: boolean;
  pinned: boolean;
  label: string;
  order: number;
};

export type TabCatalogEntry = {
  tabId: string;
  sectionId: string;
  label: string;
  /** Business module toggle. */
  moduleEnabled: boolean;
  /** Role permission for this viewer, resolved on the server. */
  permitted: boolean;
  /** Settings and other escape hatches can never be hidden away. */
  alwaysReachable?: boolean;
};

export type ResolvedTab = TabCatalogEntry & { displayLabel: string; pinned: boolean; order: number };

/**
 * Resolve the menu one person sees. Module toggle and permission
 * gate first; personal hide/order/pin/rename only shape what is
 * already allowed. A hidden navigation still leaves settings (and
 * any alwaysReachable tab) reachable.
 */
export function resolvePersonalTabs(catalog: TabCatalogEntry[], prefs: PersonalTabPref[]): ResolvedTab[] {
  const byId = new Map(prefs.map((p) => [p.tabId, p]));
  return catalog
    .filter((t) => t.moduleEnabled && t.permitted)
    .filter((t) => t.alwaysReachable || !byId.get(t.tabId)?.hidden)
    .map((t, i) => {
      const p = byId.get(t.tabId);
      return {
        ...t,
        displayLabel: p?.label?.trim() ? p.label.trim().slice(0, 60) : t.label,
        pinned: Boolean(p?.pinned),
        order: p ? p.order : i,
      };
    })
    .sort((a, b) => Number(b.pinned) - Number(a.pinned) || a.order - b.order || a.tabId.localeCompare(b.tabId));
}

/** Reset one section to the business default; other sections keep
 *  their personal shaping and saved views are untouched. */
export function resetSectionPrefs(prefs: PersonalTabPref[], sectionId: string): PersonalTabPref[] {
  return prefs.filter((p) => p.sectionId !== sectionId);
}

/** Move a custom subtab under another section, keeping stable ID. */
export function moveTabPref(prefs: PersonalTabPref[], tabId: string, sectionId: string): PersonalTabPref[] {
  const existing = prefs.find((p) => p.tabId === tabId);
  if (!existing) {
    return [...prefs, { tabId, sectionId, hidden: false, pinned: false, label: "", order: prefs.length }];
  }
  return prefs.map((p) => (p.tabId === tabId ? { ...p, sectionId } : p));
}
