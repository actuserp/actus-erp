// Serve the Stripe publishable key to the browser (module 13, part 2).
//
// The publishable key is public by design; the secret key is NEVER sent
// here (or anywhere else to the browser). The invoice panel uses this
// route to learn whether Stripe is set up and which mode is active, so
// it can say so plainly instead of failing silently. Returns 503 when
// Stripe is not configured: no usable secret key for the active mode.
//
// This route deliberately does NOT import @/lib/stripe: that module
// pulls in the Stripe SDK, and in dev the first request to this route
// paid ~7s compiling it, so every invoice panel opened with "Checking
// Stripe setup…" for ~10s. The settings read below is a plain SQLite
// lookup with the same mode/prefix rules (see src/lib/stripe.ts:
// keyMode/keyMatchesMode), so the route answers in milliseconds on a
// cold dev server too. The client also caches the answer per app load.
import { getDb } from "@/lib/db";
import { jsonResponse } from "@/lib/crm-server";
import { getIntegrationSecret, migrateLegacyIntegrationSecrets } from "@/lib/integration-secrets";

export const dynamic = "force-dynamic";

const STRIPE_SETTINGS_DB_KEY = "integrations:stripe-settings";
const ROW_MODE = "st1";
const ROW_PUBLISHABLE_KEY = "st2";
const ROW_SECRET_KEY = "st3";

function keyMode(key: string): "test" | "live" | null {
  const k = key.trim();
  if (k.startsWith("sk_test_") || k.startsWith("rk_test_") || k.startsWith("pk_test_")) return "test";
  if (k.startsWith("sk_live_") || k.startsWith("rk_live_") || k.startsWith("pk_live_")) return "live";
  return null;
}

export async function GET() {
  const db = getDb();
  const byId = new Map<string, string>();
  try {
    const rows = (await db
      .prepare("SELECT id, cells FROM seed_rows WHERE db_key = ?")
      .all(STRIPE_SETTINGS_DB_KEY)) as { id: string; cells: string }[];
    for (const r of rows) {
      const cells = JSON.parse(r.cells) as unknown[];
      byId.set(r.id, typeof cells[2] === "string" ? cells[2] : "");
    }
  } catch {
    // Missing table or rows: fall through as not configured.
  }
  const env = (name: string): string => (process.env[name] || "").trim();
  const modeRaw = (byId.get(ROW_MODE) || "test").trim().toLowerCase();
  const mode = modeRaw === "live" ? "live" : "test";
  const publishableKey = env("STRIPE_PUBLISHABLE_KEY") || (byId.get(ROW_PUBLISHABLE_KEY) || "").trim();
  // Audit Batch 1: the secret key lives in the encrypted store; the
  // settings cell stays blank. Migrate any legacy plaintext first.
  let storedSecret = "";
  try {
    await migrateLegacyIntegrationSecrets(db);
    storedSecret = (await getIntegrationSecret(db, { entity: "Entity 1", provider: "stripe", name: "secret-key" })) || "";
  } catch { /* not configured */ }
  const secretKey = env("STRIPE_SECRET_KEY") || storedSecret || (byId.get(ROW_SECRET_KEY) || "").trim();
  // A key whose prefix says it belongs to the other mode does NOT count:
  // a live key pasted while the mode is test must not silently become usable.
  const km = keyMode(secretKey);
  const configured = !!secretKey && (km === null || km === mode);
  if (!configured) {
    return jsonResponse(
      { error: "Stripe is not set up yet. Add a secret key in Settings > Stripe settings." },
      503
    );
  }
  return jsonResponse({ publishableKey, mode });
}
