// Token encryption for social connections (LinkedIn + Facebook).
//
// OAuth tokens are stored in the social_connections table ENCRYPTED, never
// in plain text. AES-256-GCM via node:crypto only; no new dependency.
//
// Key resolution:
//   1. ACTUS_SOCIAL_KEY env var, base64 of exactly 32 bytes. This is
//      the only supported key in production.
//   2. Local dev only (NODE_ENV != "production"): an ephemeral
//      in-memory key, generated once per process, with a loud console
//      warning. Tokens encrypted with it DO NOT survive a restart:
//      the app will fail to decrypt them after a restart and the user
//      must reconnect each account (a minute per network). That is the
//      price of never writing a key to disk: no auto-generated key
//      file, no silent persistence. Set ACTUS_SOCIAL_KEY in dev too if
//      reconnecting after every restart gets old.
//
// Production fails fast: when NODE_ENV is "production" and the env var
// is unset or malformed, every encrypt/decrypt throws a clear error
// naming ACTUS_SOCIAL_KEY instead of silently encrypting with a key
// that cannot be recovered. If the key is lost, stored tokens CANNOT
// be decrypted. That is by design: the user simply reconnects each
// account. Never log a token, and never return one from an API route;
// routes only ever decrypt in memory to call the network.
//
// Setup preflight (GET /api/social/key-status): getSocialKeyStatus()
// reports whether a persistent key is configured and whether the app
// is currently on the ephemeral dev key. The connect routes refuse a
// new connection while the key is ephemeral, so nobody stores a token
// that will not survive a restart. generateSocialKey() mints a fresh
// persistent key for the admin to save in .env.local; the app never
// writes it to disk and never logs it.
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
  const raw = process.env.ACTUS_SOCIAL_KEY;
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
      "ACTUS_SOCIAL_KEY is not set (or is not base64 of exactly 32 bytes). " +
        "Set it in the production environment: generate one with `node -e \"console.log(require('node:crypto').randomBytes(32).toString('base64'))\"` " +
        "and store it as ACTUS_SOCIAL_KEY. Social tokens cannot be encrypted or decrypted without it."
    );
  }
  if (!ephemeralKey) {
    ephemeralKey = crypto.randomBytes(KEY_BYTES);
  }
  if (!ephemeralWarned) {
    ephemeralWarned = true;
    console.warn(
      "[social-crypto] ACTUS_SOCIAL_KEY is not set. Using an ephemeral in-memory key: " +
        "social tokens encrypted now will NOT survive a restart, and every connected account will need reconnecting. " +
        "Set ACTUS_SOCIAL_KEY (base64, 32 bytes) to keep tokens across restarts."
    );
  }
  return ephemeralKey;
}

export type SocialKeyStatus = {
  // True when ACTUS_SOCIAL_KEY holds base64 of exactly 32 bytes.
  configured: boolean;
  // True when the app is running on the ephemeral in-memory dev key:
  // no env key, and not production. Tokens encrypted under it do not
  // survive a restart. In production with no key there is no fallback
  // at all, so ephemeral is false and configured is false.
  ephemeral: boolean;
};

export function getSocialKeyStatus(): SocialKeyStatus {
  const configured = keyFromEnv() !== null;
  const ephemeral = !configured && process.env.NODE_ENV !== "production";
  return { configured, ephemeral };
}

// Mint a fresh persistent 32-byte key, base64 encoded, for the admin to
// save as ACTUS_SOCIAL_KEY in .env.local. The caller displays it once;
// this function never writes it anywhere and never logs it.
export function generateSocialKey(): string {
  return crypto.randomBytes(KEY_BYTES).toString("base64");
}

export function encryptToken(plaintext: string): string {
  const key = getKey();
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  if (tag.length !== TAG_BYTES) throw new Error("Unexpected auth tag length");
  return Buffer.concat([iv, tag, ciphertext]).toString("base64");
}

export function decryptToken(ciphertext: string): string {
  const key = getKey();
  const buf = Buffer.from(ciphertext, "base64");
  if (buf.length < IV_BYTES + TAG_BYTES) throw new Error("Stored token is too short to decrypt");
  const iv = buf.subarray(0, IV_BYTES);
  const tag = buf.subarray(IV_BYTES, IV_BYTES + TAG_BYTES);
  const data = buf.subarray(IV_BYTES + TAG_BYTES);
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
}
