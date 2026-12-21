"use client";
// Actus Drive (Dec 18, 2026 collect item 2): the business file
// manager inside the exact main ERP shell. Folders, drag and drop
// upload, rename, move, trash and restore, search, image and PDF
// preview, files linked to the client, project, job, task,
// channel, or invoice they belong to, expiring share links,
// version history, a 10 GB included quota meter, and the Drive
// audit log. Bytes live in Supabase Storage; large files upload
// browser to Storage on a signed URL.
import { useCallback, useEffect, useRef, useState } from "react";
import StandaloneShell from "@/components/StandaloneShell";
import { useConfirm } from "@/components/ConfirmModal";
import { guardedFetch } from "@/lib/preview-guard"; // A01: preview never writes

type DriveFolder = { id: string; parentId: string; name: string; trashedAt: string };
type DriveFile = {
  id: string;
  folderId: string;
  name: string;
  provider?: "actus" | "google" | "microsoft";
  connectionId?: string;
  remoteId?: string;
  webUrl?: string;
  contentType: string;
  sizeBytes: number;
  ownerName: string;
  linkKind: string;
  linkId: string;
  linkLabel: string;
  currentVersion: number;
  updatedAt: string;
  trashedAt: string;
};
type DriveVersion = { id: string; version: number; sizeBytes: number; uploadedBy: string; createdAt: string };
type DriveShare = { id: string; expiresAt: string; createdBy: string; revokedAt: string; downloadCount: number };
type DriveEvent = { id: string; action: string; actor: string; detail: string; createdAt: string };
type DriveProviderId = "actus" | "google" | "microsoft";
type DriveConnection = {
  id: string;
  provider: "google" | "microsoft";
  providerLabel: string;
  scope: "user" | "business";
  ownerName: string;
  accountLabel: string;
  state: string;
};
type ProviderInfo = { id: DriveProviderId; label: string; configured: boolean; allowed: boolean };
type ConnectionsState = {
  entity: string;
  canWrite: boolean;
  isAdmin: boolean;
  policy: { googleEnabled: boolean; microsoftEnabled: boolean };
  providers: ProviderInfo[];
  connections: DriveConnection[];
  callbackUri: string;
  googlePicker?: { apiKey: string; appId: string };
};
type RemoteFile = {
  remoteId: string;
  name: string;
  contentType: string;
  sizeBytes: number;
  webUrl: string;
  isFolder: boolean;
  canDownload: boolean;
};
type DriveState = {
  entity: string;
  provider?: DriveProviderId;
  folderId: string;
  path: DriveFolder[];
  folders: DriveFolder[];
  allFolders: DriveFolder[];
  files: DriveFile[];
  usageBytes: number;
  quotaBytes: number;
  maxFileBytes: number;
  canWrite: boolean;
  storageConfigured: boolean;
  events: DriveEvent[];
  eventsUnavailable?: boolean;
};

const LINK_KINDS = [
  { kind: "client", label: "Client" },
  { kind: "project", label: "Project" },
  { kind: "job", label: "Job" },
  { kind: "task", label: "Task" },
  { kind: "channel", label: "Channel" },
  { kind: "invoice", label: "Invoice" },
];

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return (unit === 0 ? String(Math.round(value)) : value.toFixed(1)) + " " + units[unit];
}

function currentEntity(): string {
  try {
    const fromUrl = new URLSearchParams(window.location.search).get("entity");
    if (fromUrl) return fromUrl;
    return window.localStorage.getItem("actus-entity-choice") || "";
  } catch {
    return "";
  }
}

export default function DrivePage() {
  const [state, setState] = useState<DriveState | null>(null);
  const [folderId, setFolderId] = useState("");
  const [search, setSearch] = useState("");
  const [trashed, setTrashed] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [detail, setDetail] = useState<{ file: DriveFile; versions: DriveVersion[]; shares: DriveShare[] } | null>(null);
  const [shareDays, setShareDays] = useState(7);
  const [shareUrl, setShareUrl] = useState("");
  const [linkKind, setLinkKind] = useState("client");
  const [linkQuery, setLinkQuery] = useState("");
  const [linkResults, setLinkResults] = useState<{ id: string; label: string }[]>([]);
  const [provider, setProvider] = useState<DriveProviderId>("actus");
  const [connectionsState, setConnectionsState] = useState<ConnectionsState | null>(null);
  const [connectionId, setConnectionId] = useState("");
  const [remoteFiles, setRemoteFiles] = useState<RemoteFile[]>([]);
  const [connectScope, setConnectScope] = useState<"user" | "business">("user");
  const [exportConnectionId, setExportConnectionId] = useState("");
  // Request sequence guards: a response from a previous provider
  // tab (or connection) must never overwrite the current one.
  const loadSeqRef = useRef(0);
  const connectionsSeqRef = useRef(0);
  const remoteSeqRef = useRef(0);
  const loadAbortRef = useRef<AbortController | null>(null);
  const connectionsAbortRef = useRef<AbortController | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const versionInputRef = useRef<HTMLInputElement>(null);
  const { confirm, confirmModal } = useConfirm();

  const load = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    loadAbortRef.current?.abort();
    const controller = new AbortController();
    loadAbortRef.current = controller;
    const params = new URLSearchParams();
    const entity = currentEntity();
    if (entity) params.set("entity", entity);
    if (folderId) params.set("folderId", folderId);
    if (search.trim()) params.set("search", search.trim());
    if (trashed) params.set("trashed", "1");
    params.set("provider", provider);
    let res: Response;
    try {
      res = await guardedFetch("/api/drive?" + params.toString(), { signal: controller.signal });
    } catch {
      return; // Aborted by a newer load (tab switch); ignore.
    }
    if (seq !== loadSeqRef.current) return; // Stale tab response.
    const body = (await res.json().catch(() => null)) as (DriveState & { error?: string }) | null;
    if (seq !== loadSeqRef.current) return;
    if (!res.ok || !body || body.error) {
      setError(body?.error || "Drive could not load. Try again in a moment.");
      return;
    }
    setError("");
    setState(body);
  }, [folderId, search, trashed, provider]);

  const loadConnections = useCallback(async () => {
    const seq = ++connectionsSeqRef.current;
    connectionsAbortRef.current?.abort();
    const controller = new AbortController();
    connectionsAbortRef.current = controller;
    const forProvider = provider;
    const params = new URLSearchParams();
    const entity = currentEntity();
    if (entity) params.set("entity", entity);
    let res: Response;
    try {
      res = await guardedFetch("/api/drive/connections?" + params.toString(), { signal: controller.signal });
    } catch {
      return; // Aborted by a newer load (tab switch); ignore.
    }
    if (seq !== connectionsSeqRef.current) return; // Stale tab response.
    const body = (await res.json().catch(() => null)) as (ConnectionsState & { error?: string }) | null;
    if (seq !== connectionsSeqRef.current || !res.ok || !body || body.error) return;
    setConnectionsState(body);
    setConnectionId((current) => {
      if (current && body.connections.some((c) => c.id === current && c.provider === forProvider && c.state === "connected")) return current;
      const first = body.connections.find((c) => c.provider === forProvider && c.state === "connected");
      return first ? first.id : "";
    });
  }, [provider]);

  // Switching tabs clears the selected connection immediately, so
  // an upload can never go to the previous tab's drive while the
  // new tab's connections load. In-flight responses are invalidated.
  const switchProvider = useCallback((next: DriveProviderId) => {
    if (next === provider) return; // same tab: do not invalidate in-flight loads
    loadSeqRef.current += 1;
    connectionsSeqRef.current += 1;
    remoteSeqRef.current += 1;
    loadAbortRef.current?.abort();
    connectionsAbortRef.current?.abort();
    setConnectionId("");
    setExportConnectionId("");
    setRemoteFiles([]);
    setDetail(null);
    setTrashed(false);
    setProvider(next);
  }, [provider]);

  useEffect(() => {
    void loadConnections();
  }, [loadConnections]);

  useEffect(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      const wanted = params.get("provider");
      if (wanted === "google" || wanted === "microsoft" || wanted === "actus") switchProvider(wanted);
      const connected = params.get("connected");
      const driveError = params.get("driveError");
      if (connected) setNotice(connected + " connected. Pick the connection below to see its files.");
      if (driveError) setError(driveError);
    } catch {
      // Plain Drive load.
    }
    // Runs once on mount; switchProvider is stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), search ? 300 : 0);
    return () => window.clearTimeout(timer);
  }, [load, search]);

  async function act(body: Record<string, unknown>): Promise<Record<string, unknown> | null> {
    setBusy(true);
    setError("");
    try {
      const res = await guardedFetch("/api/drive", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ entity: state?.entity || currentEntity(), ...body }),
      });
      const json = (await res.json().catch(() => null)) as Record<string, unknown> | null;
      if (!res.ok || !json || json.error) {
        setError(typeof json?.error === "string" ? json.error : "That Drive action failed. Try again.");
        return null;
      }
      return json;
    } catch {
      setError("That Drive action failed. Check the connection and try again.");
      return null;
    } finally {
      setBusy(false);
    }
  }

  async function actConnections(body: Record<string, unknown>): Promise<Record<string, unknown> | null> {
    setBusy(true);
    setError("");
    try {
      const res = await guardedFetch("/api/drive/connections", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ entity: state?.entity || currentEntity(), ...body }),
      });
      const json = (await res.json().catch(() => null)) as Record<string, unknown> | null;
      if (!res.ok || !json || json.error) {
        setError(typeof json?.error === "string" ? json.error : "That drive action failed. Try again.");
        return null;
      }
      return json;
    } catch {
      setError("That drive action failed. Check the connection and try again.");
      return null;
    } finally {
      setBusy(false);
    }
  }

  async function listRemote() {
    if (!connectionId) return;
    const seq = ++remoteSeqRef.current;
    const forConnectionId = connectionId;
    const json = await actConnections({ action: "list-remote", connectionId: forConnectionId });
    if (seq !== remoteSeqRef.current) return; // Tab or connection changed meanwhile.
    if (json) setRemoteFiles((json.files as RemoteFile[]) || []);
  }

  async function pickGoogleFiles() {
    const picker = connectionsState?.googlePicker;
    if (!connectionId || !picker?.apiKey || !picker?.appId) {
      setError("Google Picker is not configured on this install yet. An Admin adds the Picker API key and app ID, then existing Google files can be picked here.");
      return;
    }
    const seq = remoteSeqRef.current;
    const json = await actConnections({ action: "picker-token", connectionId });
    if (seq !== remoteSeqRef.current) return; // Tab or connection changed meanwhile.
    const accessToken = json && typeof json.accessToken === "string" ? json.accessToken : "";
    if (!accessToken) return;
    const w = window as unknown as {
      gapi?: { load: (name: string, cb: () => void) => void };
      google?: { picker: Record<string, unknown> };
    };
    const loadScript = () =>
      new Promise<void>((resolve, reject) => {
        if (w.gapi) return resolve();
        const script = document.createElement("script");
        script.src = "https://apis.google.com/js/api.js";
        script.onload = () => resolve();
        script.onerror = () => reject(new Error("picker load failed"));
        document.head.appendChild(script);
      });
    try {
      await loadScript();
      await new Promise<void>((resolve) => w.gapi?.load("picker", () => resolve()));
      const gp = w.google?.picker as unknown as {
        DocsView: new () => { setIncludeFolders: (v: boolean) => unknown };
        PickerBuilder: new () => {
          addView: (v: unknown) => unknown;
          setOAuthToken: (t: string) => unknown;
          setDeveloperKey: (k: string) => unknown;
          setAppId: (id: string) => unknown;
          enableFeature: (f: unknown) => unknown;
          setCallback: (cb: (data: { action?: string; docs?: Record<string, unknown>[] }) => void) => unknown;
          build: () => { setVisible: (v: boolean) => void };
        };
        Feature: { MULTISELECT_ENABLED: unknown };
        Action: { PICKED: string };
      };
      const view = new gp.DocsView();
      view.setIncludeFolders(true);
      const builder = new gp.PickerBuilder() as unknown as Record<string, (...args: unknown[]) => unknown>;
      builder.addView(view);
      builder.setOAuthToken(accessToken);
      builder.setDeveloperKey(picker.apiKey);
      builder.setAppId(picker.appId);
      builder.enableFeature(gp.Feature.MULTISELECT_ENABLED);
      builder.setCallback((data: { action?: string; docs?: Record<string, unknown>[] }) => {
        if (seq !== remoteSeqRef.current) return; // Picked for a tab no longer shown.
        if (data.action !== gp.Action.PICKED || !data.docs?.length) return;
        setRemoteFiles(
          data.docs.map((doc) => ({
            remoteId: String(doc.id || ""),
            name: String(doc.name || "Google file"),
            contentType: String(doc.mimeType || ""),
            sizeBytes: Number(doc.sizeBytes) || 0,
            webUrl: String(doc.url || ""),
            isFolder: String(doc.mimeType || "").endsWith(".folder"),
            canDownload: true,
          })).filter((f) => f.remoteId)
        );
        setNotice("Picked from Google Drive. Link or import each file below.");
      });
      (builder.build() as { setVisible: (v: boolean) => void }).setVisible(true);
    } catch {
      setError("Google Picker could not load. Check the Picker API key restrictions, then try again.");
    }
  }

  const selectedConnection =
    provider === "actus"
      ? null
      : connectionsState?.connections.find(
          (c) => c.id === connectionId && c.provider === provider && c.state === "connected"
        ) ?? null;
  // Upload stays disabled until the visible tab, the loaded file
  // list, and (for external providers) the selected connection all
  // agree on the destination.
  const uploadReady =
    Boolean(state) && state?.provider === provider && (provider === "actus" || Boolean(selectedConnection));

  async function uploadOne(file: File, existingFileId?: string) {
    if (!state) return;
    if (!existingFileId && !uploadReady) {
      setError("Wait for this tab to finish loading and pick its connection, then upload.");
      return;
    }
    if (provider !== "actus" && !existingFileId) {
      if (!selectedConnection || !uploadReady) {
        setError("Connect and pick a drive connection for this tab first, then upload.");
        return;
      }
      const destinationProvider = provider;
      const destinationConnectionId = selectedConnection.id;
      setBusy(true);
      setError("");
      try {
        const form = new FormData();
        form.set("file", file);
        form.set("entity", state.entity);
        form.set("connectionId", destinationConnectionId);
        form.set("expectedProvider", destinationProvider);
        const res = await guardedFetch("/api/drive/connections", { method: "POST", body: form });
        const json = (await res.json().catch(() => null)) as { error?: string } | null;
        if (!res.ok || json?.error) {
          setError(json?.error || "The upload failed. Try again.");
          return;
        }
        setNotice(file.name + " uploaded and linked.");
        await load();
        await listRemote();
      } finally {
        setBusy(false);
      }
      return;
    }
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const init = await act(
        existingFileId
          ? { action: "version-init", id: existingFileId, sizeBytes: file.size }
          : { action: "upload-init", name: file.name, sizeBytes: file.size, folderId }
      );
      if (!init) return;
      if (init.mode === "signed" && typeof init.signedUrl === "string") {
        // Same shape the Supabase storage SDK sends to a signed
        // upload URL: PUT with a form body carrying cacheControl
        // and the file, x-upsert false so nothing is overwritten.
        const form = new FormData();
        form.append("cacheControl", "3600");
        form.append("", file);
        const put = await guardedFetch(init.signedUrl, {
          method: "PUT",
          headers: { "x-upsert": "false" },
          body: form,
        });
        if (!put.ok) {
          setError("The upload to storage failed. Try again.");
          return;
        }
        const done = await act(
          existingFileId
            ? { action: "version-complete", id: existingFileId, storageName: init.storageName }
            : {
                action: "upload-complete",
                fileId: init.fileId,
                storageName: init.storageName,
                name: file.name,
                folderId,
              }
        );
        if (!done) return;
      } else {
        const form = new FormData();
        form.set("file", file);
        form.set("entity", state.entity);
        form.set("expectedProvider", "actus");
        if (existingFileId) form.set("fileId", existingFileId);
        else form.set("folderId", folderId);
        const res = await guardedFetch("/api/drive/upload", { method: "POST", body: form });
        const json = (await res.json().catch(() => null)) as { error?: string } | null;
        if (!res.ok || json?.error) {
          setError(json?.error || "The upload failed. Try again.");
          return;
        }
      }
      setNotice(existingFileId ? "New version uploaded." : file.name + " uploaded to Drive.");
      if (detail && existingFileId === detail.file.id) await openDetail(detail.file);
      await load();
    } finally {
      setBusy(false);
    }
  }

  async function uploadFiles(files: FileList | File[]) {
    for (const file of Array.from(files)) {
      await uploadOne(file);
    }
  }

  async function openDetail(file: DriveFile) {
    const json = await act({ action: "file-detail", id: file.id });
    if (!json) return;
    setShareUrl("");
    setLinkResults([]);
    setLinkQuery("");
    setDetail({
      file: json.file as DriveFile,
      versions: (json.versions as DriveVersion[]) || [],
      shares: (json.shares as DriveShare[]) || [],
    });
  }

  async function searchLinkRecords() {
    const params = new URLSearchParams({ kind: linkKind, q: linkQuery });
    if (state?.entity) params.set("entity", state.entity);
    const res = await guardedFetch("/api/drive/link-search?" + params.toString());
    const body = (await res.json().catch(() => null)) as { results?: { id: string; label: string }[]; error?: string } | null;
    if (!res.ok || !body || body.error) {
      setError(body?.error || "Record search failed. Try again.");
      return;
    }
    setLinkResults(body.results || []);
  }

  const usagePct = state ? Math.min(100, (state.usageBytes / state.quotaBytes) * 100) : 0;
  const detailFile = detail?.file;
  const previewUrl =
    detailFile && state
      ? "/api/drive/files/" + detailFile.id + "/download?entity=" + encodeURIComponent(state.entity) + "&inline=1"
      : "";
  const downloadUrl = (file: DriveFile, version?: number) =>
    "/api/drive/files/" +
    file.id +
    "/download?entity=" +
    encodeURIComponent(state?.entity || "") +
    (version ? "&version=" + version : "");

  return (
    <StandaloneShell active="drive">
      {confirmModal}
      <main className="drive-page">
        <div className="drive-head">
          <div>
            <h1>Drive</h1>
            <p>
              Files for this business, in folders or linked to the client, project, job, task, channel, or invoice
              they belong to. Share a file with an expiring link when someone outside the business needs it.
            </p>
          </div>
          {state ? (
            <div className="drive-quota" aria-label="Drive storage used">
              <strong>
                {formatBytes(state.usageBytes)} of {formatBytes(state.quotaBytes)} included
              </strong>
              <div className="drive-quota-bar">
                <div className="drive-quota-fill" style={{ width: usagePct + "%" }} />
              </div>
              <span>Every version counts. Trashed files count until purged.</span>
            </div>
          ) : null}
        </div>

        {error ? <p className="drive-error">{error}</p> : null}
        {notice ? <p className="drive-notice">{notice}</p> : null}
        {state && !state.storageConfigured ? (
          <p className="drive-error">
            Uploads need Supabase Storage connected before files can be stored. The Doctor checks this on launch.
          </p>
        ) : null}
        {state && !state.canWrite ? (
          <p className="drive-notice">Your role can view and download files in Drive.</p>
        ) : null}

        <div className="drive-actions" role="tablist" aria-label="Drive provider" style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
          {(
            [
              { id: "actus", label: "Actus Drive" },
              { id: "google", label: "Google Drive" },
              { id: "microsoft", label: "Microsoft OneDrive" },
            ] as { id: DriveProviderId; label: string }[]
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={provider === item.id}
              className={"btn" + (provider === item.id ? " btn-primary" : "")}
              onClick={() => switchProvider(item.id)}
            >
              {item.label}
            </button>
          ))}
        </div>

        {provider !== "actus" && connectionsState ? (
          <section className="drive-detail" aria-label="Provider connection">
            <h2>{provider === "google" ? "Google Drive" : "Microsoft OneDrive"}</h2>
            <p>
              {provider === "google"
                ? "Actus can only see files it created or files you pick for Actus. Files stay in your Google account and use none of the included Actus Drive storage."
                : "Actus gets its own folder inside OneDrive and nothing else. Files stay in your Microsoft account and use none of the included Actus Drive storage."}{" "}
              Link a file to keep it with the work, import a copy into Actus Drive, or export an Actus Drive file out.
              Sharing stays with the provider, where its own permissions decide who can open a file.
            </p>
            {(() => {
              const info = connectionsState.providers.find((item) => item.id === provider);
              if (info && !info.allowed) return <p className="drive-error">An Admin has switched this provider off for this business.</p>;
              if (info && !info.configured) {
                return (
                  <p className="drive-error">
                    This provider is not configured on this install yet. An Admin adds the client ID and secret to the
                    server environment and registers this redirect URI with the provider: {connectionsState.callbackUri}
                  </p>
                );
              }
              return null;
            })()}
            {connectionsState.canWrite ? (
              <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
                <label>
                  Connect as{" "}
                  <select value={connectScope} onChange={(e) => setConnectScope(e.target.value as "user" | "business")}>
                    <option value="user">My drive (private to me)</option>
                    {connectionsState.isAdmin ? <option value="business">Business drive (shared, Admin)</option> : null}
                  </select>
                </label>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={busy}
                  onClick={async () => {
                    const json = await actConnections({ action: "start", provider, scope: connectScope });
                    if (json && typeof json.authorizeUrl === "string") window.location.href = json.authorizeUrl;
                  }}
                >
                  Connect {provider === "google" ? "Google Drive" : "Microsoft OneDrive"}
                </button>
              </div>
            ) : null}
            {connectionsState.connections.filter((c) => c.provider === provider).length ? (
              <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
                <label>
                  Connection{" "}
                  <select value={connectionId} onChange={(e) => { remoteSeqRef.current += 1; setConnectionId(e.target.value); setRemoteFiles([]); }}>
                    <option value="">Pick a connection</option>
                    {connectionsState.connections
                      .filter((c) => c.provider === provider)
                      .map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.scope === "business" ? "Business" : c.ownerName} · {c.accountLabel || c.providerLabel} · {c.state}
                        </option>
                      ))}
                  </select>
                </label>
                <button type="button" className="btn" disabled={busy || !connectionId} onClick={() => void listRemote()}>
                  Show files
                </button>
                {provider === "google" && connectionsState.canWrite ? (
                  <button type="button" className="btn" disabled={busy || !connectionId} onClick={() => void pickGoogleFiles()}>
                    Pick existing Google files
                  </button>
                ) : null}
                {connectionsState.canWrite && connectionId ? (
                  <button
                    type="button"
                    className="btn"
                    disabled={busy}
                    onClick={async () => {
                      const ok = await confirm({
                        title: "Disconnect this drive?",
                        body: "Actus deletes its tokens and stops reading the provider. Files stay where they are, and linked records stay as history.",
                        confirmLabel: "Disconnect",
                      });
                      if (ok && (await actConnections({ action: "disconnect", connectionId }))) {
                        setConnectionId("");
                        setRemoteFiles([]);
                        await loadConnections();
                        await load();
                      }
                    }}
                  >
                    Disconnect
                  </button>
                ) : null}
              </div>
            ) : (
              <p>No connection yet for this provider.</p>
            )}
            {selectedConnection ? (
              <p className="drive-notice">
                Uploads on this tab go to {selectedConnection.providerLabel} ·{" "}
                {selectedConnection.accountLabel || selectedConnection.ownerName} (
                {selectedConnection.scope === "business" ? "business drive, shared in this business" : "my drive, private to " + selectedConnection.ownerName}
                ). Import copy is different: it puts a copy in Actus Drive, where everyone in this business who can
                open Drive can see it.
              </p>
            ) : (
              <p className="drive-notice">
                Pick a connected {provider === "google" ? "Google Drive" : "Microsoft OneDrive"} connection above
                before uploading. Upload stays off until the destination account is shown here.
              </p>
            )}
            {remoteFiles.length ? (
              <ul>
                {remoteFiles.map((remote) => (
                  <li key={remote.remoteId}>
                    {remote.name} · {remote.isFolder ? "Folder" : formatBytes(remote.sizeBytes)}{" "}
                    {remote.webUrl ? (
                      <a href={remote.webUrl} target="_blank" rel="noreferrer">
                        Open
                      </a>
                    ) : null}{" "}
                    {connectionsState.canWrite && !remote.isFolder ? (
                      <>
                        <button
                          type="button"
                          className="btn"
                          disabled={busy}
                          onClick={async () => {
                            if (await actConnections({ action: "link-remote", connectionId, remoteId: remote.remoteId })) {
                              setNotice(remote.name + " linked. The file stays with the provider.");
                              await load();
                            }
                          }}
                        >
                          Link
                        </button>{" "}
                        <button
                          type="button"
                          className="btn"
                          disabled={busy}
                          onClick={async () => {
                            if (await actConnections({ action: "import-remote", connectionId, remoteId: remote.remoteId })) {
                              setNotice(remote.name + " imported into Actus Drive.");
                            }
                          }}
                        >
                          Import copy
                        </button>
                      </>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : null}
            {connectionsState.isAdmin ? (
              <div style={{ display: "flex", flexWrap: "wrap", gap: 12 }}>
                <label>
                  <input
                    type="checkbox"
                    checked={connectionsState.policy.googleEnabled}
                    onChange={async (e) => {
                      const json = await actConnections({
                        action: "set-policy",
                        googleEnabled: e.target.checked,
                        microsoftEnabled: connectionsState.policy.microsoftEnabled,
                      });
                      if (json) await loadConnections();
                    }}
                  />{" "}
                  Allow Google Drive
                </label>
                <label>
                  <input
                    type="checkbox"
                    checked={connectionsState.policy.microsoftEnabled}
                    onChange={async (e) => {
                      const json = await actConnections({
                        action: "set-policy",
                        googleEnabled: connectionsState.policy.googleEnabled,
                        microsoftEnabled: e.target.checked,
                      });
                      if (json) await loadConnections();
                    }}
                  />{" "}
                  Allow Microsoft OneDrive
                </label>
              </div>
            ) : null}
          </section>
        ) : null}

        <div className="drive-toolbar">
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search files by name"
            aria-label="Search files by name"
          />
          <button type="button" className="btn" onClick={() => { setTrashed((v) => !v); setDetail(null); }}>
            {trashed ? "Back to files" : "Trash"}
          </button>
          {state?.canWrite && !trashed ? (
            <>
              {provider === "actus" ? (
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={async () => {
                  const name = window.prompt("New folder name");
                  if (!name) return;
                  if (await act({ action: "create-folder", name, parentId: folderId })) await load();
                }}
              >
                New folder
              </button>
              ) : null}
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy || !uploadReady}
                title={uploadReady ? undefined : "Pick this tab's connected drive first"}
                onClick={() => fileInputRef.current?.click()}
              >
                Upload files
              </button>
              <input
                ref={fileInputRef}
                type="file"
                multiple
                hidden
                onChange={(e) => {
                  if (e.target.files) void uploadFiles(e.target.files);
                  e.target.value = "";
                }}
              />
            </>
          ) : null}
        </div>

        {provider === "actus" && !trashed && !search && state ? (
          <nav className="drive-crumbs" aria-label="Folder path">
            <button type="button" onClick={() => setFolderId("")}>Drive</button>
            {state.path.map((folder) => (
              <span key={folder.id}>
                <span aria-hidden="true">/</span>{" "}
                <button type="button" onClick={() => setFolderId(folder.id)}>{folder.name}</button>
              </span>
            ))}
          </nav>
        ) : null}

        {provider === "actus" && state?.canWrite && !trashed ? (
          <div
            className={"drive-drop" + (dragging ? " dragging" : "")}
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              if (e.dataTransfer.files.length) void uploadFiles(e.dataTransfer.files);
            }}
          >
            Drag files here to upload. Up to 100 MB each.
          </div>
        ) : null}

        {!state ? <p>Loading Drive…</p> : null}
        {state && (provider !== "actus" || state.folders.length === 0) && state.files.length === 0 ? (
          <p>{trashed ? "Trash is empty." : search ? "No files match that search." : provider === "actus" ? "Nothing here yet. Upload the first file." : "No linked files yet. Connect above, show files, then link or import one."}</p>
        ) : null}

        <div className="drive-grid">
          {provider === "actus" ? state?.folders.map((folder) => (
            <article key={folder.id} className="drive-card">
              <h3>
                <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true" style={{ verticalAlign: "-3px", marginRight: 6 }}>
                  <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
                </svg>
                {folder.name}
              </h3>
              <span className="drive-meta">Folder</span>
              <div className="drive-actions">
                {!trashed ? (
                  <button type="button" className="btn" onClick={() => { setFolderId(folder.id); setDetail(null); }}>
                    Open
                  </button>
                ) : null}
                {state.canWrite ? (
                  <>
                    {!trashed ? (
                      <button
                        type="button"
                        className="btn"
                        onClick={async () => {
                          const name = window.prompt("Rename folder", folder.name);
                          if (name && (await act({ action: "rename-folder", id: folder.id, name }))) await load();
                        }}
                      >
                        Rename
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="btn"
                      onClick={async () => {
                        const action = trashed ? "restore-folder" : "trash-folder";
                        if (await act({ action, id: folder.id })) await load();
                      }}
                    >
                      {trashed ? "Restore" : "Trash"}
                    </button>
                  </>
                ) : null}
              </div>
            </article>
          )) : null}
          {state?.files.map((file) => (
            <article key={file.id} className="drive-card">
              <h3>{file.name}</h3>
              <span className="drive-meta">
                {formatBytes(file.sizeBytes)}
                {file.provider && file.provider !== "actus"
                  ? " · " + (file.provider === "google" ? "Google Drive" : "Microsoft OneDrive")
                  : " · v" + file.currentVersion}{" "}
                · {file.ownerName}
              </span>
              {file.linkKind ? (
                <span>
                  <span className="drive-link-chip">
                    {LINK_KINDS.find((k) => k.kind === file.linkKind)?.label || file.linkKind}: {file.linkLabel || file.linkId}
                  </span>
                </span>
              ) : null}
              <div className="drive-actions">
                <button type="button" className="btn" onClick={() => void openDetail(file)}>
                  Details
                </button>
                <a className="btn" href={downloadUrl(file)}>
                  Download
                </a>
                {file.webUrl ? (
                  <a className="btn" href={file.webUrl} target="_blank" rel="noreferrer">
                    Open in provider
                  </a>
                ) : null}
                {state.canWrite ? (
                  <button
                    type="button"
                    className="btn"
                    onClick={async () => {
                      const action = trashed ? "restore-file" : "trash-file";
                      if (await act({ action, id: file.id })) {
                        setDetail(null);
                        await load();
                      }
                    }}
                  >
                    {trashed ? "Restore" : "Trash"}
                  </button>
                ) : null}
                {state.canWrite && trashed ? (
                  <button
                    type="button"
                    className="btn btn-danger"
                    onClick={async () => {
                      const ok = await confirm({
                        title: "Purge this file?",
                        body: file.name + " and every version will be permanently deleted. This cannot be undone.",
                        confirmLabel: "Purge file",
                      });
                      if (ok && (await act({ action: "purge-file", id: file.id }))) {
                        setDetail(null);
                        await load();
                      }
                    }}
                  >
                    Purge
                  </button>
                ) : null}
              </div>
            </article>
          ))}
        </div>

        {detail && detailFile && state ? (
          <section className="drive-detail" aria-label={"Details for " + detailFile.name}>
            <div>
              <h2>{detailFile.name}</h2>
              <span className="drive-meta">
                {formatBytes(detailFile.sizeBytes)}
                {detailFile.provider && detailFile.provider !== "actus"
                  ? " · " + (detailFile.provider === "google" ? "Google Drive" : "Microsoft OneDrive") + " linked file"
                  : " · version " + detailFile.currentVersion}{" "}
                · uploaded by {detailFile.ownerName}
              </span>
            </div>
            {detailFile.contentType.startsWith("image/") ? (
              <div className="drive-preview">
                {/* Preview streams through the permission checked download route. */}
                <img src={previewUrl} alt={detailFile.name} />
              </div>
            ) : detailFile.contentType === "application/pdf" ? (
              <div className="drive-preview">
                <iframe src={previewUrl} title={"Preview of " + detailFile.name} />
              </div>
            ) : null}
            <div className="drive-actions" style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
              <a className="btn btn-primary" href={downloadUrl(detailFile)}>
                Download
              </a>
              {detailFile.webUrl ? (
                <a className="btn" href={detailFile.webUrl} target="_blank" rel="noreferrer">
                  Open in provider
                </a>
              ) : null}
              {state.canWrite && detailFile.provider && detailFile.provider !== "actus" && detailFile.connectionId && detailFile.remoteId ? (
                <button
                  type="button"
                  className="btn"
                  disabled={busy}
                  title="Import puts a copy in Actus Drive, where everyone in this business who can open Drive can see it."
                  onClick={async () => {
                    if (
                      await actConnections({
                        action: "import-remote",
                        connectionId: detailFile.connectionId,
                        remoteId: detailFile.remoteId,
                      })
                    ) {
                      setNotice(detailFile.name + " imported into Actus Drive.");
                    }
                  }}
                >
                  Import copy to Actus Drive
                </button>
              ) : null}
              {state.canWrite && (!detailFile.provider || detailFile.provider === "actus") && connectionsState?.connections.some((c) => c.state === "connected") ? (
                <>
                  <label>
                    Export to{" "}
                    <select value={exportConnectionId} onChange={(e) => setExportConnectionId(e.target.value)}>
                      <option value="">Pick a connection</option>
                      {connectionsState.connections
                        .filter((c) => c.state === "connected")
                        .map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.providerLabel} · {c.accountLabel || c.ownerName} · {c.scope === "business" ? "Business" : "My drive"}
                          </option>
                        ))}
                    </select>
                  </label>
                  <button
                    type="button"
                    className="btn"
                    disabled={busy || !exportConnectionId}
                    onClick={async () => {
                      if (await actConnections({ action: "export-file", connectionId: exportConnectionId, fileId: detailFile.id })) {
                        setNotice(detailFile.name + " exported. The copy lives with the provider and is linked here.");
                        await load();
                      }
                    }}
                  >
                    Export copy
                  </button>
                </>
              ) : null}
              {state.canWrite && (!detailFile.provider || detailFile.provider === "actus") ? (
                <>
                  <button
                    type="button"
                    className="btn"
                    onClick={async () => {
                      const name = window.prompt("Rename file", detailFile.name);
                      if (name && (await act({ action: "rename-file", id: detailFile.id, name }))) {
                        await openDetail(detailFile);
                        await load();
                      }
                    }}
                  >
                    Rename
                  </button>
                  <label>
                    Move to{" "}
                    <select
                      value={detailFile.folderId}
                      onChange={async (e) => {
                        if (await act({ action: "move-file", id: detailFile.id, folderId: e.target.value })) {
                          await openDetail(detailFile);
                          await load();
                        }
                      }}
                    >
                      <option value="">Drive root</option>
                      {state.allFolders.map((folder) => (
                        <option key={folder.id} value={folder.id}>
                          {folder.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <button type="button" className="btn" disabled={busy} onClick={() => versionInputRef.current?.click()}>
                    Upload new version
                  </button>
                  <input
                    ref={versionInputRef}
                    type="file"
                    hidden
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (file) void uploadOne(file, detailFile.id);
                      e.target.value = "";
                    }}
                  />
                </>
              ) : null}
            </div>

            <section>
              <h3>Linked record</h3>
              {detailFile.linkKind ? (
                <p>
                  <span className="drive-link-chip">
                    {LINK_KINDS.find((k) => k.kind === detailFile.linkKind)?.label || detailFile.linkKind}:{" "}
                    {detailFile.linkLabel || detailFile.linkId}
                  </span>
                </p>
              ) : (
                <p>Not linked to a record yet.</p>
              )}
              {state.canWrite ? (
                <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
                  <select value={linkKind} onChange={(e) => setLinkKind(e.target.value)} aria-label="Record type">
                    {LINK_KINDS.map((k) => (
                      <option key={k.kind} value={k.kind}>
                        {k.label}
                      </option>
                    ))}
                  </select>
                  <input
                    value={linkQuery}
                    onChange={(e) => setLinkQuery(e.target.value)}
                    placeholder="Search records by name"
                    aria-label="Search records by name"
                    style={{ padding: "8px 10px", borderRadius: 8 }}
                  />
                  <button type="button" className="btn" onClick={() => void searchLinkRecords()}>
                    Search
                  </button>
                  {detailFile.linkKind ? (
                    <button
                      type="button"
                      className="btn"
                      onClick={async () => {
                        if (await act({ action: "link-file", id: detailFile.id, linkKind: "", linkId: "", linkLabel: "" })) {
                          await openDetail(detailFile);
                          await load();
                        }
                      }}
                    >
                      Clear link
                    </button>
                  ) : null}
                </div>
              ) : null}
              {linkResults.length ? (
                <ul>
                  {linkResults.map((result) => (
                    <li key={result.id}>
                      {result.label}{" "}
                      <button
                        type="button"
                        className="btn"
                        onClick={async () => {
                          if (
                            await act({
                              action: "link-file",
                              id: detailFile.id,
                              linkKind,
                              linkId: result.id,
                              linkLabel: result.label,
                            })
                          ) {
                            await openDetail(detailFile);
                            await load();
                          }
                        }}
                      >
                        Link
                      </button>
                    </li>
                  ))}
                </ul>
              ) : null}
            </section>

            {!detailFile.provider || detailFile.provider === "actus" ? (
            <section>
              <h3>Share link</h3>
              <p>Create an expiring link for someone outside the business. Anyone with the link can download this file until it expires or you revoke it.</p>
              {state.canWrite ? (
                <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
                  <label>
                    Expires in{" "}
                    <select value={shareDays} onChange={(e) => setShareDays(Number(e.target.value))}>
                      <option value={1}>1 day</option>
                      <option value={7}>7 days</option>
                      <option value={30}>30 days</option>
                      <option value={90}>90 days</option>
                    </select>
                  </label>
                  <button
                    type="button"
                    className="btn"
                    onClick={async () => {
                      const json = await act({ action: "create-share", id: detailFile.id, days: shareDays });
                      if (json && typeof json.sharePath === "string") {
                        setShareUrl(window.location.origin + json.sharePath);
                        await openDetail(detailFile);
                      }
                    }}
                  >
                    Create share link
                  </button>
                </div>
              ) : null}
              {shareUrl ? (
                <p>
                  <input readOnly value={shareUrl} style={{ width: "100%", padding: "9px 11px", borderRadius: 8 }} aria-label="Share link" />
                </p>
              ) : null}
              {detail.shares.length ? (
                <ul>
                  {detail.shares.map((share) => (
                    <li key={share.id}>
                      Created by {share.createdBy} · expires {new Date(share.expiresAt).toLocaleDateString()} ·{" "}
                      {share.downloadCount} downloads
                      {share.revokedAt ? " · revoked" : ""}
                      {state.canWrite && !share.revokedAt ? (
                        <>
                          {" "}
                          <button
                            type="button"
                            className="btn"
                            onClick={async () => {
                              if (await act({ action: "revoke-share", id: detailFile.id, shareId: share.id })) {
                                await openDetail(detailFile);
                              }
                            }}
                          >
                            Revoke
                          </button>
                        </>
                      ) : null}
                    </li>
                  ))}
                </ul>
              ) : null}
            </section>
            ) : (
              <section>
                <h3>Sharing and versions</h3>
                <p>
                  Actus share links and version history work for Actus Drive files. For this linked file, sharing and
                  versions stay with the provider, where its own permissions decide who can open it.
                </p>
              </section>
            )}
            {!detailFile.provider || detailFile.provider === "actus" ? (
            <section>
              <h3>Versions</h3>
              <ul>
                {detail.versions.map((version) => (
                  <li key={version.id}>
                    v{version.version} · {formatBytes(version.sizeBytes)} · {version.uploadedBy} ·{" "}
                    {new Date(version.createdAt).toLocaleString()}{" "}
                    <a href={downloadUrl(detailFile, version.version)}>Download</a>
                  </li>
                ))}
              </ul>
            </section>
            ) : null}
          </section>
        ) : null}

        {state?.eventsUnavailable ? (
          <section className="drive-events">
            <h2>Recent Drive activity</h2>
            <p>Drive activity is unavailable right now. Files above are unaffected; try again in a moment.</p>
          </section>
        ) : state?.events.length ? (
          <section className="drive-events">
            <h2>Recent Drive activity</h2>
            <ul>
              {state.events.map((event) => (
                <li key={event.id}>
                  {new Date(event.createdAt).toLocaleString()} · {event.actor} · {event.action} · {event.detail}
                </li>
              ))}
            </ul>
          </section>
        ) : null}
      </main>
    </StandaloneShell>
  );
}
