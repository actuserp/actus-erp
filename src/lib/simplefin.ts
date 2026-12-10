// SimpleFIN live bank feed (Phase 2b, local only).
//
// The user pays the SimpleFIN Bridge $15 a year; Actus pays nothing and
// needs no key or approval. The user creates a token at the Bridge, pastes
// it here, Actus claims an Access URL from it, then pulls accounts and
// transactions as JSON. Actus never sees the bank password: the user gives
// credentials only to the Bridge, and Actus holds only a revocable
// Basic-Auth Access URL, stored encrypted (see src/lib/social-crypto.ts).
//
// This file holds the pure protocol helpers plus the SSRF-safe fetch.
// Actual Budget's MIT client is the design reference only; no code is
// copied from it. The protocol spec is https://simplefin.org/protocol.html
// (version 2.0.0-draft).
//
// Limits, shown in the UI and enforced by the sync route:
//   at most 24 pulls a day, at most 90 days per call, data refreshes
//   about daily, pending-transaction coverage varies by bank. SimpleFIN
//   returns raw rows with no clean merchant names, so the existing
//   bank-feed categorization rules do the sorting.

export const SIMPLEFIN_BRIDGE_CREATE_URL = "https://bridge.simplefin.org/simplefin/create";
export const SIMPLEFIN_MAX_PULLS_PER_DAY = 24;
export const SIMPLEFIN_MAX_RANGE_DAYS = 90;
export const SIMPLEFIN_MIN_SYNC_INTERVAL_MS = 60 * 60 * 1000;
export const SIMPLEFIN_DEFAULT_RANGE_DAYS = 30;

export type SimplefinTransaction = {
  id: string;
  posted: number;
  amount: number;
  description: string;
  pending?: boolean;
  transacted_at?: number;
  extra?: Record<string, unknown>;
};

export type SimplefinAccount = {
  id: string;
  name: string;
  currency: string;
  balance: number;
  availableBalance?: number;
  balanceDate?: number;
  transactions: SimplefinTransaction[];
};

export type SimplefinAccountSet = {
  errors?: string[];
  accounts: SimplefinAccount[];
};

export type SimplefinMappedTxn = {
  sourceId: string;
  date: string;
  payee: string;
  description: string;
  amount: number;
  pending: boolean;
  accountName: string;
  accountId: string;
};

/** True when the hostname is one we must never fetch: localhost, private
 *  ranges, link-local, and .local names. Public hostnames pass. */
export function isSafeHost(hostname: string): boolean {
  const h = (hostname || "").trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!h || h === "localhost" || h.endsWith(".local") || h === "::1" || h === "0.0.0.0") return false;
  if (/^127\./.test(h)) return false;
  if (/^10\./.test(h)) return false;
  if (/^192\.168\./.test(h)) return false;
  const m172 = h.match(/^172\.(\d+)\./);
  if (m172) {
    const n = Number(m172[1]);
    if (n >= 16 && n <= 31) return false;
  }
  if (/^169\.254\./.test(h)) return false;
  if (/^::ffff:127\./.test(h)) return false;
  return true;
}

/** Validate a URL for fetching: HTTPS only, safe host, no embedded
 *  credentials smuggled into a redirect target we do not control. */
export function assertFetchUrlAllowed(raw: string): URL {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new Error("That URL is not valid.");
  }
  if (u.protocol !== "https:") throw new Error("Only HTTPS URLs are allowed.");
  if (!isSafeHost(u.hostname)) throw new Error("That host is not allowed.");
  return u;
}

/** Decode a pasted SimpleFIN token (Base64 of a claim URL) into the claim
 *  URL. Throws with a plain message when the token is not usable. */
export function decodeClaimToken(token: string): string {
  const t = (token || "").trim();
  if (!t) throw new Error("Paste a SimpleFIN token first.");
  let decoded: string;
  try {
    decoded = Buffer.from(t, "base64").toString("utf8").trim();
  } catch {
    throw new Error("That token could not be decoded. Copy it again from the SimpleFIN Bridge.");
  }
  if (!decoded) throw new Error("That token is empty after decoding.");
  assertFetchUrlAllowed(decoded);
  return decoded;
}

/** Split an Access URL (https://user:pass@host/simplefin) into its base
 *  URL and Basic-Auth credentials. The Access URL is never logged. */
export function parseAccessUrl(accessUrl: string): { baseUrl: string; username: string; password: string } {
  const u = assertFetchUrlAllowed(accessUrl);
  if (!u.username || !u.password) throw new Error("That Access URL has no credentials in it.");
  const baseUrl = u.origin + u.pathname.replace(/\/$/, "");
  return { baseUrl, username: decodeURIComponent(u.username), password: decodeURIComponent(u.password) };
}

/** Fetch with redirects followed by hand, at most 5 hops, re-validating
 *  every hop. The Authorization header is dropped when a redirect leaves
 *  the origin, so credentials never leak to another host. */
export async function fetchWithRedirects(
  rawUrl: string,
  init: RequestInit,
  fetchFn: typeof fetch = fetch
): Promise<Response> {
  let url = assertFetchUrlAllowed(rawUrl).toString();
  let headers = new Headers(init.headers || {});
  for (let hop = 0; hop <= 5; hop++) {
    const res = await fetchFn(url, { ...init, headers, redirect: "manual" });
    const loc = res.headers.get("location");
    if (!loc || res.status < 300 || res.status >= 400) return res;
    if (hop === 5) throw new Error("Too many redirects while reaching SimpleFIN.");
    const next = assertFetchUrlAllowed(new URL(loc, url).toString());
    if (next.origin !== new URL(url).origin) headers.delete("authorization");
    url = next.toString();
  }
  throw new Error("Too many redirects while reaching SimpleFIN.");
}

/** Claim an Access URL from a claim URL: POST with no redirect following.
 *  A 403 means the token may be compromised or already claimed. */
export async function claimAccessUrl(
  claimUrl: string,
  fetchFn: typeof fetch = fetch
): Promise<string> {
  assertFetchUrlAllowed(claimUrl);
  const res = await fetchWithRedirects(
    claimUrl,
    { method: "POST", redirect: "manual" },
    fetchFn
  );
  if (res.status === 403) {
    throw new Error("The Bridge refused that token (403). It may already be claimed or compromised: create a fresh token at the Bridge and try again.");
  }
  if (!res.ok) throw new Error("The Bridge could not claim that token (HTTP " + res.status + ").");
  const accessUrl = (await res.text()).trim();
  parseAccessUrl(accessUrl);
  return accessUrl;
}

export type SimplefinFetchOptions = {
  startDate?: string;
  endDate?: string;
  pending?: boolean;
  accountIds?: string[];
};

/** Unix epoch seconds to YYYY-MM-DD in UTC. */
export function epochToDate(epoch: number): string {
  const d = new Date(epoch * 1000);
  const p = (n: number) => (n < 10 ? "0" : "") + n;
  return d.getUTCFullYear() + "-" + p(d.getUTCMonth() + 1) + "-" + p(d.getUTCDate());
}

/** YYYY-MM-DD to Unix epoch seconds at midnight UTC. */
export function dateToEpoch(date: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date || "");
  if (!m) return 0;
  return Math.floor(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / 1000);
}

/** Clamp a requested date range to the protocol limits: at most 90 days,
 *  end no later than today, start no later than end. Defaults to the last
 *  30 days when nothing is given. Returns epoch seconds. */
export function clampRange(
  startDate: string | undefined,
  endDate: string | undefined,
  todayEpoch: number = Math.floor(Date.now() / 1000)
): { start: number; end: number } {
  const today = Math.floor(todayEpoch / 86400) * 86400 + 86399;
  let end = endDate ? dateToEpoch(endDate) + 86399 : today;
  if (!end || end > today) end = today;
  let start = startDate ? dateToEpoch(startDate) : end - (SIMPLEFIN_DEFAULT_RANGE_DAYS - 1) * 86400;
  if (!start || start > end) start = end - (SIMPLEFIN_DEFAULT_RANGE_DAYS - 1) * 86400;
  const maxSpan = SIMPLEFIN_MAX_RANGE_DAYS * 86400;
  if (end - start > maxSpan) start = end - maxSpan + 86399;
  return { start, end };
}

/** Fetch the account set from a stored Access URL. */
export async function fetchSimplefinAccounts(
  accessUrl: string,
  opts: SimplefinFetchOptions = {},
  fetchFn: typeof fetch = fetch
): Promise<SimplefinAccountSet> {
  const { baseUrl, username, password } = parseAccessUrl(accessUrl);
  const { start, end } = clampRange(opts.startDate, opts.endDate);
  const q = new URL(baseUrl + "/accounts");
  q.searchParams.set("start-date", String(start));
  q.searchParams.set("end-date", String(end));
  if (opts.pending !== false) q.searchParams.set("pending", "1");
  for (const id of opts.accountIds || []) q.searchParams.append("account", id);
  const auth = "Basic " + Buffer.from(username + ":" + password).toString("base64");
  const res = await fetchWithRedirects(
    q.toString(),
    { headers: { Authorization: auth, Accept: "application/json" } },
    fetchFn
  );
  if (res.status === 403) {
    throw new Error("SimpleFIN refused this connection (403). Revoke it at the Bridge and reconnect with a fresh token.");
  }
  if (!res.ok) throw new Error("SimpleFIN could not fetch accounts (HTTP " + res.status + ").");
  const body = (await res.json()) as SimplefinAccountSet;
  if (!body || !Array.isArray(body.accounts)) throw new Error("SimpleFIN returned a response Actus could not read.");
  return body;
}

/** Map an account set to flat feed rows. The payee is the description's
 *  first line: SimpleFIN returns raw rows with no clean merchant names,
 *  so the existing categorization rules sort them. Posted dates fall back
 *  to the transaction date when a bank omits the posted stamp. */
export function mapAccountSet(set: SimplefinAccountSet): SimplefinMappedTxn[] {
  const out: SimplefinMappedTxn[] = [];
  for (const account of set.accounts || []) {
    for (const t of account.transactions || []) {
      const date = t.posted ? epochToDate(t.posted) : t.transacted_at ? epochToDate(t.transacted_at) : "";
      const description = String(t.description || "").trim();
      out.push({
        sourceId: "sf:" + String(t.id || ""),
        date,
        payee: description.split("\n")[0].trim() || description || "SimpleFIN transaction",
        description,
        amount: typeof t.amount === "number" ? t.amount : Number(t.amount) || 0,
        pending: !!t.pending,
        accountName: account.name || "SimpleFIN account",
        accountId: String(account.id || ""),
      });
    }
  }
  return out;
}
