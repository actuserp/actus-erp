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
type DriveState = {
  entity: string;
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
  const fileInputRef = useRef<HTMLInputElement>(null);
  const versionInputRef = useRef<HTMLInputElement>(null);
  const { confirm, confirmModal } = useConfirm();

  const load = useCallback(async () => {
    const params = new URLSearchParams();
    const entity = currentEntity();
    if (entity) params.set("entity", entity);
    if (folderId) params.set("folderId", folderId);
    if (search.trim()) params.set("search", search.trim());
    if (trashed) params.set("trashed", "1");
    const res = await guardedFetch("/api/drive?" + params.toString());
    const body = (await res.json().catch(() => null)) as (DriveState & { error?: string }) | null;
    if (!res.ok || !body || body.error) {
      setError(body?.error || "Drive could not load. Try again in a moment.");
      return;
    }
    setError("");
    setState(body);
  }, [folderId, search, trashed]);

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

  async function uploadOne(file: File, existingFileId?: string) {
    if (!state) return;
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
              <button type="button" className="btn btn-primary" disabled={busy} onClick={() => fileInputRef.current?.click()}>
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

        {!trashed && !search && state ? (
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

        {state?.canWrite && !trashed ? (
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
        {state && state.folders.length === 0 && state.files.length === 0 ? (
          <p>{trashed ? "Trash is empty." : search ? "No files match that search." : "Nothing here yet. Upload the first file."}</p>
        ) : null}

        <div className="drive-grid">
          {state?.folders.map((folder) => (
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
          ))}
          {state?.files.map((file) => (
            <article key={file.id} className="drive-card">
              <h3>{file.name}</h3>
              <span className="drive-meta">
                {formatBytes(file.sizeBytes)} · v{file.currentVersion} · {file.ownerName}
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
                {formatBytes(detailFile.sizeBytes)} · version {detailFile.currentVersion} · uploaded by {detailFile.ownerName}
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
              {state.canWrite ? (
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
          </section>
        ) : null}

        {state?.events.length ? (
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
