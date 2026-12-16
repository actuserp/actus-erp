// Widget Library (Dec 15, 2026). A widget is an installable
// sub-tab, like a plugin: browse, search, add it to this business
// or just yourself, disable or remove it, keep or delete its data.
// Build one with AI from a prompt, submit one from GitHub for the
// library (Brendan approves core; anyone can offer a community
// widget), or install a private widget straight from a GitHub URL
// with no library approval.
//
// Runtime: declarative blocks only, rendered inside a sandboxed
// iframe (sandbox="allow-scripts", no same-origin) with a strict
// CSP. The widget talks to Actus only through postMessage, and the
// parent enforces the manifest permissions against the API.
"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import StandaloneShell from "@/components/StandaloneShell";
import { useConfirm } from "@/components/ConfirmModal";
import { widgetDocument } from "@/lib/widget-runtime";

type Block = {
  type: string; title?: string; body?: string; src?: string;
  series?: { label: string; value: number }[]; source?: string;
  inputs?: { key: string; label: string; value: number }[]; formula?: string;
  minutes?: number;
  fields?: { key: string; label: string; kind: string; options?: string[] }[];
  targetDb?: string;
};
type Manifest = {
  slug: string; name: string; version: string; description: string;
  category: string; icon: string; author: string; permissions: string[];
  parentKey: string; blocks: Block[]; aiPrompt?: string;
};
type Pkg = {
  manifest: Manifest; status: string; tier: string; releaseId: string;
  ownerEntity: string; sourceUrl: string;
  reviewNote: string; checks: { id: string; label: string; ok: boolean; detail: string }[];
  screenshots: string[]; createdBy: string; checksum: string;
};
type Install = {
  id: string; slug: string; version: string; scope: string; ownerEmail: string;
  tier: string; ownerEntity: string; releaseId: string; enabled: boolean;
  tabId: string; updateAvailable: boolean; latestVersion: string; latestReleaseId: string;
};

const card: React.CSSProperties = {
  border: "1px solid var(--border, #ddd)", borderRadius: 12, padding: "1rem",
};
const badge = (bg: string): React.CSSProperties => ({
  display: "inline-block", padding: "0.1rem 0.5rem", borderRadius: 999,
  background: bg, color: "#fff", fontSize: "0.75rem", fontWeight: 700, marginRight: 6,
});

function compareVersionStrings(a: string, b: string): number {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  }
  return 0;
}

export default function WidgetsPage() {
  const { confirm, confirmModal } = useConfirm();
  const [businesses, setBusinesses] = useState<{ entity: string; name: string }[]>([]);
  const [entity, setEntity] = useState("");
  const [entityName, setEntityName] = useState("");
  const [library, setLibrary] = useState<Pkg[]>([]);
  const [installs, setInstalls] = useState<Install[]>([]);
  const [canManage, setCanManage] = useState(false);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("All");
  const [openInstallId, setOpenInstallId] = useState("");
  const [embedTarget, setEmbedTarget] = useState("");
  const [embed, setEmbed] = useState(false);
  const [prompt, setPrompt] = useState("");
  const [githubUrl, setGithubUrl] = useState("");
  const [privateUrl, setPrivateUrl] = useState("");
  const [reviewNote, setReviewNote] = useState("");
  const frameRef = useRef<HTMLIFrameElement>(null);

  const load = useCallback(async (wantEntity: string) => {
    const res = await fetch("/api/widgets" + (wantEntity ? `?entity=${encodeURIComponent(wantEntity)}` : ""));
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      setMessage(json.error || "Sign in to use the Widget Library.");
      return;
    }
    setBusinesses(json.businesses ?? []);
    setEntity(json.entity ?? "");
    setEntityName(json.entityName ?? "");
    setLibrary(json.library ?? []);
    setInstalls(json.installs ?? []);
    setCanManage(json.canManage === true);
  }, []);

  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const target = q.get("embed") || "";
    if (target) { setEmbed(true); setEmbedTarget(target); }
    void load(q.get("entity") || window.localStorage.getItem("actus-entity-choice") || "");
  }, [load]);

  async function post(body: Record<string, unknown>) {
    setBusy(true);
    try {
      const res = await fetch("/api/widgets", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ entity, ...body }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setMessage(json.error || "That did not work.");
        return null;
      }
      return json;
    } finally {
      setBusy(false);
    }
  }

  const categories = useMemo(
    () => ["All", ...Array.from(new Set(library.map((p) => p.manifest.category)))],
    [library]
  );
  const visible = library.filter((p) =>
    (category === "All" || p.manifest.category === category) &&
    (p.manifest.name + " " + p.manifest.description + " " + p.manifest.category)
      .toLowerCase().includes(query.toLowerCase())
  );
  // Catalog and review queue are separate views (audit F22): the
  // catalog shows the newest installable release per widget and
  // owner scope, the queue shows every pending release. A pending
  // v3 never hides an installable v1.
  const catalogAll = visible.filter((p) => p.status === "approved" || p.status === "private");
  const approved = catalogAll.filter((p) =>
    !catalogAll.some((other) =>
      other.manifest.slug === p.manifest.slug &&
      other.ownerEntity === p.ownerEntity &&
      other.manifest.version.split(".").map(Number).join(".") !== p.manifest.version &&
      compareVersionStrings(other.manifest.version, p.manifest.version) > 0));
  const pending = library.filter((p) => p.status === "pending-review" || p.status === "changes-requested");
  // The open widget is one exact install and its pinned release
  // (audit F21), never the newest library version. Embed targets
  // an install id; a legacy slug target resolves only when exactly
  // one enabled install matches.
  const embedInstall = embedTarget
    ? installs.find((i) => i.id === embedTarget) ||
      (() => {
        const matches = installs.filter((i) => i.slug === embedTarget && i.enabled);
        return matches.length === 1 ? matches[0] : undefined;
      })()
    : undefined;
  const openInstall = embed ? embedInstall : installs.find((i) => i.id === openInstallId);
  const openPkg = openInstall
    ? library.find((p) => p.releaseId === openInstall.releaseId) ||
      library.find((p) =>
        p.manifest.slug === openInstall.slug &&
        p.manifest.version === openInstall.version &&
        p.ownerEntity === openInstall.ownerEntity &&
        (p.status === "approved" || p.status === "private"))
    : undefined;

  // Sandboxed widget bridge. Only the active frame may talk, and
  // every call names the exact install and release; the API
  // enforces permissions against that signed release.
  useEffect(() => {
    async function onMessage(ev: MessageEvent) {
      if (!frameRef.current || ev.source !== frameRef.current.contentWindow) return;
      const d = ev.data as Record<string, unknown> | null;
      if (!d || d.widget !== true || !openPkg || !openInstall) return;
      const reply = (payload: Record<string, unknown>) =>
        frameRef.current?.contentWindow?.postMessage(
          { widgetReply: true, req: d.req, ...payload }, "*");
      const base = {
        slug: openInstall.slug, scope: openInstall.scope,
        installId: openInstall.id, releaseId: openPkg.releaseId,
      };
      if (d.type === "calculate") {
        const json = await post({ action: "calculate", ...base, formula: d.formula, inputs: d.inputs });
        reply({ type: "calculate", index: d.index, value: json?.value ?? 0 });
      } else if (d.type === "data-get") {
        const json = await post({ action: "data-get", ...base });
        reply({ type: "data-get", data: json?.data ?? {} });
      } else if (d.type === "data-set") {
        const json = await post({ action: "data-set", ...base, key: d.key, value: d.value });
        reply({
          type: "data-set", ok: !!json,
          error: json ? "" : "Save failed. Your entry is still here; check the business selector matches where this widget is installed, then try again.",
        });
      } else if (d.type === "record-counts") {
        const json = await post({ action: "record-counts", ...base, source: d.source });
        reply({ type: "record-counts", index: d.index, series: json?.series ?? [] });
      }
    }
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openPkg?.releaseId, openInstall?.id, entity]);

  async function install(pkg: Pkg, scope: "business" | "user") {
    const ok = await confirm({
      title: `Add "${pkg.manifest.name}" ${scope === "business" ? `to ${entityName || "this business"}` : "just for you"}?`,
      body: `It becomes its own sub-tab. Permissions it asks for: ${pkg.manifest.permissions.join(", ")}. It cannot run code or reach the internet.`,
      confirmLabel: "Add widget",
    });
    if (!ok) return;
    const json = await post({ action: "install", slug: pkg.manifest.slug, scope, releaseId: pkg.releaseId });
    if (json) {
      setMessage(`"${pkg.manifest.name}" added. Find it in the sidebar as its own tab.`);
      await load(entity);
    }
  }

  async function uninstall(pkg: Pkg, inst: Install) {
    const deleteData = await confirm({
      title: `Remove "${pkg.manifest.name}"?`,
      body: "Remove the tab and delete this widget's saved data for this business? Choose Cancel to keep the data and only remove the tab.",
      confirmLabel: "Remove and delete data",
    });
    const json = await post({ action: "uninstall", slug: pkg.manifest.slug, scope: inst.scope, installId: inst.id, deleteData });
    if (json) {
      setMessage(`"${pkg.manifest.name}" removed. Data ${deleteData ? "deleted" : "kept"}.`);
      if (openInstallId === inst.id) setOpenInstallId("");
      await load(entity);
    }
  }

  if (embed) {
    if (openPkg && openInstall && openInstall.enabled) {
      return (
        <iframe ref={frameRef} title={openPkg.manifest.name} sandbox="allow-scripts"
          srcDoc={widgetDocument(openPkg.manifest)}
          style={{ width: "100%", height: "calc(100vh - 8px)", border: 0, background: "#fff" }} />
      );
    }
    const embedMessage = message ||
      (library.length && installs.length
        ? openInstall && !openInstall.enabled
          ? "This widget is disabled. Enable it in the Widget Library to use it."
          : "This widget install could not be found for this business. Open it from the Widget Library."
        : "Loading widget…");
    return <main style={{ padding: "2rem 1rem" }}><p>{embedMessage}</p></main>;
  }
  return (
    <StandaloneShell active="widgets">
      {confirmModal}
      <main style={{ maxWidth: 980, margin: "0 auto", padding: "2rem 1rem" }}>
        <h1>Widget Library</h1>
        <p>
          A widget is a sub-tab you plug into Actus, like a plugin. Vibe-code one with your AI
          coding tool for exactly what your business needs, submit it from GitHub, or install a
          private one straight from a GitHub URL. Widgets are declarative and sandboxed: no
          arbitrary code, declared permissions only, scoped to one business.
        </p>
        {businesses.length > 1 && (
          <label style={{ display: "block", marginBottom: "1rem" }}>
            Business{" "}
            <select value={entity} onChange={(e) => { window.localStorage.setItem("actus-entity-choice", e.target.value); void load(e.target.value); }}>
              {businesses.map((b) => <option key={b.entity} value={b.entity}>{b.name}</option>)}
            </select>
          </label>
        )}
        {entityName && <p>Working in <strong>{entityName}</strong>.</p>}
        {message && <p role="status" style={card}>{message}</p>}

        <div style={{ display: "flex", gap: 12, flexWrap: "wrap", margin: "1rem 0" }}>
          <input
            aria-label="Search widgets" placeholder="Search widgets"
            value={query} onChange={(e) => setQuery(e.target.value)}
            style={{ flex: "1 1 240px", padding: "0.6rem", borderRadius: 8 }}
          />
          <select aria-label="Category" value={category} onChange={(e) => setCategory(e.target.value)}>
            {categories.map((c) => <option key={c}>{c}</option>)}
          </select>
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(280px, 1fr))", gap: 16 }}>
          {approved.map((pkg) => {
            // Business and personal installs are separate (audit
            // F21): each scope gets its own install, tab, and data,
            // and adding one never hides or moves the other.
            const scoped = (["business", "user"] as const).map((scope) => ({
              scope,
              inst: installs.find((i) =>
                i.slug === pkg.manifest.slug && i.scope === scope &&
                i.ownerEntity === pkg.ownerEntity),
            }));
            return (
              <section key={pkg.releaseId} style={card}>
                <h3 style={{ marginTop: 0 }}>
                  {pkg.manifest.name}{" "}
                  <span style={badge(pkg.tier === "core" ? "#16685a" : pkg.tier === "private" ? "#6b7280" : "#279763")}>
                    {pkg.tier === "core" ? "Core" : pkg.tier === "private" ? "Private" : "Community"}
                  </span>
                </h3>
                <p>{pkg.manifest.description}</p>
                <p style={{ color: "#6b7280", fontSize: "0.85rem" }}>
                  {pkg.manifest.category} · v{pkg.manifest.version} · by {pkg.manifest.author || pkg.createdBy} · signed {pkg.checksum}
                </p>
                <p style={{ fontSize: "0.85rem" }}>Permissions: {pkg.manifest.permissions.join(", ")}</p>
                {pkg.screenshots.length > 0 && (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={pkg.screenshots[0]} alt={`${pkg.manifest.name} screenshot`} style={{ width: "100%", borderRadius: 8 }} />
                )}
                {scoped.map(({ scope, inst }) => (
                  <div key={scope} style={{ marginTop: 8 }}>
                    <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                      <strong style={{ fontSize: "0.85rem" }}>
                        {scope === "business" ? entityName || "Business" : "Just for me"}
                      </strong>
                      {!inst && (
                        <button disabled={busy} onClick={() => void install(pkg, scope)}>
                          {scope === "business" ? `Add to ${entityName || "business"}` : "Add just for me"}
                        </button>
                      )}
                      {inst && (
                        <>
                          <button disabled={busy || !inst.enabled} onClick={() => setOpenInstallId(inst.id)}>Open widget</button>
                          <button disabled={busy} onClick={async () => {
                            await post({ action: inst.enabled ? "disable" : "enable", slug: pkg.manifest.slug, scope: inst.scope, installId: inst.id });
                            await load(entity);
                          }}>{inst.enabled ? "Disable" : "Enable"}</button>
                          {inst.updateAvailable && (
                            <button disabled={busy} onClick={async () => {
                              const json = await post({ action: "update", slug: pkg.manifest.slug, scope: inst.scope, installId: inst.id, releaseId: inst.latestReleaseId });
                              if (json) setMessage(`"${pkg.manifest.name}" updated to ${inst.latestVersion}.`);
                              await load(entity);
                            }}>Update to {inst.latestVersion}</button>
                          )}
                          <button disabled={busy} onClick={() => void uninstall(pkg, inst)}>Remove</button>
                        </>
                      )}
                    </div>
                    {inst && (
                      <p style={{ fontSize: "0.85rem", margin: "4px 0 0" }}>
                        Installed v{inst.version} ({inst.scope}){inst.enabled ? "" : ", disabled"}.
                        {inst.updateAvailable ? ` v${inst.latestVersion} is available; this install stays on v${inst.version} until you update.` : ""}
                      </p>
                    )}
                  </div>
                ))}
              </section>
            );
          })}
        </div>
        {approved.length === 0 && <p>No widgets match that search.</p>}

        {openPkg && openInstall && openInstall.enabled && (
          <section style={{ ...card, marginTop: "1.5rem" }}>
            <h2 style={{ marginTop: 0 }}>{openPkg.manifest.name}</h2>
            <iframe
              ref={frameRef}
              title={openPkg.manifest.name}
              sandbox="allow-scripts"
              srcDoc={widgetDocument(openPkg.manifest)}
              style={{ width: "100%", height: 520, border: "1px solid #e5e7eb", borderRadius: 12, background: "#fff" }}
            />
            <p style={{ color: "#6b7280", fontSize: "0.85rem" }}>
              Sandboxed runtime, v{openInstall.version} ({openInstall.scope}). This widget can only use its declared permissions, inside {entityName || "this business"}.
            </p>
          </section>
        )}

        <h2 style={{ marginTop: "2rem" }}>Build a widget with AI</h2>
        <section style={card}>
          <p>
            Describe the super specific sub-tab you want. The AI builder drafts a package,
            security checks run, and it waits in the review queue until approved. Example:
            &ldquo;An audio-only podcast widget called Morning Show with saved episodes.&rdquo;
          </p>
          <textarea
            aria-label="Widget prompt" value={prompt} onChange={(e) => setPrompt(e.target.value)}
            rows={3} style={{ width: "100%", padding: "0.6rem", borderRadius: 8 }}
            placeholder="Describe your widget"
          />
          <button disabled={busy || !prompt.trim()} onClick={async () => {
            const json = await post({ action: "ai-draft", prompt });
            if (json) {
              setMessage(`Draft "${json.package.manifest.name}" created and waiting for review. Permissions: ${json.package.manifest.permissions.join(", ")}.`);
              setPrompt("");
              await load(entity);
            }
          }}>Draft widget package</button>
        </section>

        <h2>Offer a widget to the library</h2>
        <section style={card}>
          <p>
            Vibe-coded a widget in your AI coding tool? Submit it from GitHub: a repo, a pull
            request, or a widget.json file. It enters the review queue with automated security
            checks. Brendan approves widgets for the core library; approved community widgets
            are available to everyone with a Community badge.
          </p>
          <input
            aria-label="GitHub submission URL" value={githubUrl} onChange={(e) => setGithubUrl(e.target.value)}
            placeholder="https://github.com/you/your-widget"
            style={{ width: "100%", padding: "0.6rem", borderRadius: 8, marginBottom: 8 }}
          />
          <button disabled={busy || !githubUrl.trim()} onClick={async () => {
            const json = await post({ action: "submit-github", url: githubUrl });
            if (json) {
              setMessage(`"${json.package.manifest.name}" submitted for review. Security checks: ${json.package.checks.filter((c: { ok: boolean }) => c.ok).length} of ${json.package.checks.length} passed.`);
              setGithubUrl("");
              await load(entity);
            }
          }}>Submit for review</button>
        </section>

        <h2>Install a private widget from GitHub</h2>
        <section style={card}>
          <p>
            No library approval needed. A private widget belongs to {entityName || "this business"} only,
            never lists for anyone else, and still passes every security check and permission rule.
          </p>
          <input
            aria-label="Private GitHub widget URL" value={privateUrl} onChange={(e) => setPrivateUrl(e.target.value)}
            placeholder="https://github.com/you/my-private-widget"
            style={{ width: "100%", padding: "0.6rem", borderRadius: 8, marginBottom: 8 }}
          />
          <button disabled={busy || !privateUrl.trim()} onClick={async () => {
            const json = await post({ action: "install-github", url: privateUrl, scope: "business" });
            if (json) {
              setMessage(`Private widget "${json.name}" installed for ${entityName || "this business"}.`);
              setPrivateUrl("");
              await load(entity);
            }
          }}>Install private widget</button>
        </section>

        {pending.length > 0 && (
          <>
            <h2>Review queue</h2>
            {pending.map((pkg) => (
              <section key={pkg.releaseId} style={{ ...card, marginBottom: 12 }}>
                <h3 style={{ marginTop: 0 }}>
                  {pkg.manifest.name}{" "}
                  <span style={badge("#b45309")}>{pkg.status === "changes-requested" ? "Changes requested" : "Pending review"}</span>
                  <span style={badge("#279763")}>Community</span>
                </h3>
                <p>{pkg.manifest.description}</p>
                <p style={{ fontSize: "0.85rem" }}>
                  v{pkg.manifest.version} · by {pkg.createdBy} · permissions: {pkg.manifest.permissions.join(", ")}
                  {pkg.sourceUrl && <> · <a href={pkg.sourceUrl} target="_blank" rel="noreferrer">GitHub submission</a></>}
                </p>
                {pkg.manifest.aiPrompt && <p style={{ fontSize: "0.85rem" }}>AI prompt: {pkg.manifest.aiPrompt}</p>}
                <ul style={{ fontSize: "0.85rem" }}>
                  {pkg.checks.map((c) => (
                    <li key={c.id}>{c.ok ? "Pass" : "Fail"}: {c.label}. {c.detail}</li>
                  ))}
                </ul>
                {pkg.screenshots.length > 0 && (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={pkg.screenshots[0]} alt={`${pkg.manifest.name} screenshot`} style={{ maxWidth: 420, width: "100%", borderRadius: 8 }} />
                )}
                {pkg.reviewNote && <p>Review note: {pkg.reviewNote}</p>}
                {canManage ? (
                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 8 }}>
                    <input
                      aria-label="Review note" placeholder="Review note"
                      value={reviewNote} onChange={(e) => setReviewNote(e.target.value)}
                      style={{ flex: "1 1 200px", padding: "0.5rem", borderRadius: 8 }}
                    />
                    <button disabled={busy} onClick={async () => {
                      await post({ action: "review", slug: pkg.manifest.slug, version: pkg.manifest.version, releaseId: pkg.releaseId, approve: true, core: true, note: reviewNote });
                      setMessage(`"${pkg.manifest.name}" approved for the core library.`);
                      await load(entity);
                    }}>Approve for core</button>
                    <button disabled={busy} onClick={async () => {
                      await post({ action: "review", slug: pkg.manifest.slug, version: pkg.manifest.version, releaseId: pkg.releaseId, approve: true, note: reviewNote });
                      setMessage(`"${pkg.manifest.name}" approved as a community widget.`);
                      await load(entity);
                    }}>Approve community</button>
                    <button disabled={busy} onClick={async () => {
                      await post({ action: "review", slug: pkg.manifest.slug, version: pkg.manifest.version, releaseId: pkg.releaseId, requestChanges: true, note: reviewNote });
                      setMessage(`Changes requested on "${pkg.manifest.name}".`);
                      await load(entity);
                    }}>Request changes</button>
                    <button disabled={busy} onClick={async () => {
                      await post({ action: "review", slug: pkg.manifest.slug, version: pkg.manifest.version, releaseId: pkg.releaseId, approve: false, note: reviewNote });
                      setMessage(`"${pkg.manifest.name}" rejected.`);
                      await load(entity);
                    }}>Reject</button>
                  </div>
                ) : (
                  <p style={{ fontSize: "0.85rem" }}>Waiting for an Admin or Manager review.</p>
                )}
              </section>
            ))}
          </>
        )}
      </main>
    </StandaloneShell>
  );
}
