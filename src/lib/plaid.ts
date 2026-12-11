// Plaid bank feed (Dec 10, 2026, Sandbox only).
//
// A customer brings their own Plaid account and keys: the client_id
// and Sandbox secret are entered in the app under Accounting, Bank
// feeds, stored encrypted per company (see src/lib/plaid-store.ts),
// and never leave the server except in Plaid API calls. Plaid Link
// runs in the browser with a short-lived link_token the server mints;
// the bank login happens inside Link, so Actus never sees the bank
// password. The access token Plaid returns is stored encrypted and
// scoped to one entity.
//
// This build is Sandbox only: every call goes to
// https://sandbox.plaid.com with the Sandbox secret. Production is a
// later step, after the Plaid production application is approved; there
// is no Production path in this code on purpose.
//
// Uses the official Plaid Node SDK (the `plaid` package, legacy entry
// point `plaid/legacy`: Configuration + PlaidApi). Version 51 rewrote
// the client around resource namespaces, but the legacy entry point is
// still bundled, still supported, and matches Plaid's own docs
// examples verbatim, so the integration uses it. The wrapper below
// takes a small structural client interface, so tests can pass a fake
// client instead of calling Plaid.
//
// Webhook verification uses node:crypto only, no new dependency:
// Plaid signs webhooks with an ES256 JWT in the Plaid-Verification
// header. Verification decodes the header (alg must be ES256), fetches
// the public key for the kid from /webhook_verification_key/get,
// verifies the signature, rejects anything with an iat older than 5
// minutes, and compares the request_body_sha256 claim against the
// SHA-256 of the raw body in constant time. The raw body must be
// hashed exactly as Plaid sent it: re-serializing the parsed JSON
// breaks the match, so the route reads the body as text first.

import crypto from "node:crypto";
import {
  Configuration,
  PlaidApi,
  PlaidEnvironments,
  Products,
  CountryCode,
} from "plaid/legacy";
import type {
  AccountsGetResponse,
  ItemGetResponse,
  ItemPublicTokenExchangeResponse,
  LinkTokenCreateResponse,
  TransactionsSyncResponse,
  WebhookVerificationKeyGetResponse,
} from "plaid/legacy";

export const PLAID_ENVIRONMENT = "sandbox";
export const PLAID_LINK_DAYS_REQUESTED = 90;
export const PLAID_SYNC_PAGE_SIZE = 250;
export const PLAID_WEBHOOK_MAX_AGE_SECONDS = 300;

export type PlaidCredentials = {
  clientId: string;
  secret: string;
};

/** The small surface of the Plaid client this file uses. The real
 *  PlaidApi satisfies it structurally; tests pass a fake. */
export interface PlaidClientLike {
  linkTokenCreate(request: Record<string, unknown>): Promise<{ data: LinkTokenCreateResponse }>;
  itemPublicTokenExchange(request: Record<string, unknown>): Promise<{ data: ItemPublicTokenExchangeResponse }>;
  accountsGet(request: Record<string, unknown>): Promise<{ data: AccountsGetResponse }>;
  transactionsSync(request: Record<string, unknown>): Promise<{ data: TransactionsSyncResponse }>;
  itemGet(request: Record<string, unknown>): Promise<{ data: ItemGetResponse }>;
  itemRemove(request: Record<string, unknown>): Promise<{ data: Record<string, unknown> }>;
  webhookVerificationKeyGet(request: Record<string, unknown>): Promise<{ data: WebhookVerificationKeyGetResponse }>;
}

/** Build a Sandbox Plaid client from decrypted settings. The client
 *  holds the secret in memory only; callers must never log the client
 *  or the settings. */
export function createPlaidClient(credentials: PlaidCredentials): PlaidClientLike {
  const configuration = new Configuration({
    basePath: PlaidEnvironments.sandbox,
    baseOptions: {
      headers: {
        "PLAID-CLIENT-ID": credentials.clientId,
        "PLAID-SECRET": credentials.secret,
      },
    },
  });
  // The real SDK client satisfies this interface at runtime: every
  // method above is called with exactly the request shape it expects.
  // The cast keeps the narrow interface (mocks in tests only need to
  // implement these seven methods) without dragging the SDK's full
  // Axios types through every caller.
  return new PlaidApi(configuration) as unknown as PlaidClientLike;
}

/** The public webhook receiver URL, when the install has a public
 *  base URL. Local dev (localhost) gets no webhook URL: Plaid cannot
 *  reach a laptop, so the receiver only fires on a hosted deploy and
 *  local installs sync with Sync now. */
export function plaidWebhookUrl(): string | undefined {
  const base = (process.env.PLAID_WEBHOOK_BASE_URL || process.env.SOCIAL_BASE_URL || "http://localhost:3000")
    .trim()
    .replace(/\/+$/, "");
  if (!base.startsWith("https://")) return undefined;
  if (base.includes("localhost") || base.includes("127.0.0.1")) return undefined;
  return base + "/api/plaid/webhook";
}

export type LinkTokenOptions = {
  entity: string;
  // When set, the token opens Link in update mode for this Item instead
  // of creating a new one (reconnect after ITEM_LOGIN_REQUIRED).
  accessToken?: string;
};

/** Mint a short-lived link_token for Plaid Link. Products: transactions
 *  only. History: 90 days. */
export async function createLinkToken(
  client: PlaidClientLike,
  opts: LinkTokenOptions
): Promise<string> {
  const request: Record<string, unknown> = {
    user: { client_user_id: opts.entity },
    client_name: "Actus ERP",
    products: [Products.Transactions],
    country_codes: [CountryCode.Us],
    language: "en",
    transactions: { days_requested: PLAID_LINK_DAYS_REQUESTED },
  };
  const webhook = plaidWebhookUrl();
  if (webhook) request.webhook = webhook;
  if (opts.accessToken) request.access_token = opts.accessToken;
  const { data } = await client.linkTokenCreate(request);
  if (!data.link_token) throw new Error("Plaid did not return a link token.");
  return data.link_token;
}

/** Exchange a Link public_token for a long-lived access_token and the
 *  item_id. The caller stores both encrypted; neither is returned to
 *  the browser. */
export async function exchangePublicToken(
  client: PlaidClientLike,
  publicToken: string
): Promise<{ accessToken: string; itemId: string }> {
  if (!publicToken || !publicToken.trim()) throw new Error("Missing public token.");
  const { data } = await client.itemPublicTokenExchange({ public_token: publicToken.trim() });
  if (!data.access_token || !data.item_id) {
    throw new Error("Plaid did not return an access token for that bank.");
  }
  return { accessToken: data.access_token, itemId: data.item_id };
}

export type PlaidAccount = {
  id: string;
  name: string;
  mask: string | null;
  type: string;
  subtype: string | null;
  balanceCurrent: number | null;
  balanceAvailable: number | null;
  currency: string | null;
};

/** Fetch the accounts on an Item, with current and available balances. */
export async function fetchPlaidAccounts(
  client: PlaidClientLike,
  accessToken: string
): Promise<PlaidAccount[]> {
  const { data } = await client.accountsGet({ access_token: accessToken });
  return (data.accounts || []).map((a) => ({
    id: String(a.account_id || ""),
    name: String(a.name || "Plaid account"),
    mask: a.mask ? String(a.mask) : null,
    type: String(a.type || ""),
    subtype: a.subtype ? String(a.subtype) : null,
    balanceCurrent: typeof a.balances?.current === "number" ? a.balances.current : null,
    balanceAvailable: typeof a.balances?.available === "number" ? a.balances.available : null,
    currency: a.balances?.iso_currency_code ? String(a.balances.iso_currency_code) : null,
  }));
}

export type PlaidItemStatus = {
  itemId: string;
  institutionId: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  lastSuccessfulUpdate: string | null;
  lastFailedUpdate: string | null;
};

/** Read an Item and its status. errorCode is set when Plaid reports
 *  the Item broken (for example ITEM_LOGIN_REQUIRED, which means the
 *  bank login changed and the user must reconnect in update mode). */
export async function fetchItemStatus(
  client: PlaidClientLike,
  accessToken: string
): Promise<PlaidItemStatus> {
  let data: Awaited<ReturnType<PlaidClientLike["itemGet"]>>["data"];
  try {
    ({ data } = await client.itemGet({ access_token: accessToken }));
  } catch (err) {
    // Plaid answers a broken Item by throwing: the error carries the
    // code (ITEM_LOGIN_REQUIRED and friends) in response.data. Surface
    // it so the status page can offer a reconnect. A failure with no
    // Plaid error shape (network down, timeout) still throws, and the
    // caller falls back to the stored state.
    const e = err as { response?: { data?: Record<string, unknown> } };
    const code = e?.response?.data?.error_code;
    if (typeof code !== "string") throw err;
    const message = e.response?.data?.error_message;
    return {
      itemId: "",
      institutionId: null,
      errorCode: code,
      errorMessage: typeof message === "string" ? message : null,
      lastSuccessfulUpdate: null,
      lastFailedUpdate: null,
    };
  }
  const item = data.item as unknown as Record<string, unknown> | undefined;
  const status = (data.status as unknown as Record<string, unknown> | undefined) || {};
  const txStatus = (status.transactions as Record<string, unknown> | undefined) || {};
  const err = (item?.error as unknown as Record<string, unknown> | null | undefined) || null;
  return {
    itemId: String(item?.item_id || ""),
    institutionId: item?.institution_id ? String(item.institution_id) : null,
    errorCode: err?.error_code ? String(err.error_code) : null,
    errorMessage: err?.error_message ? String(err.error_message) : null,
    lastSuccessfulUpdate: txStatus.last_successful_update ? String(txStatus.last_successful_update) : null,
    lastFailedUpdate: txStatus.last_failed_update ? String(txStatus.last_failed_update) : null,
  };
}

/** Remove an Item at Plaid. The caller deletes the stored token after
 *  this returns; a failure here must not block the local disconnect. */
export async function removePlaidItem(client: PlaidClientLike, accessToken: string): Promise<void> {
  await client.itemRemove({ access_token: accessToken });
}

export type PlaidSyncTransaction = {
  transactionId: string;
  accountId: string;
  date: string;
  name: string;
  merchantName: string | null;
  amount: number;
  pending: boolean;
};

export type PlaidSyncPage = {
  added: PlaidSyncTransaction[];
  modified: PlaidSyncTransaction[];
  removedIds: string[];
  nextCursor: string;
  hasMore: boolean;
};

/** One page of /transactions/sync. The caller loops while hasMore,
 *  passing nextCursor back in, and persists nextCursor when the loop
 *  finishes so the next sync resumes where this one stopped. */
export async function syncPlaidTransactions(
  client: PlaidClientLike,
  accessToken: string,
  cursor: string | null
): Promise<PlaidSyncPage> {
  const request: Record<string, unknown> = {
    access_token: accessToken,
    count: PLAID_SYNC_PAGE_SIZE,
  };
  if (cursor) request.cursor = cursor;
  const { data } = await client.transactionsSync(request);
  const toTxn = (t: Record<string, unknown>): PlaidSyncTransaction => ({
    transactionId: String(t.transaction_id || ""),
    accountId: String(t.account_id || ""),
    date: String(t.date || ""),
    name: String(t.name || ""),
    merchantName: t.merchant_name ? String(t.merchant_name) : null,
    amount: typeof t.amount === "number" ? t.amount : Number(t.amount) || 0,
    pending: !!t.pending,
  });
  return {
    added: (((data.added as unknown) as Record<string, unknown>[]) || []).map(toTxn),
    modified: (((data.modified as unknown) as Record<string, unknown>[]) || []).map(toTxn),
    removedIds: (((data.removed as unknown) as Record<string, unknown>[]) || []).map((r) => String(r.transaction_id || "")),
    nextCursor: String(data.next_cursor || ""),
    hasMore: !!data.has_more,
  };
}

export type PlaidMappedTxn = {
  sourceId: string;
  date: string;
  payee: string;
  description: string;
  amount: number;
  pending: boolean;
  accountName: string;
  accountId: string;
};

/** Map Plaid sync rows to feed rows, the same shape the SimpleFIN sync
 *  writes into the inbox. Plaid amounts are positive when money leaves
 *  the account and negative when it enters (Plaid docs, "Data
 *  Definitions"), the opposite of every other feed source: the seed
 *  rows, the CSV import, and SimpleFIN all store money out as negative
 *  and money in as positive ("Positive numbers indicate money being
 *  deposited", SimpleFIN Protocol). The amount is negated here, in the
 *  mapping layer, so every row in the inbox shares one sign and
 *  accepting a Plaid row posts it the right way round. The payee is the
 *  merchant name when Plaid knows it, else the transaction name. */
export function mapPlaidTransactions(
  txns: PlaidSyncTransaction[],
  accountsById: Map<string, PlaidAccount>
): PlaidMappedTxn[] {
  const out: PlaidMappedTxn[] = [];
  for (const t of txns) {
    if (!t.transactionId || !t.date) continue;
    const account = accountsById.get(t.accountId);
    const payee = t.merchantName || t.name || "Plaid transaction";
    out.push({
      sourceId: "pl:" + t.transactionId,
      date: t.date,
      payee,
      description: t.pending ? payee + " (pending)" : payee,
      amount: -(typeof t.amount === "number" ? t.amount : Number(t.amount) || 0),
      pending: t.pending,
      accountName: account ? account.name : "Unknown account",
      accountId: t.accountId,
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Webhook verification
// ---------------------------------------------------------------------------

export type PlaidJwk = {
  kty: string;
  crv: string;
  kid: string;
  x: string;
  y: string;
  expired_at?: number;
};

export type PlaidWebhookClaims = {
  iat: number;
  request_body_sha256: string;
  webhook_type: string;
  webhook_code: string;
  item_id?: string;
};

function base64urlDecode(input: string): Buffer {
  return Buffer.from(input, "base64url");
}

function decodeJwtPart(part: string): Record<string, unknown> {
  return JSON.parse(base64urlDecode(part).toString("utf8")) as Record<string, unknown>;
}

/** Verify a Plaid webhook. rawBody is the request body exactly as
 *  Plaid sent it; verificationHeader is the Plaid-Verification header
 *  value; fetchKey returns the JWK for a kid (the caller caches keys
 *  by kid, Plaid rotates them). Returns the JWT claims on success and
 *  throws a plain message on any failure. Nothing here trusts the
 *  payload: the signature, the 5-minute age, and the body hash all
 *  have to check out first. */
export async function verifyPlaidWebhook(
  rawBody: string,
  verificationHeader: string | null,
  fetchKey: (keyId: string) => Promise<PlaidJwk>,
  nowSeconds: number = Math.floor(Date.now() / 1000)
): Promise<PlaidWebhookClaims> {
  if (!verificationHeader || !verificationHeader.trim()) {
    throw new Error("Missing Plaid-Verification header.");
  }
  const parts = verificationHeader.trim().split(".");
  if (parts.length !== 3) throw new Error("Plaid-Verification is not a JWT.");
  let header: Record<string, unknown>;
  let claims: Record<string, unknown>;
  try {
    header = decodeJwtPart(parts[0]);
    claims = decodeJwtPart(parts[1]);
  } catch {
    throw new Error("Plaid-Verification could not be decoded.");
  }
  if (header.alg !== "ES256") throw new Error("Plaid-Verification uses an unexpected algorithm.");
  const kid = typeof header.kid === "string" && header.kid ? header.kid : "";
  if (!kid) throw new Error("Plaid-Verification has no key id.");
  const jwk = await fetchKey(kid);
  if (!jwk || jwk.kty !== "EC" || jwk.crv !== "P-256" || !jwk.x || !jwk.y) {
    throw new Error("Plaid verification key is not an ES256 P-256 key.");
  }
  if (typeof jwk.expired_at === "number" && jwk.expired_at <= nowSeconds) {
    throw new Error("Plaid verification key has expired.");
  }
  let publicKey: crypto.KeyObject;
  try {
    publicKey = crypto.createPublicKey({ key: jwk as unknown as crypto.JsonWebKey, format: "jwk" });
  } catch {
    throw new Error("Plaid verification key could not be read.");
  }
  const signature = base64urlDecode(parts[2]);
  const signed = parts[0] + "." + parts[1];
  let ok = false;
  try {
    ok = crypto.verify("SHA256", Buffer.from(signed, "utf8"), { key: publicKey, dsaEncoding: "ieee-p1363" }, signature);
  } catch {
    ok = false;
  }
  if (!ok) throw new Error("Plaid-Verification signature did not check out.");
  const iat = typeof claims.iat === "number" ? claims.iat : 0;
  if (!iat) throw new Error("Plaid-Verification has no issued-at time.");
  if (iat > nowSeconds + 60) throw new Error("Plaid-Verification was issued in the future.");
  if (nowSeconds - iat > PLAID_WEBHOOK_MAX_AGE_SECONDS) {
    throw new Error("Plaid-Verification is too old to trust.");
  }
  const claimedHash = typeof claims.request_body_sha256 === "string" ? claims.request_body_sha256 : "";
  if (!claimedHash) throw new Error("Plaid-Verification has no body hash.");
  const actualHash = crypto.createHash("sha256").update(rawBody, "utf8").digest("hex");
  const claimedBuf = Buffer.from(claimedHash, "utf8");
  const actualBuf = Buffer.from(actualHash, "utf8");
  if (claimedBuf.length !== actualBuf.length || !crypto.timingSafeEqual(claimedBuf, actualBuf)) {
    throw new Error("Plaid-Verification body hash does not match the request body.");
  }
  return {
    iat,
    request_body_sha256: claimedHash,
    webhook_type: typeof claims.webhook_type === "string" ? claims.webhook_type : "",
    webhook_code: typeof claims.webhook_code === "string" ? claims.webhook_code : "",
    item_id: typeof claims.item_id === "string" ? claims.item_id : undefined,
  };
}

/** Fetch a verification key from Plaid and shape it into a JWK. The
 *  caller caches the result by kid. */
export async function fetchVerificationKey(
  client: PlaidClientLike,
  keyId: string
): Promise<PlaidJwk> {
  const { data } = await client.webhookVerificationKeyGet({ key_id: keyId });
  const key = (data.key as unknown as Record<string, unknown>) || {};
  return {
    kty: String(key.kty || ""),
    crv: String(key.crv || ""),
    kid: String(key.kid || keyId),
    x: String(key.x || ""),
    y: String(key.y || ""),
    expired_at: typeof key.expired_at === "number" ? key.expired_at : undefined,
  };
}

// The Plaid tables arrive with migration 0009. An install that has not
// run it yet gets a plain instruction instead of a database error.
export function plaidTableError(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  if (/relation .* does not exist|no such table/i.test(message) || (err as { code?: string })?.code === "42P01") {
    return "Plaid is not set up on this install yet. Run npm run db:migrate once, then try again.";
  }
  return message;
}

/** Turn a Plaid client error into a plain message for the UI. The
 *  error code is kept (for example ITEM_LOGIN_REQUIRED) because the
 *  UI uses it to offer a reconnect; no credential is ever in it. */
export function plaidErrorMessage(err: unknown): string {
  const e = err as { response?: { data?: Record<string, unknown> }; message?: string };
  const data = e?.response?.data;
  if (data) {
    const code = typeof data.error_code === "string" ? data.error_code : "";
    const message = typeof data.error_message === "string" ? data.error_message : "";
    if (code && message) return code + ": " + message;
    if (message) return message;
    if (code) return code;
  }
  if (err instanceof Error && err.message) return err.message;
  if (typeof err === "string" && err) return err;
  return "Plaid could not complete that request.";
}
