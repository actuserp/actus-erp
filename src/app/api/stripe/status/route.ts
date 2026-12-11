// Stripe setup status (Dec 11, 2026, Batch 4): the single source of
// truth every Stripe surface reads. The Settings page used to read only
// the stored cells, so a key supplied through the environment showed
// "Not set yet" there while the invoice panel said "Stripe is set up in
// Test mode". This route answers from src/lib/stripe.ts resolveSettings
// (stored settings plus environment overrides), the same logic the
// publishable-key route and the Checkout worker use. It never returns a
// key value, only where each key came from.
import { jsonResponse } from "@/lib/crm-server";
import { describeSettings } from "@/lib/stripe";

export const dynamic = "force-dynamic";

export async function GET() {
  const status = await describeSettings();
  return jsonResponse({ ok: true, ...status });
}
