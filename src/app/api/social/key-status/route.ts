// Social token key preflight: does Actus have a persistent key for
// encrypting LinkedIn and Facebook tokens, or is it on the ephemeral
// in-memory dev key that does not survive a restart?
//
// GET /api/social/key-status returns:
//   { configured, ephemeral, generatedKey, hint }
//
// configured is true when ACTUS_SOCIAL_KEY holds base64 of exactly 32
// bytes. ephemeral is true when the app is running on the ephemeral dev
// key. When the key is not configured, generatedKey holds a freshly
// minted persistent key for the admin to save as ACTUS_SOCIAL_KEY in
// .env.local and restart; it is generated on every call, returned once
// for display, and never written to disk or logged by the app. When the
// key is configured, generatedKey is null: there is nothing to copy.
//
// The connect routes refuse a new connection while the key is
// ephemeral, and name this endpoint in the error, so a token is never
// stored under a key that will be gone after the next restart.

import { jsonResponse } from "@/lib/crm-server";
import { generateSocialKey, getSocialKeyStatus } from "@/lib/social-crypto";

export const dynamic = "force-dynamic";

export async function GET(_request: Request) {
  const { configured, ephemeral } = getSocialKeyStatus();
  return jsonResponse({
    configured,
    ephemeral,
    generatedKey: configured ? null : generateSocialKey(),
    hint: configured
      ? "ACTUS_SOCIAL_KEY is set. Social tokens survive a restart."
      : "ACTUS_SOCIAL_KEY is not set. Save generatedKey as ACTUS_SOCIAL_KEY in .env.local, then restart Actus. Until then, new social connections are refused because their tokens would not survive a restart.",
  });
}
