// Plaid credential encryption (Dec 10, 2026).
//
// Plaid client IDs, Sandbox secrets, and Item access tokens are stored
// in the plaid_settings and plaid_connections tables ENCRYPTED, never
// in plain text. AES-256-GCM via node:crypto only; no new dependency.
// Same shape as the AI key encryption in src/lib/ai-crypto.ts, with
// its own key so a compromised AI key never opens the Plaid tokens
// and vice versa.
//
// Key resolution:
//   1. ACTUS_PLAID_KEY env var, base64 of exactly 32 bytes. This is
//      the only supported key in production.
//   2. Local dev only (NODE_ENV != "production"): an ephemeral
//      in-memory key, generated once per process, with a loud console
//      warning. Credentials encrypted with it DO NOT survive a restart:
//      the app will fail to decrypt them after a restart and the user
//      must re-enter the Plaid keys and reconnect each bank. That is
//      the price of never writing a key to disk: no auto-generated key
//      file, no silent persistence. Set ACTUS_PLAID_KEY in dev too if
//      re-entering keys after every restart gets old.
//
// Production fails fast: when NODE_ENV is "production" and the env var
// is unset or malformed, every encrypt/decrypt throws a clear error
// naming ACTUS_PLAID_KEY instead of silently encrypting with a key
// that cannot be recovered. If the key is lost, stored Plaid
// credentials CANNOT be decrypted. That is by design: the user simply
// re-enters the keys and reconnects. Never log a credential, and
// never return one from an API route; routes only ever decrypt in
// memory to call Plaid.
//
// Wire format: base64( iv (12 bytes) + auth tag (16 bytes) +
// ciphertext ).

import crypto from "node:crypto";

const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;

let ephemeralKey: Buffer | null = null;
let ephemeralWarned = false;

function keyFromEnv(): Buffer | null {
  const raw = process.env.ACTUS_PLAID_KEY;
  if (!raw) return null;
  try {
    const key = Buffer.from(raw.trim(), "base64");
    if (key.length !== KEY_BYTES) return null;
    return key;
  } catch {
    return null;
  }
}

function getKey(): Buffer {
  const envKey = keyFromEnv();
  if (envKey) return envKey;
  if (process.env.NODE_ENV === "production") {
    throw new Error(
      "ACTUS_PLAID_KEY is not set (or is not base64 of exactly 32 bytes). " +
        "Set it in the production environment: generate one with `node -e \"console.log(require('node:crypto').randomBytes(32).toString('base64'))\"` " +
        "and store it as ACTUS_PLAID_KEY. Plaid credentials cannot be encrypted or decrypted without it."
    );
  }
  if (!ephemeralKey) {
    ephemeralKey = crypto.randomBytes(KEY_BYTES);
  }
  if (!ephemeralWarned) {
    ephemeralWarned = true;
    console.warn(
      "[plaid-crypto] ACTUS_PLAID_KEY is not set. Using an ephemeral in-memory key: " +
        "Plaid credentials encrypted now will NOT survive a restart, and every bank will need reconnecting. " +
        "Set ACTUS_PLAID_KEY (base64, 32 bytes) to keep Plaid connections across restarts."
    );
  }
  return ephemeralKey;
}

export type PlaidKeyStatus = {
  // True when ACTUS_PLAID_KEY holds base64 of exactly 32 bytes.
  configured: boolean;
  // True when the app is running on the ephemeral in-memory dev key:
  // no env key, and not production. Credentials encrypted under it do
  // not survive a restart. In production with no key there is no
  // fallback at all, so ephemeral is false and configured is false.
  ephemeral: boolean;
};

export function getPlaidKeyStatus(): PlaidKeyStatus {
  const configured = keyFromEnv() !== null;
  const ephemeral = !configured && process.env.NODE_ENV !== "production";
  return { configured, ephemeral };
}

// Mint a fresh persistent 32-byte key, base64 encoded, for the admin to
// save as ACTUS_PLAID_KEY in .env.local. The caller displays it once;
// this function never writes it anywhere and never logs it.
export function generatePlaidKey(): string {
  return crypto.randomBytes(KEY_BYTES).toString("base64");
}

export function encryptPlaidSecret(plaintext: string): string {
  const key = getKey();
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  if (tag.length !== TAG_BYTES) throw new Error("Unexpected auth tag length");
  return Buffer.concat([iv, tag, ciphertext]).toString("base64");
}

export function decryptPlaidSecret(ciphertext: string): string {
  const key = getKey();
  const buf = Buffer.from(ciphertext, "base64");
  if (buf.length < IV_BYTES + TAG_BYTES) throw new Error("Stored Plaid credential is too short to decrypt");
  const iv = buf.subarray(0, IV_BYTES);
  const tag = buf.subarray(IV_BYTES, IV_BYTES + TAG_BYTES);
  const data = buf.subarray(IV_BYTES + TAG_BYTES);
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
}
