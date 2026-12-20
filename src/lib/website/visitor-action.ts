// Visitor action core (P02, Dec 16, 2026): template to verified
// visitor action. Pure helpers shared by the form submit route and
// publication checks: contact normalization, consent/source capture,
// submission idempotency, single-slot booking claims, content-type
// inventory with missing-binding reports, publication diffs and
// redirect-loop detection. Outbound delivery stays disabled in
// tests: submissions route to the CRM queue, never to a live inbox
// from here.

import { createHash } from "node:crypto";
import { isPublicContent } from "./publication";

export function normalizeEmail(value: string): string {
  return value.trim().toLowerCase();
}

export function normalizePhone(value: string): string {
  const digits = value.replace(/\D/g, "");
  if (digits.length === 11 && digits.startsWith("1")) return "+1" + digits.slice(1);
  if (digits.length === 10) return "+1" + digits;
  return digits ? "+" + digits : "";
}

export function normalizeName(value: string): string {
  return value.trim().replace(/\s+/g, " ").slice(0, 120);
}

export type SubmissionMeta = {
  consent: boolean;
  consentAt: string;
  source: string;
  idempotencyKey: string;
};

/** Consent and source are stored with the submission, not inferred. */
export function submissionMeta(input: {
  values: Record<string, string>;
  idempotencyKey?: string | null;
  referer?: string | null;
  now?: Date;
}): SubmissionMeta {
  const consentRaw = (input.values.consent ?? input.values.Consent ?? "").trim().toLowerCase();
  const consent = ["yes", "true", "on", "1", "agree", "agreed"].includes(consentRaw);
  return {
    consent,
    consentAt: consent ? (input.now ?? new Date()).toISOString() : "",
    source: (input.values.source ?? input.values.utm_source ?? input.referer ?? "website form").trim().slice(0, 200),
    idempotencyKey: (input.idempotencyKey ?? "").trim().slice(0, 200),
  };
}

/**
 * Deterministic submission id for a caller idempotency key, scoped
 * to the form. A retry with the same key resolves to the same row,
 * so one submission creates exactly one CRM record. Without a key
 * the caller mints a fresh id (distinct inquiries stay distinct).
 */
export function idempotentSubmissionId(formId: string, idempotencyKey: string): string | null {
  const key = idempotencyKey.trim();
  if (!key) return null;
  const hash = createHash("sha256").update(formId + "\n" + key).digest("hex").slice(0, 24);
  return "wf-s-idem-" + hash;
}

/* ---------------- booking single-slot claim ---------------- */

export type BookingClaim = { slotId: string; claimantKey: string; timeZone: string; claimedAt: string };

export function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/**
 * Claim one slot. The first claim wins; a racing second request for
 * the same slot is refused, and the same claimant retrying with the
 * same key gets their own claim back (idempotent retry).
 */
export function claimBookingSlot(
  existing: BookingClaim[],
  input: { slotId: string; claimantKey: string; timeZone: string; now?: Date }
): { ok: true; claim: BookingClaim; duplicate: boolean } | { ok: false; error: string } {
  if (!input.slotId.trim() || !input.claimantKey.trim()) return { ok: false, error: "Pick a time slot first." };
  if (!isValidTimeZone(input.timeZone)) return { ok: false, error: "That time zone is not recognized." };
  const held = existing.find((c) => c.slotId === input.slotId);
  if (held) {
    if (held.claimantKey === input.claimantKey) return { ok: true, claim: held, duplicate: true };
    return { ok: false, error: "That time was just booked. Pick another slot." };
  }
  return {
    ok: true,
    duplicate: false,
    claim: { slotId: input.slotId, claimantKey: input.claimantKey, timeZone: input.timeZone, claimedAt: (input.now ?? new Date()).toISOString() },
  };
}

/* ---------------- content-type inventory ---------------- */

export type ContentTypeInventoryEntry = {
  siteId: string;
  typeKey: string;
  archivePath: string;
  detailPattern: string;
  templateVersion: string;
  requiredFields: string[];
  inNavigation: boolean;
  missingBindings: string[];
};

/**
 * Inventory every registered content type (including custom types
 * created after install) and report missing template bindings
 * before publish. A type with no archive or detail template, or a
 * required field with no binding, blocks publish for that type.
 */
export function inventoryContentTypes(
  types: {
    siteId: string;
    typeKey: string;
    slug: string;
    templateVersion?: string;
    requiredFields?: string[];
    boundFields?: string[];
    hasArchiveTemplate?: boolean;
    hasDetailTemplate?: boolean;
    inNavigation?: boolean;
  }[]
): ContentTypeInventoryEntry[] {
  return types.map((t) => {
    const missing: string[] = [];
    if (!t.hasArchiveTemplate) missing.push("archive template");
    if (!t.hasDetailTemplate) missing.push("detail template");
    const bound = new Set(t.boundFields ?? []);
    for (const f of t.requiredFields ?? []) if (!bound.has(f)) missing.push(`field binding: ${f}`);
    return {
      siteId: t.siteId,
      typeKey: t.typeKey,
      archivePath: "/" + t.slug.replace(/^\/+|\/+$/g, ""),
      detailPattern: "/" + t.slug.replace(/^\/+|\/+$/g, "") + "/[slug]",
      templateVersion: t.templateVersion ?? "1",
      requiredFields: t.requiredFields ?? [],
      inNavigation: Boolean(t.inNavigation),
      missingBindings: missing,
    };
  });
}

/** Public surfaces (search, sitemap, llms.txt, feeds) share one rule. */
export function publicEligible(
  item: { status: string; publishAt?: string; unpublishAt?: string },
  now = new Date()
): boolean {
  return isPublicContent(item, now);
}

/* ---------------- publication diff and redirects ---------------- */

export type PublicationSnapshot = {
  routes: string[];
  redirects: { from: string; to: string }[];
  canonicalHost: string;
  robots: string;
};

export type PublicationDiff = {
  addedRoutes: string[];
  removedRoutes: string[];
  addedRedirects: string[];
  removedRedirects: string[];
  canonicalHostChanged: boolean;
  robotsChanged: boolean;
  redirectLoops: string[][];
  brokenInternalLinks: string[];
};

function normPath(p: string): string {
  const clean = ("/" + p.trim()).replace(/\/+/g, "/").replace(/\/$/, "");
  return (clean || "/").toLowerCase();
}

/** Cycles in the redirect graph, each returned as a path list. */
export function findRedirectLoops(redirects: { from: string; to: string }[]): string[][] {
  const next = new Map<string, string>();
  for (const r of redirects) {
    if (/^https?:\/\//i.test(r.to)) continue;
    next.set(normPath(r.from), normPath(r.to));
  }
  const loops: string[][] = [];
  const seenCycles = new Set<string>();
  for (const start of next.keys()) {
    const path: string[] = [];
    const index = new Map<string, number>();
    let cur: string | undefined = start;
    while (cur && next.has(cur) && !index.has(cur)) {
      index.set(cur, path.length);
      path.push(cur);
      cur = next.get(cur);
    }
    if (cur && index.has(cur)) {
      const cycle = path.slice(index.get(cur));
      const key = [...cycle].sort().join("|");
      if (!seenCycles.has(key)) {
        seenCycles.add(key);
        loops.push(cycle);
      }
    }
  }
  return loops;
}

export function publicationDiff(
  before: PublicationSnapshot,
  after: PublicationSnapshot,
  internalLinks: string[] = []
): PublicationDiff {
  const bRoutes = new Set(before.routes.map(normPath));
  const aRoutes = new Set(after.routes.map(normPath));
  const key = (r: { from: string; to: string }) => normPath(r.from) + " -> " + (r.to.startsWith("/") ? normPath(r.to) : r.to);
  const bRed = new Set(before.redirects.map(key));
  const aRed = new Set(after.redirects.map(key));
  const redirectFroms = new Set(after.redirects.map((r) => normPath(r.from)));
  return {
    addedRoutes: [...aRoutes].filter((r) => !bRoutes.has(r)).sort(),
    removedRoutes: [...bRoutes].filter((r) => !aRoutes.has(r)).sort(),
    addedRedirects: [...aRed].filter((r) => !bRed.has(r)).sort(),
    removedRedirects: [...bRed].filter((r) => !aRed.has(r)).sort(),
    canonicalHostChanged: before.canonicalHost !== after.canonicalHost,
    robotsChanged: before.robots !== after.robots,
    redirectLoops: findRedirectLoops(after.redirects),
    brokenInternalLinks: [...new Set(internalLinks.map(normPath))]
      .filter((l) => !aRoutes.has(l) && !redirectFroms.has(l))
      .sort(),
  };
}

// A-plan 25 guard (Dec 20, 2026): lead capture idempotency across
// the CRM inbox. A double submit creates one lead in the right
// business and keeps the first source attribution.

export function leadSubmissionDecision(input: {
  formId: string;
  entity: string;
  idempotencyKey?: string | null;
  email: string;
  consent: boolean;
  source: string;
  existing: { id: string; entity: string; email: string; source: string; idempotencyKey: string }[];
}) {
  const key = (input.idempotencyKey ?? "").trim();
  const email = normalizeEmail(input.email);
  if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    return { ok: false as const, reason: "Add a valid email address." };
  }
  const prior = key
    ? input.existing.find((l) => l.entity === input.entity && l.idempotencyKey === key)
    : undefined;
  if (prior) {
    return {
      ok: true as const,
      duplicate: true,
      leadId: prior.id,
      entity: prior.entity,
      source: prior.source,
      consentRecorded: input.consent,
    };
  }
  const id = idempotentSubmissionId(input.formId, key) ??
    "wf-s-" + createHash("sha256").update(`${input.entity}\n${email}\n${input.source}`).digest("hex").slice(0, 24);
  return {
    ok: true as const,
    duplicate: false,
    leadId: id,
    entity: input.entity,
    source: input.source.trim().slice(0, 200) || "website form",
    consentRecorded: input.consent,
  };
}
