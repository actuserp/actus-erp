// Dynamic visibility: per-block show/hide rules (V3).
// Pure functions with no imports, so the same evaluator runs on the
// server at public render time and in the browser (live preview in the
// editor). A block with no rule is always visible.
//
// Rule shape (stored as JSON on the block props under `visibility`):
//   { kind: "logged-in" }
//   { kind: "logged-out" }
//   { kind: "category", value: "Installations" }          // visitor is browsing this category
//   { kind: "date-before", value: "2027-01-01" }          // show before this date (ISO)
//   { kind: "date-after", value: "2026-12-01" }           // show from this date (ISO)
//   { kind: "date-between", start: "2026-12-01", end: "2027-01-31" }
//   { kind: "field-equals", field: "department", value: "Admin" }
//   { kind: "field-contains", field: "tags", value: "featured" }
//   { kind: "device", value: "mobile" | "tablet" | "desktop" }
//   { op: "and", rules: [...] } | { op: "or", rules: [...] }
// A bare array is treated as an "and" group.

export type DeviceKind = "desktop" | "tablet" | "mobile";

export type VisibilityCondition =
  | { kind: "logged-in" }
  | { kind: "logged-out" }
  | { kind: "category"; value: string }
  | { kind: "date-before"; value: string }
  | { kind: "date-after"; value: string }
  | { kind: "date-between"; start: string; end: string }
  | { kind: "field-equals"; field: string; value: string }
  | { kind: "field-contains"; field: string; value: string }
  | { kind: "device"; value: DeviceKind };

export type VisibilityRule =
  | VisibilityCondition
  | { op: "and" | "or"; rules: VisibilityRule[] }
  | VisibilityRule[];

export type VisibilityContext = {
  /** Whether the visitor is signed in. */
  loggedIn: boolean;
  /** Categories of the page/post being viewed (slugs or names). */
  categories: string[];
  /** "now" for date rules; defaults to the real current date. */
  now?: Date | string;
  /** Visitor device class. */
  device: DeviceKind;
  /** Field values of the item being rendered (post fields, query values). */
  fields: Record<string, string>;
};

function isGroup(rule: VisibilityRule): rule is { op: "and" | "or"; rules: VisibilityRule[] } {
  return !Array.isArray(rule) && typeof (rule as { op?: unknown }).op === "string";
}

function asDate(value: Date | string | undefined): Date {
  if (value instanceof Date) return value;
  if (typeof value === "string" && value) {
    const d = new Date(value.length === 10 ? value + "T00:00:00" : value);
    if (!Number.isNaN(d.getTime())) return d;
  }
  return new Date();
}

function evalCondition(cond: VisibilityCondition, ctx: VisibilityContext): boolean {
  switch (cond.kind) {
    case "logged-in":
      return ctx.loggedIn === true;
    case "logged-out":
      return ctx.loggedIn === false;
    case "category": {
      const want = cond.value.trim().toLowerCase();
      return ctx.categories.some((c) => c.trim().toLowerCase() === want);
    }
    case "date-before":
      return asDate(ctx.now) < asDate(cond.value);
    case "date-after":
      return asDate(ctx.now) >= asDate(cond.value);
    case "date-between": {
      const now = asDate(ctx.now);
      return now >= asDate(cond.start) && now < asDate(cond.end);
    }
    case "field-equals": {
      const actual = ctx.fields[cond.field];
      return typeof actual === "string" && actual.trim().toLowerCase() === cond.value.trim().toLowerCase();
    }
    case "field-contains": {
      const actual = ctx.fields[cond.field];
      return typeof actual === "string" && actual.toLowerCase().includes(cond.value.trim().toLowerCase());
    }
    case "device":
      return ctx.device === cond.value;
    default:
      return true;
  }
}

/**
 * Evaluate a visibility rule against the render context.
 * A missing/empty rule means visible. Unknown rule shapes fail open
 * (visible) so a bad rule never hides a block by accident.
 */
export function evaluateVisibility(rule: VisibilityRule | null | undefined, context: VisibilityContext): boolean {
  if (rule == null) return true;
  if (Array.isArray(rule)) {
    if (rule.length === 0) return true;
    return rule.every((r) => evaluateVisibility(r, context));
  }
  if (isGroup(rule)) {
    if (!Array.isArray(rule.rules) || rule.rules.length === 0) return true;
    return rule.op === "or"
      ? rule.rules.some((r) => evaluateVisibility(r, context))
      : rule.rules.every((r) => evaluateVisibility(r, context));
  }
  if (typeof rule === "object" && typeof (rule as VisibilityCondition).kind === "string") {
    try {
      return evalCondition(rule as VisibilityCondition, context);
    } catch {
      return true;
    }
  }
  return true;
}

/** Human-readable summary of a rule, for the block properties panel. */
export function describeVisibilityRule(rule: VisibilityRule | null | undefined): string {
  if (rule == null) return "Always visible";
  if (Array.isArray(rule)) {
    if (rule.length === 0) return "Always visible";
    return rule.map(describeVisibilityRule).join(" and ");
  }
  if (isGroup(rule)) {
    const inner = rule.rules.map(describeVisibilityRule).join(rule.op === "or" ? " or " : " and ");
    return rule.rules.length > 1 ? `(${inner})` : inner;
  }
  const c = rule as VisibilityCondition;
  switch (c.kind) {
    case "logged-in":
      return "visitor is signed in";
    case "logged-out":
      return "visitor is signed out";
    case "category":
      return `category is ${c.value}`;
    case "date-before":
      return `before ${c.value}`;
    case "date-after":
      return `from ${c.value}`;
    case "date-between":
      return `between ${c.start} and ${c.end}`;
    case "field-equals":
      return `${c.field} is ${c.value}`;
    case "field-contains":
      return `${c.field} contains ${c.value}`;
    case "device":
      return `device is ${c.value}`;
    default:
      return "Always visible";
  }
}
