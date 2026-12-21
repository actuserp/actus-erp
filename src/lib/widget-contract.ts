// Widget contract v2 (W01-W03, Dec 16, 2026).
//
// One allowlist drives the JSON Schema, the local validator, the
// offline preview, and the server capability catalog, so an outside
// developer (or their coding agent) builds against exactly what the
// server accepts. v1 packages keep reading: a manifest without
// manifestVersion is v1 and signs/pins exactly as before. v2 adds
// typed data sources, typed conditions, and typed actions. There is
// still no code path: custom logic beyond the manifest is a
// separately reviewed, currently disabled worker proposal (see
// CUSTOM_CODE_PROPOSAL), never a pasted script inside the ERP.
//
// Exported manifests never carry customer IDs, business IDs, API
// keys, tokens, or notification endpoints. Stable business bindings
// (which database, which fields) are chosen at installation and
// stored server-side per install, not in the package.

export const WIDGET_MANIFEST_VERSIONS = [1, 2] as const;
export type WidgetManifestVersion = (typeof WIDGET_MANIFEST_VERSIONS)[number];

export const WIDGET_SOURCE_KINDS = [
  "sales-orders",
  "supplier-invoices",
  "warranty-claims",
  "retainer-time",
  "retainer-agreements",
  "deals",
  "own-data",
] as const;
export type WidgetSourceKind = (typeof WIDGET_SOURCE_KINDS)[number];

export const WIDGET_SOURCE_OPERATIONS = ["list", "get", "aggregate", "pick"] as const;
export type WidgetSourceOperation = (typeof WIDGET_SOURCE_OPERATIONS)[number];

export const WIDGET_ACTION_KINDS = [
  "task:create",
  "approval:request",
  "approval:decide",
  "workflow:start",
  "notification:send",
  "record:create",
] as const;
export type WidgetActionKind = (typeof WIDGET_ACTION_KINDS)[number];

export const WIDGET_COMPARISONS = ["eq", "neq", "gt", "gte", "lt", "lte", "in", "contains"] as const;
export type WidgetComparison = (typeof WIDGET_COMPARISONS)[number];

export const WIDGET_AGGREGATES = ["count", "sum", "avg", "min", "max"] as const;

/** Fields each source kind may expose. Anything else is refused. */
export const WIDGET_SOURCE_FIELDS: Record<WidgetSourceKind, readonly string[]> = {
  "sales-orders": ["id", "title", "customer", "status", "due", "totalCents", "currency", "staffing", "entity"],
  "supplier-invoices": ["id", "title", "supplier", "status", "due", "amountCents", "currency", "entity"],
  "warranty-claims": ["id", "title", "status", "idleDays"],
  "retainer-time": ["id", "client", "agreementId", "weekStart", "hours", "approved", "rateCentsPerHour", "currency", "entity"],
  "retainer-agreements": ["id", "client", "allocationCents", "currency", "entity"],
  deals: ["id", "stage", "entity"],
  "own-data": ["key", "value"],
};

/** Permission each action kind requires in the manifest. */
export const WIDGET_ACTION_PERMISSIONS: Record<WidgetActionKind, string> = {
  "task:create": "tasks:create",
  "approval:request": "approvals:request",
  "approval:decide": "approvals:decide",
  "workflow:start": "workflows:start",
  "notification:send": "notifications:send",
  "record:create": "records:create",
};

/** Permission each source kind requires (own-data is data:read-own). */
export const WIDGET_SOURCE_PERMISSIONS: Record<WidgetSourceKind, string> = {
  "sales-orders": "records:read",
  "supplier-invoices": "records:read",
  "warranty-claims": "records:read",
  "retainer-time": "records:read",
  "retainer-agreements": "records:read",
  deals: "records:read-counts",
  "own-data": "data:read-own",
};

export type WidgetCondition =
  | { field: string; op: WidgetComparison; value: string | number | boolean | (string | number)[] }
  | { all: WidgetCondition[] }
  | { any: WidgetCondition[] };

export type WidgetDataSource = {
  id: string;
  kind: WidgetSourceKind;
  /** Binding slot name resolved at install; never a business ID. */
  binding: string;
  fields: string[];
  operations: WidgetSourceOperation[];
  filter?: WidgetCondition;
  sort?: { field: string; dir: "asc" | "desc" };
  pageSize?: number;
  aggregate?: { fn: (typeof WIDGET_AGGREGATES)[number]; field?: string; groupBy?: string };
  /** Record picker label field; must be in fields. */
  pickerLabel?: string;
};

export type WidgetActionDecl = {
  id: string;
  kind: WidgetActionKind;
  /** Business role that may perform it, when role-gated. */
  role?: string;
  /** Source the action acts on, when record-bound. */
  sourceId?: string;
  /** Fields the action may write. Nothing else. */
  fields?: string[];
  /** approval:decide / workflow:start: exclude the requester. */
  excludeRequester?: boolean;
  /** approval:request: rejection needs a reason and alerts requester. */
  requireReasonOnReject?: boolean;
};

export type WidgetContractManifest = {
  manifestVersion?: number;
  slug?: unknown;
  permissions?: unknown;
  blocks?: unknown;
  dataSources?: unknown;
  actions?: unknown;
  changeSummary?: unknown;
  dataSchemaVersion?: unknown;
  [key: string]: unknown;
};

export type WidgetValidationError = { path: string; message: string };

const SECRET_KEY_RE = /(api[-_]?key|secret|token|password|credential|customer[-_]?id|business[-_]?id|entity[-_]?id|webhook|notification[-_]?endpoint)/i;
const ID_RE = /^[a-z][a-z0-9-]{0,60}$/;

function isRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function scanSecrets(value: unknown, path: string, errors: WidgetValidationError[]): void {
  if (Array.isArray(value)) {
    value.forEach((v, i) => scanSecrets(v, `${path}[${i}]`, errors));
    return;
  }
  if (!isRecord(value)) return;
  for (const [k, v] of Object.entries(value)) {
    if (SECRET_KEY_RE.test(k)) {
      errors.push({
        path: path ? `${path}.${k}` : k,
        message: `"${k}" must not be in an exported manifest. Keys, tokens, customer/business IDs, and notification endpoints stay server-side; choose a binding at installation instead.`,
      });
    }
    scanSecrets(v, path ? `${path}.${k}` : k, errors);
  }
}

function validateCondition(
  cond: unknown, path: string, allowedFields: readonly string[], errors: WidgetValidationError[]
): void {
  if (!isRecord(cond)) {
    errors.push({ path, message: "Condition must be an object: {field, op, value}, {all:[...]}, or {any:[...]}." });
    return;
  }
  const groups = ["all", "any"].filter((g) => g in cond);
  if (groups.length) {
    if (groups.length > 1 || "field" in cond) {
      errors.push({ path, message: "Use exactly one of all/any, or a single field comparison, not a mix." });
      return;
    }
    const list = cond[groups[0]];
    if (!Array.isArray(list) || !list.length || list.length > 12) {
      errors.push({ path: `${path}.${groups[0]}`, message: "Condition group needs 1 to 12 conditions." });
      return;
    }
    list.forEach((c, i) => validateCondition(c, `${path}.${groups[0]}[${i}]`, allowedFields, errors));
    return;
  }
  const field = String(cond.field ?? "");
  if (!allowedFields.includes(field)) {
    errors.push({ path: `${path}.field`, message: `Field "${field}" is not allowed for this source. Allowed: ${allowedFields.join(", ")}.` });
  }
  const op = String(cond.op ?? "");
  if (!(WIDGET_COMPARISONS as readonly string[]).includes(op)) {
    errors.push({ path: `${path}.op`, message: `Comparison "${op}" is not supported. Use one of: ${WIDGET_COMPARISONS.join(", ")}.` });
  }
  if (!("value" in cond)) errors.push({ path: `${path}.value`, message: "Condition needs a value to compare against." });
  if (op === "in" && !Array.isArray(cond.value)) {
    errors.push({ path: `${path}.value`, message: 'Comparison "in" needs a list value.' });
  }
}

/**
 * Detailed contract validation with field paths. This checks the
 * v2 surface (sources, actions, conditions, secrets); the base
 * manifest shape is validated by validateManifest in widgets.ts,
 * which merges these errors in. Unknown actions/sources fail with
 * an explanation naming what is supported.
 */
export function validateWidgetContract(input: unknown): WidgetValidationError[] {
  const errors: WidgetValidationError[] = [];
  if (!isRecord(input)) return [{ path: "$", message: "Manifest must be a JSON object." }];
  scanSecrets(input, "", errors);
  const version = input.manifestVersion === undefined ? 1 : Number(input.manifestVersion);
  if (!(WIDGET_MANIFEST_VERSIONS as readonly number[]).includes(version)) {
    errors.push({ path: "manifestVersion", message: `manifestVersion must be 1 or 2. Version ${String(input.manifestVersion)} is not supported by this Actus.` });
    return errors;
  }
  const permissions = Array.isArray(input.permissions) ? input.permissions.map(String) : [];
  const sources = input.dataSources === undefined ? [] : input.dataSources;
  const actions = input.actions === undefined ? [] : input.actions;
  if (version === 1 && (sources !== undefined && Array.isArray(sources) && sources.length || Array.isArray(actions) && actions.length)) {
    errors.push({ path: "manifestVersion", message: "dataSources/actions need manifestVersion 2. Set \"manifestVersion\": 2, or remove them for a v1 package." });
  }
  if (!Array.isArray(sources)) errors.push({ path: "dataSources", message: "dataSources must be a list." });
  if (!Array.isArray(actions)) errors.push({ path: "actions", message: "actions must be a list." });
  const sourceIds = new Set<string>();
  if (Array.isArray(sources)) {
    if (sources.length > 8) errors.push({ path: "dataSources", message: "At most 8 data sources." });
    sources.forEach((raw, i) => {
      const p = `dataSources[${i}]`;
      if (!isRecord(raw)) { errors.push({ path: p, message: "Data source must be an object." }); return; }
      const id = String(raw.id ?? "");
      if (!ID_RE.test(id)) errors.push({ path: `${p}.id`, message: "Source id must be lowercase letters, numbers, and dashes." });
      if (sourceIds.has(id)) errors.push({ path: `${p}.id`, message: `Duplicate source id "${id}".` });
      sourceIds.add(id);
      const kind = String(raw.kind ?? "") as WidgetSourceKind;
      if (!(WIDGET_SOURCE_KINDS as readonly string[]).includes(kind)) {
        errors.push({ path: `${p}.kind`, message: `Source kind "${kind}" is not supported. Supported: ${WIDGET_SOURCE_KINDS.join(", ")}. A widget can only read through a typed adapter.` });
        return;
      }
      if (!String(raw.binding ?? "").trim()) {
        errors.push({ path: `${p}.binding`, message: "Name a binding slot (for example \"supplierInvoices\"). The actual database is chosen at installation, never baked into the package." });
      }
      const allowed = WIDGET_SOURCE_FIELDS[kind];
      const fields = Array.isArray(raw.fields) ? raw.fields.map(String) : [];
      if (!fields.length) errors.push({ path: `${p}.fields`, message: "Declare the fields this source may read." });
      fields.forEach((f, j) => {
        if (!allowed.includes(f)) errors.push({ path: `${p}.fields[${j}]`, message: `Field "${f}" is not allowed for ${kind}. Allowed: ${allowed.join(", ")}.` });
      });
      const ops = Array.isArray(raw.operations) ? raw.operations.map(String) : [];
      if (!ops.length) errors.push({ path: `${p}.operations`, message: "Declare at least one operation: list, get, aggregate, pick." });
      ops.forEach((op, j) => {
        if (!(WIDGET_SOURCE_OPERATIONS as readonly string[]).includes(op)) {
          errors.push({ path: `${p}.operations[${j}]`, message: `Operation "${op}" is not supported. Use: ${WIDGET_SOURCE_OPERATIONS.join(", ")}.` });
        }
      });
      if (raw.filter !== undefined) validateCondition(raw.filter, `${p}.filter`, allowed, errors);
      if (raw.sort !== undefined) {
        const sort = isRecord(raw.sort) ? raw.sort : {};
        if (!allowed.includes(String(sort.field ?? ""))) {
          errors.push({ path: `${p}.sort.field`, message: `Sort field must be an allowed ${kind} field.` });
        }
        if (!["asc", "desc"].includes(String(sort.dir ?? "asc"))) {
          errors.push({ path: `${p}.sort.dir`, message: 'Sort dir must be "asc" or "desc".' });
        }
      }
      if (raw.pageSize !== undefined && (!Number.isInteger(raw.pageSize) || Number(raw.pageSize) < 1 || Number(raw.pageSize) > 200)) {
        errors.push({ path: `${p}.pageSize`, message: "pageSize must be a whole number from 1 to 200. Queries are always paginated." });
      }
      if (raw.aggregate !== undefined) {
        const agg = isRecord(raw.aggregate) ? raw.aggregate : {};
        if (!(WIDGET_AGGREGATES as readonly string[]).includes(String(agg.fn ?? ""))) {
          errors.push({ path: `${p}.aggregate.fn`, message: `Aggregate must be one of: ${WIDGET_AGGREGATES.join(", ")}.` });
        }
        if (agg.field !== undefined && !allowed.includes(String(agg.field))) {
          errors.push({ path: `${p}.aggregate.field`, message: "Aggregate field must be an allowed field for this source." });
        }
        if (!ops.includes("aggregate")) {
          errors.push({ path: `${p}.operations`, message: 'An aggregate control needs the "aggregate" operation declared.' });
        }
      }
      if (raw.pickerLabel !== undefined && !fields.includes(String(raw.pickerLabel))) {
        errors.push({ path: `${p}.pickerLabel`, message: "pickerLabel must be one of the declared fields." });
      }
      const need = WIDGET_SOURCE_PERMISSIONS[kind];
      if (!permissions.includes(need)) {
        errors.push({ path: "permissions", message: `Source "${id}" (${kind}) needs the ${need} permission declared.` });
      }
    });
  }
  if (Array.isArray(actions)) {
    if (actions.length > 12) errors.push({ path: "actions", message: "At most 12 actions." });
    const actionIds = new Set<string>();
    actions.forEach((raw, i) => {
      const p = `actions[${i}]`;
      if (!isRecord(raw)) { errors.push({ path: p, message: "Action must be an object." }); return; }
      const id = String(raw.id ?? "");
      if (!ID_RE.test(id)) errors.push({ path: `${p}.id`, message: "Action id must be lowercase letters, numbers, and dashes." });
      if (actionIds.has(id)) errors.push({ path: `${p}.id`, message: `Duplicate action id "${id}".` });
      actionIds.add(id);
      const kind = String(raw.kind ?? "") as WidgetActionKind;
      if (!(WIDGET_ACTION_KINDS as readonly string[]).includes(kind)) {
        errors.push({
          path: `${p}.kind`,
          message: `Action "${kind}" is not supported. Supported actions: ${WIDGET_ACTION_KINDS.join(", ")}. ` +
            "Privileged work runs through a typed server handler; arbitrary code, payments, and outbound calls are never widget actions.",
        });
        return;
      }
      const need = WIDGET_ACTION_PERMISSIONS[kind];
      if (!permissions.includes(need)) {
        errors.push({ path: "permissions", message: `Action "${id}" (${kind}) needs the ${need} permission declared.` });
      }
      if (raw.sourceId !== undefined && !sourceIds.has(String(raw.sourceId))) {
        errors.push({ path: `${p}.sourceId`, message: `Action sourceId "${String(raw.sourceId)}" does not match a declared data source.` });
      }
      if (raw.fields !== undefined && !Array.isArray(raw.fields)) {
        errors.push({ path: `${p}.fields`, message: "Action fields must be a list of writable field names." });
      }
    });
  }
  if (input.dataSchemaVersion !== undefined &&
    (!Number.isInteger(input.dataSchemaVersion) || Number(input.dataSchemaVersion) < 1)) {
    errors.push({ path: "dataSchemaVersion", message: "dataSchemaVersion must be a positive whole number." });
  }
  return errors;
}

/** Capability catalog an authenticated install validates against. */
export function widgetCapabilityCatalog(): {
  manifestVersions: readonly number[];
  sourceKinds: typeof WIDGET_SOURCE_KINDS;
  sourceFields: typeof WIDGET_SOURCE_FIELDS;
  operations: typeof WIDGET_SOURCE_OPERATIONS;
  actionKinds: typeof WIDGET_ACTION_KINDS;
  comparisons: typeof WIDGET_COMPARISONS;
  customCode: typeof CUSTOM_CODE_PROPOSAL;
} {
  return {
    manifestVersions: WIDGET_MANIFEST_VERSIONS,
    sourceKinds: WIDGET_SOURCE_KINDS,
    sourceFields: WIDGET_SOURCE_FIELDS,
    operations: WIDGET_SOURCE_OPERATIONS,
    actionKinds: WIDGET_ACTION_KINDS,
    comparisons: WIDGET_COMPARISONS,
    customCode: CUSTOM_CODE_PROPOSAL,
  };
}

/**
 * Custom-code path (W01.4): specified, separately reviewed, OFF.
 * The shipped SDK path is: custom code on the developer's machine
 * generates a supported manifest and tests it locally with the CLI
 * preview. Logic beyond the manifest would run in an isolated
 * worker with a narrow capability API, bounded resources, no
 * default outbound network, and no customer secrets, after version
 * review. Until that review happens the runtime stays off and the
 * UI says so.
 */
export const CUSTOM_CODE_PROPOSAL = {
  status: "disabled-pending-review",
  sdk: "Generate a manifestVersion 2 package locally and validate/preview it with scripts/widget-cli.mjs before installing.",
  worker: {
    isolation: "separate worker, no ERP process access",
    capabilities: "typed data sources and actions only, same allowlist as the manifest",
    resources: "bounded time and memory per call",
    network: "none by default",
    secrets: "no customer secrets or provider keys",
    review: "each version reviewed before it can run",
  },
  uiNote: "Custom code beyond the declarative manifest is not available yet. Build a manifest package instead; it installs privately with no core edits.",
} as const;

/** Distributable JSON Schema, built from the same allowlist. */
export function widgetManifestJsonSchema(): Record<string, unknown> {
  const condition: Record<string, unknown> = {
    oneOf: [
      {
        type: "object", required: ["field", "op", "value"], additionalProperties: false,
        properties: {
          field: { type: "string" },
          op: { enum: [...WIDGET_COMPARISONS] },
          value: {},
        },
      },
      { type: "object", required: ["all"], additionalProperties: false,
        properties: { all: { type: "array", minItems: 1, maxItems: 12, items: { $ref: "#/$defs/condition" } } } },
      { type: "object", required: ["any"], additionalProperties: false,
        properties: { any: { type: "array", minItems: 1, maxItems: 12, items: { $ref: "#/$defs/condition" } } } },
    ],
  };
  return {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: "actus-widget-manifest-v2",
    title: "Actus widget manifest",
    type: "object",
    required: ["slug", "name", "version", "category", "permissions", "blocks"],
    properties: {
      manifestVersion: { enum: [1, 2], default: 1 },
      slug: { type: "string", pattern: "^[a-z0-9][a-z0-9-]{1,60}$" },
      name: { type: "string", maxLength: 80 },
      version: { type: "string", pattern: "^\\d+\\.\\d+\\.\\d+$" },
      description: { type: "string", maxLength: 500 },
      category: { enum: ["Media", "Reporting", "Productivity", "Forms", "Finance", "Operations"] },
      icon: { type: "string" },
      author: { type: "string" },
      permissions: { type: "array", items: { type: "string" }, uniqueItems: true },
      parentKey: { type: "string" },
      changeSummary: { type: "string", maxLength: 500 },
      dataSchemaVersion: { type: "integer", minimum: 1 },
      blocks: { type: "array", minItems: 1, maxItems: 24, items: { type: "object", required: ["type"] } },
      dataSources: {
        type: "array", maxItems: 8,
        items: {
          type: "object", required: ["id", "kind", "binding", "fields", "operations"],
          properties: {
            id: { type: "string", pattern: "^[a-z][a-z0-9-]{0,60}$" },
            kind: { enum: [...WIDGET_SOURCE_KINDS] },
            binding: { type: "string", minLength: 1 },
            fields: { type: "array", items: { type: "string" }, minItems: 1 },
            operations: { type: "array", items: { enum: [...WIDGET_SOURCE_OPERATIONS] }, minItems: 1 },
            filter: { $ref: "#/$defs/condition" },
            sort: { type: "object", required: ["field"], properties: { field: { type: "string" }, dir: { enum: ["asc", "desc"] } } },
            pageSize: { type: "integer", minimum: 1, maximum: 200 },
            aggregate: { type: "object", required: ["fn"], properties: { fn: { enum: [...WIDGET_AGGREGATES] }, field: { type: "string" }, groupBy: { type: "string" } } },
            pickerLabel: { type: "string" },
          },
        },
      },
      actions: {
        type: "array", maxItems: 12,
        items: {
          type: "object", required: ["id", "kind"],
          properties: {
            id: { type: "string", pattern: "^[a-z][a-z0-9-]{0,60}$" },
            kind: { enum: [...WIDGET_ACTION_KINDS] },
            role: { type: "string" },
            sourceId: { type: "string" },
            fields: { type: "array", items: { type: "string" } },
            excludeRequester: { type: "boolean" },
            requireReasonOnReject: { type: "boolean" },
          },
        },
      },
    },
    $defs: { condition },
  };
}

/* ---------------- conditions + offline preview ---------------- */

export function evaluateWidgetCondition(cond: WidgetCondition, record: Record<string, unknown>): boolean {
  if ("all" in cond) return cond.all.every((c) => evaluateWidgetCondition(c, record));
  if ("any" in cond) return cond.any.some((c) => evaluateWidgetCondition(c, record));
  const actual = record[cond.field];
  const value = cond.value;
  switch (cond.op) {
    case "eq": return String(actual ?? "") === String(value ?? "");
    case "neq": return String(actual ?? "") !== String(value ?? "");
    case "gt": return Number(actual) > Number(value);
    case "gte": return Number(actual) >= Number(value);
    case "lt": return Number(actual) < Number(value);
    case "lte": return Number(actual) <= Number(value);
    case "in": return Array.isArray(value) && value.map(String).includes(String(actual ?? ""));
    case "contains": return String(actual ?? "").toLowerCase().includes(String(value ?? "").toLowerCase());
    default: return false;
  }
}

export type WidgetPreviewResult = {
  sourceId: string;
  rows: Record<string, unknown>[];
  total: number;
  page: number;
  pageSize: number;
  aggregate?: { fn: string; field?: string; value: number; groups?: { label: string; value: number }[] };
};

/** Offline preview over sample records: filter, sort, paginate, aggregate. */
export function previewWidgetSource(
  source: WidgetDataSource,
  sample: Record<string, unknown>[],
  page = 1
): WidgetPreviewResult {
  let rows = sample.filter((r) => !source.filter || evaluateWidgetCondition(source.filter, r));
  const total = rows.length;
  if (source.sort) {
    const { field, dir } = source.sort;
    rows = [...rows].sort((a, b) => {
      const av = a[field]; const bv = b[field];
      const cmp = typeof av === "number" && typeof bv === "number"
        ? av - bv : String(av ?? "").localeCompare(String(bv ?? ""));
      if (cmp !== 0) return dir === "desc" ? -cmp : cmp;
      // Stable tie-break so page boundaries never repeat or skip rows.
      return String(a.id ?? "").localeCompare(String(b.id ?? ""));
    });
  }
  const pageSize = Math.min(200, Math.max(1, source.pageSize ?? 25));
  const start = Math.max(0, (page - 1) * pageSize);
  const picked = rows.slice(start, start + pageSize).map((r) => {
    const out: Record<string, unknown> = {};
    for (const f of source.fields) out[f] = r[f] ?? null;
    return out;
  });
  let aggregate: WidgetPreviewResult["aggregate"];
  if (source.aggregate) {
    const { fn, field, groupBy } = source.aggregate;
    const nums = rows.map((r) => Number(field ? r[field] : 1) || 0);
    const value = fn === "count" ? rows.length
      : fn === "sum" ? nums.reduce((s, n) => s + n, 0)
      : fn === "avg" ? (nums.length ? nums.reduce((s, n) => s + n, 0) / nums.length : 0)
      : fn === "min" ? (nums.length ? Math.min(...nums) : 0)
      : (nums.length ? Math.max(...nums) : 0);
    aggregate = { fn, field, value };
    if (groupBy) {
      const groups = new Map<string, number>();
      for (const r of rows) {
        const label = String(r[groupBy] ?? "");
        groups.set(label, (groups.get(label) || 0) + (fn === "count" ? 1 : Number(field ? r[field] : 0) || 0));
      }
      aggregate.groups = [...groups.entries()].map(([label, v]) => ({ label, value: v }));
    }
  }
  return { sourceId: source.id, rows: picked, total, page, pageSize, aggregate };
}

/** Preview every declared source against sample records by source id. */
export function previewWidgetManifest(
  manifest: { dataSources?: WidgetDataSource[] },
  sampleBySource: Record<string, Record<string, unknown>[]>
): WidgetPreviewResult[] {
  return (manifest.dataSources ?? []).map((s) => previewWidgetSource(s, sampleBySource[s.id] ?? []));
}

/* ---------------- sanitized community package ---------------- */

/**
 * Community submission is a separate sanitized package: no record
 * data, business/customer IDs, tokens, keys, internal endpoints,
 * or the private prompt. Bindings stay as slot names only.
 */
export function sanitizeWidgetForCommunity<T extends Record<string, unknown>>(manifest: T): T {
  const clean = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(clean);
    if (!isRecord(value)) return value;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (SECRET_KEY_RE.test(k) || k === "aiPrompt" || k === "sampleData" || k === "records") continue;
      out[k] = clean(v);
    }
    return out;
  };
  return clean(manifest) as T;
}

/* ---------------- placement + library grouping (W03) ---------------- */

export type WidgetPlacementNode = {
  id: string;
  entity: string;
  parentId: string;
  kind: "module" | "custom" | "website" | "website-post-type" | "widget";
  visible?: boolean;
};

/**
 * Placement rules: main tab (no parent) or nested under an eligible
 * module/custom parent in the same business. No cycles, no
 * cross-business parents, Website and its post types stay inside
 * Website, and a hidden parent keeps its children (data preserved,
 * placement still valid).
 */
export function validateWidgetPlacement(input: {
  entity: string;
  tabId: string;
  parentId: string;
  nodes: WidgetPlacementNode[];
  builtinParents: readonly string[];
}): { ok: true; hiddenParent: boolean } | { ok: false; error: string } {
  const { entity, tabId, parentId, nodes, builtinParents } = input;
  if (!parentId) return { ok: true, hiddenParent: false };
  if (parentId === tabId) return { ok: false, error: "A widget tab cannot sit under itself." };
  if (builtinParents.includes(parentId)) return { ok: true, hiddenParent: false };
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const parent = byId.get(parentId);
  if (!parent) return { ok: false, error: "That parent tab does not exist in this business. Pick a main tab or a known module." };
  if (parent.entity !== entity) return { ok: false, error: "That parent belongs to another business. Widgets stay inside their own business." };
  if (parent.kind === "website-post-type") {
    return { ok: false, error: "Website post types stay within Website and cannot parent a widget tab." };
  }
  // Walk up: cycle check + website containment.
  let cursor: WidgetPlacementNode | undefined = parent;
  const seen = new Set<string>();
  while (cursor) {
    if (cursor.id === tabId) return { ok: false, error: "That placement would create a cycle in the sidebar." };
    if (seen.has(cursor.id)) return { ok: false, error: "That parent chain already contains a cycle. Fix the sidebar first." };
    seen.add(cursor.id);
    if (cursor.entity !== entity) return { ok: false, error: "That parent chain crosses into another business." };
    cursor = cursor.parentId ? byId.get(cursor.parentId) : undefined;
  }
  return { ok: true, hiddenParent: parent.visible === false };
}

export type WidgetLibraryEntry = {
  slug: string;
  status: string;
  tier: string;
  ownerEntity: string;
  createdBy: string;
};
export type WidgetInstallEntry = { slug: string; scope: string; ownerEmail: string };

/** My Library sections: drafts, personal, this business, discoverable. */
export function groupMyLibrary(input: {
  entity: string;
  userKey: string;
  packages: WidgetLibraryEntry[];
  installs: WidgetInstallEntry[];
  hasDraft: boolean;
}): { drafts: string[]; personal: string[]; business: string[]; discoverable: string[] } {
  const personal = input.installs.filter((i) => i.scope === "user" && i.ownerEmail === input.userKey).map((i) => i.slug);
  const business = input.installs.filter((i) => i.scope === "business").map((i) => i.slug);
  const discoverable = input.packages
    .filter((p) => p.status === "approved" && p.tier !== "private")
    .map((p) => p.slug);
  // Private releases of this business are discoverable only here;
  // they never enter the community review queue.
  const ownPrivate = input.packages
    .filter((p) => p.tier === "private" && p.ownerEntity === input.entity)
    .map((p) => p.slug);
  return {
    drafts: input.hasDraft ? ["private-draft"] : [],
    personal: [...new Set(personal)],
    business: [...new Set(business)],
    discoverable: [...new Set([...discoverable, ...ownPrivate])],
  };
}

/* ---------------- team adoption + removal (W03) ---------------- */

export type WidgetAdoptionPlan =
  | { ok: true; freshStore: boolean; migratePersonal: boolean }
  | { ok: false; error: string };

/**
 * Team adoption is explicit: a manager authorizes business
 * placement, the team install starts with a fresh store, and
 * personal records move only through a deliberate reviewed
 * migration. Personal data is never shared by default, and a
 * personal install is not a team approval queue.
 */
export function planTeamAdoption(input: {
  actorRole: string;
  managerAuthorized: boolean;
  migratePersonalData?: boolean;
  migrationReviewed?: boolean;
}): WidgetAdoptionPlan {
  if (!["Admin", "Manager"].includes(input.actorRole) || !input.managerAuthorized) {
    return { ok: false, error: "A manager must explicitly authorize business placement before a personal widget becomes a team widget." };
  }
  if (input.migratePersonalData && !input.migrationReviewed) {
    return { ok: false, error: "Moving personal records into the team store needs a deliberate reviewed migration. Start fresh, or review the migration first." };
  }
  return { ok: true, freshStore: !input.migratePersonalData, migratePersonal: Boolean(input.migratePersonalData) };
}

/** A queue is a team queue only when business-scoped or labeled so. */
export function isTeamQueue(install: { scope: string }, manifest: { teamQueue?: unknown }): boolean {
  return install.scope === "business" || manifest.teamQueue === true;
}

export const WIDGET_REMOVAL_MODES = ["cancel", "remove-keep-data", "remove-delete-data"] as const;
export type WidgetRemovalMode = (typeof WIDGET_REMOVAL_MODES)[number];

export function planWidgetRemoval(mode: string, deleteConfirmed: boolean):
  | { ok: true; remove: boolean; deleteData: boolean }
  | { ok: false; error: string } {
  if (mode === "cancel") return { ok: true, remove: false, deleteData: false };
  if (mode === "remove-keep-data") return { ok: true, remove: true, deleteData: false };
  if (mode === "remove-delete-data") {
    if (!deleteConfirmed) return { ok: false, error: "Deleting widget data needs its own confirmation, separate from removing the tab." };
    return { ok: true, remove: true, deleteData: true };
  }
  return { ok: false, error: `Unknown removal mode "${mode}". Use cancel, remove-keep-data, or remove-delete-data.` };
}

/**
 * Update/rollback schema dry run: report what a move between two
 * manifests would do to stored data before anything changes.
 * Removing a source/action or jumping dataSchemaVersion by more
 * than one is incompatible; rollback to the previous release with
 * the same schema preserves data.
 */
export function widgetMigrationDryRun(
  from: { dataSources?: WidgetDataSource[]; actions?: WidgetActionDecl[]; dataSchemaVersion?: number },
  to: { dataSources?: WidgetDataSource[]; actions?: WidgetActionDecl[]; dataSchemaVersion?: number }
): { compatible: boolean; changes: string[]; problems: string[] } {
  const changes: string[] = [];
  const problems: string[] = [];
  const fromSources = new Set((from.dataSources ?? []).map((s) => s.id));
  const toSources = new Set((to.dataSources ?? []).map((s) => s.id));
  for (const id of toSources) if (!fromSources.has(id)) changes.push(`Adds data source "${id}" (needs a binding at install).`);
  for (const id of fromSources) if (!toSources.has(id)) problems.push(`Removes data source "${id}"; its stored records would be orphaned.`);
  const fromActions = new Set((from.actions ?? []).map((a) => a.id));
  const toActions = new Set((to.actions ?? []).map((a) => a.id));
  for (const id of toActions) if (!fromActions.has(id)) changes.push(`Adds action "${id}".`);
  for (const id of fromActions) if (!toActions.has(id)) changes.push(`Removes action "${id}"; past receipts and approval history are kept.`);
  const fromV = from.dataSchemaVersion ?? 1;
  const toV = to.dataSchemaVersion ?? 1;
  if (toV > fromV + 1) problems.push(`dataSchemaVersion jumps ${fromV} to ${toV}; migrate one version at a time.`);
  else if (toV !== fromV) changes.push(`Data schema ${fromV} to ${toV}; stored widget data is carried over and revalidated.`);
  if (!changes.length && !problems.length) changes.push("No data changes; stored widget data and approval history carry over unchanged.");
  return { compatible: problems.length === 0, changes, problems };
}

// A-plan 22 guards (Dec 20, 2026): sandbox policy, server-side write
// authorization, private visibility, and rollback without state loss.

const WIDGET_WRITE_KINDS = new Set<string>(WIDGET_ACTION_KINDS); // every declared action mutates or sends

/** Sandbox policy for reviewed widget code: no external network, no
 * unsupported operations, bridge methods only from the manifest. */
export function widgetSandboxPolicy(manifest: WidgetContractManifest) {
  const errors = validateWidgetContract(manifest);
  const actions = Array.isArray(manifest.actions) ? (manifest.actions as WidgetActionDecl[]) : [];
  const unsupported = actions.map((a) => String(a?.kind)).filter((k) => !(WIDGET_ACTION_KINDS as readonly string[]).includes(k));
  return {
    ok: errors.length === 0 && unsupported.length === 0,
    errors,
    unsupported,
    externalNetwork: false,
    bridgeMethods: actions.map((a) => a?.kind),
    killSwitch: true,
  };
}

/** Server-side authorization for one widget action. Viewer and
 * Contractor never write through a widget, a private widget is
 * invisible to others until shared, and undeclared actions deny. */
export function authorizeWidgetAction(input: {
  manifest: WidgetContractManifest;
  actionId: string;
  role: string;
  ownerEmail: string;
  actorEmail: string;
  shared: boolean;
  killed?: boolean;
}) {
  if (input.killed) return { allowed: false, reason: "This widget is disabled by the kill switch." };
  const isOwner = input.ownerEmail.trim().toLowerCase() === input.actorEmail.trim().toLowerCase();
  if (!isOwner && !input.shared) return { allowed: false, reason: "This private widget is not shared with you." };
  const actions = Array.isArray(input.manifest.actions) ? (input.manifest.actions as WidgetActionDecl[]) : [];
  const action = actions.find((a) => a.id === input.actionId);
  if (!action) return { allowed: false, reason: "That action is not declared in the widget manifest." };
  if (WIDGET_WRITE_KINDS.has(String(action.kind)) && ["Viewer", "Contractor"].includes(input.role)) {
    return { allowed: false, reason: "Your role can read this widget. Writes need a Staff, Manager, or Admin teammate." };
  }
  if (action.role && action.role !== input.role && input.role !== "Admin") {
    return { allowed: false, reason: `This action needs the ${action.role} role.` };
  }
  return { allowed: true, reason: "declared action, authorized role", write: WIDGET_WRITE_KINDS.has(String(action.kind)) };
}

/** Rollback repoints to an earlier version and keeps widget state;
 * rolling forward again stays possible from the same history. */
export function planWidgetRollback(input: {
  versions: { version: number; digest: string }[];
  currentVersion: number;
  targetVersion: number;
  stateKeys: string[];
}) {
  const target = input.versions.find((v) => v.version === input.targetVersion);
  if (!target) return { ok: false, reason: "That widget version does not exist." };
  if (input.targetVersion === input.currentVersion) return { ok: false, reason: "Already on that version." };
  return {
    ok: true,
    fromVersion: input.currentVersion,
    toVersion: target.version,
    digest: target.digest,
    preservedStateKeys: [...input.stateKeys],
    historyKept: true,
  };
}
