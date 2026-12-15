// Stripe core plumbing (module 13, part 1): client factory + settings.
//
// This file is the ONLY place server code should build a Stripe client.
// Checkout sessions (part 2) and webhooks (part 3) build on these
// functions; see docs/stripe-integration.md for the contract.
//
// Settings live in the local database, in the seeded settings database
// `integrations:stripe-settings` (seed-data/seed.json), the same pattern
// as the Groq key in `meetings:transcription-settings`: one row per
// setting, saved from the Settings page with the normal seed-cell API.
// Keys are NEVER in the repo, NEVER in seed data, and NEVER logged in
// full; maskKey() shows only the first 8 and last 4 characters.
//
// Environment variables win over stored settings when set (and non-empty):
//   STRIPE_SECRET_KEY, STRIPE_PUBLISHABLE_KEY, STRIPE_WEBHOOK_SECRET
// There is no STRIPE_MODE override on purpose: the mode toggle in the
// Settings page is the one place the mode is chosen, so a key pasted into
// the wrong mode is caught by the prefix check instead of silently used.
//
// "Not configured" means: no secret key for the active mode. getClient()
// returns null in that case and never throws on missing keys, so routes
// can call it unconditionally and answer 503 / hide Stripe UI when it
// is null. Nothing in this file charges a card.

import Stripe from "stripe";
import type { ActusDb } from "./db";
import { getDb } from "./db";
import { getIntegrationSecret, migrateLegacyIntegrationSecrets } from "./integration-secrets";

export type StripeMode = "test" | "live";

/** Seeded settings database key (module:sub_key in seed-data/seed.json). */
export const STRIPE_SETTINGS_DB_KEY = "integrations:stripe-settings";

/** API version pinned to the stripe package this repo installs. */
export const STRIPE_API_VERSION = "2026-11-18.endive" as const;

export type StripeSettings = {
  mode: StripeMode;
  publishableKey: string;
  secretKey: string;
  webhookSecret: string;
};

export type StripeConnectionStatus = "not-configured" | "test-ready" | "live-ready";

const EMPTY_SETTINGS: StripeSettings = { mode: "test", publishableKey: "", secretKey: "", webhookSecret: "" };

// Row ids in the integrations:stripe-settings seed database.
const ROW_MODE = "st1";
const ROW_PUBLISHABLE_KEY = "st2";
const ROW_SECRET_KEY = "st3";
const ROW_WEBHOOK_SECRET = "st4";

/** Mask a key for display: `sk_test_...4242`. Short/empty values show as dots. */
export function maskKey(key: string): string {
  const k = (key || "").trim();
  if (!k) return "";
  if (k.length <= 12) return "••••";
  return k.slice(0, 8) + "..." + k.slice(-4);
}

/** The mode a Stripe key belongs to, from its prefix; null when unknowable. */
export function keyMode(key: string): StripeMode | null {
  const k = (key || "").trim();
  if (k.startsWith("sk_test_") || k.startsWith("rk_test_") || k.startsWith("pk_test_")) return "test";
  if (k.startsWith("sk_live_") || k.startsWith("rk_live_") || k.startsWith("pk_live_")) return "live";
  return null;
}

/** True when the key is usable in this mode (unknown prefixes pass: the
 *  key may be a restricted key or a future format we cannot classify). */
export function keyMatchesMode(key: string, mode: StripeMode): boolean {
  const km = keyMode(key);
  return km === null || km === mode;
}

/** Read the stored settings from the local database. Missing database,
 *  missing table, or missing rows all yield empty defaults (mode test,
 *  keys empty): never throws, so callers can always fall back to
 *  "not configured". */
export async function readStoredSettings(db?: ActusDb): Promise<StripeSettings> {
  try {
    const conn = db ?? getDb();
    await migrateLegacyIntegrationSecrets(conn);
    const rows = (await conn
      .prepare("SELECT id, cells FROM seed_rows WHERE db_key = ?")
      .all(STRIPE_SETTINGS_DB_KEY)) as { id: string; cells: string }[];
    const byId = new Map<string, string>();
    for (const r of rows) {
      const cells = JSON.parse(r.cells) as unknown[];
      byId.set(r.id, typeof cells[2] === "string" ? cells[2] : "");
    }
    const modeRaw = (byId.get(ROW_MODE) || "test").trim().toLowerCase();
    // Secret and webhook keys live only in the encrypted store
    // (audit Batch 1); the settings cells stay blank.
    const entityRow = rows.find((r) => r.id === ROW_SECRET_KEY);
    const entityCells = entityRow ? (JSON.parse(entityRow.cells) as unknown[]) : [];
    const entity = String(entityCells[4] ?? "Entity 1") || "Entity 1";
    return {
      mode: modeRaw === "live" ? "live" : "test",
      publishableKey: (byId.get(ROW_PUBLISHABLE_KEY) || "").trim(),
      secretKey: await getIntegrationSecret(conn, { entity, provider: "stripe", name: "secret-key" }),
      webhookSecret: await getIntegrationSecret(conn, { entity, provider: "stripe", name: "webhook-secret" }),
    };
  } catch {
    return { ...EMPTY_SETTINGS };
  }
}

/** Stored settings with environment-variable overrides applied. A set,
 *  non-empty env var wins over the stored value for that one key. */
export async function resolveSettings(db?: ActusDb): Promise<StripeSettings> {
  const stored = await readStoredSettings(db);
  const env = (name: string): string => (process.env[name] || "").trim();
  return {
    mode: stored.mode,
    publishableKey: env("STRIPE_PUBLISHABLE_KEY") || stored.publishableKey,
    secretKey: env("STRIPE_SECRET_KEY") || stored.secretKey,
    webhookSecret: env("STRIPE_WEBHOOK_SECRET") || stored.webhookSecret,
  };
}

/** Active mode: test unless the stored mode is live. Defaults to test. */
export async function getMode(db?: ActusDb): Promise<StripeMode> {
  return (await resolveSettings(db)).mode;
}

export type StripeKeySource = "env" | "stored" | "none";

/** Where each key comes from, without ever returning a key value. This
 *  is the single source of truth for Stripe setup (Dec 11, 2026, Batch
 *  4): the Settings page used to read only the stored cells, so keys
 *  supplied through the environment showed "Not set yet" there while
 *  the invoice panel, which reads the resolved settings, said "Stripe
 *  is set up in Test mode". Every surface now reads this description:
 *  configured is true only when a secret key is present for the active
 *  mode, and each key says whether it came from the environment, the
 *  stored settings, or nowhere. */
export type StripeStatus = {
  configured: boolean;
  status: StripeConnectionStatus;
  /** One human label for every surface (card, table, settings), so
   * they can never disagree: "Test mode ready", "Live mode ready",
   * or "Not configured". */
  statusLabel: string;
  mode: StripeMode;
  publishableKey: StripeKeySource;
  secretKey: StripeKeySource;
  webhookSecret: StripeKeySource;
  /** The secret key's prefix disagrees with the active mode. */
  secretKeyWrongMode: boolean;
  /** The publishable key's prefix disagrees with the active mode. */
  publishableKeyWrongMode: boolean;
  /** Mode each key's prefix belongs to, or null when unknowable. The
   *  mode is safe to report; the key value itself never leaves the
   *  server. */
  secretKeyMode: StripeMode | null;
  publishableKeyMode: StripeMode | null;
};

export function stripeStatusLabel(status: StripeConnectionStatus): string {
  if (status === "test-ready") return "Test mode ready";
  if (status === "live-ready") return "Live mode ready";
  return "Not configured";
}

export async function describeSettings(db?: ActusDb): Promise<StripeStatus> {
  const stored = await readStoredSettings(db);
  const env = (name: string): string => (process.env[name] || "").trim();
  const source = (envValue: string, storedValue: string): StripeKeySource =>
    envValue ? "env" : storedValue ? "stored" : "none";
  const resolved = await resolveSettings(db);
  const secretKm = keyMode(resolved.secretKey);
  const pubKm = keyMode(resolved.publishableKey);
  const connectionStatus = await getConnectionStatus(resolved);
  return {
    configured: await isConfigured(resolved),
    status: connectionStatus,
    statusLabel: stripeStatusLabel(connectionStatus),
    mode: resolved.mode,
    publishableKey: source(env("STRIPE_PUBLISHABLE_KEY"), stored.publishableKey),
    secretKey: source(env("STRIPE_SECRET_KEY"), stored.secretKey),
    webhookSecret: source(env("STRIPE_WEBHOOK_SECRET"), stored.webhookSecret),
    secretKeyWrongMode: !!resolved.secretKey && secretKm !== null && secretKm !== resolved.mode,
    publishableKeyWrongMode: !!resolved.publishableKey && pubKm !== null && pubKm !== resolved.mode,
    secretKeyMode: secretKm,
    publishableKeyMode: pubKm,
  };
}

/** True only when a secret key is present for the active mode. A key whose
 *  prefix says it belongs to the other mode does NOT count: a live key
 *  pasted while the mode is test must not silently become usable. */
export async function isConfigured(settings?: StripeSettings): Promise<boolean> {
  const s = settings ?? (await resolveSettings());
  return !!s.secretKey && keyMatchesMode(s.secretKey, s.mode);
}

export async function getConnectionStatus(settings?: StripeSettings): Promise<StripeConnectionStatus> {
  const s = settings ?? (await resolveSettings());
  if (!(await isConfigured(s))) return "not-configured";
  return s.mode === "live" ? "live-ready" : "test-ready";
}

// One cached client per secret key: building a Stripe client is cheap,
// but reusing one avoids re-reading settings on every call. The cache
// keys on the secret itself, so rotating the key builds a fresh client.
let cachedClient: { key: string; client: Stripe } | null = null;

/** The Stripe client for the active mode, or null when not configured.
 *  Never throws on missing keys: callers check for null and treat it as
 *  "Stripe is not set up yet". */
export async function getClient(db?: ActusDb): Promise<Stripe | null> {
  const settings = await resolveSettings(db);
  if (!(await isConfigured(settings))) return null;
  if (cachedClient && cachedClient.key === settings.secretKey) return cachedClient.client;
  try {
    const client = new Stripe(settings.secretKey, { apiVersion: STRIPE_API_VERSION });
    cachedClient = { key: settings.secretKey, client };
    return client;
  } catch {
    return null;
  }
}

/** Publishable key for the active mode (empty when none is stored). Safe
 *  to send to the browser: publishable keys are public by design. The
 *  Checkout worker should serve this from its own API route, never the
 *  secret key. */
export async function getPublishableKey(db?: ActusDb): Promise<string> {
  return (await resolveSettings(db)).publishableKey;
}

/** Webhook signing secret for the active mode, or null when none is
 *  stored. The webhook worker (part 3) needs this to verify signatures. */
export async function getWebhookSecret(db?: ActusDb): Promise<string | null> {
  const secret = (await resolveSettings(db)).webhookSecret;
  return secret ? secret : null;
}
