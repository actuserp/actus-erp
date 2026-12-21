// Drive provider choice (Dec 21, 2026): Actus Drive, Google Drive,
// or Microsoft OneDrive, one Drive screen.
//
// Actus Drive is the built-in store (src/lib/drive.ts). Google and
// Microsoft connect by OAuth 2.0 authorization code + PKCE with the
// smallest permission that works:
//   - Google drive.file: only files Actus created or the user
//     picked for Actus. No access to the rest of the Drive, and no
//     restricted-scope security review for hosted launch.
//   - Microsoft Files.ReadWrite.AppFolder: an Actus-only folder in
//     the user's OneDrive, plus offline_access for the refresh
//     token. Microsoft's docs disagree on work/school support for
//     AppFolder; a tenant that refuses it fails connect plainly and
//     nothing is stored.
// The user never types a provider password into Actus. Tokens are
// stored encrypted per connection (ai-crypto key family), never
// returned by an API, never logged, never in backups or exports.
//
// Sync modes are link only (default), import copy, and export copy.
// There is deliberately no two-way sync in v1: silent overwrites
// are how files get lost, so conflict rules get proven first.
// Only Actus Drive bytes count toward the included 10 GB.
//
// Server env, entered by the installer, never in chat:
//   GOOGLE_DRIVE_CLIENT_ID / GOOGLE_DRIVE_CLIENT_SECRET
//   MICROSOFT_DRIVE_CLIENT_ID / MICROSOFT_DRIVE_CLIENT_SECRET
//   MICROSOFT_DRIVE_TENANT (optional, default "common")
// Redirect URI for both: <origin>/api/drive/connections/callback

import crypto from "node:crypto";
import type { ActusDb } from "./db";
import { decryptApiKey, encryptApiKey } from "./ai-crypto";
import { READ_ONLY_ROLES } from "./write-guards";
import { DRIVE_MAX_FILE_BYTES, logDriveEvent, type DriveProviderId } from "./drive";

export type ExternalProviderId = Exclude<DriveProviderId, "actus">;
export type ConnectionScope = "user" | "business";
export type ConnectionState = "disconnected" | "connecting" | "connected" | "needs_reauth" | "revoked";
export type SyncMode = "link_only" | "import_copy" | "export_copy";

export const DRIVE_PROVIDERS = {
  actus: { id: "actus", label: "Actus Drive", oauth: false, countsTowardActusQuota: true },
  google: {
    id: "google",
    label: "Google Drive",
    oauth: true,
    authorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth",
    tokenUrl: "https://oauth2.googleapis.com/token",
    revokeUrl: "https://oauth2.googleapis.com/revoke",
    scopes: ["https://www.googleapis.com/auth/drive.file"],
    countsTowardActusQuota: false,
  },
  microsoft: {
    id: "microsoft",
    label: "Microsoft OneDrive",
    oauth: true,
    scopes: ["Files.ReadWrite.AppFolder", "offline_access"],
    countsTowardActusQuota: false,
  },
} as const;

export const SYNC_MODES: SyncMode[] = ["link_only", "import_copy", "export_copy"];

export function isExternalProvider(id: unknown): id is ExternalProviderId {
  return id === "google" || id === "microsoft";
}

export function microsoftTenant(): string {
  const tenant = (process.env.MICROSOFT_DRIVE_TENANT || "common").trim();
  return /^[A-Za-z0-9.-]+$/.test(tenant) ? tenant : "common";
}

export function providerAuthorizeUrlBase(provider: ExternalProviderId): string {
  return provider === "google"
    ? DRIVE_PROVIDERS.google.authorizeUrl
    : `https://login.microsoftonline.com/${microsoftTenant()}/oauth2/v2.0/authorize`;
}

export function providerTokenUrl(provider: ExternalProviderId): string {
  return provider === "google"
    ? DRIVE_PROVIDERS.google.tokenUrl
    : `https://login.microsoftonline.com/${microsoftTenant()}/oauth2/v2.0/token`;
}

export type ProviderClientConfig = { clientId: string; clientSecret: string };

export function providerClientConfig(provider: ExternalProviderId): ProviderClientConfig | null {
  const clientId =
    provider === "google" ? process.env.GOOGLE_DRIVE_CLIENT_ID : process.env.MICROSOFT_DRIVE_CLIENT_ID;
  const clientSecret =
    provider === "google" ? process.env.GOOGLE_DRIVE_CLIENT_SECRET : process.env.MICROSOFT_DRIVE_CLIENT_SECRET;
  if (!clientId?.trim() || !clientSecret?.trim()) return null;
  return { clientId: clientId.trim(), clientSecret: clientSecret.trim() };
}

export function providerConfigured(provider: ExternalProviderId): boolean {
  return providerClientConfig(provider) !== null;
}

/** Admin policy gate: Actus Drive is always available. */
export function allowedProviders(policy: { googleEnabled?: boolean; microsoftEnabled?: boolean } = {}): DriveProviderId[] {
  const list: DriveProviderId[] = ["actus"];
  if (policy.googleEnabled !== false) list.push("google");
  if (policy.microsoftEnabled !== false) list.push("microsoft");
  return list;
}

export function validateProviderChoice(choice: {
  provider?: unknown;
  scope?: unknown;
  role?: string;
  syncMode?: unknown;
  policy?: { googleEnabled?: boolean; microsoftEnabled?: boolean };
}): { ok: boolean; errors: string[] } {
  const errors: string[] = [];
  if (!isExternalProvider(choice.provider)) {
    errors.push("Pick Google Drive or Microsoft OneDrive to connect.");
  } else if (!allowedProviders(choice.policy).includes(choice.provider)) {
    errors.push("An Admin has switched that provider off for this business.");
  }
  if (choice.scope !== "user" && choice.scope !== "business") {
    errors.push("Connection scope must be user or business.");
  }
  if (choice.scope === "business" && choice.role !== "Admin") {
    errors.push("Only an Admin can connect a business-wide drive.");
  }
  if (choice.syncMode !== undefined && !SYNC_MODES.includes(choice.syncMode as SyncMode)) {
    errors.push("Unknown sync mode.");
  }
  return { ok: errors.length === 0, errors };
}

export function canWriteToProvider(role: string): boolean {
  return !READ_ONLY_ROLES.has(role);
}

/** Build the OAuth authorize URL. No secret belongs in this URL. */
export function buildAuthorizeUrl(
  provider: ExternalProviderId,
  input: { clientId: string; redirectUri: string; state: string; codeChallenge: string }
): string {
  if (!input.clientId || !input.redirectUri || !input.state || !input.codeChallenge) {
    throw new Error("missing OAuth parameters");
  }
  const q = new URLSearchParams({
    client_id: input.clientId,
    redirect_uri: input.redirectUri,
    response_type: "code",
    scope: DRIVE_PROVIDERS[provider].scopes.join(" "),
    state: input.state,
    code_challenge: input.codeChallenge,
    code_challenge_method: "S256",
  });
  if (provider === "google") {
    q.set("access_type", "offline");
    q.set("prompt", "consent");
  } else {
    q.set("response_mode", "query");
  }
  return `${providerAuthorizeUrlBase(provider)}?${q.toString()}`;
}

export function nextConnectionState(state: string, event: string): ConnectionState | null {
  const table: Record<string, Record<string, ConnectionState>> = {
    disconnected: { start_connect: "connecting" },
    connecting: { callback_ok: "connected", callback_fail: "disconnected", cancel: "disconnected" },
    connected: { token_expired_refresh_ok: "connected", refresh_failed: "needs_reauth", disconnect: "revoked" },
    needs_reauth: { start_connect: "connecting", disconnect: "revoked" },
    revoked: { start_connect: "connecting" },
  };
  return table[state]?.[event] ?? null;
}

/** Refresh 5 minutes before expiry; no refresh token means reauth. */
export function tokenAction(
  connection: { state: string; refreshTokenPresent: boolean; accessTokenExpiresAt?: string },
  nowMs: number
): "use" | "refresh" | "reauth" {
  if (connection.state !== "connected" || !connection.refreshTokenPresent) return "reauth";
  const expiry = Date.parse(connection.accessTokenExpiresAt || "");
  if (!Number.isFinite(expiry)) return "refresh";
  return expiry - nowMs <= 5 * 60 * 1000 ? "refresh" : "use";
}

export type DriveConnection = {
  id: string;
  entityId: string;
  provider: ExternalProviderId;
  scope: ConnectionScope;
  ownerUserId: string;
  ownerName: string;
  accountLabel: string;
  state: ConnectionState;
  syncMode: SyncMode;
  accessTokenExpiresAt: string;
  rootFolderRemoteId: string;
  createdAt: string;
  updatedAt: string;
  // Server only. Routes must strip these before responding.
  accessTokenEnc: string;
  refreshTokenEnc: string;
};

/** Public shape: never carries tokens, encrypted or otherwise. */
export function publicConnection(conn: DriveConnection) {
  const { accessTokenEnc: _a, refreshTokenEnc: _r, ...rest } = conn;
  return { ...rest, providerLabel: DRIVE_PROVIDERS[conn.provider].label };
}

/** Picker hands a raw access token to a browser: connection owner only, even for a business connection another writer may use through Actus. */
export function canReceivePickerToken(
  connection: Pick<DriveConnection, "provider" | "ownerUserId">,
  userId: string
): boolean {
  return connection.provider === "google" && Boolean(userId) && connection.ownerUserId === userId;
}

/** Upload destination guard: the provider the user saw must be the connection's provider. Missing or mismatched expectations fail closed. */
export function expectedProviderMatches(actualProvider: string, expectedProvider: unknown): boolean {
  return typeof expectedProvider === "string" && expectedProvider === actualProvider;
}

export function canUseConnection(
  connection: Pick<DriveConnection, "state" | "entityId" | "scope" | "ownerUserId">,
  viewer: { entityId: string; userId: string }
): boolean {
  if (connection.state !== "connected") return false;
  if (connection.entityId !== viewer.entityId) return false;
  if (connection.scope === "business") return true;
  return connection.ownerUserId === viewer.userId;
}

/** Only Actus Drive bytes count toward the included 10 GB. */
export function quotaBytesFor(files: { provider?: string; sizeBytes?: number; purgedAt?: string }[]): number {
  return files
    .filter((f) => (f.provider ?? "actus") === "actus" && !f.purgedAt)
    .reduce((sum, f) => sum + (Number(f.sizeBytes) || 0), 0);
}

export type RemoteDriveFile = {
  provider: ExternalProviderId;
  connectionId: string;
  remoteId: string;
  name: string;
  contentType: string;
  sizeBytes: number;
  remoteVersion: string;
  remoteModifiedAt: string;
  webUrl: string;
  isFolder: boolean;
  canDownload: boolean;
};

function safeWebUrl(value: unknown): string {
  const url = String(value ?? "");
  return /^https:\/\//i.test(url) ? url : "";
}

export function normalizeGoogleFile(g: Record<string, unknown>, connectionId: string): RemoteDriveFile {
  const mime = String(g.mimeType ?? "");
  const caps = (g.capabilities ?? {}) as Record<string, unknown>;
  return {
    provider: "google",
    connectionId,
    remoteId: String(g.id ?? ""),
    name: String(g.name ?? ""),
    contentType: mime,
    sizeBytes: Number(g.size) || 0,
    remoteVersion: String(g.headRevisionId ?? g.version ?? g.md5Checksum ?? ""),
    remoteModifiedAt: String(g.modifiedTime ?? ""),
    webUrl: safeWebUrl(g.webViewLink),
    isFolder: mime === "application/vnd.google-apps.folder",
    canDownload: caps.canDownload !== false,
  };
}

export function normalizeMicrosoftFile(m: Record<string, unknown>, connectionId: string): RemoteDriveFile {
  const file = (m.file ?? {}) as Record<string, unknown>;
  return {
    provider: "microsoft",
    connectionId,
    remoteId: String(m.id ?? ""),
    name: String(m.name ?? ""),
    contentType: String(file.mimeType ?? ""),
    sizeBytes: Number(m.size) || 0,
    remoteVersion: String(m.cTag ?? m.eTag ?? ""),
    remoteModifiedAt: String(m.lastModifiedDateTime ?? ""),
    webUrl: safeWebUrl(m.webUrl),
    isFolder: Boolean(m.folder),
    canDownload: Boolean(m.file),
  };
}

/** Remote moved since Actus last saw it: stop and ask, never overwrite. */
export function detectConflict(
  local: { remoteVersion?: string },
  remote: { remoteVersion?: string }
): "clean" | "conflict" | "unknown" {
  if (!local?.remoteVersion || !remote?.remoteVersion) return "unknown";
  return local.remoteVersion === remote.remoteVersion ? "clean" : "conflict";
}

export function disconnectPlan(provider: ExternalProviderId): string[] {
  const steps = ["mark connection revoked", "delete stored tokens", "keep file records as link-only history"];
  if (provider === "google") steps.splice(1, 0, "call Google revoke endpoint");
  else steps.splice(1, 0, "drop refresh token (Microsoft has no per-app revoke call)");
  return steps;
}

/** Audit detail must never carry tokens, codes, or secrets. */
export function auditDetail(provider: string, action: string) {
  return { provider, action, at: new Date().toISOString() };
}

// ---------------------------------------------------------------------------
// Storage: connections, attempts, policy
// ---------------------------------------------------------------------------

function text(value: unknown): string {
  return value == null ? "" : String(value);
}

function newId(prefix: string): string {
  return prefix + "-" + crypto.randomBytes(8).toString("hex");
}

function connectionFromRow(row: Record<string, unknown>): DriveConnection {
  return {
    id: text(row.id),
    entityId: text(row.entity_id),
    provider: text(row.provider) as ExternalProviderId,
    scope: text(row.scope) === "business" ? "business" : "user",
    ownerUserId: text(row.owner_user_id),
    ownerName: text(row.owner_name),
    accountLabel: text(row.account_label),
    state: (text(row.state) || "disconnected") as ConnectionState,
    syncMode: (SYNC_MODES.includes(text(row.sync_mode) as SyncMode) ? text(row.sync_mode) : "link_only") as SyncMode,
    accessTokenExpiresAt: text(row.access_token_expires_at),
    rootFolderRemoteId: text(row.root_folder_remote_id),
    createdAt: text(row.created_at),
    updatedAt: text(row.updated_at),
    accessTokenEnc: text(row.access_token_enc),
    refreshTokenEnc: text(row.refresh_token_enc),
  };
}

export type DriveProviderPolicy = { googleEnabled: boolean; microsoftEnabled: boolean };

export async function getDriveProviderPolicy(db: ActusDb, entityId: string): Promise<DriveProviderPolicy> {
  try {
    const row = (await db
      .prepare("SELECT google_enabled, microsoft_enabled FROM drive_provider_settings WHERE entity_id = ?")
      .get(entityId)) as { google_enabled?: unknown; microsoft_enabled?: unknown } | undefined;
    if (!row) return { googleEnabled: true, microsoftEnabled: true };
    return { googleEnabled: Number(row.google_enabled) !== 0, microsoftEnabled: Number(row.microsoft_enabled) !== 0 };
  } catch {
    // Fail closed: if policy cannot be read (including a pre-0044
    // install), pause external providers rather than enabling both
    // against a possible Admin switch-off. Actus Drive is unaffected.
    return { googleEnabled: false, microsoftEnabled: false };
  }
}

export async function setDriveProviderPolicy(
  db: ActusDb,
  entityId: string,
  policy: DriveProviderPolicy,
  actor: string
): Promise<DriveProviderPolicy> {
  const now = new Date().toISOString();
  await db
    .prepare(
      "INSERT INTO drive_provider_settings (entity_id, google_enabled, microsoft_enabled, updated_by, updated_at) VALUES (?, ?, ?, ?, ?) " +
        "ON CONFLICT(entity_id) DO UPDATE SET google_enabled = excluded.google_enabled, microsoft_enabled = excluded.microsoft_enabled, updated_by = excluded.updated_by, updated_at = excluded.updated_at"
    )
    .run(entityId, policy.googleEnabled ? 1 : 0, policy.microsoftEnabled ? 1 : 0, actor, now);
  await logDriveEvent(db, entityId, "", "provider-policy", actor, JSON.stringify(auditDetail("policy", "updated")));
  return policy;
}

/** Connections this viewer may see: their own user connections plus business ones. */
export async function listDriveConnections(
  db: ActusDb,
  entityId: string,
  viewerUserId: string
): Promise<DriveConnection[]> {
  const rows = (await db
    .prepare(
      "SELECT * FROM drive_connections WHERE entity_id = ? AND (scope = 'business' OR owner_user_id = ?) ORDER BY provider, scope, created_at"
    )
    .all(entityId, viewerUserId)) as Record<string, unknown>[];
  return rows.map(connectionFromRow);
}

export async function getDriveConnection(
  db: ActusDb,
  entityId: string,
  id: string
): Promise<DriveConnection | null> {
  if (!id) return null;
  const row = (await db
    .prepare("SELECT * FROM drive_connections WHERE entity_id = ? AND id = ?")
    .get(entityId, id)) as Record<string, unknown> | undefined;
  return row ? connectionFromRow(row) : null;
}

export type OAuthAttempt = {
  entityId: string;
  userId: string;
  userName: string;
  provider: ExternalProviderId;
  scope: ConnectionScope;
  codeVerifier: string;
  redirectUri: string;
};

export function hashOAuthState(state: string): string {
  return crypto.createHash("sha256").update(state).digest("hex");
}

export function pkcePair(): { verifier: string; challenge: string } {
  const verifier = crypto.randomBytes(32).toString("base64url");
  const challenge = crypto.createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

/** Start a connect attempt. Returns the authorize URL to redirect to. */
export async function startDriveConnect(
  db: ActusDb,
  input: {
    entityId: string;
    userId: string;
    userName: string;
    provider: ExternalProviderId;
    scope: ConnectionScope;
    redirectUri: string;
  }
): Promise<{ authorizeUrl: string }> {
  const config = providerClientConfig(input.provider);
  if (!config) {
    throw new Error(
      DRIVE_PROVIDERS[input.provider].label +
        " is not configured on this install yet. An Admin adds the provider client ID and secret to the server environment first."
    );
  }
  const state = crypto.randomBytes(32).toString("base64url");
  const { verifier, challenge } = pkcePair();
  const now = new Date();
  // One live attempt per user + provider + scope; stale ones expire.
  await db
    .prepare("DELETE FROM drive_oauth_attempts WHERE expires_at <= ? OR (entity_id = ? AND user_id = ? AND provider = ? AND scope = ?)")
    .run(now.toISOString(), input.entityId, input.userId, input.provider, input.scope);
  await db
    .prepare(
      "INSERT INTO drive_oauth_attempts (state_hash, entity_id, user_id, user_name, provider, scope, code_verifier_enc, redirect_uri, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
    )
    .run(
      hashOAuthState(state),
      input.entityId,
      input.userId,
      input.userName,
      input.provider,
      input.scope,
      encryptApiKey(verifier),
      input.redirectUri,
      new Date(now.getTime() + 10 * 60 * 1000).toISOString(),
      now.toISOString()
    );
  return {
    authorizeUrl: buildAuthorizeUrl(input.provider, {
      clientId: config.clientId,
      redirectUri: input.redirectUri,
      state,
      codeChallenge: challenge,
    }),
  };
}

/** Consume an attempt exactly once. Expired or unknown returns null. */
export async function consumeOAuthAttempt(db: ActusDb, state: string): Promise<OAuthAttempt | null> {
  if (!state || state.length > 200) return null;
  const rows = (await db
    .prepare("DELETE FROM drive_oauth_attempts WHERE state_hash = ? RETURNING *")
    .all(hashOAuthState(state))) as Record<string, unknown>[];
  const row = rows[0];
  if (!row) return null;
  if (!(Date.parse(text(row.expires_at)) > Date.now())) return null;
  if (!isExternalProvider(text(row.provider))) return null;
  let verifier = "";
  try {
    verifier = decryptApiKey(text(row.code_verifier_enc));
  } catch {
    return null;
  }
  return {
    entityId: text(row.entity_id),
    userId: text(row.user_id),
    userName: text(row.user_name),
    provider: text(row.provider) as ExternalProviderId,
    scope: text(row.scope) === "business" ? "business" : "user",
    codeVerifier: verifier,
    redirectUri: text(row.redirect_uri),
  };
}

export type TokenSet = {
  accessToken: string;
  refreshToken: string;
  expiresAt: string;
  scope: string;
};

type FetchImpl = typeof fetch;

async function tokenRequest(
  provider: ExternalProviderId,
  params: Record<string, string>,
  fetchImpl: FetchImpl
): Promise<TokenSet> {
  const res = await fetchImpl(providerTokenUrl(provider), {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params).toString(),
  });
  const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (!res.ok || !body || typeof body.access_token !== "string" || !body.access_token) {
    const code = typeof body?.error === "string" ? body.error : "token exchange failed";
    throw new Error(DRIVE_PROVIDERS[provider].label + " sign-in did not complete (" + code + "). Try connecting again.");
  }
  const expiresIn = Number(body.expires_in) || 3600;
  return {
    accessToken: body.access_token,
    refreshToken: typeof body.refresh_token === "string" ? body.refresh_token : "",
    expiresAt: new Date(Date.now() + expiresIn * 1000).toISOString(),
    scope: typeof body.scope === "string" ? body.scope : "",
  };
}

export async function exchangeOAuthCode(
  provider: ExternalProviderId,
  input: { code: string; redirectUri: string; codeVerifier: string },
  fetchImpl: FetchImpl = fetch
): Promise<TokenSet> {
  const config = providerClientConfig(provider);
  if (!config) throw new Error(DRIVE_PROVIDERS[provider].label + " is not configured on this install.");
  const params: Record<string, string> = {
    client_id: config.clientId,
    client_secret: config.clientSecret,
    code: input.code,
    redirect_uri: input.redirectUri,
    grant_type: "authorization_code",
    code_verifier: input.codeVerifier,
  };
  if (provider === "microsoft") params.scope = DRIVE_PROVIDERS.microsoft.scopes.join(" ");
  const tokens = await tokenRequest(provider, params, fetchImpl);
  if (!tokens.refreshToken) {
    throw new Error(
      DRIVE_PROVIDERS[provider].label +
        " did not return a refresh token, so the connection would not survive. Disconnect it in the provider account, then connect again."
    );
  }
  return tokens;
}

export async function refreshOAuthTokens(
  provider: ExternalProviderId,
  refreshToken: string,
  fetchImpl: FetchImpl = fetch
): Promise<TokenSet> {
  const config = providerClientConfig(provider);
  if (!config) throw new Error(DRIVE_PROVIDERS[provider].label + " is not configured on this install.");
  const params: Record<string, string> = {
    client_id: config.clientId,
    client_secret: config.clientSecret,
    grant_type: "refresh_token",
    refresh_token: refreshToken,
  };
  if (provider === "microsoft") params.scope = DRIVE_PROVIDERS.microsoft.scopes.join(" ");
  const tokens = await tokenRequest(provider, params, fetchImpl);
  // Google usually keeps the same refresh token; Microsoft rotates.
  if (!tokens.refreshToken) tokens.refreshToken = refreshToken;
  return tokens;
}

/** Save or replace the connection for entity + provider + scope + owner. */
export async function saveDriveConnection(
  db: ActusDb,
  input: {
    entityId: string;
    provider: ExternalProviderId;
    scope: ConnectionScope;
    ownerUserId: string;
    ownerName: string;
    accountLabel: string;
    tokens: TokenSet;
    rootFolderRemoteId?: string;
  }
): Promise<DriveConnection> {
  const now = new Date().toISOString();
  const existing = (await db
    .prepare("SELECT * FROM drive_connections WHERE entity_id = ? AND provider = ? AND scope = ? AND owner_user_id = ?")
    .get(input.entityId, input.provider, input.scope, input.ownerUserId)) as Record<string, unknown> | undefined;
  const id = existing ? text(existing.id) : newId("dconn");
  await db
    .prepare(
      "INSERT INTO drive_connections (id, entity_id, provider, scope, owner_user_id, owner_name, account_label, state, sync_mode, access_token_enc, refresh_token_enc, access_token_expires_at, root_folder_remote_id, created_at, updated_at) " +
        "VALUES (?, ?, ?, ?, ?, ?, ?, 'connected', 'link_only', ?, ?, ?, ?, ?, ?) " +
        "ON CONFLICT(entity_id, provider, scope, owner_user_id) DO UPDATE SET owner_name = excluded.owner_name, account_label = excluded.account_label, state = 'connected', access_token_enc = excluded.access_token_enc, refresh_token_enc = excluded.refresh_token_enc, access_token_expires_at = excluded.access_token_expires_at, root_folder_remote_id = excluded.root_folder_remote_id, updated_at = excluded.updated_at"
    )
    .run(
      id,
      input.entityId,
      input.provider,
      input.scope,
      input.ownerUserId,
      input.ownerName,
      input.accountLabel,
      encryptApiKey(input.tokens.accessToken),
      encryptApiKey(input.tokens.refreshToken),
      input.tokens.expiresAt,
      input.rootFolderRemoteId ?? (existing ? text(existing.root_folder_remote_id) : ""),
      existing ? text(existing.created_at) : now,
      now
    );
  await logDriveEvent(
    db,
    input.entityId,
    "",
    "provider-connected",
    input.ownerName,
    JSON.stringify(auditDetail(input.provider, input.scope + " connection"))
  );
  const saved = await getDriveConnection(db, input.entityId, id);
  if (!saved) throw new Error("Connection saved but could not be read back.");
  return saved;
}

async function markConnectionState(db: ActusDb, conn: DriveConnection, state: ConnectionState): Promise<void> {
  await db
    .prepare("UPDATE drive_connections SET state = ?, updated_at = ? WHERE entity_id = ? AND id = ? AND state = 'connected' AND refresh_token_enc = ?")
    .run(state, new Date().toISOString(), conn.entityId, conn.id, conn.refreshTokenEnc);
}

// One in-flight refresh per connection per process: Microsoft
// rotates refresh tokens, so parallel refreshes can strand one.
const refreshInFlight = new Map<string, { owner: DriveConnection; promise: Promise<string> }>();

/** A usable access token, refreshing when needed. Throws plainly on reauth. */
export async function connectionAccessToken(
  db: ActusDb,
  conn: DriveConnection,
  fetchImpl: FetchImpl = fetch
): Promise<string> {
  let refreshToken = "";
  try {
    refreshToken = conn.refreshTokenEnc ? decryptApiKey(conn.refreshTokenEnc) : "";
  } catch {
    refreshToken = "";
  }
  const action = tokenAction(
    { state: conn.state, refreshTokenPresent: Boolean(refreshToken), accessTokenExpiresAt: conn.accessTokenExpiresAt },
    Date.now()
  );
  if (action === "reauth") {
    if (conn.state === "connected") await markConnectionState(db, conn, "needs_reauth").catch(() => undefined);
    throw new Error(DRIVE_PROVIDERS[conn.provider].label + " needs reconnecting before files can load.");
  }
  if (action === "use") {
    try {
      return decryptApiKey(conn.accessTokenEnc);
    } catch {
      // Fall through to refresh with the refresh token.
    }
  }
  const existing = refreshInFlight.get(conn.id);
  if (existing) {
    const token = await existing.promise;
    // Propagate refreshed credentials to this caller's copy so its
    // next token lookup does not refresh again with stale tokens.
    conn.accessTokenEnc = existing.owner.accessTokenEnc;
    conn.refreshTokenEnc = existing.owner.refreshTokenEnc;
    conn.accessTokenExpiresAt = existing.owner.accessTokenExpiresAt;
    conn.state = existing.owner.state;
    return token;
  }
  const run = (async () => {
    try {
      const tokens = await refreshOAuthTokens(conn.provider, refreshToken, fetchImpl);
      const updated = await db
        .prepare(
          "UPDATE drive_connections SET access_token_enc = ?, refresh_token_enc = ?, access_token_expires_at = ?, state = 'connected', updated_at = ? WHERE entity_id = ? AND id = ? AND state = 'connected' AND refresh_token_enc = ?"
        )
        .run(
          encryptApiKey(tokens.accessToken),
          encryptApiKey(tokens.refreshToken),
          tokens.expiresAt,
          new Date().toISOString(),
          conn.entityId,
          conn.id,
          conn.refreshTokenEnc
        );
      if (!updated.changes) {
        // Disconnect (or a reconnect) won while refresh was in
        // flight. Discard refreshed credentials; never resurrect.
        throw new Error(DRIVE_PROVIDERS[conn.provider].label + " was disconnected. Connect it again to use it.");
      }
      // Keep the caller's copy current: Microsoft rotates refresh
      // tokens, so a second call in the same request must not
      // present the token that was just replaced.
      conn.accessTokenEnc = encryptApiKey(tokens.accessToken);
      conn.refreshTokenEnc = encryptApiKey(tokens.refreshToken);
      conn.accessTokenExpiresAt = tokens.expiresAt;
      conn.state = "connected";
      return tokens.accessToken;
    } catch (err) {
      await markConnectionState(db, conn, "needs_reauth").catch(() => undefined);
      throw err instanceof Error
        ? err
        : new Error(DRIVE_PROVIDERS[conn.provider].label + " needs reconnecting before files can load.");
    } finally {
      refreshInFlight.delete(conn.id);
    }
  })();
  refreshInFlight.set(conn.id, { owner: conn, promise: run });
  return run;
}

/** Disconnect: revoke where the provider allows, delete tokens, keep records. */
export async function disconnectDriveConnection(
  db: ActusDb,
  conn: DriveConnection,
  actor: string,
  fetchImpl: FetchImpl = fetch
): Promise<void> {
  if (conn.provider === "google") {
    try {
      const refreshToken = conn.refreshTokenEnc ? decryptApiKey(conn.refreshTokenEnc) : "";
      if (refreshToken) {
        await fetchImpl(DRIVE_PROVIDERS.google.revokeUrl, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ token: refreshToken }).toString(),
        });
      }
    } catch {
      // Local token deletion below still disconnects Actus.
    }
  }
  await db
    .prepare(
      "UPDATE drive_connections SET state = 'revoked', access_token_enc = '', refresh_token_enc = '', access_token_expires_at = '', updated_at = ? WHERE entity_id = ? AND id = ?"
    )
    .run(new Date().toISOString(), conn.entityId, conn.id);
  await logDriveEvent(
    db,
    conn.entityId,
    "",
    "provider-disconnected",
    actor,
    JSON.stringify(auditDetail(conn.provider, conn.scope + " connection"))
  );
}

// ---------------------------------------------------------------------------
// Provider file APIs
// ---------------------------------------------------------------------------

async function providerJson(
  provider: ExternalProviderId,
  url: string,
  accessToken: string,
  fetchImpl: FetchImpl,
  init: RequestInit = {}
): Promise<Record<string, unknown>> {
  const res = await fetchImpl(url, {
    ...init,
    headers: { Authorization: "Bearer " + accessToken, ...(init.headers as Record<string, string> | undefined) },
  });
  const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (!res.ok || !body) {
    throw new Error(
      DRIVE_PROVIDERS[provider].label + " request failed (" + res.status + "). Reconnect the drive or try again."
    );
  }
  return body;
}

/** Display label for the connected account. Best effort, never blocks connect. */
export async function fetchAccountLabel(
  provider: ExternalProviderId,
  accessToken: string,
  fetchImpl: FetchImpl = fetch
): Promise<string> {
  try {
    if (provider === "google") {
      const body = await providerJson(
        provider,
        "https://www.googleapis.com/drive/v3/about?fields=user(displayName,emailAddress)",
        accessToken,
        fetchImpl
      );
      const user = (body.user ?? {}) as Record<string, unknown>;
      return String(user.emailAddress ?? user.displayName ?? "");
    }
    const body = await providerJson(
      provider,
      "https://graph.microsoft.com/v1.0/me/drive/special/approot?$select=id,webUrl",
      accessToken,
      fetchImpl
    );
    return String(body.webUrl ?? "OneDrive app folder");
  } catch {
    return "";
  }
}

const GOOGLE_FIELDS =
  "nextPageToken,files(id,name,mimeType,size,modifiedTime,webViewLink,md5Checksum,headRevisionId,version,capabilities(canDownload))";
const GRAPH_SELECT = "id,name,size,lastModifiedDateTime,webUrl,eTag,cTag,file,folder";

/** Files Actus can see on this connection. Google: app-authorized only. OneDrive: app folder. */
export async function listRemoteFiles(
  db: ActusDb,
  conn: DriveConnection,
  fetchImpl: FetchImpl = fetch
): Promise<RemoteDriveFile[]> {
  const accessToken = await connectionAccessToken(db, conn, fetchImpl);
  const out: RemoteDriveFile[] = [];
  if (conn.provider === "google") {
    let pageToken = "";
    for (let page = 0; page < 10; page++) {
      const q = new URLSearchParams({
        q: "trashed=false",
        spaces: "drive",
        pageSize: "100",
        orderBy: "modifiedTime desc",
        fields: GOOGLE_FIELDS,
      });
      if (pageToken) q.set("pageToken", pageToken);
      const body = await providerJson(
        conn.provider,
        "https://www.googleapis.com/drive/v3/files?" + q.toString(),
        accessToken,
        fetchImpl
      );
      const files = Array.isArray(body.files) ? (body.files as Record<string, unknown>[]) : [];
      out.push(...files.map((f) => normalizeGoogleFile(f, conn.id)));
      pageToken = typeof body.nextPageToken === "string" ? body.nextPageToken : "";
      if (!pageToken) break;
    }
    return out;
  }
  let url =
    "https://graph.microsoft.com/v1.0/me/drive/special/approot/children?$top=200&$select=" +
    encodeURIComponent(GRAPH_SELECT);
  for (let page = 0; page < 10 && url; page++) {
    const body = await providerJson(conn.provider, url, accessToken, fetchImpl);
    const files = Array.isArray(body.value) ? (body.value as Record<string, unknown>[]) : [];
    out.push(...files.map((f) => normalizeMicrosoftFile(f, conn.id)));
    url = typeof body["@odata.nextLink"] === "string" ? (body["@odata.nextLink"] as string) : "";
  }
  return out;
}

export async function getRemoteFile(
  db: ActusDb,
  conn: DriveConnection,
  remoteId: string,
  fetchImpl: FetchImpl = fetch
): Promise<RemoteDriveFile> {
  const accessToken = await connectionAccessToken(db, conn, fetchImpl);
  if (conn.provider === "google") {
    const body = await providerJson(
      conn.provider,
      "https://www.googleapis.com/drive/v3/files/" +
        encodeURIComponent(remoteId) +
        "?fields=id,name,mimeType,size,modifiedTime,webViewLink,md5Checksum,headRevisionId,version,capabilities(canDownload)",
      accessToken,
      fetchImpl
    );
    return normalizeGoogleFile(body, conn.id);
  }
  const body = await providerJson(
    conn.provider,
    "https://graph.microsoft.com/v1.0/me/drive/items/" +
      encodeURIComponent(remoteId) +
      "?$select=" +
      encodeURIComponent(GRAPH_SELECT),
    accessToken,
    fetchImpl
  );
  return normalizeMicrosoftFile(body, conn.id);
}

const GOOGLE_WORKSPACE_PREFIX = "application/vnd.google-apps.";

/** Download remote bytes for import or streaming. Caller enforces size caps. */
export async function downloadRemoteFile(
  db: ActusDb,
  conn: DriveConnection,
  remote: RemoteDriveFile,
  fetchImpl: FetchImpl = fetch
): Promise<{ bytes: Buffer; contentType: string; name: string }> {
  if (remote.isFolder) throw new Error("Folders cannot be downloaded. Open the folder in the provider instead.");
  if (!remote.canDownload) throw new Error("The provider does not allow downloading that file.");
  const accessToken = await connectionAccessToken(db, conn, fetchImpl);
  let url: string;
  let contentType = remote.contentType;
  let name = remote.name;
  if (conn.provider === "google") {
    if (remote.contentType.startsWith(GOOGLE_WORKSPACE_PREFIX)) {
      // Google Docs/Sheets/Slides export as PDF (10 MB provider cap).
      url =
        "https://www.googleapis.com/drive/v3/files/" +
        encodeURIComponent(remote.remoteId) +
        "/export?mimeType=" +
        encodeURIComponent("application/pdf");
      contentType = "application/pdf";
      if (!/\.pdf$/i.test(name)) name += ".pdf";
    } else {
      url = "https://www.googleapis.com/drive/v3/files/" + encodeURIComponent(remote.remoteId) + "?alt=media";
    }
  } else {
    url = "https://graph.microsoft.com/v1.0/me/drive/items/" + encodeURIComponent(remote.remoteId) + "/content";
  }
  const res = await fetchImpl(url, { headers: { Authorization: "Bearer " + accessToken }, redirect: "follow" });
  if (!res.ok) {
    throw new Error(DRIVE_PROVIDERS[conn.provider].label + " download failed (" + res.status + ").");
  }
  const declared = Number(res.headers.get("content-length")) || 0;
  if (declared > DRIVE_MAX_FILE_BYTES) {
    throw new Error("That file is over the 100 MB Actus Drive limit.");
  }
  const chunks: Buffer[] = [];
  let total = 0;
  if (res.body) {
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > DRIVE_MAX_FILE_BYTES) {
        await reader.cancel().catch(() => undefined);
        throw new Error("That file is over the 100 MB Actus Drive limit.");
      }
      chunks.push(Buffer.from(value));
    }
  }
  const bytes = Buffer.concat(chunks);
  return { bytes, contentType: res.headers.get("content-type") || contentType, name };
}

function safeRemoteName(name: string): string {
  const clean = name.replace(/["*:<>?/\\|]/g, "_").replace(/[. ]+$/, "").trim().slice(0, 200);
  return clean || "file";
}

/**
 * Upload bytes to the provider as a new file (export copy or direct
 * upload). Google creates a new file id; OneDrive names are made
 * unique first so an export never silently replaces an existing
 * app-folder file.
 */
export async function uploadRemoteFile(
  db: ActusDb,
  conn: DriveConnection,
  input: { name: string; contentType: string; bytes: Buffer },
  fetchImpl: FetchImpl = fetch
): Promise<RemoteDriveFile> {
  const accessToken = await connectionAccessToken(db, conn, fetchImpl);
  const name = safeRemoteName(input.name);
  if (conn.provider === "google") {
    if (input.bytes.length <= 5 * 1024 * 1024) {
      const boundary = "actus-" + crypto.randomBytes(12).toString("hex");
      const head =
        "--" + boundary + "\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n" +
        JSON.stringify({ name, mimeType: input.contentType }) +
        "\r\n--" + boundary + "\r\nContent-Type: " + (input.contentType || "application/octet-stream") + "\r\n\r\n";
      const tail = "\r\n--" + boundary + "--";
      const body = Buffer.concat([Buffer.from(head), input.bytes, Buffer.from(tail)]);
      const created = await providerJson(
        conn.provider,
        "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,mimeType,size,modifiedTime,webViewLink,md5Checksum,headRevisionId,version,capabilities(canDownload)",
        accessToken,
        fetchImpl,
        { method: "POST", headers: { "Content-Type": "multipart/related; boundary=" + boundary }, body: new Uint8Array(body) }
      );
      return normalizeGoogleFile(created, conn.id);
    }
    // Resumable session for larger files: start, then PUT the bytes.
    const start = await fetchImpl(
      "https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id,name,mimeType,size,modifiedTime,webViewLink,md5Checksum,headRevisionId,version,capabilities(canDownload)",
      {
        method: "POST",
        headers: {
          Authorization: "Bearer " + accessToken,
          "Content-Type": "application/json; charset=UTF-8",
          "X-Upload-Content-Type": input.contentType || "application/octet-stream",
          "X-Upload-Content-Length": String(input.bytes.length),
        },
        body: JSON.stringify({ name, mimeType: input.contentType }),
      }
    );
    const sessionUrl = start.headers.get("location");
    if (!start.ok || !sessionUrl) throw new Error("Google Drive upload could not start (" + start.status + ").");
    const put = await fetchImpl(sessionUrl, {
      method: "PUT",
      headers: { "Content-Type": input.contentType || "application/octet-stream" },
      body: new Uint8Array(input.bytes),
    });
    const created = (await put.json().catch(() => null)) as Record<string, unknown> | null;
    if (!put.ok || !created) throw new Error("Google Drive upload failed (" + put.status + ").");
    return normalizeGoogleFile(created, conn.id);
  }
  // OneDrive app folder. Every upload goes through an upload
  // session with conflictBehavior rename, so the provider itself
  // renames on a name clash atomically. A list-then-PUT check
  // cannot promise that: listing can fail or race, and simple PUT
  // replaces same-name contents.
  const session = await providerJson(
    conn.provider,
    "https://graph.microsoft.com/v1.0/me/drive/special/approot:/" + encodeURIComponent(name) + ":/createUploadSession",
    accessToken,
    fetchImpl,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ item: { "@microsoft.graph.conflictBehavior": "rename", name } }),
    }
  );
  const uploadUrl = typeof session.uploadUrl === "string" ? session.uploadUrl : "";
  if (!uploadUrl) throw new Error("Microsoft OneDrive upload could not start.");
  const chunkSize = 10 * 320 * 1024;
  let created: Record<string, unknown> | null = null;
  for (let offset = 0; offset < input.bytes.length; offset += chunkSize) {
    const chunk = input.bytes.subarray(offset, Math.min(input.bytes.length, offset + chunkSize));
    const res = await fetchImpl(uploadUrl, {
      method: "PUT",
      headers: {
        "Content-Length": String(chunk.length),
        "Content-Range": `bytes ${offset}-${offset + chunk.length - 1}/${input.bytes.length}`,
      },
      body: new Uint8Array(chunk),
    });
    if (res.status === 202) continue;
    created = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    if (!res.ok || !created) throw new Error("Microsoft OneDrive upload failed (" + res.status + ").");
  }
  if (!created) throw new Error("Microsoft OneDrive upload did not finish.");
  return normalizeMicrosoftFile(created, conn.id);
}
