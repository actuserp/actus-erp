import { matchesWarrantyInspection } from "./widget-apps";
import warrantyPackage from "../../examples/warranty-inspections/widget.json" with { type: "json" };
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
// - Manifests are signed (HMAC over the canonical manifest) with a
//   dedicated deployment key, ACTUS_WIDGET_SIGNING_SECRET. There is
//   no shared or fallback secret: without the key, widget signing
//   and verification block with setup instructions (audit F47). A
//   tampered package fails verification and cannot install or run.
// - A release is immutable: slug, version, owner scope, and the
//   manifest checksum name it (releaseId), and a submitted release
//   can never be overwritten. The catalog (approved and private
//   releases) and the review queue (pending releases) are separate
//   lists, so a pending v3 never hides an installable v1 (F22).
// - An install pins one exact release. Publishing a newer release
//   changes nothing for existing installs; updating is an explicit
//   action that moves the install and its tab stamp together (F21).
// - AI-built widgets follow the same path: the AI builder drafts a
//   package from a prompt, a person reviews the manifest and its
//   permissions, and only an approved package enters the library.

import { assertOpsAdmin, reportKey } from "./operations-widget";
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { ActusDb } from "./db";
import { logAuditEvent } from "./audit";
import { createWorkspaceTab, deleteWorkspaceTab, updateWorkspaceTab } from "./workspace-tabs";
import {
  validateWidgetContract,
  widgetSandboxPolicy, planWidgetRollback, planTeamAdoption,
  sanitizeWidgetForCommunity,
  validateWidgetPlacement,
  widgetMigrationDryRun,
  type WidgetActionDecl,
  type WidgetDataSource,
} from "./widget-contract";
import {
  classifyWidgetAppPrompt,
  promptThresholdCents,
  WIDGET_APP_TEMPLATES,
  invoiceReviewManifest,
} from "./widget-apps";

export { sanitizeWidgetForCommunity, validateWidgetPlacement, widgetMigrationDryRun };
export type { WidgetActionDecl, WidgetDataSource };

export const WIDGET_PERMISSIONS = [
  "data:read-own",
  "data:write-own",
  "records:read-counts",
  "records:create",
  "records:read",
  "tasks:create",
  "workflows:start",
  "notifications:send",
  "approvals:request",
  "approvals:decide",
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
  "approval-queue",
  "record-queue",
  "exception-report",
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
  /** approval-queue: order source, optional pinned process, eligible statuses. */
  sourceDb?: string;
  processMapId?: string;
  eligibleStatuses?: string[];
  /** record-queue / exception-report / approval-queue app shape (W02). */
  appKind?: string;
  thresholdCents?: number;
};

/**
 * Typed record creation (review G2). A form may only create in a
 * database with a typed server action that validates fields,
 * business, and the caller's role. Anything else is refused at
 * validation time instead of advertising a save that cannot land.
 */
export const WIDGET_CREATE_TARGETS = ["crm:deals"] as const;

/** Order sources an approval-queue block may list (review G3). */
export const WIDGET_APPROVAL_SOURCES = ["sales:sales-orders", "binding:supplierInvoices"] as const;

export type WidgetManifest = {
  /** 1 = original package (default when absent); 2 = typed sources/actions. */
  manifestVersion?: number;
  dataSources?: WidgetDataSource[];
  actions?: WidgetActionDecl[];
  changeSummary?: string;
  dataSchemaVersion?: number;
  teamQueue?: boolean;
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
  personal?: boolean;
  /** Stored or legacy-resolved personal owner email; "" when none. */
  personalOwner?: string;
  /** Legacy personal release whose owner cannot be resolved to one
   *  email (ambiguous or unknown legacy name). Fail closed: only a
   *  caller matching the stored install owner key may see it, and
   *  business install or team adoption is refused until claimed. */
  unclaimedPersonal?: boolean;
  manifest: WidgetManifest;
  signature: string;
  status: "approved" | "pending-review" | "rejected" | "changes-requested" | "private";
  tier: WidgetTier;
  /** Immutable release identity: slug@version#owner-scope:checksum. */
  releaseId: string;
  /** Full SHA-256 of the canonical manifest. */
  checksum: string;
  /** Owning business for a private release; "" for library releases. */
  ownerEntity: string;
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
  /** Tier and owner scope of the pinned release. */
  tier: WidgetTier;
  ownerEntity: string;
  /** Exact release this install runs; never moves on its own. */
  releaseId: string;
  checksum: string;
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

/** HTTPS check by URL parser, never by slash-escaped pattern (F20). */
export function isHttpsUrl(value: unknown): boolean {
  const text = String(value ?? "").trim();
  if (!text.startsWith("https://")) return false;
  try {
    return new URL(text).protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * Record-count sources a chart may declare (audit F31). Each source
 * is an authorized adapter with named owner and stage columns and
 * explicit open rules; a widget can only ever read a source its
 * signed manifest declares, and only through its adapter. Counts
 * only: no record names, values, or contacts leave the adapter.
 */
export const WIDGET_COUNT_SOURCES = {
  "crm:deals": {
    table: "crm_records",
    db: "deals",
    ownerColumn: "entity",
    stageColumn: "stage",
    openStages: ["New lead", "Contacted", "Qualified", "Proposal", "Negotiation"],
    closedStages: ["Won", "Lost"],
  },
} as const;
export type WidgetCountSource = keyof typeof WIDGET_COUNT_SOURCES;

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
      if (src && !isHttpsUrl(src)) errors.push("Audio source must be an https URL.");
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
        if (!Object.hasOwn(WIDGET_COUNT_SOURCES,block.source) && !reportKey(block.source)) {
          errors.push(
            `Chart source "${block.source}" is not an authorized count source. ` +
              `Available: ${Object.keys(WIDGET_COUNT_SOURCES).join(", ")}.`
          );
        }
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
        else if (!(WIDGET_CREATE_TARGETS as readonly string[]).includes(block.targetDb)) {
          errors.push(
            `Creating records in ${block.targetDb} is not supported yet. ` +
              `Supported targets: ${WIDGET_CREATE_TARGETS.join(", ")}. Remove targetDb to save to the widget's own list.`
          );
        }
        if (!permissions.includes("records:create")) {
          errors.push("A form creating records needs the records:create permission.");
        }
      } else if (!permissions.includes("data:write-own")) {
        errors.push("A form saving to the widget needs the data:write-own permission.");
      }
    }
    if (type === "record-queue" || type === "exception-report") {
      block.appKind = String(b.appKind ?? "").slice(0, 60);
      if (b.thresholdCents !== undefined) {
        block.thresholdCents = Number(b.thresholdCents);
        if (!Number.isInteger(block.thresholdCents) || block.thresholdCents < 0) {
          errors.push("thresholdCents must be a whole number of minor units (cents), 0 or more.");
        }
      }
      if (!permissions.includes("records:read")) {
        errors.push(`A ${type} block needs the records:read permission.`);
      }
    }
    if (type === "approval-queue") {
      if (b.appKind !== undefined) block.appKind = String(b.appKind).slice(0, 60);
      block.sourceDb = String(b.sourceDb ?? "sales:sales-orders").trim().slice(0, 80);
      if (!(WIDGET_APPROVAL_SOURCES as readonly string[]).includes(block.sourceDb)) {
        errors.push(
          `Approval source "${block.sourceDb}" is not supported yet. Supported: ${WIDGET_APPROVAL_SOURCES.join(", ")}.`
        );
      }
      if (b.processMapId !== undefined && String(b.processMapId).trim()) {
        block.processMapId = String(b.processMapId).trim().slice(0, 120);
        if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(block.processMapId)) {
          errors.push("Approval process id must be a process map id.");
        }
      }
      if (Array.isArray(b.eligibleStatuses)) {
        block.eligibleStatuses = b.eligibleStatuses.map((x) => String(x).slice(0, 60)).filter(Boolean).slice(0, 12);
      }
      if (!permissions.includes("approvals:request")) {
        errors.push("An approval queue needs the approvals:request permission.");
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
    // v2 contract fields ride inside the signed manifest, so the
    // pinned release carries its exact sources and actions.
    ...(m.manifestVersion !== undefined ? { manifestVersion: Number(m.manifestVersion) } : {}),
    ...(Array.isArray(m.dataSources) ? { dataSources: m.dataSources as WidgetDataSource[] } : {}),
    ...(Array.isArray(m.actions) ? { actions: m.actions as WidgetActionDecl[] } : {}),
    ...(m.changeSummary !== undefined ? { changeSummary: String(m.changeSummary).slice(0, 500) } : {}),
    ...(m.dataSchemaVersion !== undefined ? { dataSchemaVersion: Number(m.dataSchemaVersion) } : {}),
    ...(m.teamQueue !== undefined ? { teamQueue: m.teamQueue === true } : {}),
  };
  for (const err of widgetSandboxPolicy(m).errors) {
    errors.push(`${err.path}: ${err.message}`);
  }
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

/**
 * Widget signing key (audit F47). One dedicated deployment key,
 * ACTUS_WIDGET_SIGNING_SECRET, signs every package. There is no
 * fallback to another service key and no shared development secret:
 * rotating an unrelated key can never break approved widgets, and
 * a missing or weak key blocks signing and verification with setup
 * instructions instead of silently using a known value. Tests set
 * their own throwaway key; every real deployment sets its own.
 *
 * Rotation: set ACTUS_WIDGET_SIGNING_SECRET to the new key and
 * ACTUS_WIDGET_SIGNING_SECRET_PREVIOUS to the old one. Packages
 * signed with the previous key still verify; a maintainer then
 * runs the revalidate action to re-sign them under the new key,
 * after which the previous key can be removed. See docs/widgets.md.
 */
export const WIDGET_SIGNING_ENV = "ACTUS_WIDGET_SIGNING_SECRET";
export const WIDGET_SIGNING_PREVIOUS_ENV = "ACTUS_WIDGET_SIGNING_SECRET_PREVIOUS";
const WIDGET_SIGNING_PLACEHOLDERS = new Set([
  "actus-widget-dev-secret",
  "generate-a-long-random-secret",
  "paste-a-long-random-secret",
]);

export class WidgetSigningKeyError extends Error {}

export function widgetSigningKeyProblem(env: NodeJS.ProcessEnv = process.env): string | null {
  const raw = String(env[WIDGET_SIGNING_ENV] ?? "").trim();
  if (!raw) {
    return (
      `${WIDGET_SIGNING_ENV} is not set, so widget packages cannot be signed or verified. ` +
      `Generate a dedicated key (openssl rand -hex 32), set ${WIDGET_SIGNING_ENV} in the server ` +
      `environment (.env.local locally, the deploy environment in production), and restart. ` +
      `See docs/widgets.md.`
    );
  }
  if (WIDGET_SIGNING_PLACEHOLDERS.has(raw) || raw.startsWith("paste-")) {
    return (
      `${WIDGET_SIGNING_ENV} is still a placeholder value. Generate a dedicated key ` +
      `(openssl rand -hex 32), set it in the server environment, and restart. See docs/widgets.md.`
    );
  }
  if (raw.length < 32) {
    return (
      `${WIDGET_SIGNING_ENV} is too short (${raw.length} characters; use at least 32). ` +
      `Generate a dedicated key (openssl rand -hex 32), set it in the server environment, and restart.`
    );
  }
  return null;
}

function signingSecret(env: NodeJS.ProcessEnv = process.env): string {
  const problem = widgetSigningKeyProblem(env);
  if (problem) throw new WidgetSigningKeyError(problem);
  return String(env[WIDGET_SIGNING_ENV]).trim();
}

function previousSigningSecret(env: NodeJS.ProcessEnv = process.env): string {
  const raw = String(env[WIDGET_SIGNING_PREVIOUS_ENV] ?? "").trim();
  return raw.length >= 32 && !WIDGET_SIGNING_PLACEHOLDERS.has(raw) ? raw : "";
}

function hmacWith(secret: string, manifest: WidgetManifest): string {
  return createHmac("sha256", secret).update(canonical(manifest)).digest("hex");
}

export function signManifest(manifest: WidgetManifest): string {
  return hmacWith(signingSecret(), manifest);
}

/**
 * Verify against the current key, then the previous key during a
 * rotation. Throws WidgetSigningKeyError when no usable current
 * key is configured, so a missing production key blocks with
 * instructions instead of reading as a tampered package.
 */
export function verifyManifestSignature(manifest: WidgetManifest, signature: string): boolean {
  const given = Buffer.from(String(signature || ""));
  const candidates = [signingSecret(), previousSigningSecret()].filter(Boolean);
  for (const secret of candidates) {
    const expected = Buffer.from(hmacWith(secret, manifest));
    if (expected.length === given.length && timingSafeEqual(expected, given)) return true;
  }
  return false;
}

/** True when the signature verifies under the current key alone. */
export function signatureIsCurrent(manifest: WidgetManifest, signature: string): boolean {
  const expected = Buffer.from(hmacWith(signingSecret(), manifest));
  const given = Buffer.from(String(signature || ""));
  return expected.length === given.length && timingSafeEqual(expected, given);
}

export function manifestChecksum(manifest: WidgetManifest): string {
  return createHash("sha256").update(canonical(manifest)).digest("hex").slice(0, 16);
}

export function manifestChecksumFull(manifest: WidgetManifest): string {
  return createHash("sha256").update(canonical(manifest)).digest("hex");
}

/**
 * Immutable release identity (audit F22): slug, version, owner
 * scope (a business for private releases, "library" otherwise),
 * and the manifest checksum. Tier is deliberately not part of it:
 * a reviewer promoting a release from community to core promotes
 * this exact release, and installs pinned to it stay pinned.
 */
export function widgetReleaseId(manifest: WidgetManifest, ownerEntity: string): string {
  return `${manifest.slug}@${manifest.version}#${ownerEntity || "library"}:${manifestChecksum(manifest)}`;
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
  add("audio", "Audio sources are https", audio.every((b) => !b.src || isHttpsUrl(b.src)), audio.length ? `${audio.length} audio block(s).` : "No audio blocks.");
  const calc = manifest.blocks.filter((b) => b.type === "calculator");
  add("formula", "Calculator formulas are arithmetic only", calc.every((b) => /^[a-zA-Z0-9_+\-*/()\s%]*$/.test((b.formula || "").replace(/\d+\.\d+/g, "0"))), calc.length ? `${calc.length} calculator block(s).` : "No calculators.");
  add("size", "Package size sane", json.length < 100_000, `${json.length} bytes, ${manifest.blocks.length} blocks.`);
  add("records", "Record access declared", !manifest.blocks.some((b) => b.source || b.targetDb || b.type === "approval-queue") ||
    manifest.permissions.includes("records:read-counts") || manifest.permissions.includes("records:create") ||
    manifest.permissions.includes("approvals:request"),
    "Record counts, creation, or approvals only when declared and approved.");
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
 * Unsupported-request honesty (Batch A item 3, Dec 16, 2026).
 *
 * The generator only has typed blocks: approval-queue lists
 * eligible sales orders for dispatch approval, chart counts deals
 * by stage, calculator does manual arithmetic, form/list keep the
 * widget's own entries. A prompt asking for a record type or
 * action those blocks cannot do must say so and name the missing
 * block. It must never silently draft a different type: invoice
 * approval is not a sales order queue, a dispatch board is not an
 * approval queue, and client profitability is not a deal count or
 * a manual calculator.
 */
export type UnsupportedWidgetRequest = {
  /** What the prompt asked for, in plain words. */
  requested: string;
  /** The typed block that would have to exist to build it. */
  missingBlock: string;
  /** Full user-facing explanation. */
  reason: string;
};

export class UnsupportedWidgetPromptError extends Error {
  unsupported: UnsupportedWidgetRequest;
  constructor(unsupported: UnsupportedWidgetRequest) {
    super(unsupported.reason);
    this.name = "UnsupportedWidgetPromptError";
    this.unsupported = unsupported;
  }
}

/** Classify a prompt the typed blocks cannot honestly build, or null. */
export function classifyUnsupportedWidgetPrompt(prompt: string): UnsupportedWidgetRequest | null {
  const lower = prompt.toLowerCase();
  // W02 supported applications are never unsupported.
  if (classifyWidgetAppPrompt(prompt)) return null;
  const unsupported = (requested: string, missingBlock: string, detail: string): UnsupportedWidgetRequest => ({
    requested,
    missingBlock,
    reason: `Unsupported widget request: ${requested} cannot be built yet. Missing block: ${missingBlock}. ${detail} No draft was created, so nothing was silently turned into a different widget type.`,
  });

  // W02: supplier invoice review over a threshold is a supported
  // application (binding-based, strict greater-than, no payment).
  // Paying invoices is still not a widget action.
  if (/invoice/.test(lower) && /pay|payment|send money/.test(lower) && !/review|approv/.test(lower)) {
    return unsupported(
      "paying invoices",
      "payment action",
      "Widgets never issue payment. Invoice Review routes supplier invoices over a threshold to an Accounting Reviewer; payment stays in Accounting."
    );
  }
  // Reading invoice records (list, unpaid, overdue) is not a
  // form: a generic entry form would silently pretend to be an
  // invoice list. Capturing an invoice number in the widget's own
  // form stays supported.
  if (/invoice/.test(lower) && !/form|capture|\blog\b|enter|review|approv|over|above|threshold/.test(lower)) {
    return unsupported(
      "an invoice list",
      "invoice-list",
      "No typed block can read invoice records yet; the form and list blocks only keep this widget's own entries."
    );
  }
  // Profitability reporting: chart counts deals, calculator is
  // manual inputs. Neither reads invoice/job cost records. A plain
  // margin calculator (manual cost and margin) stays supported.
  if (/profitab|profit by|margin by (client|customer|job|project)|client profit|customer profit|job profit/.test(lower)
    && !/retainer/.test(lower)) {
    return unsupported(
      "profitability reporting",
      "profitability-report",
      "The chart block only counts deals by stage and the calculator only does manual arithmetic; neither can read invoices, job costs, or client margins from your records."
    );
  }
  // Dispatch board/scheduling: only dispatch *approval* of orders
  // is a typed block. Assigning crews, routes, or a board is not.
  if (/dispatch/.test(lower) && !/approv|sign[- ]?off|manager decision/.test(lower)) {
    return unsupported(
      "a dispatch board",
      "dispatch-board",
      "The approval-queue block supports dispatch approval for confirmed sales orders; it cannot assign crews, schedule routes, or show a dispatch board. Ask for dispatch approval if that is the job you want."
    );
  }
  // Any other approval record type, or a bare approval with no
  // dispatch/order context: never guess sales orders.
  if (/approv|sign[- ]?off|manager decision/.test(lower)
    && !(/dispatch/.test(lower) || /\border/.test(lower))) {
    const record = /purchase order/.test(lower) ? "purchase order approval"
      : /expense/.test(lower) ? "expense approval"
      : /time off|pto|leave/.test(lower) ? "time-off approval"
      : /quote/.test(lower) ? "quote approval"
      : "that approval queue";
    return unsupported(
      record,
      "approval-queue for that record type",
      "The approval-queue block only supports dispatch approval for confirmed sales orders (sales:sales-orders)."
    );
  }
  // Record reporting beyond deal counts: a chart/report/dashboard
  // naming invoices, revenue, jobs, orders, or inventory would
  // silently become a deals-by-stage count.
  if (/chart|graph|report|dashboard|count/.test(lower)
    && /invoice|revenue|sales order|\bjobs?\b|inventory|stock|expense/.test(lower)
    && !/pipeline|deals? by stage/.test(lower)) {
    return unsupported(
      "that record report",
      "record-report",
      "The chart block only counts deals by stage (crm:deals); it cannot report on invoices, revenue, jobs, orders, or inventory."
    );
  }
  return null;
}

export type WidgetDraftResult =
  | { ok: true; manifest: WidgetManifest }
  | { ok: false; unsupported: UnsupportedWidgetRequest };

/** Draft, or a clear unsupported result naming the missing block. */
export function draftWidgetFromPromptResult(prompt: string, author: string): WidgetDraftResult {
  const unsupported = classifyUnsupportedWidgetPrompt(prompt);
  if (unsupported) return { ok: false, unsupported };
  return { ok: true, manifest: draftWidgetFromPrompt(prompt, author) };
}

/**
 * Draft a widget package from a prompt. Deterministic and safe by
 * construction: the prompt picks known block types and fills in
 * labels, it never produces code. The draft lands in
 * pending-review; a person approves the manifest and permissions
 * before it can be installed.
 *
 * Throws UnsupportedWidgetPromptError for a request the typed
 * blocks cannot build, instead of drafting a different type.
 */
export function draftWidgetFromPrompt(prompt: string, author: string): WidgetManifest {
  const unsupported = classifyUnsupportedWidgetPrompt(prompt);
  if (unsupported) throw new UnsupportedWidgetPromptError(unsupported);
  const text = prompt.trim().slice(0, 1000);
  const lower = text.toLowerCase();
  // Only propose the supported, human-confirmed queue. Keep the
  // package and server-side permissions identical to a manual import.
  if (matchesWarrantyInspection(lower)) {
    const days = lower.match(/\b(\d+|one|two|three|four|five|six|seven)\s+days?\b/)?.[1];
    const threshold = days ? Number(days) || ["","one","two","three","four","five","six","seven"].indexOf(days) : 3;
    if (!Number.isSafeInteger(threshold) || threshold < 1 || threshold > 365) throw new Error("Choose a wait between 1 and 365 days.");
    const draft = structuredClone(warrantyPackage);
    draft.dataSources[0].filter.all[1].value = threshold;
    draft.description = "Open claims idle for " + threshold + " days. A manager confirms each Returns inspection task.";
    const checked = validateManifest({...draft, author, aiPrompt:text});
    if (!checked.ok) throw new Error(checked.errors.join(" "));
    return checked.manifest;
  }
  // W02: three requests, three different applications. Each is a
  // distinct v2 manifest with its own source, roles, and actions.
  const appKind = classifyWidgetAppPrompt(text);
  if (appKind) {
    const threshold = promptThresholdCents(text);
    const manifest = appKind === "invoice-review" && threshold !== null
      ? invoiceReviewManifest(author, threshold)
      : WIDGET_APP_TEMPLATES[appKind](author);
    return { ...manifest, aiPrompt: text } as WidgetManifest;
  }
  const nameMatch = text.match(/(?:called|named)\s+"?([A-Za-z0-9][A-Za-z0-9 ]{1,40}?)"?(?:\s+(?:with|for|that|to)\b|[.!?]|$)/i);
  const blocks: WidgetBlock[] = [];
  const permissions = new Set<WidgetPermission>(["network:none"]);
  let category = "Operations";
  let parentKey = "";
  let icon = "grid";
  if (/dispatch/.test(lower) && /approv|sign[- ]?off|manager decision/.test(lower)
    || /\border/.test(lower) && /approv|sign[- ]?off/.test(lower)) {
    // G3: an agent-built Dispatch Approval tab. The generic
    // approval-queue block lists eligible orders, staff request
    // approval, a manager decides, and approval starts the
    // selected published process exactly once.
    category = "Operations"; parentKey = "workflows"; icon = "checksq";
    permissions.add("approvals:request"); permissions.add("approvals:decide");
    permissions.add("data:read-own"); permissions.add("data:write-own");
    blocks.push({
      type: "approval-queue",
      title: "Dispatch approval",
      sourceDb: "sales:sales-orders",
      eligibleStatuses: ["Confirmed", "In production", "Awaiting parts"],
    });
    blocks.push({ type: "list", title: "Approval history" });
  } else if (/podcast|audio|listen|episode|music/.test(lower)) {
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

/** Supplier review watch binding key (supplier-watch.ts). A watch
 *  is pinned to one release: disabling, uninstalling, or updating
 *  the install deletes it, so it can never silently reactivate. */
export const SUPPLIER_WATCH_BINDING = "supplier-watch-v1";
export async function invalidateSupplierWatch(db: ActusDb, entity: string, installId: string): Promise<void> {
  // Bindings table is optional on older databases. Check with
  // to_regclass, which never errors: a failing DELETE inside a
  // transaction would abort it even when caught.
  try {
    const found = await db.prepare("SELECT to_regclass('public.widget_install_bindings') AS t")
      .get() as { t?: string | null } | undefined;
    if (!found?.t) return;
  } catch { return; }
  await db.prepare("DELETE FROM widget_install_bindings WHERE entity = ? AND install_id = ? AND binding_key = ?")
    .run(entity, installId, SUPPLIER_WATCH_BINDING);
}

type PackageRow = {
  slug: string; version: string; manifest: string; signature: string; status: string;
  personal_owner?: string; audience?: string; created_by: string; created_at: string; tier?: string; source_url?: string;
  owner_entity?: string; review_note?: string; checks_json?: string;
  screenshots_json?: string; release_id?: string; checksum?: string;
};
type InstallRow = {
  id: string; entity: string; slug: string; version: string; scope: string;
  owner_email: string; enabled: number; tab_id: string; installed_by: string;
  installed_at: string; updated_at: string;
  tier?: string; owner_entity?: string; release_id?: string; checksum?: string;
};

const PACKAGE_COLS =
  "slug, version, manifest, signature, status, created_by, created_at, tier, source_url, " +
  "owner_entity, review_note, checks_json, screenshots_json, release_id, checksum, personal_owner, audience";
const INSTALL_COLS =
  "id, entity, slug, version, scope, owner_email, enabled, tab_id, installed_by, " +
  "installed_at, updated_at, tier, owner_entity, release_id, checksum";

function rowTier(r: { tier?: string }): WidgetTier {
  return r.tier === "core" ? "core" : r.tier === "private" ? "private" : "community";
}

function rowToInstall(r: InstallRow): WidgetInstall {
  const ownerEntity = r.owner_entity || "";
  return {
    id: r.id, entity: r.entity, slug: r.slug, version: r.version,
    scope: r.scope === "user" ? "user" : "business",
    ownerEmail: r.owner_email || "",
    tier: rowTier(r), ownerEntity,
    // Legacy installs predate release pinning; their release id is
    // derived from slug, version, and owner scope until the next
    // explicit update stamps the exact checksum.
    releaseId: r.release_id || `${r.slug}@${r.version}#${ownerEntity || "library"}:`,
    checksum: r.checksum || "",
    enabled: r.enabled !== 0,
    tabId: r.tab_id || "", installedBy: r.installed_by || "",
    installedAt: r.installed_at || "", updatedAt: r.updated_at || "",
  };
}

/**
 * One stored row to a package, or null when the row does not verify:
 * unreadable manifest, failed signature, or a stored checksum or
 * release id that disagrees with the manifest. Tampered rows fail
 * closed and never list, install, or run.
 */
function rowToPackage(r: PackageRow, legacy?: { personalOwner: string; unclaimedPersonal: boolean }): WidgetPackage | null {
  let manifest: WidgetManifest;
  try {
    manifest = JSON.parse(r.manifest) as WidgetManifest;
  } catch {
    return null;
  }
  if (manifest.slug !== r.slug || manifest.version !== r.version) return null;
  if (!verifyManifestSignature(manifest, r.signature)) return null;
  const checksum = manifestChecksumFull(manifest);
  if (r.checksum && r.checksum !== checksum) return null;
  const ownerEntity = r.owner_entity || "";
  const releaseId = widgetReleaseId(manifest, ownerEntity);
  if (r.release_id && r.release_id !== releaseId) return null;
  const status = (["approved", "rejected", "changes-requested", "private"].includes(r.status)
    ? r.status : "pending-review") as WidgetPackage["status"];
  let checks: WidgetCheck[];
  let screenshots: string[];
  try {
    checks = r.checks_json ? (JSON.parse(r.checks_json) as WidgetCheck[]) : runWidgetSecurityChecks(manifest);
    screenshots = r.screenshots_json ? (JSON.parse(r.screenshots_json) as string[]) : [];
  } catch {
    checks = runWidgetSecurityChecks(manifest);
    screenshots = [];
  }
  return {
    manifest, signature: r.signature, status, tier: rowTier(r),
    personal: Boolean(r.personal_owner) || Boolean(legacy),
    personalOwner: (r.personal_owner || legacy?.personalOwner || "").trim().toLowerCase(),
    unclaimedPersonal: legacy?.unclaimedPersonal === true,
    releaseId, checksum, ownerEntity,
    sourceUrl: r.source_url || "", reviewNote: r.review_note || "",
    checks, screenshots,
    createdBy: r.created_by || "", createdAt: r.created_at || "",
  };
}

function builtinPackage(manifest: WidgetManifest): WidgetPackage {
  return {
    manifest, signature: signManifest(manifest), status: "approved",
    tier: "core", releaseId: widgetReleaseId(manifest, ""),
    checksum: manifestChecksumFull(manifest), ownerEntity: "",
    sourceUrl: "", reviewNote: "",
    checks: runWidgetSecurityChecks(manifest), screenshots: [],
    createdBy: "Actus", createdAt: "",
  };
}

/**
 * Legacy personal releases (pre-0048) carry personal_owner ''.
 * The only stored evidence they were personal is a user-scope
 * install or user-scope saved data for the slug in its owning
 * business, with no business-scope install. Resolve each legacy
 * owner key (email, unique display name, or profile id) to one
 * email through the users:users roster. Ambiguous or unknown
 * names fail closed as unclaimed personal: never business
 * visible, never adoptable, until the owner claims the slug by
 * saving a new personal version.
 */
type LegacyPersonalEvidence = {
  owners: Set<string>;
  resolved: Set<string>;
  unresolved: boolean;
  ambiguous: boolean;
  business: boolean;
};

async function rosterEmailResolver(db: ActusDb): Promise<{
  resolve: (key: string) => string | null;
  ambiguous: (key: string) => boolean;
}> {
  const byName = new Map<string, Set<string>>();
  const byId = new Map<string, Set<string>>();
  const nameCount = new Map<string, number>();
  try {
    const colsRow = (await db.prepare("SELECT cols FROM seed_dbs WHERE key = ?").get("users:users")) as
      | { cols: string } | undefined;
    const cols = colsRow ? (JSON.parse(colsRow.cols) as [string, string?][]) : [];
    const nameIdx = cols.findIndex((c) => c[0] === "User" || c[0] === "Name");
    const emailIdx = cols.findIndex((c) => c[0] === "Email");
    const ni = nameIdx >= 0 ? nameIdx : 0;
    const rows = (await db.prepare("SELECT id, cells FROM seed_rows WHERE db_key = ?").all("users:users")) as
      { id: string; cells: string }[];
    for (const r of rows) {
      let cells: unknown[];
      try { cells = JSON.parse(r.cells) as unknown[]; } catch { continue; }
      const name = String(cells[ni + 1] ?? "").trim().toLowerCase();
      const email = emailIdx >= 0 ? String(cells[emailIdx + 1] ?? "").trim().toLowerCase() : "";
      const id = String(cells[0] ?? r.id ?? "").trim().toLowerCase();
      if (name) {
        nameCount.set(name, (nameCount.get(name) || 0) + 1);
        if (email) {
          if (!byName.has(name)) byName.set(name, new Set());
          byName.get(name)!.add(email);
        }
      }
      if (id && email) {
        if (!byId.has(id)) byId.set(id, new Set());
        byId.get(id)!.add(email);
      }
    }
  } catch { /* no roster: legacy names stay unresolved, fail closed */ }
  return {
    resolve(key: string): string | null {
      const k = key.trim().toLowerCase();
      if (!k) return null;
      if (k.includes("@")) return k;
      if ((nameCount.get(k) || 0) > 1) return null;
      const emails = byName.get(k) || byId.get(k);
      return emails && emails.size === 1 ? [...emails][0] : null;
    },
    ambiguous(key: string): boolean {
      const k = key.trim().toLowerCase();
      return (nameCount.get(k) || 0) > 1 ||
        (byName.get(k)?.size || 0) > 1 || (byId.get(k)?.size || 0) > 1;
    },
  };
}

async function legacyPersonalEvidence(db: ActusDb): Promise<{
  bySlug: Map<string, LegacyPersonalEvidence>;
  resolve: (key: string) => string | null;
  ambiguous: (key: string) => boolean;
}> {
  const roster = await rosterEmailResolver(db);
  const bySlug = new Map<string, LegacyPersonalEvidence>();
  const entry = (entity: string, slug: string): LegacyPersonalEvidence => {
    const key = entity + "\0" + slug;
    if (!bySlug.has(key)) {
      bySlug.set(key, { owners: new Set(), resolved: new Set(), unresolved: false, ambiguous: false, business: false });
    }
    return bySlug.get(key)!;
  };
  const add = (entity: string, slug: string, scope: string, owner: string) => {
    const e = entry(entity, slug);
    if (scope !== "user") { e.business = true; return; }
    const key = owner.trim().toLowerCase();
    if (!key) { e.unresolved = true; return; }
    e.owners.add(key);
    if (roster.ambiguous(key)) e.ambiguous = true;
    const email = roster.resolve(key);
    if (email) e.resolved.add(email); else e.unresolved = true;
  };
  try {
    const installs = (await db
      .prepare("SELECT entity, slug, scope, owner_email FROM widget_installs").all()) as
      { entity: string; slug: string; scope: string; owner_email: string }[];
    for (const r of installs) add(r.entity, r.slug, r.scope, r.owner_email || "");
  } catch { /* tablesExist already gated the caller */ }
  try {
    const data = (await db
      .prepare("SELECT entity, slug, scope, owner_email FROM widget_data").all()) as
      { entity: string; slug: string; scope: string; owner_email: string }[];
    for (const r of data) if (r.scope === "user") add(r.entity, r.slug, r.scope, r.owner_email || "");
  } catch { /* data table optional on older databases */ }
  return { bySlug, resolve: roster.resolve, ambiguous: roster.ambiguous };
}

function legacyFor(
  evidence: Map<string, LegacyPersonalEvidence>, ownerEntity: string, slug: string
): LegacyPersonalEvidence | null {
  const e = evidence.get(ownerEntity + "\0" + slug);
  return e && !e.business && e.owners.size > 0 ? e : null;
}

/**
 * Every release this business may see: the built-in core releases,
 * all library releases (approved, pending, rejected), and this
 * business's private releases. Nothing is collapsed to "latest":
 * the catalog and the review queue are separate views over this
 * list, so an installable v1 and reviewable v2 and v3 coexist
 * (audit F22). Private releases never list for another business.
 */
export async function listWidgetLibrary(db: ActusDb, entity = "", personalOwner: string | string[] = ""): Promise<WidgetPackage[]> {
  const out: WidgetPackage[] = BUILTIN_WIDGETS.map(builtinPackage);
  if (!(await tablesExist(db))) return out;
  const rows = (await db
    .prepare(`SELECT ${PACKAGE_COLS} FROM widget_packages ORDER BY slug, owner_entity, version`)
    .all()) as PackageRow[];
  const evidence = await legacyPersonalEvidence(db);
  // Every key the caller may own by: canonical email plus a legacy
  // display name or profile id when the caller supplies it. A
  // claimed legacy release (stored email) stays visible to its
  // legacy-name install, and an unclaimed one to its stored owner.
  const wantedKeys = new Set((Array.isArray(personalOwner) ? personalOwner : [personalOwner])
    .map((k) => k.trim().toLowerCase()).filter(Boolean));
  const wantedEmails = new Set([...wantedKeys].map((k) => evidence.resolve(k)).filter(Boolean) as string[]);
  const callerMatches = (email: string, rawOwners?: Set<string>): boolean =>
    wantedKeys.has(email) || wantedEmails.has(email) ||
    (rawOwners ? [...wantedKeys].some((k) => rawOwners.has(k)) : false);
  for (const r of rows) {
    const storedOwner = (r.personal_owner || "").trim().toLowerCase();
    let legacy: { personalOwner: string; unclaimedPersonal: boolean } | undefined;
    if (storedOwner) {
      if (!callerMatches(storedOwner)) continue;
    } else if (r.audience === "personal") {
      // Claimed personal audience with no stored owner email:
      // fail closed until the owner claims it by saving again.
      const e = legacyFor(evidence.bySlug, r.owner_entity || "", r.slug);
      const seen = e && ([...wantedKeys].some((k) => e.owners.has(k)) ||
        [...wantedEmails].some((email) => e.resolved.has(email)));
      if (!seen) continue;
      legacy = { personalOwner: "", unclaimedPersonal: true };
    } else if (r.audience !== "business" && rowTier(r) === "private" && r.owner_entity) {
      const e = legacyFor(evidence.bySlug, r.owner_entity, r.slug);
      if (e) {
        if (e.resolved.size === 1 && !e.unresolved) {
          const email = [...e.resolved][0];
          if (!callerMatches(email, e.owners)) continue;
          legacy = { personalOwner: email, unclaimedPersonal: false };
        } else {
          // Unclaimed: only a caller matching a stored owner key
          // (or its resolved email) may see it. Business listing
          // passes no personal owner and never sees it.
          const seen = [...wantedKeys].some((k) => e.owners.has(k)) ||
            [...wantedEmails].some((email) => e.resolved.has(email));
          if (!seen) continue;
          legacy = { personalOwner: "", unclaimedPersonal: true };
        }
      }
    }
    const pkg = rowToPackage(r, legacy);
    if (!pkg) continue;
    if (pkg.tier === "private" && (!entity || pkg.ownerEntity !== entity)) continue;
    // A stored row that is the built-in release itself (same slug,
    // version, library scope) would duplicate the core card.
    if (out.some((p) => p.releaseId === pkg.releaseId)) continue;
    out.push(pkg);
  }
  return out.sort((a, b) =>
    a.manifest.slug.localeCompare(b.manifest.slug) ||
    a.ownerEntity.localeCompare(b.ownerEntity) ||
    compareVersions(a.manifest.version, b.manifest.version));
}

/** Catalog view: installable releases (approved library, private own). */
export function widgetCatalog(library: WidgetPackage[]): WidgetPackage[] {
  return library.filter((p) => p.status === "approved" || p.status === "private");
}

/** Review queue view: releases waiting on a maintainer, every version. */
export function widgetReviewQueue(library: WidgetPackage[]): WidgetPackage[] {
  return library.filter((p) => p.status === "pending-review" || p.status === "changes-requested");
}

/** Newest installable release for a slug in one owner scope. */
export function latestWidgetRelease(
  library: WidgetPackage[], slug: string, ownerEntity: string
): WidgetPackage | undefined {
  return widgetCatalog(library)
    .filter((p) => p.manifest.slug === slug && p.ownerEntity === ownerEntity)
    .sort((a, b) => compareVersions(b.manifest.version, a.manifest.version))[0];
}

export async function listWidgetInstalls(
  db: ActusDb,
  entity: string,
  ownerEmail: string | string[]
): Promise<WidgetInstall[]> {
  if (!(await tablesExist(db))) return [];
  // One owner key, or every key the caller may own by (email,
  // legacy display name when unique, stable profile id; C01).
  // Matching is case-insensitive, the same rule the boot payload
  // applies to personal tabs, so a legacy name-owned install is
  // listed for its owner and for nobody else.
  const keys = [...new Set((Array.isArray(ownerEmail) ? ownerEmail : [ownerEmail]).map((k) => k.trim()).filter(Boolean))];
  const rows = (await db
    .prepare(
      `SELECT ${INSTALL_COLS} FROM widget_installs ` +
        "WHERE entity = ? AND (scope = 'business' OR lower(owner_email) IN (" +
        (keys.length ? keys.map(() => "?").join(", ") : "''") +
        ")) ORDER BY slug, scope"
    )
    .all(entity, ...keys.map((k) => k.toLowerCase()))) as InstallRow[];
  return rows.map(rowToInstall);
}

let counter = 0;
function newId(prefix: string): string {
  counter += 1;
  return prefix + "-" + Date.now().toString(36) + counter.toString(36) + Math.floor(Math.random() * 1296).toString(36);
}

/** Stamp a workspace tab with the exact install it opens. */
async function stampWidgetTab(db: ActusDb, install: WidgetInstall): Promise<void> {
  if (!install.tabId) return;
  const row = (await db.prepare("SELECT config FROM workspace_tabs WHERE id = ? AND entity = ?")
    .get(install.tabId, install.entity)) as { config: string } | undefined;
  if (!row) return;
  let config: Record<string, unknown> = {};
  try {
    config = JSON.parse(row.config || "{}") as Record<string, unknown>;
  } catch {
    config = {};
  }
  config.widget = {
    installId: install.id,
    releaseId: install.releaseId,
    slug: install.slug,
    version: install.version,
    tier: install.tier,
    scope: install.scope,
    ownerEmail: install.scope === "user" ? install.ownerEmail : "",
  };
  await db.prepare("UPDATE workspace_tabs SET config = ? WHERE id = ? AND entity = ?")
    .run(JSON.stringify(config), install.tabId, install.entity);
}

/**
 * Backfill tab stamps for installs made before release pinning, so
 * a sidebar tab opens its exact install instead of a slug guess.
 * Idempotent; called when the library loads.
 */
export async function backfillWidgetTabStamps(db: ActusDb, entity: string): Promise<number> {
  if (!(await tablesExist(db))) return 0;
  const rows = (await db
    .prepare(`SELECT ${INSTALL_COLS} FROM widget_installs WHERE entity = ? AND tab_id <> ''`)
    .all(entity)) as InstallRow[];
  let stamped = 0;
  for (const r of rows) {
    const install = rowToInstall(r);
    const tab = (await db.prepare("SELECT config FROM workspace_tabs WHERE id = ? AND entity = ?")
      .get(install.tabId, entity)) as { config: string } | undefined;
    if (!tab) continue;
    let widget: { installId?: string; releaseId?: string } = {};
    try {
      widget = (JSON.parse(tab.config || "{}") as { widget?: typeof widget }).widget || {};
    } catch {
      widget = {};
    }
    if (widget.installId === install.id && widget.releaseId === install.releaseId) continue;
    await stampWidgetTab(db, install);
    stamped += 1;
  }
  return stamped;
}

async function findInstallRow(
  db: ActusDb, entity: string, slug: string, scope: string, ownerEmail: string
): Promise<InstallRow | undefined> {
  return (await db
    .prepare(
      `SELECT ${INSTALL_COLS} FROM widget_installs ` +
        "WHERE entity = ? AND slug = ? AND scope = ? AND owner_email = ?"
    )
    .get(entity, slug, scope, scope === "user" ? ownerEmail : "")) as InstallRow | undefined;
}

/**
 * A user-scope install whose stored owner is a legacy key (display
 * name or profile id) that resolves uniquely to this caller's
 * email, or the reverse. The stored owner_email is kept as is, so
 * saved widget data keyed by it is never orphaned. Ambiguous
 * legacy names match nobody.
 */
async function findLegacyUserInstallRow(
  db: ActusDb, entity: string, slug: string, ownerEmail: string
): Promise<InstallRow | undefined> {
  const exact = await findInstallRow(db, entity, slug, "user", ownerEmail);
  if (exact) return exact;
  const rows = (await db
    .prepare(`SELECT ${INSTALL_COLS} FROM widget_installs WHERE entity = ? AND slug = ? AND scope = 'user'`)
    .all(entity, slug)) as InstallRow[];
  if (!rows.length) return undefined;
  const roster = await rosterEmailResolver(db);
  const wanted = ownerEmail.trim().toLowerCase();
  const wantedEmail = roster.resolve(wanted);
  const matches = rows.filter((r) => {
    const stored = (r.owner_email || "").trim().toLowerCase();
    const storedEmail = roster.resolve(stored);
    return Boolean(storedEmail) && (storedEmail === wanted || storedEmail === wantedEmail);
  });
  return matches.length === 1 ? matches[0] : undefined;
}

/**
 * One install by id inside one business, or null. Management
 * actions authorize against this stored row, never against a
 * client-sent scope: sending scope "user" with a business-wide
 * installId must not skip the Admin/Manager check (Codex PR #42).
 */
export async function findWidgetInstallById(
  db: ActusDb, entity: string, installId: string
): Promise<WidgetInstall | null> {
  if (!installId || !(await tablesExist(db))) return null;
  const row = (await db
    .prepare(`SELECT ${INSTALL_COLS} FROM widget_installs WHERE id = ? AND entity = ?`)
    .get(installId, entity)) as InstallRow | undefined;
  return row ? rowToInstall(row) : null;
}

/**
 * Who may manage one stored install. A user-scope install belongs
 * to its owner alone. A business-scope install needs a manager:
 * callers acting for a signed-in user pass canManageBusiness from
 * the session role, and the stored scope decides, so a forged
 * client scope cannot widen access. Trusted internal callers that
 * pass nothing keep the old behavior.
 */
function assertCanManageInstall(
  row: InstallRow, ownerEmail: string, canManageBusiness?: boolean
): void {
  if (row.scope === "user" && row.owner_email !== ownerEmail) {
    throw new Error("That personal widget belongs to another user.");
  }
  if (row.scope !== "user" && canManageBusiness === false) {
    throw new Error(
      "Admin or Manager only for business-wide widgets. You can still add a widget just for yourself."
    );
  }
}

/**
 * Resolve the exact release an install or update targets. With a
 * releaseId the match is exact; without one, the newest installable
 * release in the requested owner scope (private own business first
 * for a bare slug, matching the old library behavior).
 */
function resolveRelease(
  library: WidgetPackage[],
  input: { entity: string; slug: string; releaseId?: string; ownerEntity?: string }
): WidgetPackage {
  if (input.releaseId) {
    const pkg = widgetCatalog(library).find((p) => p.releaseId === input.releaseId);
    if (!pkg) throw new Error("That widget release is not in the catalog. It may still be waiting for review.");
    if (input.slug && pkg.manifest.slug !== input.slug) {
      throw new Error("That release does not match the widget being installed.");
    }
    if (pkg.tier === "private" && pkg.ownerEntity !== input.entity) {
      throw new Error("That private widget belongs to another business.");
    }
    return pkg;
  }
  const scopes = input.ownerEntity !== undefined
    ? [input.ownerEntity]
    : [input.entity, ""];
  for (const ownerEntity of scopes) {
    const pkg = latestWidgetRelease(library, input.slug, ownerEntity);
    if (pkg) return pkg;
  }
  throw new Error("That widget is not in the library.");
}

/**
 * Install one exact release into one business (or for one user in
 * it). The widget becomes a real sub-tab pinned to that release.
 * Installing over an existing install of a different release is
 * refused: moving versions is the explicit update action, never a
 * side effect of install (audit F21). Personal and business
 * installs of the same widget are separate rows with separate
 * tabs and data.
 */
export async function installWidget(
  db: ActusDb,
  input: {
    entity: string; slug: string; scope: "business" | "user";
    ownerEmail: string; actor: string; releaseId?: string;
    /** Placement override: "" main tab, builtin module, or custom tab id. */
    parentKey?: string;
    /** Session role; required Admin for ops: manifests. */
    actorRole?: string;
  }
): Promise<{ install: WidgetInstall; manifest: WidgetManifest }> {
  if (!(await tablesExist(db))) throw new Error("Widget tables are not migrated yet. Run the doctor, then try again.");
  const library = await listWidgetLibrary(db, input.entity, input.scope === "user" ? input.ownerEmail : "");
  const pkg = resolveRelease(library, input);
  assertOpsAdmin(pkg.manifest, input.actorRole);
  if (pkg.personal && input.scope !== "user") {
    throw new Error(pkg.unclaimedPersonal
      ? "That legacy personal widget has no resolved owner yet. It cannot be installed business-wide until its owner claims it."
      : "That personal widget belongs to one user. Only its owner can adopt it for the team.");
  }
  if (!verifyManifestSignature(pkg.manifest, pkg.signature)) {
    throw new Error("That widget package failed signature verification.");
  }
  const ownerEmail = input.scope === "user" ? input.ownerEmail : "";
  const now = new Date().toISOString();
  const install = await db.withTransaction(async (tx) => {
    await tx.prepare("SELECT pg_advisory_xact_lock(hashtext(?))")
      .get(`widget-install:${input.entity}:${pkg.manifest.slug}:${input.scope}:${ownerEmail}`);
    const existing = input.scope === "user"
      ? await findLegacyUserInstallRow(tx, input.entity, pkg.manifest.slug, ownerEmail)
      : await findInstallRow(tx, input.entity, pkg.manifest.slug, input.scope, ownerEmail);
    if (existing) {
      const current = rowToInstall(existing);
      const sameRelease =
        current.releaseId === pkg.releaseId ||
        (current.version === pkg.manifest.version && current.ownerEntity === pkg.ownerEntity);
      if (!sameRelease) {
        throw new Error(
          `"${pkg.manifest.name}" ${current.version} is already installed here. ` +
            `Use Update to move to ${pkg.manifest.version}; installs never change version on their own.`
        );
      }
      await tx.prepare(
        "UPDATE widget_installs SET enabled = 1, tier = ?, owner_entity = ?, release_id = ?, checksum = ?, updated_at = ? WHERE id = ?"
      ).run(pkg.tier, pkg.ownerEntity, pkg.releaseId, pkg.checksum, now, existing.id);
      const updated: WidgetInstall = {
        ...current, enabled: true, tier: pkg.tier, ownerEntity: pkg.ownerEntity,
        releaseId: pkg.releaseId, checksum: pkg.checksum, updatedAt: now,
      };
      await stampWidgetTab(tx, updated);
      await tx.prepare("UPDATE workspace_tabs SET visible = 1 WHERE id = ? AND entity = ?")
        .run(updated.tabId, input.entity);
      return updated;
    }
    const tab = await createWorkspaceTab(tx, {
      entity: input.entity,
      parentKey: input.parentKey !== undefined ? input.parentKey : pkg.manifest.parentKey || "",
      kind: "page",
      label: pkg.manifest.name,
      icon: pkg.manifest.icon,
      target: "",
      config: { blocks: [] },
      actor: input.actor,
    });
    const created: WidgetInstall = {
      id: newId("winstall"), entity: input.entity, slug: pkg.manifest.slug,
      version: pkg.manifest.version, scope: input.scope, ownerEmail,
      tier: pkg.tier, ownerEntity: pkg.ownerEntity,
      releaseId: pkg.releaseId, checksum: pkg.checksum,
      enabled: true, tabId: tab.id, installedBy: input.actor,
      installedAt: now, updatedAt: now,
    };
    await tx.prepare(
      "INSERT INTO widget_installs (id, entity, slug, version, scope, owner_email, enabled, tab_id, " +
        "installed_by, installed_at, updated_at, tier, owner_entity, release_id, checksum) " +
        "VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?)"
    ).run(created.id, created.entity, created.slug, created.version, created.scope,
      created.ownerEmail, created.tabId, created.installedBy, created.installedAt,
      created.updatedAt, created.tier, created.ownerEntity, created.releaseId, created.checksum);
    await stampWidgetTab(tx, created);
    return created;
  });
  try {
    await logAuditEvent(db, {
      dbKey: "users:entities", dbLabel: "Entities", rowId: install.id,
      title: "Widget installed",
      detail: `Installed the "${pkg.manifest.name}" widget (${pkg.releaseId}) in ${input.entity} (${input.scope} scope). Permissions: ${pkg.manifest.permissions.join(", ")}.`,
      actor: input.actor, entity: input.entity, before: "", after: pkg.releaseId,
    });
  } catch { /* audit best-effort */ }
  return { install, manifest: pkg.manifest };
}

export async function setWidgetEnabled(
  db: ActusDb, entity: string, slug: string, scope: string, ownerEmail: string, enabled: boolean, actor: string,
  installId = "",
  auth: { canManageBusiness?: boolean } = {}
): Promise<WidgetInstall> {
  const row = installId
    ? ((await db.prepare(`SELECT ${INSTALL_COLS} FROM widget_installs WHERE id = ? AND entity = ?`)
        .get(installId, entity)) as InstallRow | undefined)
    : await findInstallRow(db, entity, slug, scope, ownerEmail);
  if (!row) throw new Error("That widget is not installed here.");
  assertCanManageInstall(row, ownerEmail, auth.canManageBusiness);
  const now = new Date().toISOString();
  await db.withTransaction(async (tx) => {
    await tx.prepare("UPDATE widget_installs SET enabled = ?, updated_at = ? WHERE id = ?")
      .run(enabled ? 1 : 0, now, row.id);
    if (row.tab_id) {
      await tx.prepare("UPDATE workspace_tabs SET visible = ? WHERE id = ? AND entity = ?")
        .run(enabled ? 1 : 0, row.tab_id, entity);
    }
    if (!enabled) await invalidateSupplierWatch(tx, entity, row.id);
  });
  try {
    await logAuditEvent(db, {
      dbKey: "users:entities", dbLabel: "Entities", rowId: row.id,
      title: enabled ? "Widget enabled" : "Widget disabled",
      detail: `${enabled ? "Enabled" : "Disabled"} the "${row.slug}" widget in ${entity}.`,
      actor, entity, before: row.enabled ? "enabled" : "disabled", after: enabled ? "enabled" : "disabled",
    });
  } catch { /* audit best-effort */ }
  return rowToInstall({ ...row, enabled: enabled ? 1 : 0, updated_at: now });
}

/** Uninstall: tab removed; data kept or deleted by explicit choice. */
export async function uninstallWidget(
  db: ActusDb, entity: string, slug: string, scope: string, ownerEmail: string,
  options: { deleteData: boolean; installId?: string; canManageBusiness?: boolean }, actor: string
): Promise<{ slug: string; dataDeleted: boolean }> {
  const row = options.installId
    ? ((await db.prepare(`SELECT ${INSTALL_COLS} FROM widget_installs WHERE id = ? AND entity = ?`)
        .get(options.installId, entity)) as InstallRow | undefined)
    : await findInstallRow(db, entity, slug, scope, ownerEmail);
  if (!row) throw new Error("That widget is not installed here.");
  assertCanManageInstall(row, ownerEmail, options.canManageBusiness);
  if (row.tab_id) {
    try { await deleteWorkspaceTab(db, entity, row.tab_id, actor); } catch { /* already gone */ }
  }
  const hasBindings = await db.prepare("SELECT 1 FROM widget_install_bindings LIMIT 1").all()
    .then(() => true).catch(() => false);
  await db.withTransaction(async (tx) => {
    if (options.deleteData) {
      await tx.prepare("DELETE FROM widget_data WHERE entity = ? AND slug = ? AND scope = ? AND owner_email = ?")
        .run(entity, row.slug, row.scope, row.scope === "user" ? row.owner_email : "");
      if (hasBindings) {
        await tx.prepare("DELETE FROM widget_install_bindings WHERE entity = ? AND install_id = ?").run(entity, row.id);
        await tx.prepare("DELETE FROM widget_action_receipts WHERE entity = ? AND install_id = ?").run(entity, row.id);
      }
      // Approval history is retained per retention policy even on
      // delete-data; it is the audit trail of decisions made.
    }
    if (hasBindings) await invalidateSupplierWatch(tx, entity, row.id);
    await tx.prepare("DELETE FROM widget_installs WHERE id = ?").run(row.id);
  });
  try {
    await logAuditEvent(db, {
      dbKey: "users:entities", dbLabel: "Entities", rowId: row.id,
      title: "Widget uninstalled",
      detail: `Uninstalled the "${row.slug}" widget from ${entity}. Data ${options.deleteData ? "deleted" : "kept"}.`,
      actor, entity, before: row.slug, after: "",
    });
  } catch { /* audit best-effort */ }
  return { slug: row.slug, dataDeleted: options.deleteData };
}

/**
 * Explicitly move one install to a newer (or named) release of the
 * same widget in the same owner scope. The install row and its tab
 * stamp move in one transaction; enabled state is preserved, so a
 * disabled widget stays disabled. Nothing else ever changes an
 * install's version (audit F21).
 */
export async function updateWidget(
  db: ActusDb, entity: string, slug: string, scope: string, ownerEmail: string, actor: string,
  options: { installId?: string; releaseId?: string; canManageBusiness?: boolean; actorRole?: string } = {}
): Promise<WidgetInstall> {
  const row = options.installId
    ? ((await db.prepare(`SELECT ${INSTALL_COLS} FROM widget_installs WHERE id = ? AND entity = ?`)
        .get(options.installId, entity)) as InstallRow | undefined)
    : scope === "user"
      ? await findLegacyUserInstallRow(db, entity, slug, ownerEmail)
      : await findInstallRow(db, entity, slug, scope, ownerEmail);
  if (!row) throw new Error("That widget is not installed here.");
  // A legacy row found by resolved identity is managed by its
  // stored owner key; exact rows keep the strict check.
  const callerOwnerEmail = ownerEmail;
  if (row.scope === "user" && row.owner_email !== ownerEmail) {
    // Legacy install, claimed owner: the stored owner key is a
    // display name, but the slug was claimed under this caller's
    // email (or the name resolves uniquely to it). That caller
    // manages the install; anyone else still fails the check.
    const roster = await rosterEmailResolver(db);
    let claimed = roster.resolve(row.owner_email) === ownerEmail.trim().toLowerCase();
    if (!claimed) {
      try {
        const owners = (await db.prepare(
          "SELECT personal_owner FROM widget_packages WHERE slug = ? AND owner_entity = ?"
        ).all(row.slug, row.owner_entity || entity)) as { personal_owner?: string }[];
        claimed = owners.some((r) =>
          (r.personal_owner || "").trim().toLowerCase() === ownerEmail.trim().toLowerCase() &&
          ownerEmail.trim() !== "");
      } catch { claimed = false; }
    }
    if (claimed) ownerEmail = row.owner_email;
  }
  assertCanManageInstall(row, ownerEmail, options.canManageBusiness);
  const current = rowToInstall(row);
  const library = await listWidgetLibrary(db, entity, row.scope === "user" ? [row.owner_email, callerOwnerEmail] : "");
  const pkg = options.releaseId
    ? resolveRelease(library, { entity, slug: row.slug, releaseId: options.releaseId })
    : latestWidgetRelease(library, row.slug, current.ownerEntity);
  if (!pkg) throw new Error("That widget is not in the library.");
  assertOpsAdmin(pkg.manifest, options.actorRole);
  const installedPkg = library.find((p) => p.releaseId === current.releaseId);
  if (installedPkg) assertOpsAdmin(installedPkg.manifest, options.actorRole);
  if (pkg.personal && row.scope !== "user") {
    throw new Error("That personal widget cannot update a business-wide install.");
  }
  if (pkg.ownerEntity !== current.ownerEntity) {
    throw new Error("An update stays in the same library or private scope as the install.");
  }
  if (pkg.releaseId === current.releaseId || pkg.manifest.version === current.version) {
    throw new Error(`"${pkg.manifest.name}" is already on ${current.version}.`);
  }
  if (!options.releaseId && compareVersions(pkg.manifest.version, current.version) <= 0) {
    throw new Error(`"${pkg.manifest.name}" is already on the newest release, ${current.version}.`);
  }
  if (!verifyManifestSignature(pkg.manifest, pkg.signature)) {
    throw new Error("That widget package failed signature verification.");
  }
  // W03 schema dry run: an incompatible move (removed source,
  // schema jump) is refused before anything changes; rollback to
  // a compatible prior release preserves data and history.
  const currentPkg = library.find((p) => p.releaseId === current.releaseId);
  if (compareVersions(pkg.manifest.version, current.version) < 0) {
    if (!currentPkg) throw new Error("The installed release must be available before a rollback.");
    const history = widgetCatalog(library)
      .filter(p => p.ownerEntity === current.ownerEntity && p.manifest.slug === row.slug)
      .sort((a,b) => compareVersions(a.manifest.version,b.manifest.version));
    const plan = planWidgetRollback({
      versions: history.map((p,version) => ({version,digest:p.checksum})),
      currentVersion: history.findIndex(p => p.releaseId === current.releaseId),
      targetVersion: history.findIndex(p => p.releaseId === pkg.releaseId),
      stateKeys: [entity,row.slug,row.owner_email],
    });
    if (!plan.ok || plan.digest !== pkg.checksum) throw new Error("Cannot verify the rollback target.");
  }
  if (currentPkg) {
    const dry = widgetMigrationDryRun(currentPkg.manifest, pkg.manifest);
    if (!dry.compatible) {
      throw new Error("Update blocked by schema dry run: " + dry.problems.join(" ") +
        " Stored data is untouched; reinstall the last compatible version instead.");
    }
  }
  const now = new Date().toISOString();
  const updated = await db.withTransaction(async (tx) => {
    const locked = (await tx
      .prepare(`SELECT ${INSTALL_COLS} FROM widget_installs WHERE id = ? FOR UPDATE`)
      .get(row.id)) as InstallRow | undefined;
    if (!locked) throw new Error("That widget is not installed here.");
    if (locked.version !== row.version) {
      throw new Error("That widget was just updated by someone else. Reload and check its version.");
    }
    let tabId = locked.tab_id || "";
    const tab = tabId
      ? ((await tx.prepare("SELECT id FROM workspace_tabs WHERE id = ? AND entity = ?")
          .get(tabId, entity)) as { id: string } | undefined)
      : undefined;
    if (!tab) {
      const created = await createWorkspaceTab(tx, {
        entity, parentKey: pkg.manifest.parentKey || "", kind: "page",
        label: pkg.manifest.name, icon: pkg.manifest.icon, target: "",
        config: { blocks: [] }, actor,
      });
      tabId = created.id;
    } else if (locked.scope === "user" && currentPkg?.personal && pkg.personal &&
        currentPkg.manifest.parentKey !== pkg.manifest.parentKey) {
      await updateWorkspaceTab(tx, entity, tabId, {parentKey: pkg.manifest.parentKey || ""}, actor);
    }
    await tx.prepare(
      "UPDATE widget_installs SET version = ?, tier = ?, owner_entity = ?, release_id = ?, " +
        "checksum = ?, tab_id = ?, updated_at = ? WHERE id = ?"
    ).run(pkg.manifest.version, pkg.tier, pkg.ownerEntity, pkg.releaseId, pkg.checksum, tabId, now, row.id);
    const next: WidgetInstall = {
      ...rowToInstall(locked), version: pkg.manifest.version, tier: pkg.tier,
      ownerEntity: pkg.ownerEntity, releaseId: pkg.releaseId, checksum: pkg.checksum,
      tabId, updatedAt: now,
    };
    await stampWidgetTab(tx, next);
    // Release changed: any supplier watch was pinned to the old
    // release and must be explicitly re-enabled by an Admin.
    await invalidateSupplierWatch(tx, entity, row.id);
    return next;
  });
  try {
    await logAuditEvent(db, {
      dbKey: "users:entities", dbLabel: "Entities", rowId: row.id,
      title: "Widget updated",
      detail: `Updated the "${row.slug}" widget in ${entity} from ${row.version} to ${pkg.manifest.version} (${pkg.releaseId}).`,
      actor, entity, before: row.version, after: pkg.manifest.version,
    });
  } catch { /* audit best-effort */ }
  return updated;
}

/**
 * Save an AI-drafted, uploaded, or GitHub-submitted package as a
 * new immutable release for review (or private to one business).
 * A release that already exists is never overwritten: an identical
 * resubmission by its owner returns the existing release, and any
 * different manifest, approved release, or foreign submission with
 * the same slug, version, and owner scope is refused with a bump
 * instruction. The check and insert run under an advisory lock in
 * one transaction, so concurrent submissions cannot replace each
 * other (audit F22).
 */
export async function submitWidgetPackage(
  db: ActusDb, manifestInput: unknown, actor: string,
  options: { personalOwner?: string; sourceUrl?: string; screenshots?: string[]; tier?: WidgetTier; ownerEntity?: string; status?: WidgetPackage["status"]; actorRole?: string } = {}
): Promise<WidgetPackage> {
  if (!(await tablesExist(db))) throw new Error("Widget tables are not migrated yet. Run the doctor, then try again.");
  const checked = validateManifest(manifestInput);
  if (!checked.ok) throw new Error(checked.errors.join(" "));
  const manifest = checked.manifest;
  assertOpsAdmin(manifest, options.actorRole);
  const tier = options.tier || "community";
  const personalOwner = options.personalOwner?.trim().toLowerCase() ?? "";
  if (personalOwner && tier !== "private") throw new Error("Personal drafts must stay private.");
  const ownerEntity = tier === "private" ? (options.ownerEntity || "") : "";
  if (tier === "private" && !ownerEntity) {
    throw new Error("A private widget needs the business it belongs to.");
  }
  if (BUILTIN_WIDGETS.some((w) => w.slug === manifest.slug) && tier !== "private") {
    throw new Error("That slug belongs to a core widget. Pick another name.");
  }
  const checks = runWidgetSecurityChecks(manifest);
  const failed = checks.filter((c) => !c.ok);
  if (failed.length) throw new Error("Security checks failed: " + failed.map((c) => c.label).join(", ") + ".");
  const status = options.status || "pending-review";
  if (status !== "pending-review" && status !== "private") {
    throw new Error("A submission enters as pending-review, or private to one business.");
  }
  if (status === "private" && tier !== "private") {
    throw new Error("Only a private widget skips review, and it belongs to one business.");
  }
  const signature = signManifest(manifest);
  const checksum = manifestChecksumFull(manifest);
  const releaseId = widgetReleaseId(manifest, ownerEntity);
  const now = new Date().toISOString();
  const screenshots = (options.screenshots || []).filter((u) => isHttpsUrl(u)).slice(0, 6);
  const sourceUrl = (options.sourceUrl || "").slice(0, 500);
  if (sourceUrl && !isHttpsUrl(sourceUrl)) {
    throw new Error("The submission source must be an https URL.");
  }
  const saved = await db.withTransaction(async (tx) => {
    await tx.prepare("SELECT pg_advisory_xact_lock(hashtext(?))")
      .get(`widget-release:${manifest.slug}:${manifest.version}:${ownerEntity}`);
    // Legacy personal slug guard: a private slug with only
    // user-scope installs or data is personal even when its rows
    // predate personal_owner. Only its resolved owner (or the
    // unique legacy name acting now) may save a new version,
    // which claims every older row of the slug. A business or
    // another user's submission under that slug is refused.
    let claimLegacy = false;
    if (tier === "private") {
      const evidence = await legacyPersonalEvidence(tx);
      const e = legacyFor(evidence.bySlug, ownerEntity, manifest.slug);
      const stored = (await tx.prepare(
        "SELECT personal_owner, audience FROM widget_packages WHERE slug = ? AND owner_entity = ?"
      ).all(manifest.slug, ownerEntity)) as { personal_owner?: string; audience?: string }[];
      const storedOwners = new Set(stored.map((r) => (r.personal_owner || "").trim().toLowerCase()).filter(Boolean));
      const audiences = new Set(stored.map((r) => (r.audience || "").trim()).filter(Boolean));
      if (audiences.has("business") && personalOwner) {
        throw new Error("That widget slug belongs to a business release. Pick another name for a personal widget.");
      }
      if (audiences.has("personal") && !personalOwner) {
        throw new Error("That widget slug belongs to a personal owner. Pick another name.");
      }
      if (storedOwners.size > 0 && !(personalOwner && storedOwners.size === 1 && storedOwners.has(personalOwner))) {
        throw new Error("That widget slug belongs to a personal owner. Pick another name.");
      }
      if (e && storedOwners.size === 0 && audiences.size === 0) {
        const resolvedOwner = e.resolved.size === 1 && !e.unresolved ? [...e.resolved][0] : "";
        claimLegacy = Boolean(personalOwner) && (resolvedOwner === personalOwner ||
          (!e.ambiguous && e.resolved.size <= 1 && e.owners.has(actor.trim().toLowerCase())));
        if (!claimLegacy) {
          throw new Error("That widget slug belongs to a legacy personal owner. Only that owner can save a new version of it.");
        }
      }
    }
    const prior = (await tx
      .prepare(`SELECT ${PACKAGE_COLS} FROM widget_packages WHERE slug = ? AND version = ? AND owner_entity = ?`)
      .get(manifest.slug, manifest.version, ownerEntity)) as PackageRow | undefined;
    if (prior) {
      const priorPkg = rowToPackage(prior);
      const identical = priorPkg !== null && priorPkg.checksum === checksum &&
        ((prior.personal_owner || "") === personalOwner || (claimLegacy && !(prior.personal_owner || "")));
      if (identical && (tier === "private" || prior.created_by === actor)) {
        if (claimLegacy) {
          await tx.prepare(
            "UPDATE widget_packages SET personal_owner = ?, audience = 'personal' WHERE slug = ? AND owner_entity = ? AND personal_owner = ''"
          ).run(personalOwner, manifest.slug, ownerEntity);
          return { ...priorPkg, personal: true, personalOwner, unclaimedPersonal: false };
        }
        return priorPkg;
      }
      if (prior.status === "approved" || prior.status === "private") {
        throw new Error(
          `${manifest.slug} ${manifest.version} is already an approved or private release and releases are immutable. Bump the version.`
        );
      }
      if (prior.created_by && prior.created_by !== actor && tier !== "private") {
        throw new Error(
          `${manifest.slug} ${manifest.version} was submitted by someone else and releases are immutable. Bump the version.`
        );
      }
      throw new Error(
        `${manifest.slug} ${manifest.version} already exists and releases are immutable. Bump the version to submit a changed package.`
      );
    }
    await tx.prepare(
      "INSERT INTO widget_packages (slug, version, manifest, signature, status, created_by, created_at, " +
        "tier, source_url, owner_entity, checks_json, screenshots_json, release_id, checksum, personal_owner, audience) " +
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
    ).run(manifest.slug, manifest.version, JSON.stringify(manifest), signature, status, actor, now,
      tier, sourceUrl, ownerEntity, JSON.stringify(checks), JSON.stringify(screenshots),
      releaseId, checksum, personalOwner,
      tier === "private" ? (personalOwner ? "personal" : "business") : "");
    if (claimLegacy) {
      await tx.prepare(
        "UPDATE widget_packages SET personal_owner = ?, audience = 'personal' WHERE slug = ? AND owner_entity = ? AND personal_owner = ''"
      ).run(personalOwner, manifest.slug, ownerEntity);
    }
    return {
      manifest, signature, status, tier, releaseId, checksum, ownerEntity, personal: Boolean(personalOwner), personalOwner,
      sourceUrl, reviewNote: "", checks, screenshots,
      createdBy: actor, createdAt: now,
    } satisfies WidgetPackage;
  });
  return saved;
}

/** Only the owner, acting as manager, can promote a personal release.
 * Copy its verified manifest into a separate business store. Never
 * change the audience of the original or copy records by default. */
export async function adoptTeamWidget(db: ActusDb, input: {
  entity: string; slug: string; ownerEmail: string; actor: string;
  releaseId?: string; parentKey?: string; actorRole: string;
  managerAuthorized: boolean; migratePersonalData: boolean; migrationReviewed: boolean;
}) {
  const plan = planTeamAdoption(input);
  if (!plan.ok) throw new Error(plan.error);
  const {entity, ownerEmail, actor} = input;
  return db.withTransaction(async tx => {
    let pkg = resolveRelease(await listWidgetLibrary(tx, entity, ownerEmail), input);
    assertOpsAdmin(pkg.manifest, input.actorRole);
    if (pkg.unclaimedPersonal) {
      throw new Error("That legacy personal widget has no resolved owner yet. Its owner must claim it by saving a new personal version before team adoption.");
    }
    let personalDataOwner = ownerEmail;
    if (pkg.personal) {
      if (!input.releaseId || !ownerEmail.trim()) throw new Error("Select your exact personal release.");
      // A legacy personal install may be stored under a display
      // name or profile id that the roster uniquely resolves to
      // this manager's email. Resolve that install first and
      // authorize against its exact row and stored owner key;
      // an exact-email lookup alone would miss it. Ambiguous
      // legacy names resolve to nothing and stay refused.
      const legacyInstall = await findLegacyUserInstallRow(tx, entity, input.slug, ownerEmail);
      const source = await authorizeWidgetBridge(tx, {
        entity, ownerEmail, slug: input.slug, scope: "user", releaseId: input.releaseId,
        ...(legacyInstall
          ? { installId: legacyInstall.id, ownerKeys: [legacyInstall.owner_email] }
          : {}),
      });
      if (!source.pkg.personal) throw new Error("Select a personal release.");
      // Personal data is keyed by the stored owner key, which for
      // a legacy install is the display name, not the email.
      personalDataOwner = source.install.ownerEmail || ownerEmail;
      const key = createHash("sha256").update(source.pkg.releaseId).digest("hex").slice(0,32);
      pkg = await submitWidgetPackage(tx, {...source.pkg.manifest, slug: "team-" + key}, actor,
        {tier:"private", ownerEntity:entity, status:"private", actorRole:input.actorRole});
    }
    const slug = pkg.manifest.slug;
    await tx.prepare("SELECT pg_advisory_xact_lock(hashtext(?))").get("widget-install:"+entity+":"+slug+":business:");
    if (await findInstallRow(tx,entity,slug,"business","") ||
        await tx.prepare("SELECT 1 FROM widget_data WHERE entity=? AND slug=? AND scope='business' LIMIT 1").get(entity,slug)) {
      throw new Error("A team install or retained data already exists. Review it before adopting again.");
    }
    const result = await installWidget(tx, {
      entity, slug, scope:"business", ownerEmail, actor, releaseId:pkg.releaseId, parentKey:input.parentKey,
      actorRole:input.actorRole,
    });
    let migrated = 0;
    if (plan.migratePersonal) {
      const personal = await getWidgetData(tx,entity,input.slug,"user",personalDataOwner);
      for (const [key,value] of Object.entries(personal)) {
        await setWidgetData(tx,entity,slug,"business","",key,value);
        migrated++;
      }
    }
    return {install:result.install, freshStore:plan.freshStore, migratedKeys:migrated};
  });
}

/**
 * Install a private widget straight from a GitHub URL. No library
 * approval needed: it never enters the public library, it belongs
 * to this one business, and it still passes every security check
 * and permission declaration before it can run.
 */
export async function installPrivateWidgetFromGithub(
  db: ActusDb, input: { entity: string; url: string; scope: "business" | "user"; ownerEmail: string; actor: string; actorRole?: string }
): Promise<{ install: WidgetInstall; manifest: WidgetManifest }> {
  const manifestInput = await fetchGithubWidgetManifest(input.url);
  const pkg = await submitWidgetPackage(db, manifestInput, input.actor, {
    sourceUrl: input.url, tier: "private", ownerEntity: input.entity, status: "private", actorRole: input.actorRole,
  });
  return installWidget(db, {
    entity: input.entity, slug: pkg.manifest.slug, scope: input.scope,
    ownerEmail: input.ownerEmail, actor: input.actor, releaseId: pkg.releaseId, actorRole: input.actorRole,
  });
}

/**
 * Review one exact pending release. Only a maintainer may review,
 * the release is locked and re-verified inside the transaction,
 * and the transition is guarded on its pending status, so two
 * reviewers cannot promote different releases under one name and
 * an approved or private release can never be re-reviewed into a
 * different state (audit F22).
 */
export async function reviewWidgetPackage(
  db: ActusDb, slug: string, version: string, approve: boolean, actor: string,
  options: { core?: boolean; requestChanges?: boolean; note?: string; releaseId?: string; maintainer?: boolean } = {}
): Promise<{ slug: string; status: string; releaseId: string }> {
  if (!options.maintainer) {
    throw new Error("Only a maintainer (Admin or Manager) can review widget packages.");
  }
  const status = options.requestChanges ? "changes-requested" : approve ? "approved" : "rejected";
  const reviewed = await db.withTransaction(async (tx) => {
    const rows = (await tx
      .prepare(`SELECT ${PACKAGE_COLS} FROM widget_packages WHERE slug = ? AND version = ? AND owner_entity = '' FOR UPDATE`)
      .all(slug, version)) as PackageRow[];
    let row: PackageRow | undefined;
    if (options.releaseId) {
      row = rows.find((r) => {
        const pkg = rowToPackage(r);
        return pkg !== null && pkg.releaseId === options.releaseId;
      });
      if (!row) throw new Error("That exact release is not waiting for review.");
    } else if (rows.length === 1) {
      row = rows[0];
    } else if (rows.length === 0) {
      throw new Error("That package is not waiting for review.");
    } else {
      throw new Error("More than one release matches that slug and version. Review the exact release from the queue.");
    }
    const pkg = rowToPackage(row);
    if (!pkg) {
      throw new Error("That package failed signature verification and cannot be approved.");
    }
    if (pkg.status !== "pending-review" && pkg.status !== "changes-requested") {
      throw new Error(`That release is already ${pkg.status} and cannot be reviewed again.`);
    }
    const tier = approve && options.core ? "core" : "community";
    const changed = await tx.prepare(
      "UPDATE widget_packages SET status = ?, tier = ?, review_note = ? " +
        "WHERE slug = ? AND version = ? AND owner_entity = '' AND status IN ('pending-review', 'changes-requested')"
    ).run(status, tier, (options.note || "").slice(0, 1000), slug, version);
    if (changed.changes !== 1) {
      throw new Error("That release was just reviewed by someone else. Reload the queue.");
    }
    return { pkg, tier };
  });
  try {
    await logAuditEvent(db, {
      dbKey: "users:entities", dbLabel: "Entities", rowId: slug,
      title: options.requestChanges ? "Widget changes requested" : approve ? (options.core ? "Widget approved for core library" : "Widget package approved") : "Widget package rejected",
      detail: `${approve ? "Approved" : "Rejected"} the "${reviewed.pkg.manifest.name}" widget release (${reviewed.pkg.releaseId}). Permissions: ${reviewed.pkg.manifest.permissions.join(", ")}.`,
      actor, entity: "", before: reviewed.pkg.status, after: status,
    });
  } catch { /* audit best-effort */ }
  return { slug, status, releaseId: reviewed.pkg.releaseId };
}

/**
 * Re-sign every stored release that verifies under the previous
 * signing key, after a key rotation (audit F47). Releases that
 * verify under neither key are named and left untouched; nothing
 * is re-signed on trust. Maintainer only, one transaction.
 */
export async function revalidateWidgetSignatures(
  db: ActusDb, actor: string, options: { maintainer?: boolean } = {}
): Promise<{ resigned: string[]; alreadyCurrent: number; unverifiable: string[] }> {
  if (!options.maintainer) {
    throw new Error("Only a maintainer (Admin or Manager) can revalidate widget signatures.");
  }
  signingSecret();
  const rows = (await db
    .prepare(`SELECT ${PACKAGE_COLS} FROM widget_packages ORDER BY slug, version`)
    .all()) as PackageRow[];
  const resigned: string[] = [];
  const unverifiable: string[] = [];
  let alreadyCurrent = 0;
  await db.withTransaction(async (tx) => {
    for (const r of rows) {
      let manifest: WidgetManifest;
      try {
        manifest = JSON.parse(r.manifest) as WidgetManifest;
      } catch {
        unverifiable.push(`${r.slug}@${r.version}`);
        continue;
      }
      if (signatureIsCurrent(manifest, r.signature)) {
        alreadyCurrent += 1;
        continue;
      }
      if (!verifyManifestSignature(manifest, r.signature)) {
        unverifiable.push(`${r.slug}@${r.version}`);
        continue;
      }
      await tx.prepare(
        "UPDATE widget_packages SET signature = ? WHERE slug = ? AND version = ? AND tier = ? AND owner_entity = ?"
      ).run(signManifest(manifest), r.slug, r.version, r.tier || "community", r.owner_entity || "");
      resigned.push(widgetReleaseId(manifest, r.owner_entity || ""));
    }
  });
  try {
    await logAuditEvent(db, {
      dbKey: "users:entities", dbLabel: "Entities", rowId: "widget-signatures",
      title: "Widget signatures revalidated",
      detail: `Re-signed ${resigned.length} widget release(s) under the current signing key. ` +
        `${alreadyCurrent} already current. Unverifiable: ${unverifiable.join(", ") || "none"}.`,
      actor, entity: "", before: "", after: String(resigned.length),
    });
  } catch { /* audit best-effort */ }
  return { resigned, alreadyCurrent, unverifiable };
}

/* ---------------- widget bridge authorization ---------------- */

/**
 * Authorize one bridge call against the exact installed release
 * (audit F21). The install row is the authority: business, scope,
 * owner, enabled state, version, tier, owner scope, and checksum
 * all come from the server, never from widget input. A disabled
 * install, a stale frame naming an older release, an unrelated
 * slug, or another user's personal install changes nothing.
 */
export async function authorizeWidgetBridge(
  db: ActusDb,
  input: {
    entity: string; ownerEmail: string; installId?: string;
    slug?: string; scope?: string; releaseId?: string;
    // One permission, or any-of several: the list load shared by
    // approval queues and read-only reports accepts records:read
    // or approvals:request, whichever the manifest declared, so
    // neither kind of widget needs the other's permission.
    permission?: WidgetPermission | readonly WidgetPermission[];
    // Every key the caller may own by (C01 legacy parity). The
    // canonical ownerEmail is always included; a legacy
    // display-name owner is present only when that name is
    // unique, decided by the route. Owner filtering is intact:
    // a personal install whose owner matches none of these keys
    // is still refused.
    ownerKeys?: string[];
  }
): Promise<{ install: WidgetInstall; pkg: WidgetPackage; verifiedActorKey: string }> {
  if (!(await tablesExist(db))) throw new Error("Widget tables are not migrated yet. Run the doctor, then try again.");
  const row = input.installId
    ? ((await db.prepare(`SELECT ${INSTALL_COLS} FROM widget_installs WHERE id = ?`)
        .get(input.installId)) as InstallRow | undefined)
    : input.slug
      ? await findInstallRow(db, input.entity, input.slug, input.scope || "business", input.ownerEmail)
      : undefined;
  if (!row) throw new Error("That widget is not installed here.");
  if (row.entity !== input.entity) {
    throw new Error("That widget install belongs to another business.");
  }
  if (row.scope === "user") {
    const ownerKeys = [input.ownerEmail, ...(input.ownerKeys ?? [])]
      .map((k) => k.trim().toLowerCase())
      .filter(Boolean);
    if (!ownerKeys.includes(row.owner_email.trim().toLowerCase())) {
      throw new Error("That personal widget belongs to another user.");
    }
  }
  if (input.slug && row.slug !== input.slug) {
    throw new Error("That message does not match the open widget.");
  }
  const install = rowToInstall(row);
  if (!install.enabled) throw new Error("That widget is disabled here.");
  const library = await listWidgetLibrary(db, input.entity, install.scope === "user" ? [install.ownerEmail, input.ownerEmail, ...(input.ownerKeys ?? [])] : "");
  const pkg = widgetCatalog(library).find((p) =>
    p.manifest.slug === install.slug &&
    p.manifest.version === install.version &&
    p.ownerEntity === install.ownerEntity);
  if (!pkg) {
    throw new Error("The exact release this widget was installed from is no longer available or failed verification.");
  }
  if (install.checksum && install.checksum !== pkg.checksum) {
    throw new Error("The installed widget release does not match its pinned checksum.");
  }
  if (input.releaseId && input.releaseId !== pkg.releaseId) {
    throw new Error("This widget frame is stale. Reload the tab to use the installed release.");
  }
  if (!verifyManifestSignature(pkg.manifest, pkg.signature)) {
    throw new Error("That widget package failed signature verification.");
  }
  const wanted = input.permission
    ? (Array.isArray(input.permission) ? input.permission : [input.permission])
    : [];
  if (wanted.length && !wanted.some((perm) => widgetMay(pkg.manifest, perm))) {
    throw new Error(`This widget did not declare ${wanted.join(" or ")}.`);
  }
  // The personal branch above verified the stored identity against the
  // session's accepted keys, including a unique legacy display name.
  const verifiedActorKey = install.scope === "user" ? install.ownerEmail : input.ownerEmail;
  return { install: { ...install, tier: pkg.tier, releaseId: pkg.releaseId, checksum: pkg.checksum }, pkg, verifiedActorKey };
}

/**
 * Counts for one declared chart source through its authorized
 * adapter (audit F31). The source must be declared in the signed
 * manifest and known to the adapter registry. The owner column
 * must equal the install's business exactly (a business name
 * appearing in a deal name or any other cell counts for nothing),
 * and only the adapter's open stages count, grouped by the stage
 * column in stage order.
 */
export async function widgetRecordCounts(
  db: ActusDb,
  input: { entity: string; source: string; manifest: WidgetManifest }
): Promise<{ total: number; series: { label: string; value: number }[] }> {
  const declared = input.manifest.blocks.some(
    (b) => b.type === "chart" && b.source === input.source
  );
  if (!declared) {
    throw new Error("That count source is not declared in this widget's signed manifest.");
  }
  const adapter = Object.hasOwn(WIDGET_COUNT_SOURCES,input.source) ? WIDGET_COUNT_SOURCES[input.source as WidgetCountSource] : null;
  if (!adapter) throw new Error("That count source is not an authorized adapter.");
  const rows = (await db
    .prepare(`SELECT data FROM ${adapter.table} WHERE db = ?`)
    .all(adapter.db)) as { data: string }[];
  const counts = new Map<string, number>(adapter.openStages.map((s) => [s, 0]));
  let total = 0;
  for (const r of rows) {
    let rec: Record<string, unknown>;
    try {
      rec = JSON.parse(r.data) as Record<string, unknown>;
    } catch {
      continue;
    }
    const owner = String(rec[adapter.ownerColumn] ?? "").trim() || "Entity 1";
    if (owner !== input.entity) continue;
    const stageRaw = String(rec[adapter.stageColumn] ?? "").trim();
    const stage = adapter.openStages.find((s) => s.toLowerCase() === stageRaw.toLowerCase());
    if (!stage) continue;
    counts.set(stage, (counts.get(stage) || 0) + 1);
    total += 1;
  }
  return {
    total,
    series: adapter.openStages.map((label) => ({ label, value: counts.get(label) || 0 })),
  };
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
