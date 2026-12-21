// Drive provider choice (Dec 21, 2026): Actus Drive, Google Drive,
// or Microsoft OneDrive. Pure rules, OAuth shapes, provider API
// calls against mocked fetch, connection storage against a scratch
// database when Postgres is reachable, and the wiring guarantees:
// tokens never in API responses or backups, user connections
// private, external bytes outside the 10 GB quota, share links and
// versions Actus-Drive only.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { register } from "node:module";
import { findLivePostgres, setupMigratedScratchDb } from "./test-db.mjs";

register("./ts-resolve-hooks.mjs", import.meta.url);
register("./ts-alias-hooks.mjs", import.meta.url);

process.env.GOOGLE_DRIVE_CLIENT_ID = "google-client";
process.env.GOOGLE_DRIVE_CLIENT_SECRET = "google-secret";
process.env.MICROSOFT_DRIVE_CLIENT_ID = "microsoft-client";
process.env.MICROSOFT_DRIVE_CLIENT_SECRET = "microsoft-secret";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");

const providers = await import("../src/lib/drive-providers.ts");
const drive = await import("../src/lib/drive.ts");
const { BACKUP_TABLES, validateBackup } = await import("../src/lib/backup.ts");

test("admin policy: Actus Drive always available, external can switch off", () => {
  assert.deepEqual(providers.allowedProviders({ googleEnabled: false }), ["actus", "microsoft"]);
  assert.equal(
    providers.validateProviderChoice({ provider: "google", scope: "user", policy: { googleEnabled: false } }).ok,
    false
  );
  assert.equal(providers.validateProviderChoice({ provider: "google", scope: "business", role: "Member" }).ok, false);
  assert.equal(providers.validateProviderChoice({ provider: "google", scope: "business", role: "Admin" }).ok, true);
  assert.equal(providers.validateProviderChoice({ provider: "microsoft", scope: "user", syncMode: "two_way" }).ok, false);
  assert.equal(providers.canWriteToProvider("Viewer"), false);
  assert.equal(providers.canWriteToProvider("Contractor"), false);
  assert.equal(providers.canWriteToProvider("Manager"), true);
});

test("OAuth URLs carry least-privilege scopes, PKCE, state, and no secret", () => {
  const g = providers.buildAuthorizeUrl("google", {
    clientId: "cid",
    redirectUri: "https://example.com/api/drive/connections/callback",
    state: "s1",
    codeChallenge: "ch",
  });
  assert.ok(g.includes("drive.file"), g);
  assert.ok(g.includes("code_challenge_method=S256"));
  assert.ok(g.includes("access_type=offline"));
  assert.ok(!g.includes("client_secret"));
  const m = providers.buildAuthorizeUrl("microsoft", {
    clientId: "cid",
    redirectUri: "https://example.com/api/drive/connections/callback",
    state: "s1",
    codeChallenge: "ch",
  });
  assert.ok(decodeURIComponent(m).replace(/\+/g, " ").includes("Files.ReadWrite.AppFolder offline_access"), m);
  assert.ok(!m.includes("client_secret"));
});

test("connection state machine and token refresh window", () => {
  assert.equal(providers.nextConnectionState("disconnected", "start_connect"), "connecting");
  assert.equal(providers.nextConnectionState("connecting", "callback_ok"), "connected");
  assert.equal(providers.nextConnectionState("connected", "refresh_failed"), "needs_reauth");
  assert.equal(providers.nextConnectionState("disconnected", "callback_ok"), null);
  const now = Date.parse("2026-12-21T12:00:00Z");
  assert.equal(
    providers.tokenAction(
      { state: "connected", refreshTokenPresent: true, accessTokenExpiresAt: new Date(now + 60_000).toISOString() },
      now
    ),
    "refresh"
  );
  assert.equal(
    providers.tokenAction(
      { state: "connected", refreshTokenPresent: true, accessTokenExpiresAt: new Date(now + 3_600_000).toISOString() },
      now
    ),
    "use"
  );
  assert.equal(providers.tokenAction({ state: "connected", refreshTokenPresent: false }, now), "reauth");
});

test("visibility: business scope shared in-business only, user scope private", () => {
  const biz = { state: "connected", entityId: "e1", scope: "business", ownerUserId: "u1" };
  assert.equal(providers.canUseConnection(biz, { entityId: "e1", userId: "u2" }), true);
  assert.equal(providers.canUseConnection(biz, { entityId: "e2", userId: "u1" }), false);
  const mine = { state: "connected", entityId: "e1", scope: "user", ownerUserId: "u1" };
  assert.equal(providers.canUseConnection(mine, { entityId: "e1", userId: "u2" }), false);
  assert.equal(providers.canUseConnection({ ...mine, state: "needs_reauth" }, { entityId: "e1", userId: "u1" }), false);
});

test("quota counts Actus Drive bytes only", () => {
  assert.equal(
    providers.quotaBytesFor([
      { provider: "actus", sizeBytes: 100 },
      { provider: "google", sizeBytes: 999 },
      { provider: "microsoft", sizeBytes: 999 },
      { provider: "actus", sizeBytes: 50, purgedAt: "2026-12-21" },
    ]),
    100
  );
});

test("normalizers and conflict detection", () => {
  const gf = providers.normalizeGoogleFile(
    { id: "g1", name: "Quote.pdf", mimeType: "application/pdf", size: "2048", headRevisionId: "7", webViewLink: "https://drive.example/g1" },
    "c1"
  );
  assert.deepEqual([gf.provider, gf.remoteId, gf.sizeBytes, gf.remoteVersion], ["google", "g1", 2048, "7"]);
  const mf = providers.normalizeMicrosoftFile(
    { id: "m1", name: "Quote.pdf", size: 2048, cTag: "ctag1", file: { mimeType: "application/pdf" }, webUrl: "https://onedrive.example/m1" },
    "c2"
  );
  assert.deepEqual([mf.provider, mf.remoteId, mf.remoteVersion], ["microsoft", "m1", "ctag1"]);
  assert.equal(providers.detectConflict({ remoteVersion: "7" }, { remoteVersion: "7" }), "clean");
  assert.equal(providers.detectConflict({ remoteVersion: "7" }, { remoteVersion: "8" }), "conflict");
  assert.equal(providers.detectConflict({}, { remoteVersion: "8" }), "unknown");
});

test("public connection shape never carries tokens", () => {
  const pub = providers.publicConnection({
    id: "dconn-1",
    entityId: "e1",
    provider: "google",
    scope: "user",
    ownerUserId: "u1",
    ownerName: "Owner",
    accountLabel: "owner@example.com",
    state: "connected",
    syncMode: "link_only",
    accessTokenExpiresAt: "",
    rootFolderRemoteId: "",
    createdAt: "",
    updatedAt: "",
    accessTokenEnc: "enc-access",
    refreshTokenEnc: "enc-refresh",
  });
  const json = JSON.stringify(pub);
  assert.ok(!json.includes("enc-access") && !json.includes("enc-refresh") && !json.includes("TokenEnc"), json);
  const detail = JSON.stringify(providers.auditDetail("google", "connected"));
  assert.ok(!/token|secret|code/i.test(detail.replace("connected", "")), detail);
});

test("migration 0044 is additive and tokens stay out of backups", () => {
  const migration = read("supabase/migrations/0044_drive_providers.sql");
  assert.ok(migration.includes("CREATE TABLE IF NOT EXISTS drive_connections"));
  assert.ok(migration.includes("CREATE TABLE IF NOT EXISTS drive_oauth_attempts"));
  assert.ok(migration.includes("ALTER TABLE drive_files ADD COLUMN IF NOT EXISTS provider"));
  assert.ok(BACKUP_TABLES.drive_connections, "connection identity backs up");
  assert.ok(
    !BACKUP_TABLES.drive_connections.cols.some((c) => /token/.test(c.name)),
    "connection tokens never back up"
  );
  assert.ok(!BACKUP_TABLES.drive_oauth_attempts, "attempts never back up");
  assert.ok(BACKUP_TABLES.drive_provider_settings, "policy backs up");
  const providerCol = BACKUP_TABLES.drive_files.cols.find((c) => c.name === "provider");
  assert.ok(providerCol?.nullable, "pre-0044 backups restore");
});

test("pre-0044 backup rows restore as Actus Drive files", () => {
  const tables = {};
  for (const [name, spec] of Object.entries(BACKUP_TABLES)) {
    tables[name] = [];
    void spec;
  }
  delete tables.drive_provider_settings;
  delete tables.drive_connections;
  tables.drive_files = [
    {
      id: "dfile-1", entity_id: "Entity 8", folder_id: "", name: "a.pdf", storage_name: "drive-dfile-1-v1-abc123.pdf",
      content_type: "application/pdf", size_bytes: 10, owner_id: "u1", owner_name: "Owner", link_kind: "",
      link_id: "", link_label: "", current_version: 1, created_at: "", updated_at: "", trashed_at: "",
    },
  ];
  const result = validateBackup({ kind: "actus-backup", version: 2, exportedAt: "2026-12-21T00:00:00Z", tables });
  assert.equal(result.ok, true, JSON.stringify(result.errors ?? []));
  assert.equal(tables.drive_files[0].provider, "actus");
  assert.deepEqual(tables.drive_provider_settings, []);
  assert.deepEqual(tables.drive_connections, []);
});

test("routes and page wiring: shell, guards, no token responses", () => {
  const page = read("src/app/drive/page.tsx");
  assert.ok(page.includes('<StandaloneShell active="drive">'), "exact ERP shell");
  assert.ok(page.includes("Google Drive") && page.includes("Microsoft OneDrive"), "provider switcher");
  assert.ok(page.includes("Import copy") && page.includes("Export copy"), "import and export");
  const route = read("src/app/api/drive/connections/route.ts");
  assert.ok(route.includes("publicConnection"), "responses strip tokens");
  assert.ok(!route.includes("accessTokenEnc") && !route.includes("refreshTokenEnc"), "route never reads token fields");
  assert.ok(route.includes("driveCanWrite"), "write role gate");
  const callback = read("src/app/api/drive/connections/callback/route.ts");
  assert.ok(callback.includes("consumeOAuthAttempt"), "single-use state");
  assert.ok(callback.includes("attempt.userId !== session.userId"), "attempt bound to signer");
  const download = read("src/app/api/drive/files/[id]/download/route.ts");
  assert.ok(download.includes("canUseConnection"), "download checks connection ownership");
});

function jsonResponse(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });
}

test("token exchange and refresh shapes against mocked provider", async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), body: String(init?.body ?? "") });
    return jsonResponse({ access_token: "at-1", refresh_token: "rt-1", expires_in: 3600, scope: "x" });
  };
  const tokens = await providers.exchangeOAuthCode(
    "google",
    { code: "code-1", redirectUri: "https://example.com/cb", codeVerifier: "verifier-1" },
    fetchImpl
  );
  assert.equal(tokens.accessToken, "at-1");
  assert.ok(calls[0].url.includes("oauth2.googleapis.com/token"));
  assert.ok(calls[0].body.includes("code_verifier=verifier-1"));
  assert.ok(calls[0].body.includes("grant_type=authorization_code"));
  const refreshed = await providers.refreshOAuthTokens("microsoft", "rt-old", async (url, init) => {
    assert.ok(String(url).includes("login.microsoftonline.com"));
    assert.ok(String(init.body).includes("grant_type=refresh_token"));
    return jsonResponse({ access_token: "at-2", expires_in: 3600 });
  });
  assert.equal(refreshed.refreshToken, "rt-old", "absent rotation keeps stored token");
});

test("scratch database: connect, link, privacy, quota, disconnect", async (t) => {
  const live = await findLivePostgres();
  if (!live) {
    t.skip("no live Postgres reachable");
    return;
  }
  const scratch = await setupMigratedScratchDb(live.admin, live.url, "actus_drive_providers");
  process.env.DATABASE_URL = scratch.url;
  const dbMod = await import("../src/lib/db.ts");
  const db = dbMod.getDb();
  const { seedDatabase } = await import("../src/lib/seed.ts");
  await seedDatabase(db);
  try {
    const entity = "Entity 8";
    // Attempt lifecycle: start, consume once, replay finds nothing.
    const { authorizeUrl } = await providers.startDriveConnect(db, {
      entityId: entity,
      userId: "u1",
      userName: "Owner One",
      provider: "google",
      scope: "user",
      redirectUri: "https://example.com/api/drive/connections/callback",
    });
    const state = new URL(authorizeUrl).searchParams.get("state");
    assert.ok(state);
    const attempt = await providers.consumeOAuthAttempt(db, state);
    assert.equal(attempt?.userId, "u1");
    assert.ok(attempt?.codeVerifier);
    assert.equal(await providers.consumeOAuthAttempt(db, state), null, "single use");

    const conn = await providers.saveDriveConnection(db, {
      entityId: entity,
      provider: "google",
      scope: "user",
      ownerUserId: "u1",
      ownerName: "Owner One",
      accountLabel: "owner@example.com",
      tokens: {
        accessToken: "access-plain",
        refreshToken: "refresh-plain",
        expiresAt: new Date(Date.now() + 3600_000).toISOString(),
        scope: "https://www.googleapis.com/auth/drive.file",
      },
    });
    assert.ok(!conn.accessTokenEnc.includes("access-plain"), "tokens encrypted at rest");
    assert.equal(await providers.connectionAccessToken(db, conn), "access-plain");

    // Link a remote file twice: one record, zero quota.
    const linked = await drive.createExternalDriveFile(db, entity, {
      provider: "google",
      connectionId: conn.id,
      remoteId: "g-file-1",
      remoteVersion: "7",
      webUrl: "https://drive.example/g-file-1",
      name: "Quote.pdf",
      contentType: "application/pdf",
      sizeBytes: 5000,
      ownerId: "u1",
      ownerName: "Owner One",
    });
    const again = await drive.createExternalDriveFile(db, entity, {
      provider: "google",
      connectionId: conn.id,
      remoteId: "g-file-1",
      name: "Quote.pdf",
      contentType: "application/pdf",
      sizeBytes: 5000,
      ownerId: "u1",
      ownerName: "Owner One",
    });
    assert.equal(again.id, linked.id, "link is idempotent");
    assert.equal(await drive.driveUsageBytes(db, entity), 0, "external bytes use no quota");

    // Privacy: another viewer cannot list or open the linked file.
    const mine = await drive.listDriveFiles(db, entity, { provider: "google", viewerUserId: "u1" });
    assert.equal(mine.length, 1);
    const theirs = await drive.listDriveFiles(db, entity, { provider: "google", viewerUserId: "u2" });
    assert.equal(theirs.length, 0);
    assert.equal(await drive.getDriveFile(db, entity, linked.id, "u2"), null);
    assert.ok(await drive.getDriveFile(db, entity, linked.id, "u1"));

    // Share links and versions refuse external files.
    await assert.rejects(() => drive.createDriveShare(db, entity, linked, { days: 7, createdBy: "Owner One" }));
    await assert.rejects(() =>
      drive.addDriveFileVersion(db, entity, linked, {
        storageName: "drive-x-v2-abc123.pdf",
        contentType: "application/pdf",
        sizeBytes: 1,
        uploadedBy: "Owner One",
      })
    );

    // Remote list/download/upload against mocked Google.
    const googleFetch = async (url, init) => {
      const u = String(url);
      if (u.includes("uploadType=multipart")) {
        assert.ok(String(init.headers["Content-Type"]).includes("multipart/related"));
        return jsonResponse({ id: "g-new", name: "Export.pdf", mimeType: "application/pdf", size: "9", headRevisionId: "1", webViewLink: "https://drive.example/g-new" });
      }
      if (u.includes("alt=media")) return new Response("pdf-bytes", { status: 200 });
      if (u.includes("/drive/v3/files?")) {
        return jsonResponse({
          files: [
            { id: "g-file-1", name: "Quote.pdf", mimeType: "application/pdf", size: "5000", headRevisionId: "7", webViewLink: "https://drive.example/g-file-1" },
          ],
        });
      }
      throw new Error("unexpected fetch " + u);
    };
    const remoteList = await providers.listRemoteFiles(db, conn, googleFetch);
    assert.equal(remoteList[0].remoteId, "g-file-1");
    const downloaded = await providers.downloadRemoteFile(db, conn, remoteList[0], googleFetch);
    assert.equal(downloaded.bytes.toString(), "pdf-bytes");
    const uploaded = await providers.uploadRemoteFile(
      db,
      conn,
      { name: "Export.pdf", contentType: "application/pdf", bytes: Buffer.from("pdf-bytes") },
      googleFetch
    );
    assert.equal(uploaded.remoteId, "g-new");

    // Disconnect revokes at Google and deletes tokens; records stay.
    let revoked = false;
    await providers.disconnectDriveConnection(db, conn, "Owner One", async (url) => {
      if (String(url).includes("oauth2.googleapis.com/revoke")) revoked = true;
      return jsonResponse({});
    });
    assert.equal(revoked, true);
    const after = await providers.getDriveConnection(db, entity, conn.id);
    assert.equal(after.state, "revoked");
    assert.equal(after.accessTokenEnc, "");
    assert.equal(after.refreshTokenEnc, "");
    assert.ok(await drive.getDriveFile(db, entity, linked.id, "u1"), "link record stays as history");

    // Activity privacy: private linked file events stay private.
    const ownerEvents = await drive.listDriveEvents(db, entity, 50, "u1");
    assert.ok(ownerEvents.some((e) => e.fileId === linked.id), "owner sees linked activity");
    const otherEvents = await drive.listDriveEvents(db, entity, 50, "u2");
    assert.ok(!otherEvents.some((e) => e.fileId === linked.id), "other users do not see private activity");
    assert.ok(!otherEvents.some((e) => e.detail.includes("Quote.pdf")), "private filename does not leak");

    // OneDrive upload always uses a rename-conflict upload session.
    const msConn = await providers.saveDriveConnection(db, {
      entityId: entity,
      provider: "microsoft",
      scope: "user",
      ownerUserId: "u1",
      ownerName: "Owner One",
      accountLabel: "owner@example.com",
      tokens: {
        accessToken: "ms-access",
        refreshToken: "ms-refresh",
        expiresAt: new Date(Date.now() + 3600_000).toISOString(),
        scope: "Files.ReadWrite.AppFolder offline_access",
      },
    });
    let sessionBody = "";
    const msFetch = async (url, init) => {
      const u = String(url);
      if (u.includes("createUploadSession")) {
        sessionBody = String(init.body);
        return jsonResponse({ uploadUrl: "https://upload.example/session-1" });
      }
      if (u === "https://upload.example/session-1") {
        assert.ok(String(init.headers["Content-Range"]).startsWith("bytes 0-"));
        return jsonResponse({ id: "m-new", name: "Export (2).pdf", size: 9, cTag: "c1", file: { mimeType: "application/pdf" }, webUrl: "https://onedrive.example/m-new" });
      }
      throw new Error("unexpected fetch " + u);
    };
    const msUploaded = await providers.uploadRemoteFile(
      db,
      msConn,
      { name: "Export.pdf", contentType: "application/pdf", bytes: Buffer.from("pdf-bytes") },
      msFetch
    );
    assert.ok(sessionBody.includes("conflictBehavior") && sessionBody.includes("rename"), sessionBody);
    assert.equal(msUploaded.name, "Export (2).pdf", "provider rename result is kept");

    // Policy round trip.
    await providers.setDriveProviderPolicy(db, entity, { googleEnabled: false, microsoftEnabled: true }, "Admin");
    const policy = await providers.getDriveProviderPolicy(db, entity);
    assert.deepEqual(policy, { googleEnabled: false, microsoftEnabled: true });
  } finally {
    await dbMod.closeDb().catch(() => undefined);
    await live.admin.query(`DROP DATABASE IF EXISTS "${scratch.dbName}"`).catch(() => undefined);
    await live.admin.end().catch(() => undefined);
  }
});

test("duplicate completion cleanup preserves committed storage objects", () => {
  const driveSrc = fs.readFileSync(path.join(root, "src/lib/drive.ts"), "utf8");
  assert.ok(driveSrc.includes("FROM drive_files WHERE storage_name = ?"), "file rows checked");
  assert.ok(driveSrc.includes("FROM drive_file_versions WHERE storage_name = ?"), "version rows checked");
  for (const rel of ["src/app/api/drive/route.ts", "src/app/api/drive/upload/route.ts", "src/app/api/drive/connections/route.ts"]) {
    const src = fs.readFileSync(path.join(root, rel), "utf8");
    assert.equal((src.match(/deleteFromStorage\(storageName\)/g) || []).length, (src.match(/isDriveStorageReferenced\(db, storageName\)/g) || []).length, rel + " guards every cleanup");
    assert.ok(src.includes("isDriveStorageReferenced(db, storageName).catch(() => true)"), rel + " fails closed");
  }
});

test("google picker authorizes existing files; folders stay on Actus tab", () => {
  const page = read("src/app/drive/page.tsx");
  const route = read("src/app/api/drive/connections/route.ts");
  assert.ok(page.includes("Pick existing Google files"), "picker button");
  assert.ok(page.includes("apis.google.com/js/api.js"), "picker script");
  assert.ok(page.includes('provider === "actus" ? state?.folders.map'), "folders gated to Actus tab");
  assert.ok(route.includes('"picker-token"'), "picker token action");
  assert.ok(route.includes("conn.provider !== \"google\""), "picker token Google only");
  assert.ok(!route.includes("refreshTokenEnc"), "refresh token never in route");
});

test("in-flight refresh cannot undo a disconnect", () => {
  const src = read("src/lib/drive-providers.ts");
  assert.ok(src.includes("AND state = 'connected' AND refresh_token_enc = ?"), "refresh update conditional");
  assert.ok(src.includes("if (!updated.changes)"), "discard when disconnect won");
  assert.ok(src.includes("was disconnected. Connect it again"), "refuse refreshed token");
});

test("stale refresh failure cannot invalidate a reconnected connection", () => {
  const src = read("src/lib/drive-providers.ts");
  assert.ok(src.includes("AND state = 'connected' AND refresh_token_enc = ?"), "state marking conditional on credential version");
});

test("refresh waiters get updated credentials; drive detail reads in preview", () => {
  const src = read("src/lib/drive-providers.ts");
  assert.ok(src.includes("conn.refreshTokenEnc = existing.owner.refreshTokenEnc"), "waiter copy updated");
  const guard = read("src/lib/preview-policy.js");
  assert.ok(guard.includes('path === "/api/drive" && action === "file-detail"'), "file-detail allowed in preview");
});

test("policy read failure fails closed: external paused, Actus Drive stays", async () => {
  const brokenDb = {
    prepare: () => ({
      get: async () => {
        throw new Error("relation drive_provider_settings does not exist");
      },
    }),
  };
  const policy = await providers.getDriveProviderPolicy(brokenDb, "e1");
  assert.deepEqual(policy, { googleEnabled: false, microsoftEnabled: false });
  assert.deepEqual(providers.allowedProviders(policy), ["actus"]);
  assert.equal(
    providers.validateProviderChoice({ provider: "google", scope: "user", policy }).ok,
    false,
    "connect refused while policy unreadable"
  );
  assert.equal(
    providers.validateProviderChoice({ provider: "microsoft", scope: "business", role: "Admin", policy }).ok,
    false
  );
  // No policy row yet is different from a read error: defaults apply.
  const emptyDb = { prepare: () => ({ get: async () => undefined }) };
  assert.deepEqual(await providers.getDriveProviderPolicy(emptyDb, "e1"), {
    googleEnabled: true,
    microsoftEnabled: true,
  });
});

test("activity load never retries without the viewer privacy filter", () => {
  const route = read("src/app/api/drive/route.ts");
  assert.ok(route.includes("listDriveEvents(db, entity, 30, session.userId)"), "viewer-scoped activity");
  assert.ok(!route.includes("listDriveEvents(db, entity, 30)"), "no unfiltered retry");
  assert.ok(route.includes("eventsUnavailable: true"), "unavailable state on error");
  assert.ok(route.includes("events: []"), "empty activity on error, nothing leaked");
  const page = read("src/app/drive/page.tsx");
  assert.ok(page.includes("Drive activity is unavailable right now"), "unavailable state shown");
});

test("picker token goes to the connection owner only, even business scope", () => {
  const business = { provider: "google", scope: "business", ownerUserId: "admin-1" };
  assert.equal(providers.canReceivePickerToken(business, "admin-1"), true, "connecting Admin");
  assert.equal(providers.canReceivePickerToken(business, "writer-2"), false, "another writer gets no token");
  assert.equal(providers.canReceivePickerToken(business, "admin-2"), false, "another Admin gets no token");
  assert.equal(providers.canReceivePickerToken({ provider: "microsoft", ownerUserId: "admin-1" }, "admin-1"), false);
  assert.equal(providers.canReceivePickerToken(business, ""), false);
  // Business use through Actus is unchanged; only the raw token is owner-only.
  assert.equal(
    providers.canUseConnection(
      { state: "connected", entityId: "e1", scope: "business", ownerUserId: "admin-1" },
      { entityId: "e1", userId: "writer-2" }
    ),
    true
  );
  const route = read("src/app/api/drive/connections/route.ts");
  const pickerAt = route.indexOf('"picker-token"');
  const ownerCheckAt = route.indexOf("canReceivePickerToken(conn, session.userId)", pickerAt);
  const tokenAt = route.indexOf("connectionAccessToken(db, conn)", pickerAt);
  assert.ok(pickerAt >= 0 && ownerCheckAt > pickerAt, "owner check in picker-token");
  assert.ok(tokenAt > ownerCheckAt, "owner check runs before any token is fetched");
});

test("upload expected provider must match the connection, fail closed", () => {
  assert.equal(providers.expectedProviderMatches("google", "google"), true);
  assert.equal(providers.expectedProviderMatches("microsoft", "google"), false, "stale tab mismatch");
  assert.equal(providers.expectedProviderMatches("google", null), false, "missing expectation refused");
  assert.equal(providers.expectedProviderMatches("google", undefined), false);
  assert.equal(providers.expectedProviderMatches("actus", "google"), false);
  const connections = read("src/app/api/drive/connections/route.ts");
  assert.ok(
    connections.includes('expectedProviderMatches(conn.provider, form.get("expectedProvider"))'),
    "external upload verifies expected provider against the connection"
  );
  const upload = read("src/app/api/drive/upload/route.ts");
  assert.ok(upload.includes('expectedProviderMatches("actus", expectedProvider)'), "Actus upload refuses mismatch");
  const page = read("src/app/drive/page.tsx");
  assert.ok(page.includes('form.set("expectedProvider", destinationProvider)'), "page sends the tab it showed");
  assert.ok(page.includes('form.set("expectedProvider", "actus")'), "Actus fallback names its provider");
});

test("tab switch clears selection, stale responses ignored, upload gated", () => {
  const page = read("src/app/drive/page.tsx");
  const switchAt = page.indexOf("const switchProvider");
  assert.ok(switchAt >= 0, "single tab-switch path");
  const switchBody = page.slice(switchAt, page.indexOf("}, []);", switchAt));
  assert.ok(switchBody.includes('setConnectionId("")'), "selection cleared immediately on tab switch");
  assert.ok(switchBody.includes("remoteSeqRef.current += 1"), "remote responses invalidated");
  assert.ok(switchBody.includes("loadAbortRef.current?.abort()"), "in-flight load aborted");
  assert.ok(switchBody.includes("connectionsAbortRef.current?.abort()"), "in-flight connections load aborted");
  assert.ok(page.includes("onClick={() => switchProvider(item.id)}"), "tabs use the clearing switch");
  assert.ok(page.includes("seq !== loadSeqRef.current"), "stale file-list response ignored");
  assert.ok(page.includes("seq !== connectionsSeqRef.current"), "stale connections response ignored");
  assert.ok(page.includes("seq !== remoteSeqRef.current"), "stale remote/picker response ignored");
  assert.ok(page.includes("disabled={busy || !uploadReady}"), "upload disabled until destination ready");
  assert.ok(
    page.includes("c.id === connectionId && c.provider === provider"),
    "selected connection must belong to the visible tab"
  );
  assert.ok(page.includes("Uploads on this tab go to"), "destination account shown");
  assert.ok(page.includes("selectedConnection.accountLabel"), "destination account label shown");
  assert.ok(
    page.includes("everyone in this business who can") && page.includes("open Drive can see it"),
    "business-visible warning for import"
  );
});
