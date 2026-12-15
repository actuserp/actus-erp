// Widget Library (Dec 15, 2026). A widget is an installable
// sub-tab, like a plugin: browse the library, add it to a business
// (or just yourself), and it appears in the sidebar as its own tab.
// Remove it and the tab goes away; its data is kept or deleted, your
// choice.
//
// Security model, deliberate and strict:
// - A widget package is a signed manifest plus a declarative UI
//   spec. There is no arbitrary code path: no JavaScript, no HTML,
//   no eval, no external scripts. The runtime renders known block
//   types (audio player, chart, calculator, timer, form, list,
//   text) inside a sandboxed iframe with a restrictive CSP, and
//   the widget can only talk to Actus through a postMessage bridge
//   that enforces its declared permissions.
// - Permissions are declared in the manifest and approved at
//   install: read/write its own data, read named record counts,
//   create records in a named database, play audio, use a timer.
//   Anything not declared is refused by the bridge and the API.
// - Every install and every data row is scoped to one business
//   (entity). A widget installed in one business can never read
//   another business's data; the API resolves the entity from the
//   session, never from widget input.
// - Manifests are signed (HMAC over the canonical manifest). A
//   tampered package fails verification and cannot install or run.
// - AI-built widgets follow the same path: the AI builder drafts a
//   package from a prompt, a person reviews the manifest and its
//   permissions, and only an approved package enters the library.

import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { ActusDb } from "./db";
import { logAuditEvent } from "./audit";
import { createWorkspaceTab, deleteWorkspaceTab } from "./workspace-tabs";

export const WIDGET_PERMISSIONS = [
  "data:read-own",
  "data:write-own",
  "records:read-counts",
  "records:create",
  "audio:play",
  "timer:run",
  "network:none",
] as const;
export type WidgetPermission = (typeof WIDGET_PERMISSIONS)[number];

export const WIDGET_CATEGORIES = [
  "Media",
  "Reporting",
  "Productivity",
  "Forms",
  "Finance",
  "Operations",
] as const;

export const WIDGET_BLOCK_TYPES = [
  "heading",
  "text",
  "audio-player",
  "chart",
  "calculator",
  "timer",
  "form",
  "list",
  "stat",
] as const;
export type WidgetBlockType = (typeof WIDGET_BLOCK_TYPES)[number];

export type WidgetBlock = {
  type: WidgetBlockType;
  title?: string;
  body?: string;
  /** audio-player: https URL of the audio file, or empty for upload-later. */
  src?: string;
  /** chart: series labels and values, or a records count source. */
  series?: { label: string; value: number }[];
  source?: string;
  /** calculator: named inputs and a safe arithmetic formula. */
  inputs?: { key: string; label: string; value: number }[];
  formula?: string;
  /** timer: default minutes. */
  minutes?: number;
  /** form: fields saved to the widget's own data, or a database. */
  fields?: { key: string; label: string; kind: "text" | "number" | "date" | "select"; options?: string[] }[];
  targetDb?: string;
};

export type WidgetManifest = {
  slug: string;
  name: string;
  version: string;
  description: string;
  category: string;
  icon: string;
  author: string;
  permissions: WidgetPermission[];
  /** Where the widget tab sits: a built-in module key or "" for rail. */
  parentKey: string;
  blocks: WidgetBlock[];
  /** Set on AI-built packages: the prompt that drafted it. */
  aiPrompt?: string;
};

export type WidgetTier = "core" | "community" | "private";
export type WidgetPackage = {
  manifest: WidgetManifest;
  signature: string;
  status: "approved" | "pending-review" | "rejected" | "changes-requested" | "private";
  tier: WidgetTier;
  sourceUrl: string;
  reviewNote: string;
  checks: WidgetCheck[];
  screenshots: string[];
  createdBy: string;
  createdAt: string;
};
export type WidgetCheck = { id: string; label: string; ok: boolean; detail: string };

export type WidgetInstall = {
  id: string;
  entity: string;
  slug: string;
  version: string;
  scope: "business" | "user";
  ownerEmail: string;
  enabled: boolean;
  tabId: string;
  installedBy: string;
  installedAt: string;
  updatedAt: string;
};

/* ---------------- manifest validation and signing ---------------- */

const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,60}$/;
const VERSION_RE = /^\d+\.\d+\.\d+$/;
const UNSAFE_RE = /<script|javascript:|data:text\/html|on\w+\s*=|eval\s*\(|function\s*\(|=>/i;

export function validateManifest(input: unknown): { ok: true; manifest: WidgetManifest } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  const m = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const slug = String(m.slug ?? "").trim();
  if (!SLUG_RE.test(slug)) errors.push("Slug must be lowercase letters, numbers, and dashes.");
  const name = String(m.name ?? "").trim().slice(0, 80);
  if (!name) errors.push("Give the widget a name.");
  const version = String(m.version ?? "").trim();
  if (!VERSION_RE.test(version)) errors.push("Version must look like 1.0.0.");
  const category = String(m.category ?? "").trim();
  if (!(WIDGET_CATEGORIES as readonly string[]).includes(category)) {
    errors.push("Category must be one of: " + WIDGET_CATEGORIES.join(", ") + ".");
  }
  const permissions = Array.isArray(m.permissions) ? m.permissions.map(String) : [];
  for (const p of permissions) {
    if (!(WIDGET_PERMISSIONS as readonly string[]).includes(p)) {
      errors.push(`Permission "${p}" is not allowed. Widgets only get declared, known permissions.`);
    }
  }
  const blocksIn = Array.isArray(m.blocks) ? m.blocks : [];
  if (!blocksIn.length) errors.push("A widget needs at least one block.");
  if (blocksIn.length > 24) errors.push("A widget can have at most 24 blocks.");
  const blocks: WidgetBlock[] = [];
  for (const raw of blocksIn.slice(0, 24)) {
    const b = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    const type = String(b.type ?? "") as WidgetBlockType;
    if (!(WIDGET_BLOCK_TYPES as readonly string[]).includes(type)) {
      errors.push(`Block type "${type}" is not a known widget block. Arbitrary code and HTML are never allowed.`);
      continue;
    }
    const block: WidgetBlock = { type };
    if (b.title !== undefined) block.title = String(b.title).slice(0, 120);
    if (b.body !== undefined) block.body = String(b.body).slice(0, 2000);
    if (type === "audio-player") {
      const src = String(b.src ?? "").trim();
      if (src && !/^https:\/\//i.test(src)) errors.push("Audio source must be an https URL.");
      block.src = src.slice(0, 500);
      if (!permissions.includes("audio:play")) errors.push("An audio player block needs the audio:play permission.");
    }
    if (type === "chart") {
      block.series = (Array.isArray(b.series) ? b.series : []).slice(0, 24).map((s) => {
        const row = (s || {}) as Record<string, unknown>;
        return { label: String(row.label ?? "").slice(0, 60), value: Number(row.value) || 0 };
      });
      if (b.source !== undefined) {
        block.source = String(b.source).slice(0, 80);
        if (!permissions.includes("records:read-counts")) {
          errors.push("A chart reading record counts needs the records:read-counts permission.");
        }
      }
    }
    if (type === "calculator") {
      block.inputs = (Array.isArray(b.inputs) ? b.inputs : []).slice(0, 12).map((s) => {
        const row = (s || {}) as Record<string, unknown>;
        return {
          key: String(row.key ?? "").replace(/[^a-zA-Z0-9_]/g, "").slice(0, 40) || "input",
          label: String(row.label ?? "").slice(0, 80),
          value: Number(row.value) || 0,
        };
      });
      const formula = String(b.formula ?? "").slice(0, 300);
      if (!/^[a-zA-Z0-9_+\-*/()\s%]*$/.test(formula.replace(/\d+\.\d+/g, "0"))) {
        errors.push("Calculator formula may only use input names, numbers, and + - * / ( ) %.");
      }
      block.formula = formula;
    }
    if (type === "timer") {
      block.minutes = Math.max(1, Math.min(480, Number(b.minutes) || 25));
      if (!permissions.includes("timer:run")) errors.push("A timer block needs the timer:run permission.");
    }
    if (type === "form") {
      block.fields = (Array.isArray(b.fields) ? b.fields : []).slice(0, 16).map((s) => {
        const row = (s || {}) as Record<string, unknown>;
        const kind = ["text", "number", "date", "select"].includes(String(row.kind))
          ? (String(row.kind) as "text" | "number" | "date" | "select")
          : "text";
        return {
          key: String(row.key ?? "").replace(/[^a-zA-Z0-9_]/g, "").slice(0, 40) || "field",
          label: String(row.label ?? "").slice(0, 80),
          kind,
          options: Array.isArray(row.options) ? row.options.map((o) => String(o).slice(0, 60)).slice(0, 20) : undefined,
        };
      });
      if (b.targetDb !== undefined && String(b.targetDb).trim()) {
        block.targetDb = String(b.targetDb).trim().slice(0, 80);
        if (!/^[a-z0-9-]+:[a-z0-9-]+$/.test(block.targetDb)) errors.push("Form target database must look like module:database.");
        if (!permissions.includes("records:create")) {
          errors.push("A form creating records needs the records:create permission.");
        }
      } else if (!permissions.includes("data:write-own")) {
        errors.push("A form saving to the widget needs the data:write-own permission.");
      }
    }
    blocks.push(block);
  }
  const manifest: WidgetManifest = {
    slug,
    name,
    version,
    description: String(m.description ?? "").trim().slice(0, 500),
    category,
    icon: String(m.icon ?? "grid").trim().slice(0, 40) || "grid",
    author: String(m.author ?? "").trim().slice(0, 80),
    permissions: [...new Set(permissions)] as WidgetPermission[],
    parentKey: String(m.parentKey ?? "").trim().slice(0, 40),
    blocks,
    ...(m.aiPrompt !== undefined ? { aiPrompt: String(m.aiPrompt).slice(0, 1000) } : {}),
  };
  if (UNSAFE_RE.test(JSON.stringify(manifest))) {
    errors.push("The package contains code-like content. Widgets are declarative only: no scripts, no HTML, no handlers.");
  }
  if (errors.length) return { ok: false, errors };
  return { ok: true, manifest };
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  if (value && typeof value === "object") {
    return "{" + Object.keys(value as Record<string, unknown>).sort()
      .filter((k) => (value as Record<string, unknown>)[k] !== undefined)
      .map((k) => JSON.stringify(k) + ":" + canonical((value as Record<string, unknown>)[k]))
      .join(",") + "}";
  }
  return JSON.stringify(value) ?? "null";
}

function signingSecret(): string {
  return process.env.ACTUS_WIDGET_SIGNING_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY || "actus-widget-dev-secret";
}

export function signManifest(manifest: WidgetManifest): string {
  return createHmac("sha256", signingSecret()).update(canonical(manifest)).digest("hex");
}

export function verifyManifestSignature(manifest: WidgetManifest, signature: string): boolean {
  const expected = signManifest(manifest);
  const a = Buffer.from(expected);
  const b = Buffer.from(String(signature || ""));
  return a.length === b.length && timingSafeEqual(a, b);
}

export function manifestChecksum(manifest: WidgetManifest): string {
  return createHash("sha256").update(canonical(manifest)).digest("hex").slice(0, 16);
}

export function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  }
  return 0;
}

/** Automated security checks every submission runs before review. */
export function runWidgetSecurityChecks(manifest: WidgetManifest): WidgetCheck[] {
  const json = JSON.stringify(manifest);
  const checks: WidgetCheck[] = [];
  const add = (id: string, label: string, ok: boolean, detail: string) => checks.push({ id, label, ok, detail });
  add("declarative", "Declarative only, no code", !UNSAFE_RE.test(json), "No scripts, HTML, handlers, or eval anywhere in the package.");
  add("permissions", "Permissions known and minimal", manifest.permissions.every((p) => (WIDGET_PERMISSIONS as readonly string[]).includes(p)),
    manifest.permissions.join(", ") || "No permissions declared.");
  add("network", "No network access", manifest.permissions.includes("network:none"), "Widgets cannot call the internet; audio files stream from their https source only.");
  const audio = manifest.blocks.filter((b) => b.type === "audio-player");
  add("audio", "Audio sources are https", audio.every((b) => !b.src || /^https:\/\//i.test(b.src)), audio.length ? `${audio.length} audio block(s).` : "No audio blocks.");
  const calc = manifest.blocks.filter((b) => b.type === "calculator");
  add("formula", "Calculator formulas are arithmetic only", calc.every((b) => /^[a-zA-Z0-9_+\-*/()\s%]*$/.test((b.formula || "").replace(/\d+\.\d+/g, "0"))), calc.length ? `${calc.length} calculator block(s).` : "No calculators.");
  add("size", "Package size sane", json.length < 100_000, `${json.length} bytes, ${manifest.blocks.length} blocks.`);
  add("records", "Record access declared", !manifest.blocks.some((b) => b.source || b.targetDb) ||
    manifest.permissions.includes("records:read-counts") || manifest.permissions.includes("records:create"),
    "Record counts or creation only when declared and approved.");
  return checks;
}

/** GitHub URLs a widget package can be submitted or installed from. */
export function githubManifestCandidates(url: string): string[] {
  const clean = String(url || "").trim();
  const blob = clean.match(/^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/blob\/([^/]+)\/(.+)$/);
  if (blob) return [`https://raw.githubusercontent.com/${blob[1]}/${blob[2]}/${blob[3]}/${blob[4]}`];
  const raw = clean.match(/^https:\/\/raw\.githubusercontent\.com\/[\w.-]+\/[\w.-]+\/[^\s]+\.json$/);
  if (raw) return [clean];
  const repo = clean.match(/^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/);
  if (repo) {
    return ["widget.json", "actus-widget.json", "manifest.json"].flatMap((f) =>
      ["main", "master"].map((branch) => `https://raw.githubusercontent.com/${repo[1]}/${repo[2]}/${branch}/${f}`));
  }
  const pr = clean.match(/^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)\/?$/);
  if (pr) {
    // A pull request submission: the package file is read from the
    // repo's default locations; the PR link itself is kept as the
    // review thread. Brendan reviews the PR on GitHub and approves
    // the package here for the core library.
    return ["widget.json", "actus-widget.json", "manifest.json"].flatMap((f) =>
      ["main", "master"].map((branch) => `https://raw.githubusercontent.com/${pr[1]}/${pr[2]}/${branch}/${f}`));
  }
  return [];
}

export async function fetchGithubWidgetManifest(url: string): Promise<unknown> {
  const candidates = githubManifestCandidates(url);
  if (!candidates.length) {
    throw new Error("Paste a GitHub repo, pull request, file, or raw widget.json URL.");
  }
  for (const candidate of candidates) {
    try {
      const res = await fetch(candidate, { signal: AbortSignal.timeout(8000), headers: { Accept: "application/json" } });
      if (!res.ok) continue;
      const text = await res.text();
      if (text.length > 200_000) throw new Error("Widget package file is too large (200 KB limit).");
      const parsed = JSON.parse(text) as Record<string, unknown>;
      // Accept either a bare manifest or { manifest: {...} }.
      return parsed && typeof parsed === "object" && parsed.manifest ? parsed.manifest : parsed;
    } catch (err) {
      if (err instanceof Error && err.message.includes("too large")) throw err;
      continue;
    }
  }
  throw new Error("No widget.json, actus-widget.json, or manifest.json found at that GitHub URL.");
}

/** Safe calculator: arithmetic over named inputs, nothing else. */
export function evaluateFormula(formula: string, inputs: Record<string, number>): number {
  if (!/^[a-zA-Z0-9_+\-*/()\s%]*$/.test(formula.replace(/\d+\.\d+/g, "0"))) throw new Error("Formula is not allowed.");
  const tokens = formula.match(/\d+(?:\.\d+)?|[a-zA-Z_][a-zA-Z0-9_]*|[+\-*/()%]/g) || [];
  let pos = 0;
  function peek(): string | undefined { return tokens[pos]; }
  function parseExpr(): number {
    let value = parseTerm();
    while (peek() === "+" || peek() === "-") {
      const op = tokens[pos++];
      const rhs = parseTerm();
      value = op === "+" ? value + rhs : value - rhs;
    }
    return value;
  }
  function parseTerm(): number {
    let value = parseFactor();
    while (peek() === "*" || peek() === "/" || peek() === "%") {
      const op = tokens[pos++];
      const rhs = parseFactor();
      value = op === "*" ? value * rhs : op === "/" ? (rhs === 0 ? 0 : value / rhs) : value % rhs;
    }
    return value;
  }
  function parseFactor(): number {
    const tok = tokens[pos++];
    if (tok === undefined) return 0;
    if (tok === "(") {
      const value = parseExpr();
      if (peek() === ")") pos++;
      return value;
    }
    if (tok === "-") return -parseFactor();
    if (/^\d/.test(tok)) return Number(tok);
    return Number(inputs[tok]) || 0;
  }
  const result = parseExpr();
  return Number.isFinite(result) ? result : 0;
}

/* ---------------- included library ---------------- */

export const BUILTIN_WIDGETS: WidgetManifest[] = [
  {
    slug: "audio-podcast",
    name: "Audio Podcast",
    version: "1.0.0",
    description: "An audio-only podcast player as its own tab. Point it at an episode file and listen while you work. Episodes you save stay with this business.",
    category: "Media",
    icon: "mic",
    author: "Actus",
    permissions: ["audio:play", "data:read-own", "data:write-own", "network:none"],
    parentKey: "library",
    blocks: [
      { type: "heading", title: "Audio Podcast" },
      { type: "text", body: "Audio only, no video, no distractions. Add an episode link below and press play." },
      { type: "audio-player", title: "Now playing", src: "" },
      {
        type: "form",
        title: "Save an episode",
        fields: [
          { key: "title", label: "Episode title", kind: "text" },
          { key: "url", label: "Audio URL (https)", kind: "text" },
        ],
      },
      { type: "list", title: "Saved episodes" },
    ],
  },
  {
    slug: "pipeline-chart",
    name: "Pipeline Chart",
    version: "1.0.0",
    description: "A live chart of your open deals by stage, as its own tab under Reporting. Reads counts only, never record details.",
    category: "Reporting",
    icon: "pie",
    author: "Actus",
    permissions: ["records:read-counts", "network:none"],
    parentKey: "reporting",
    blocks: [
      { type: "heading", title: "Pipeline by stage" },
      { type: "chart", title: "Open deals", source: "crm:deals" },
      { type: "stat", title: "Counts only. This widget cannot read deal names, values, or contacts." },
    ],
  },
  {
    slug: "margin-calculator",
    name: "Margin Calculator",
    version: "1.0.0",
    description: "Price a job in seconds: cost, hours, rate, and target margin in, quote price out.",
    category: "Finance",
    icon: "grid",
    author: "Actus",
    permissions: ["network:none"],
    parentKey: "accounting",
    blocks: [
      { type: "heading", title: "Margin Calculator" },
      {
        type: "calculator",
        title: "Quote price",
        inputs: [
          { key: "materials", label: "Materials cost", value: 400 },
          { key: "hours", label: "Labor hours", value: 8 },
          { key: "rate", label: "Labor rate per hour", value: 75 },
          { key: "margin", label: "Target margin percent", value: 30 },
        ],
        formula: "(materials + hours * rate) / (1 - margin / 100)",
      },
    ],
  },
  {
    slug: "focus-timer",
    name: "Focus Timer",
    version: "1.0.0",
    description: "A simple focus timer tab. Pick a length, start it, and get back to the constraint.",
    category: "Productivity",
    icon: "target",
    author: "Actus",
    permissions: ["timer:run", "data:read-own", "data:write-own", "network:none"],
    parentKey: "",
    blocks: [
      { type: "heading", title: "Focus Timer" },
      { type: "timer", title: "Focus block", minutes: 25 },
      { type: "list", title: "Finished blocks" },
    ],
  },
  {
    slug: "quick-capture-form",
    name: "Quick Capture",
    version: "1.0.0",
    description: "Capture a lead or a note in one small form. Submissions land in this widget's own list for this business.",
    category: "Forms",
    icon: "doc",
    author: "Actus",
    permissions: ["data:read-own", "data:write-own", "network:none"],
    parentKey: "crm",
    blocks: [
      { type: "heading", title: "Quick Capture" },
      {
        type: "form",
        title: "New capture",
        fields: [
          { key: "title", label: "What is it?", kind: "text" },
          { key: "kind", label: "Kind", kind: "select", options: ["Lead", "Note", "Follow-up"] },
          { key: "due", label: "Due", kind: "date" },
        ],
      },
      { type: "list", title: "Captured" },
    ],
  },
];

/* ---------------- AI builder ---------------- */

/**
 * Draft a widget package from a prompt. Deterministic and safe by
 * construction: the prompt picks known block types and fills in
 * labels, it never produces code. The draft lands in
 * pending-review; a person approves the manifest and permissions
 * before it can be installed.
 */
export function draftWidgetFromPrompt(prompt: string, author: string): WidgetManifest {
  const text = prompt.trim().slice(0, 1000);
  const lower = text.toLowerCase();
  const nameMatch = text.match(/(?:called|named)\s+"?([A-Za-z0-9][A-Za-z0-9 ]{1,40}?)"?(?:\s+(?:with|for|that|to)\b|[.!?]|$)/i);
  const blocks: WidgetBlock[] = [];
  const permissions = new Set<WidgetPermission>(["network:none"]);
  let category = "Operations";
  let parentKey = "";
  let icon = "grid";
  if (/podcast|audio|listen|episode|music/.test(lower)) {
    category = "Media"; parentKey = "library"; icon = "mic";
    permissions.add("audio:play"); permissions.add("data:read-own"); permissions.add("data:write-own");
    blocks.push({ type: "audio-player", title: "Now playing", src: "" });
    blocks.push({ type: "form", title: "Save an episode", fields: [
      { key: "title", label: "Episode title", kind: "text" },
      { key: "url", label: "Audio URL (https)", kind: "text" },
    ] });
    blocks.push({ type: "list", title: "Saved episodes" });
  } else if (/chart|graph|report|dashboard|pipeline|count/.test(lower)) {
    category = "Reporting"; parentKey = "reporting"; icon = "pie";
    permissions.add("records:read-counts");
    blocks.push({ type: "chart", title: "Counts", source: "crm:deals" });
  } else if (/calculat|margin|price|quote|estimate|roi/.test(lower)) {
    category = "Finance"; parentKey = "accounting";
    blocks.push({ type: "calculator", title: "Calculator", inputs: [
      { key: "cost", label: "Cost", value: 100 },
      { key: "markup", label: "Markup percent", value: 40 },
    ], formula: "cost * (1 + markup / 100)" });
  } else if (/timer|focus|pomodoro|countdown/.test(lower)) {
    category = "Productivity"; icon = "target";
    permissions.add("timer:run"); permissions.add("data:read-own"); permissions.add("data:write-own");
    const mins = lower.match(/(\d{1,3})\s*(?:min|minute)/);
    blocks.push({ type: "timer", title: "Timer", minutes: mins ? Number(mins[1]) : 25 });
    blocks.push({ type: "list", title: "Finished blocks" });
  } else {
    category = "Forms"; parentKey = "crm"; icon = "doc";
    permissions.add("data:read-own"); permissions.add("data:write-own");
    blocks.push({ type: "form", title: "New entry", fields: [
      { key: "title", label: "Title", kind: "text" },
      { key: "note", label: "Note", kind: "text" },
      { key: "due", label: "Due", kind: "date" },
    ] });
    blocks.push({ type: "list", title: "Entries" });
  }
  const name = (nameMatch?.[1]?.trim() || text.split(/[.!?\n]/)[0].trim().slice(0, 48) || "My Widget")
    .replace(/\s+/g, " ");
  const slugBase = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48) || "my-widget";
  return {
    slug: slugBase,
    name: name.charAt(0).toUpperCase() + name.slice(1),
    version: "1.0.0",
    description: text.slice(0, 300),
    category,
    icon,
    author,
    permissions: [...permissions],
    parentKey,
    blocks: [{ type: "heading", title: name }, ...blocks],
    aiPrompt: text,
  };
}

/* ---------------- storage ---------------- */

async function tablesExist(db: ActusDb): Promise<boolean> {
  try {
    await db.prepare("SELECT 1 FROM widget_installs LIMIT 1").all();
    return true;
  } catch {
    return false;
  }
}

type PackageRow = { slug: string; version: string; manifest: string; signature: string; status: string; created_by: string; created_at: string; tier?: string; source_url?: string; owner_entity?: string; review_note?: string; checks_json?: string; screenshots_json?: string };
type InstallRow = {
  id: string; entity: string; slug: string; version: string; scope: string;
  owner_email: string; enabled: number; tab_id: string; installed_by: string;
  installed_at: string; updated_at: string;
};

function rowToInstall(r: InstallRow): WidgetInstall {
  return {
    id: r.id, entity: r.entity, slug: r.slug, version: r.version,
    scope: r.scope === "user" ? "user" : "business",
    ownerEmail: r.owner_email || "", enabled: r.enabled !== 0,
    tabId: r.tab_id || "", installedBy: r.installed_by || "",
    installedAt: r.installed_at || "", updatedAt: r.updated_at || "",
  };
}

/** Library: core widgets plus community and this business's private packages. */
export async function listWidgetLibrary(db: ActusDb, entity = ""): Promise<WidgetPackage[]> {
  const out: WidgetPackage[] = BUILTIN_WIDGETS.map((manifest) => ({
    manifest, signature: signManifest(manifest), status: "approved" as const,
    tier: "core" as const, sourceUrl: "", reviewNote: "",
    checks: runWidgetSecurityChecks(manifest), screenshots: [],
    createdBy: "Actus", createdAt: "",
  }));
  if (!(await tablesExist(db))) return out;
  const rows = (await db
    .prepare("SELECT slug, version, manifest, signature, status, created_by, created_at, tier, source_url, owner_entity, review_note, checks_json, screenshots_json FROM widget_packages ORDER BY slug, version")
    .all()) as PackageRow[];
  for (const r of rows) {
    try {
      const manifest = JSON.parse(r.manifest) as WidgetManifest;
      if (!verifyManifestSignature(manifest, r.signature)) continue;
      const tier: WidgetTier = r.tier === "core" ? "core" : r.tier === "private" ? "private" : "community";
      // Private widgets belong to one business and never list elsewhere.
      if (tier === "private" && r.owner_entity && entity && r.owner_entity !== entity) continue;
      if (tier === "private" && !entity) continue;
      const status = (["approved", "rejected", "changes-requested", "private"].includes(r.status)
        ? r.status : "pending-review") as WidgetPackage["status"];
      const pkg: WidgetPackage = {
        manifest, signature: r.signature, status, tier,
        sourceUrl: r.source_url || "", reviewNote: r.review_note || "",
        checks: r.checks_json ? JSON.parse(r.checks_json) as WidgetCheck[] : runWidgetSecurityChecks(manifest),
        screenshots: r.screenshots_json ? JSON.parse(r.screenshots_json) as string[] : [],
        createdBy: r.created_by || "", createdAt: r.created_at || "",
      };
      const existing = out.findIndex((p) => p.manifest.slug === manifest.slug && p.tier === tier && (p.status === "approved" || p.status === "private") === (status === "approved" || status === "private"));
      if (existing >= 0) {
        if (compareVersions(manifest.version, out[existing].manifest.version) >= 0) out[existing] = pkg;
      } else out.push(pkg);
    } catch {
      // Skip unreadable package rows.
    }
  }
  return out;
}

export async function listWidgetInstalls(db: ActusDb, entity: string, ownerEmail: string): Promise<WidgetInstall[]> {
  if (!(await tablesExist(db))) return [];
  const rows = (await db
    .prepare(
      "SELECT id, entity, slug, version, scope, owner_email, enabled, tab_id, installed_by, installed_at, updated_at " +
        "FROM widget_installs WHERE entity = ? AND (scope = 'business' OR owner_email = ?) ORDER BY slug"
    )
    .all(entity, ownerEmail)) as InstallRow[];
  return rows.map(rowToInstall);
}

let counter = 0;
function newId(prefix: string): string {
  counter += 1;
  return prefix + "-" + Date.now().toString(36) + counter.toString(36) + Math.floor(Math.random() * 1296).toString(36);
}

/**
 * Install a widget into one business (or for one user in it). The
 * widget becomes a real sub-tab in the sidebar. Installing twice
 * updates in place; no duplicate tabs.
 */
export async function installWidget(
  db: ActusDb,
  input: { entity: string; slug: string; scope: "business" | "user"; ownerEmail: string; actor: string }
): Promise<{ install: WidgetInstall; manifest: WidgetManifest }> {
  if (!(await tablesExist(db))) throw new Error("Widget tables are not migrated yet. Run the doctor, then try again.");
  const library = await listWidgetLibrary(db, input.entity);
  const pkg = library.find((p) => p.manifest.slug === input.slug && p.status === "private") || library.find((p) => p.manifest.slug === input.slug && p.status === "approved");
  if (!pkg) throw new Error("That widget is not in the library.");
  if (pkg.status !== "approved" && pkg.status !== "private") throw new Error("That widget is still waiting for review. Approve it before installing.");
  if (!verifyManifestSignature(pkg.manifest, pkg.signature)) throw new Error("That widget package failed signature verification.");
  const ownerEmail = input.scope === "user" ? input.ownerEmail : "";
  const existing = (await db
    .prepare("SELECT id, entity, slug, version, scope, owner_email, enabled, tab_id, installed_by, installed_at, updated_at FROM widget_installs WHERE entity = ? AND slug = ? AND scope = ? AND owner_email = ?")
    .get(input.entity, input.slug, input.scope, ownerEmail)) as InstallRow | undefined;
  const now = new Date().toISOString();
  if (existing) {
    await db.prepare("UPDATE widget_installs SET version = ?, enabled = 1, updated_at = ? WHERE id = ?")
      .run(pkg.manifest.version, now, existing.id);
    return { install: rowToInstall({ ...existing, version: pkg.manifest.version, enabled: 1, updated_at: now }), manifest: pkg.manifest };
  }
  const tab = await createWorkspaceTab(db, {
    entity: input.entity,
    parentKey: pkg.manifest.parentKey || "",
    kind: "page",
    label: pkg.manifest.name,
    icon: pkg.manifest.icon,
    target: "",
    config: { blocks: [] },
    actor: input.actor,
  });
  // Stamp the tab config with the widget identity through a direct
  // update, because cleanConfig only keeps known page keys.
  try {
    const row = (await db.prepare("SELECT config FROM workspace_tabs WHERE id = ?").get(tab.id)) as { config: string } | undefined;
    const config = row ? JSON.parse(row.config || "{}") : {};
    config.widget = { slug: pkg.manifest.slug, version: pkg.manifest.version, scope: input.scope, ownerEmail: input.scope === "user" ? input.ownerEmail : "" };
    await db.prepare("UPDATE workspace_tabs SET config = ? WHERE id = ?").run(JSON.stringify(config), tab.id);
  } catch {
    // The install row is the record; the tab stamp is a convenience.
  }
  const id = newId("winstall");
  await db.prepare(
    "INSERT INTO widget_installs (id, entity, slug, version, scope, owner_email, enabled, tab_id, installed_by, installed_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)"
  ).run(id, input.entity, input.slug, pkg.manifest.version, input.scope, ownerEmail, tab.id, input.actor, now, now);
  try {
    await logAuditEvent(db, {
      dbKey: "users:entities", dbLabel: "Entities", rowId: id,
      title: "Widget installed",
      detail: `Installed the "${pkg.manifest.name}" widget (${pkg.manifest.slug} ${pkg.manifest.version}) in ${input.entity} (${input.scope} scope). Permissions: ${pkg.manifest.permissions.join(", ")}.`,
      actor: input.actor, entity: input.entity, before: "", after: pkg.manifest.slug,
    });
  } catch { /* audit best-effort */ }
  return {
    install: { id, entity: input.entity, slug: input.slug, version: pkg.manifest.version, scope: input.scope, ownerEmail, enabled: true, tabId: tab.id, installedBy: input.actor, installedAt: now, updatedAt: now },
    manifest: pkg.manifest,
  };
}

export async function setWidgetEnabled(
  db: ActusDb, entity: string, slug: string, scope: string, ownerEmail: string, enabled: boolean, actor: string
): Promise<WidgetInstall> {
  const row = (await db
    .prepare("SELECT id, entity, slug, version, scope, owner_email, enabled, tab_id, installed_by, installed_at, updated_at FROM widget_installs WHERE entity = ? AND slug = ? AND scope = ? AND owner_email = ?")
    .get(entity, slug, scope, scope === "user" ? ownerEmail : "")) as InstallRow | undefined;
  if (!row) throw new Error("That widget is not installed here.");
  const now = new Date().toISOString();
  await db.prepare("UPDATE widget_installs SET enabled = ?, updated_at = ? WHERE id = ?").run(enabled ? 1 : 0, now, row.id);
  if (row.tab_id) {
    try {
      await db.prepare("UPDATE workspace_tabs SET visible = ? WHERE id = ? AND entity = ?").run(enabled ? 1 : 0, row.tab_id, entity);
    } catch { /* tab may already be gone */ }
  }
  try {
    await logAuditEvent(db, {
      dbKey: "users:entities", dbLabel: "Entities", rowId: row.id,
      title: enabled ? "Widget enabled" : "Widget disabled",
      detail: `${enabled ? "Enabled" : "Disabled"} the "${slug}" widget in ${entity}.`,
      actor, entity, before: row.enabled ? "enabled" : "disabled", after: enabled ? "enabled" : "disabled",
    });
  } catch { /* audit best-effort */ }
  return rowToInstall({ ...row, enabled: enabled ? 1 : 0, updated_at: now });
}

/** Uninstall: tab removed; data kept or deleted by explicit choice. */
export async function uninstallWidget(
  db: ActusDb, entity: string, slug: string, scope: string, ownerEmail: string,
  options: { deleteData: boolean }, actor: string
): Promise<{ slug: string; dataDeleted: boolean }> {
  const row = (await db
    .prepare("SELECT id, entity, slug, version, scope, owner_email, enabled, tab_id, installed_by, installed_at, updated_at FROM widget_installs WHERE entity = ? AND slug = ? AND scope = ? AND owner_email = ?")
    .get(entity, slug, scope, scope === "user" ? ownerEmail : "")) as InstallRow | undefined;
  if (!row) throw new Error("That widget is not installed here.");
  if (row.tab_id) {
    try { await deleteWorkspaceTab(db, entity, row.tab_id, actor); } catch { /* already gone */ }
  }
  if (options.deleteData) {
    await db.prepare("DELETE FROM widget_data WHERE entity = ? AND slug = ? AND scope = ? AND owner_email = ?")
      .run(entity, slug, scope, scope === "user" ? ownerEmail : "");
  }
  await db.prepare("DELETE FROM widget_installs WHERE id = ?").run(row.id);
  try {
    await logAuditEvent(db, {
      dbKey: "users:entities", dbLabel: "Entities", rowId: row.id,
      title: "Widget uninstalled",
      detail: `Uninstalled the "${slug}" widget from ${entity}. Data ${options.deleteData ? "deleted" : "kept"}.`,
      actor, entity, before: slug, after: "",
    });
  } catch { /* audit best-effort */ }
  return { slug, dataDeleted: options.deleteData };
}

/** Update an install to the newest approved library version. */
export async function updateWidget(
  db: ActusDb, entity: string, slug: string, scope: string, ownerEmail: string, actor: string
): Promise<WidgetInstall> {
  const library = await listWidgetLibrary(db, entity);
  const pkg = library.find((p) => p.manifest.slug === slug && p.status === "private") || library.find((p) => p.manifest.slug === slug && p.status === "approved");
  if (!pkg) throw new Error("That widget is not in the library.");
  const row = (await db
    .prepare("SELECT id, entity, slug, version, scope, owner_email, enabled, tab_id, installed_by, installed_at, updated_at FROM widget_installs WHERE entity = ? AND slug = ? AND scope = ? AND owner_email = ?")
    .get(entity, slug, scope, scope === "user" ? ownerEmail : "")) as InstallRow | undefined;
  if (!row) throw new Error("That widget is not installed here.");
  const now = new Date().toISOString();
  await db.prepare("UPDATE widget_installs SET version = ?, updated_at = ? WHERE id = ?").run(pkg.manifest.version, now, row.id);
  try {
    await logAuditEvent(db, {
      dbKey: "users:entities", dbLabel: "Entities", rowId: row.id,
      title: "Widget updated",
      detail: `Updated the "${slug}" widget in ${entity} from ${row.version} to ${pkg.manifest.version}.`,
      actor, entity, before: row.version, after: pkg.manifest.version,
    });
  } catch { /* audit best-effort */ }
  return rowToInstall({ ...row, version: pkg.manifest.version, updated_at: now });
}

/** Save an AI-drafted, uploaded, or GitHub-submitted package for review. */
export async function submitWidgetPackage(
  db: ActusDb, manifestInput: unknown, actor: string,
  options: { sourceUrl?: string; screenshots?: string[]; tier?: WidgetTier; ownerEntity?: string; status?: WidgetPackage["status"] } = {}
): Promise<WidgetPackage> {
  if (!(await tablesExist(db))) throw new Error("Widget tables are not migrated yet. Run the doctor, then try again.");
  const checked = validateManifest(manifestInput);
  if (!checked.ok) throw new Error(checked.errors.join(" "));
  const manifest = checked.manifest;
  if (BUILTIN_WIDGETS.some((w) => w.slug === manifest.slug) && options.tier !== "private") {
    throw new Error("That slug belongs to a core widget. Pick another name.");
  }
  const checks = runWidgetSecurityChecks(manifest);
  const failed = checks.filter((c) => !c.ok);
  if (failed.length) throw new Error("Security checks failed: " + failed.map((c) => c.label).join(", ") + ".");
  const signature = signManifest(manifest);
  const now = new Date().toISOString();
  const tier = options.tier || "community";
  const status = options.status || "pending-review";
  const screenshots = (options.screenshots || []).filter((u) => /^https:\/\//i.test(u)).slice(0, 6);
  const prior = (await db.prepare("SELECT status, tier, owner_entity, created_by FROM widget_packages WHERE slug = ? AND version = ? AND tier = ? AND owner_entity = ?").get(manifest.slug, manifest.version, tier, options.ownerEntity || "")) as { status: string; tier: string; owner_entity: string; created_by: string } | undefined;
  if (prior && (prior.status === "approved" || prior.status === "private") && !(tier === "private" && prior.owner_entity === (options.ownerEntity || ""))) {
    throw new Error("That slug and version already belongs to an approved or private package. Bump the version.");
  }
  if (prior && prior.created_by && prior.created_by !== actor && tier !== "private") {
    throw new Error("That slug and version was submitted by someone else. Bump the version.");
  }
  await db.prepare(
    "INSERT INTO widget_packages (slug, version, manifest, signature, status, created_by, created_at, tier, source_url, owner_entity, checks_json, screenshots_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) " +
      "ON CONFLICT (slug, version, tier, owner_entity) DO UPDATE SET manifest = EXCLUDED.manifest, signature = EXCLUDED.signature, status = EXCLUDED.status, source_url = EXCLUDED.source_url, checks_json = EXCLUDED.checks_json, screenshots_json = EXCLUDED.screenshots_json"
  ).run(manifest.slug, manifest.version, JSON.stringify(manifest), signature, status, actor, now,
    tier, (options.sourceUrl || "").slice(0, 500), options.ownerEntity || "",
    JSON.stringify(checks), JSON.stringify(screenshots));
  return { manifest, signature, status, tier, sourceUrl: options.sourceUrl || "", reviewNote: "", checks, screenshots, createdBy: actor, createdAt: now };
}

/**
 * Install a private widget straight from a GitHub URL. No library
 * approval needed: it never enters the public library, it belongs
 * to this one business, and it still passes every security check
 * and permission declaration before it can run.
 */
export async function installPrivateWidgetFromGithub(
  db: ActusDb, input: { entity: string; url: string; scope: "business" | "user"; ownerEmail: string; actor: string }
): Promise<{ install: WidgetInstall; manifest: WidgetManifest }> {
  const manifestInput = await fetchGithubWidgetManifest(input.url);
  const pkg = await submitWidgetPackage(db, manifestInput, input.actor, {
    sourceUrl: input.url, tier: "private", ownerEntity: input.entity, status: "private",
  });
  return installWidget(db, { entity: input.entity, slug: pkg.manifest.slug, scope: input.scope, ownerEmail: input.ownerEmail, actor: input.actor });
}

export async function reviewWidgetPackage(
  db: ActusDb, slug: string, version: string, approve: boolean, actor: string,
  options: { core?: boolean; requestChanges?: boolean; note?: string } = {}
): Promise<{ slug: string; status: string }> {
  const row = (await db
    .prepare("SELECT slug, version, manifest, signature, status, created_by, created_at FROM widget_packages WHERE slug = ? AND version = ?")
    .get(slug, version)) as PackageRow | undefined;
  if (!row) throw new Error("That package is not waiting for review.");
  const manifest = JSON.parse(row.manifest) as WidgetManifest;
  if (!verifyManifestSignature(manifest, row.signature)) {
    throw new Error("That package failed signature verification and cannot be approved.");
  }
  const status = options.requestChanges ? "changes-requested" : approve ? "approved" : "rejected";
  const tier = approve && options.core ? "core" : "community";
  await db.prepare("UPDATE widget_packages SET status = ?, tier = ?, review_note = ? WHERE slug = ? AND version = ? AND tier IN ('community', 'core') AND owner_entity = ''")
    .run(status, tier, (options.note || "").slice(0, 1000), slug, version);
  try {
    await logAuditEvent(db, {
      dbKey: "users:entities", dbLabel: "Entities", rowId: slug,
      title: options.requestChanges ? "Widget changes requested" : approve ? (options.core ? "Widget approved for core library" : "Widget package approved") : "Widget package rejected",
      detail: `${approve ? "Approved" : "Rejected"} the "${manifest.name}" widget package (${slug} ${version}). Permissions: ${manifest.permissions.join(", ")}.`,
      actor, entity: "", before: row.status, after: status,
    });
  } catch { /* audit best-effort */ }
  return { slug, status };
}

/* ---------------- widget data (permission gated) ---------------- */

export async function getWidgetData(
  db: ActusDb, entity: string, slug: string, scope: string, ownerEmail: string
): Promise<Record<string, unknown>> {
  const rows = (await db
    .prepare("SELECT key, value FROM widget_data WHERE entity = ? AND slug = ? AND scope = ? AND owner_email = ?")
    .all(entity, slug, scope, scope === "user" ? ownerEmail : "")) as { key: string; value: string }[];
  const out: Record<string, unknown> = {};
  for (const r of rows) {
    try { out[r.key] = JSON.parse(r.value); } catch { out[r.key] = r.value; }
  }
  return out;
}

export async function setWidgetData(
  db: ActusDb, entity: string, slug: string, scope: string, ownerEmail: string,
  key: string, value: unknown
): Promise<void> {
  const cleanKey = key.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 80);
  if (!cleanKey) throw new Error("Data key is required.");
  const encoded = JSON.stringify(value ?? null);
  if (encoded.length > 100_000) throw new Error("Widget data is too large (100 KB per key).");
  await db.prepare(
    "INSERT INTO widget_data (entity, slug, scope, owner_email, key, value, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?) " +
      "ON CONFLICT (entity, slug, scope, owner_email, key) DO UPDATE SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at"
  ).run(entity, slug, scope, scope === "user" ? ownerEmail : "", cleanKey, encoded, new Date().toISOString());
}

/** Permission check the bridge and API both enforce. */
export function widgetMay(manifest: WidgetManifest, permission: WidgetPermission): boolean {
  return manifest.permissions.includes(permission);
}
