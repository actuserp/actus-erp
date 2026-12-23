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
import { composePersonalWidget } from "@/lib/personal-widget";
import { guardedFetch } from "@/lib/preview-guard"; // A01: preview never writes

type Block = {
  type: string; appKind?: string; title?: string; body?: string; src?: string;
  series?: { label: string; value: number }[]; source?: string;
  inputs?: { key: string; label: string; value: number }[]; formula?: string;
  minutes?: number;
  fields?: { key: string; label: string; kind: string; options?: string[] }[];
  targetDb?: string;
  sourceDb?: string;
  processMapId?: string;
  eligibleStatuses?: string[];
};
type Manifest = {
  slug: string; name: string; version: string; description: string;
  category: string; icon: string; author: string; permissions: string[];
  parentKey: string; blocks: Block[]; aiPrompt?: string;
};
type Pkg = {
  personal?: boolean;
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

// Core modules are the built-in tabs of Actus (CRM, Accounting,
// Processes and the rest). They are not widgets: a widget is a
// small add-on tab you add from this library. Core modules are
// listed here so searching "crm" finds CRM, with a plain label
// saying which kind of thing it is. Show or hide a core module
// tab from Add or hide tabs in the sidebar.
const CORE_MODULES = [
  { id: "crm", name: "CRM", href: "/erp#/crm/deals", description: "Companies, contacts, and deals in one database with table, board, and calendar views." },
  { id: "sales", name: "Sales / orders", href: "/erp#/sales", description: "Orders from quote to paid, tied straight back to the customer record in the CRM." },
  { id: "accounting", name: "Accounting", href: "/erp#/accounting", description: "Invoices, expenses, and the books, kept in the same workspace as everything else." },
  { id: "purchasing", name: "Purchasing", href: "/erp#/purchasing", description: "Purchase orders, suppliers, vendors, and stock, linked to the jobs that need the materials." },
  { id: "projects", name: "Projects / jobs", href: "/erp#/projects", description: "Jobs and projects with their own boards and calendars, linked to customers and invoices." },
  { id: "workflows", name: "Processes", href: "/erp#/workflows/process-maps", description: "The one process tree and its workflows. Each workflow page is its builder." },
  { id: "reporting", name: "Reporting", href: "/erp#/reporting", description: "Rollups across every module, built from the same databases you already keep up to date." },
  { id: "marketing", name: "Marketing/advertising", href: "/erp#/marketing", description: "Outbound marketing: ads, social, email, and the content calendar." },
  { id: "website", name: "Website", href: "/erp#/website", description: "The business website, built in Actus and published from its own databases." },
  { id: "channels", name: "Channels", href: "/erp#/channels", description: "Team channels with threads and reactions, linked to the records they talk about." },
  { id: "hr", name: "HR basics", href: "/erp#/hr", description: "Team directory, roles, and time off, enough for a small business to run day to day." },
  { id: "users", name: "Users / roles / audit", href: "/erp#/users", description: "Who can see and change what, with a full audit log of every change." },
  { id: "databases", name: "Databases / views", href: "/erp#/databases", description: "Notion-style databases under every module: one set of records, as many views as you need." },
  { id: "integrations", name: "Integrations", href: "/erp#/integrations", description: "Connections to the tools the business already uses, so records stay in sync." },
];
type WidgetView = "browse" | "my" | "create" | "private" | "shared";

export default function WidgetsPage() {
  const { confirm, confirmModal } = useConfirm();
  const [businesses, setBusinesses] = useState<{ entity: string; name: string }[]>([]);
  const [entity, setEntity] = useState("");
  const [entityName, setEntityName] = useState("");
  const [library, setLibrary] = useState<Pkg[]>([]);
  const [installs, setInstalls] = useState<Install[]>([]);
  const [watchRoles,setWatchRoles]=useState<{id:string;name:string}[]|null>(null);
  const [watchConfirm,setWatchConfirm]=useState<{roleId:string;threshold:number;roleName:string}|null>(null);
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
  const [selectedReports,setReports]=useState<string[]>([]);
  const [threshold,setThreshold]=useState(85);
  const [formTitle, setFormTitle] = useState("");
  const [formFields, setFormFields] = useState("");
  const [draftText, setDraftText] = useState("");
  const [draftErrors, setDraftErrors] = useState<string[]>([]);
  const [draftChecks, setDraftChecks] = useState<{ id: string; label: string; ok: boolean; detail: string }[]>([]);
  const [placement, setPlacement] = useState<"main" | "subtab">("subtab");
  const [placementParents,setPlacementParents]=useState<string[]>(["crm","sales","workflows","projects","reporting","accounting","purchasing","website"]);
  const [draftParent, setDraftParent] = useState("workflows");
  const [previewManifest, setPreviewManifest] = useState<Manifest | null>(null);
  const [view, setView] = useState<WidgetView>("browse");
  const frameRef = useRef<HTMLIFrameElement>(null);
  const previewRef = useRef<HTMLIFrameElement>(null);

  const load = useCallback(async (wantEntity: string) => {
    const res = await guardedFetch("/api/widgets" + (wantEntity ? `?entity=${encodeURIComponent(wantEntity)}` : ""));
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
    if(Array.isArray(json.placementParents))setPlacementParents(json.placementParents);
    setWatchRoles(json.watchRoles??null);
    setCanManage(json.canManage === true);
  }, []);

  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const wantView = q.get("view");
    if (wantView === "my" || wantView === "create" || wantView === "private" || wantView === "shared") setView(wantView);
    const target = q.get("embed") || "";
    if (target) { setEmbed(true); setEmbedTarget(target); }
    void load(q.get("entity") || window.localStorage.getItem("actus-entity-choice") || "");
  }, [load]);

  async function post(body: Record<string, unknown>) {
    setBusy(true);
    try {
      const res = await guardedFetch("/api/widgets", {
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
    () => ["All", "Core modules", ...Array.from(new Set(library.map((p) => p.manifest.category)))],
    [library]
  );
  const visibleCore = (category === "All" || category === "Core modules")
    ? CORE_MODULES.filter((m) => (m.name + " " + m.description + " core module tab")
        .toLowerCase().includes(query.toLowerCase()))
    : [];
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
    let current=true;
    async function onMessage(ev: MessageEvent) {
      if (!frameRef.current || ev.source !== frameRef.current.contentWindow) return;
      const d = ev.data as Record<string, unknown> | null;
      if (!d || d.widget !== true || !openPkg || !openInstall) return;
      const reply = (payload: Record<string, unknown>) =>
        current && frameRef.current?.contentWindow===ev.source && frameRef.current?.contentWindow?.postMessage(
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
      } else if (d.type === "record-create") {
        const json = await post({ action: "record-create", ...base, values: d.values, idempotencyKey: d.idempotencyKey });
        reply({
          type: "record-create", ok: !!json, recordId: json?.recordId ?? "",
          error: json ? "" : "Save failed. Your entry is still here; check the fields and try again.",
        });
      } else if (d.type === "approval-list" || d.type === "approval-request" || d.type === "approval-decide" || d.type === "retainer-task" || d.type === "follow-up-task") {
        const json = await post({
          action: d.type, ...base,
          orderId: d.orderId, processMapId: d.processMapId,
          idempotencyKey: d.idempotencyKey, approvalId: d.approvalId,
          approve: d.approve, reason: d.reason,
          exception: d.exception, confirmed: d.confirmed, page: d.page,
        });
        reply({
          type: d.type, index: d.index, ok: !!json,
          data: json?.data ?? { orders: [], processes: [], message: "That did not work. Reload the widget and try again." },
        });
      } else if (d.type === "record-counts") {
        const json = await post({ action: "record-counts", ...base, source: d.source });
        reply({ type: "record-counts", index: d.index, series: json?.series ?? [{label:"Report unavailable",value:0}] });
      }
    }
    window.addEventListener("message", onMessage);
    return () => { current=false; window.removeEventListener("message", onMessage); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openPkg?.releaseId, openInstall?.id, entity]);

  // Draft preview bridge: sample data only, nothing is saved.
  // Form saves, record creation, and approvals answer with sample
  // results so the author can click through the whole flow.
  useEffect(() => {
    function onPreviewMessage(ev: MessageEvent) {
      if (!previewRef.current || ev.source !== previewRef.current.contentWindow) return;
      const d = ev.data as Record<string, unknown> | null;
      if (!d || d.widget !== true) return;
      const reply = (payload: Record<string, unknown>) =>
        previewRef.current?.contentWindow?.postMessage(
          { widgetReply: true, req: d.req, ...payload }, "*");
      const sampleOrders = {
        orders: [
          { id: "sample-1", title: "SO-2001", status: "Confirmed", total: 4200, due: "2026-12-22", eligible: true, approval: null },
          { id: "sample-2", title: "SO-2002", status: "In production", total: 9800, due: "2026-12-23", eligible: false,
            approval: { id: "sample-a1", status: "pending", requestedBy: "Sam Staff", requestedAt: "", decidedBy: "", decidedAt: "", reason: "", runId: "", processMapId: "sample-process" } },
          { id: "sample-3", title: "SO-1998", status: "Delivered", total: 1500, due: "2026-12-10", eligible: false, approval: null },
        ],
        processes: [{ mapId: "sample-process", title: "Dispatch and install", versionId: "sample-v1", versionNo: 1 }],
        canRequest: true, canDecide: true, message: "Sample data. Nothing here is saved.",
      };
      if (d.type === "data-get") reply({ type: "data-get", data: { entries: [{ title: "Sample entry" }] } });
      else if (d.type === "data-set") reply({ type: "data-set", ok: true });
      else if (d.type === "record-create") reply({ type: "record-create", ok: true, recordId: "sample-deal" });
      else if (d.type === "record-counts") reply({ type: "record-counts", index: d.index, series: String(d.source).startsWith("ops:") ? [{label:"Sample A",value:80},{label:"Sample B",value:96}] : [{ label: "New lead", value: 3 }, { label: "Proposal", value: 2 }] });
      else if (d.type === "calculate") reply({ type: "calculate", index: d.index, value: 0 });
      else if ((d.type === "follow-up-task" || d.type === "approval-list") && previewManifest?.blocks.some(b=>b.appKind === "follow-up-queue")) {
        reply({type:d.type,index:d.index,ok:true,data:{followUps:[{id:"sample",title:"Sample claim",idleDays:4}],total:1,page:1,pageSize:50,totalPages:1,hasPrev:false,hasNext:false,canCreateTask:true,message:"Sample data. Nothing here is saved."}});
      }
      else if (d.type === "retainer-task") reply({ type: d.type, index: d.index, ok: true, data: { exceptions: [], message: "Sample data. Nothing here is saved." } });
      else if (String(d.type).startsWith("approval-")) {
        reply({ type: d.type, index: d.index, ok: true, data: sampleOrders });
      }
    }
    window.addEventListener("message", onPreviewMessage);
    return () => window.removeEventListener("message", onPreviewMessage);
  }, [previewManifest]);

  function parseDraft(): Manifest | null {
    try {
      const parsed = JSON.parse(draftText) as Record<string, unknown>;
      const manifest = (parsed.manifest && typeof parsed.manifest === "object"
        ? parsed.manifest : parsed) as Manifest;
      setDraftErrors([]);
      return manifest;
    } catch {
      setDraftErrors(["That is not valid JSON. Paste a widget.json manifest."]);
      return null;
    }
  }

  async function validateDraft() {
    const manifest = parseDraft();
    if (!manifest) return null;
    const json = await post({ action: "draft-validate", manifest });
    if (!json) return null;
    if (!json.ok) {
      setDraftErrors((json.errors as string[]) ?? ["Validation failed."]);
      setDraftChecks([]);
      return null;
    }
    setDraftErrors([]);
    setDraftChecks(json.checks ?? []);
    setDraftText(JSON.stringify(json.manifest, null, 2));
    return json.manifest as Manifest;
  }

  async function design(provider:boolean){
    if(busy || draftText.trim())return;
    setBusy(true);
    try {
      let design:unknown={name:formTitle,fields:formFields.split("\n").map(s=>s.trim()).filter(Boolean),reports:selectedReports,threshold};
      if(provider){
        const res=await guardedFetch("/api/ai/chat",{method:"POST",headers:{"Content-Type":"application/json"},
          body:JSON.stringify({source:"widget-design",entity,message:prompt})});
        const answer=await res.json();
        if(!res.ok)throw Error(answer.error||"AI design unavailable.");
        design=answer.design;
      }
      const json=await post({action:"design-widget",design});
      if(json){
        setDraftText(JSON.stringify(json.manifest,null,2));
        setDraftParent(json.manifest.parentKey);
        setPreviewManifest(json.manifest);
        setDraftChecks(json.checks??[]);
        setDraftErrors([]);
        setMessage("Review the proposed reports, fields and permissions. Preview uses sample data.");
        requestAnimationFrame(()=>document.getElementById("widget-preview")?.scrollIntoView({block:"start"}));
      }
    } catch(e){setMessage(e instanceof Error?e.message:"Could not prepare the draft.");}
    finally{setBusy(false);}
  }

  async function install(pkg: Pkg, scope: "business" | "user") {
    const adopting = scope === "business" && pkg.personal === true;
    const ok = await confirm({
      title: `Add "${pkg.manifest.name}" ${scope === "business" ? `to ${entityName || "this business"}` : "just for you"}?`,
      body: adopting ? `Everyone in this business can use a separate copy. Your personal entries stay private. Permissions: ${pkg.manifest.permissions.join(", ")}.` : `It becomes its own sub-tab. Permissions it asks for: ${pkg.manifest.permissions.join(", ")}. It cannot run code or reach the internet.`,
      confirmLabel: "Add to my ERP",
    });
    if (!ok) return;
    const json = await post({ action: adopting ? "adopt-team" : "install", managerAuthorized: adopting, slug: pkg.manifest.slug, scope, releaseId: pkg.releaseId });
    if (json) {
      setMessage(`"${pkg.manifest.name}" added. Find it in the sidebar as its own tab.`);
      await load(entity);
    }
  }

  async function uninstall(pkg: Pkg, inst: Install) {
    const remove = await confirm({
      title: `Remove "${pkg.manifest.name}"?`,
      body: "Cancel keeps everything. Removing takes away the tab; you choose next whether its data is kept or deleted.",
      confirmLabel: "Remove",
      cancelLabel: "Cancel",
    });
    if (!remove) return;
    const deleteData = await confirm({
      title: "Delete its data too?",
      body: "Remove and keep data keeps saved entries for a later reinstall. Remove and delete data also deletes saved data and bindings; approval history is retained.",
      confirmLabel: "Remove and delete data",
      cancelLabel: "Remove and keep data",
    });
    const mode = deleteData ? "remove-delete-data" : "remove-keep-data";
    const json = await post({ action: "uninstall", slug: pkg.manifest.slug, scope: inst.scope, installId: inst.id, mode, deleteConfirmed: deleteData, deleteData });
    if (json) {
      setMessage(`"${pkg.manifest.name}" removed. Data ${deleteData ? "deleted" : "kept"}.`);
      if (openInstallId === inst.id) setOpenInstallId("");
      await load(entity);
    }
  }

  if (embed) {
    if (openPkg && openInstall && openInstall.enabled) {
      return (
        <iframe key={entity+":"+openInstall.id+":"+openPkg.releaseId} ref={frameRef} title={openPkg.manifest.name} sandbox="allow-scripts"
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
  const previewSection = (<>
      {previewManifest && (
        <section id="widget-preview" style={{ ...card, marginTop: "1.5rem" }}>
          <h2 style={{ marginTop: 0 }}>Preview: {previewManifest.name}</h2>
          <p style={{ color: "#6b7280", fontSize: "0.9rem" }}>Sample data only. Review the draft before saving it to your library.</p>
          <iframe
            ref={previewRef}
            title={"Preview: " + previewManifest.name}
            sandbox="allow-scripts"
            srcDoc={widgetDocument(previewManifest)}
            style={{ width: "100%", height: 460, border: "1px solid #e5e7eb", borderRadius: 12, background: "#fff" }}
          />
          {draftText && <button className="btn" onClick={()=>document.getElementById("design-review")?.scrollIntoView()}>Review draft and permissions</button>}
        </section>
      )}
  </>);
  return (
    <StandaloneShell active="widgets">
      {confirmModal}
      <main style={{ maxWidth: 980, margin: "0 auto", padding: "2rem 1rem" }}>
        <h1>Widget Library</h1>
        <p>
          A widget is a small add-on tab for your ERP. It does one specific job your
          business needs, like an approval list or a calculator, and it lives in your
          sidebar next to your other tabs.
        </p>
        {view === "browse" && (<>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))", gap: 16, margin: "1rem 0" }}>
          <section style={card}>
            <h2 style={{ marginTop: 0, fontSize: "1.05rem" }}>Core modules</h2>
            <p>The built-in tabs of Actus, like CRM and Accounting. They come with Actus, so there is nothing to install. Show or hide one from Add or hide tabs in the sidebar.</p>
          </section>
          <section style={card}>
            <h2 style={{ marginTop: 0, fontSize: "1.05rem" }}>Widgets</h2>
            <p>Small add-on tabs you add from this library, for everyone in the business or just for you. Turn one off or remove it any time.</p>
          </section>
          <section style={card}>
            <h2 style={{ marginTop: 0, fontSize: "1.05rem" }}>Tabs</h2>
            <p>Where things sit in the sidebar. A core module is a main tab. A widget you add becomes its own tab or a sub-tab under a module.</p>
          </section>
        </div>
        <ol>
          <li><strong>Browse</strong> the widgets below and preview one with sample data.</li>
          <li><strong>Add it to my ERP</strong> for everyone in this business, or just for you.</li>
          <li><strong>Open it from the sidebar.</strong> You can turn it off or remove it here any time.</li>
        </ol>
        <p style={{ color: "#6b7280", fontSize: "0.9rem" }}>
          Every widget runs in a sealed box inside Actus. It cannot run its own code or
          reach the internet, and it can only use the access listed on its card, inside
          this one business.
        </p>
        </>)}
        {view === "my" && (
        <section style={card} aria-label="My Library">
          <h2 style={{ marginTop: 0, fontSize: "1.05rem" }}>My Library</h2>
          <p>
            Drafts, personal installs, this business&apos;s installs, and discoverable
            releases are separate. Private installs never enter the community review
            queue. A personal widget becomes a team widget only when a manager
            authorizes business placement, starting with a fresh team store.
          </p>
          <p style={{ color: "#6b7280", fontSize: "0.9rem" }}>
            Custom code beyond the declarative manifest is not available yet.
            Build a manifest package with your coding tool, validate and preview
            it offline, then install it privately here with no core edits.
            Invoice and retainer widgets ask for a source binding at setup;
            they never substitute another record type.
          </p>
        </section>
        )}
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

        {view === "browse" && (<>
        <h2 id="widget-browse">Browse widgets</h2>
        <p>Preview a widget first, then add it to my ERP. Adding a widget gives it its own tab in the sidebar.</p>
        <div style={{ display: "flex", gap: 12, flexWrap: "wrap", margin: "1rem 0" }}>
          <input
            aria-label="Search widgets" placeholder="Search widgets and core modules, like crm"
            value={query} onChange={(e) => setQuery(e.target.value)}
            style={{ flex: "1 1 240px", padding: "0.6rem", borderRadius: 8 }}
          />
          <select aria-label="Category" value={category} onChange={(e) => setCategory(e.target.value)}>
            {categories.map((c) => <option key={c}>{c}</option>)}
          </select>
        </div>

        {visibleCore.length > 0 && (<>
        <h3>Core modules</h3>
        <p>Built into Actus already. Open one to use it. To show or hide its tab, use Add or hide tabs in the sidebar.</p>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(280px, 1fr))", gap: 16, marginBottom: "1.5rem" }}>
          {visibleCore.map((m) => (
            <section key={m.id} style={card}>
              <h4 style={{ marginTop: 0 }}>{m.name} <span style={badge("#16685a")}>Core module</span></h4>
              <p>{m.description}</p>
              <p style={{ color: "#6b7280", fontSize: "0.85rem" }}>Built-in tab. Nothing to install.</p>
              <a className="btn" href={m.href}>Open {m.name}</a>
            </section>
          ))}
        </div>
        </>)}
        <h3>Widgets you can add</h3>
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
                <p style={{ fontSize: "0.85rem" }}>What it can access: {pkg.manifest.permissions.join(", ")}</p>
                <p>
                  <button disabled={busy} onClick={() => { setPreviewManifest(pkg.manifest); document.getElementById("widget-preview")?.scrollIntoView({ behavior: "smooth" }); }}>
                    Preview with sample data
                  </button>
                </p>
                {pkg.screenshots.length > 0 && (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={pkg.screenshots[0]} alt={`${pkg.manifest.name} screenshot`} style={{ width: "100%", borderRadius: 8 }} />
                )}
                {scoped.map(({ scope, inst }) => (
                  <div key={scope} style={{ marginTop: 8 }}>
                    <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                      <strong style={{ fontSize: "0.85rem" }}>
                        {scope === "business" ? `Everyone in ${entityName || "this business"}` : "Just for me"}
                      </strong>
                      {!inst && (
                        <button disabled={busy || (scope === "business" && !canManage)} onClick={() => void install(pkg, scope)}>
                          {scope === "business" ? (pkg.personal ? "Create team copy" : "Add to my ERP") : "Add just for me"}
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
                    {inst && catalogAll
                      .filter((v) => v.manifest.slug === pkg.manifest.slug &&
                        v.ownerEntity === pkg.ownerEntity &&
                        v.manifest.version !== inst.version)
                      .map((v) => (
                        <button key={v.releaseId} disabled={busy} style={{ marginTop: 6, marginRight: 8 }}
                          onClick={async () => {
                            const json = await post({ action: "update", slug: pkg.manifest.slug, scope: inst.scope, installId: inst.id, releaseId: v.releaseId });
                            if (json) setMessage(`"${pkg.manifest.name}" reinstalled at v${v.manifest.version}. Its data and history are preserved.`);
                            await load(entity);
                          }}>
                          Reinstall v{v.manifest.version} (keeps data)
                        </button>
                      ))}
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
        {approved.length === 0 && visibleCore.length === 0 && <p>No widgets or core modules match that search.</p>}

        {previewSection}

        </>)}

        {view === "my" && (<>
        <h2 id="widget-my" style={{ marginTop: "2rem" }}>My widgets</h2>
        {installs.length === 0 ? (
          <p>No widgets added yet. Browse above and choose Add to my ERP on one you like.</p>
        ) : (
          <ul>
            {installs.map((inst) => {
              const pkg = library.find((x) => x.releaseId === inst.releaseId);
              return (
                <li key={inst.id}>
                  <strong>{pkg ? pkg.manifest.name : inst.slug}</strong>{" "}
                  {inst.scope === "business" ? `for everyone in ${entityName || "this business"}` : "just for you"}
                  {inst.enabled ? "" : ", turned off"}
                  {inst.updateAvailable ? `, update to v${inst.latestVersion} available on its card above` : ""}
                  {" "}
                  <button disabled={busy || !inst.enabled} onClick={() => setOpenInstallId(inst.id)}>Open widget</button>
                </li>
              );
            })}
          </ul>
        )}

        {watchRoles && openInstall && openInstall.scope==="business" &&
          (!openInstall.enabled || !openPkg?.manifest.blocks.some(b=>b.source?.startsWith("ops:suppliers"))) && (
          <section style={{ ...card, marginTop: "1.5rem" }}>
            <p>Supplier review notices for this install can be stopped even while it is disabled or its release has changed.</p>
            <button type="button" disabled={busy} onClick={async()=>{
              if(await post({action:"supplier-watch",installId:openInstall.id,releaseId:openInstall.releaseId,roleId:""}))setMessage("Supplier reviews stopped.");
            }}>Stop notices</button>
          </section>
        )}
        {openPkg && openInstall && openInstall.enabled && (
          <section style={{ ...card, marginTop: "1.5rem" }}>
            <h2 style={{ marginTop: 0 }}>{openPkg.manifest.name}</h2>
            {watchRoles && openInstall.scope==="business" && openPkg.manifest.blocks.some(b=>b.source?.startsWith("ops:suppliers")) &&
              <form key={openInstall.releaseId} onSubmit={async ev=>{
                ev.preventDefault();
                const roleId=new FormData(ev.currentTarget).get("role");
                const source=openPkg.manifest.blocks.find(b=>b.source?.startsWith("ops:suppliers"))?.source??"";
                const watchThreshold=Number(source.split("/")[1]??85);
                const roleName=watchRoles.find(r=>r.id===roleId)?.name??"the selected role";
                if(watchConfirm?.roleId!==roleId || watchConfirm?.threshold!==watchThreshold){
                  setWatchConfirm({roleId:String(roleId),threshold:watchThreshold,roleName});
                  return;
                }
                setWatchConfirm(null);
                const result=await post({action:"supplier-watch",installId:openInstall.id,releaseId:openInstall.releaseId,roleId});
                if(result)setMessage(roleId?`Supplier reviews enabled below ${watchThreshold}% for this release.`:"Supplier reviews stopped.");
              }}>
                <p>Queue one daily notice for supplier scores below {Number(openPkg.manifest.blocks.find(b=>b.source?.startsWith("ops:suppliers"))?.source?.split("/")[1]??85)}% to the current role holder or their backup. Choose the role again after a release change.</p>
                <select name="role" required aria-label="Purchasing responsibility" defaultValue="">
                  <option value="" disabled>Select a business role</option>
                  {watchRoles.map(r=><option key={r.id} value={r.id}>{r.name}</option>)}
                </select>
                {watchConfirm && <p>Confirm: enable supplier review notices for scores below {watchConfirm.threshold}%? One daily notice goes to the current {watchConfirm.roleName} holder or their backup.</p>}
                <button type="submit" disabled={busy}>{watchConfirm?`Confirm enable below ${watchConfirm.threshold}%`:"Enable notices"}</button>
                <button type="button" disabled={busy} onClick={async()=>{
                  if(await post({action:"supplier-watch",installId:openInstall.id,releaseId:openInstall.releaseId,roleId:""}))setMessage("Supplier reviews stopped.");
                }}>Stop notices</button>
              </form>}
            <iframe
              key={entity+":"+openInstall.id+":"+openPkg.releaseId}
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

        </>)}

        {view === "private" && (<>
        <section style={{...card,marginTop:"1.5rem"}} aria-label="Custom personal widget">
          <h2 style={{marginTop:0}}>Build a private tracker</h2>
          <p>Create your own entry form and saved list. Each field gets its own line. Add :date or :number for typed values.</p>
          <label>Widget name<br/><input value={formTitle} placeholder="Supplier substitutions"
            onChange={e=>setFormTitle(e.target.value)} maxLength={80}/></label>
          <label style={{display:"block",margin:"12px 0"}}>Fields<br/>
            <textarea value={formFields} rows={5} placeholder={"Supplier\nOriginal item\nSubstitute\nDue:date\nUnits:number"}
              style={{width:"100%",maxWidth:480}} onChange={e=>setFormFields(e.target.value)}/>
          </label>
          <details style={{marginBottom:16}}>
            <summary style={{cursor:"pointer",fontWeight:600}}>Add live reports · Admin access</summary>
            {Object.entries({"ops:suppliers":"Supplier performance","ops:lead":"Delivery lead time","ops:sales":"Accepted quotes to cash","ops:jobs":"Project materials","ops:handoffs":"Unclaimed process steps","ops:website":"Website draft checks"}).map(([id,label])=>
              <label key={id} style={{display:"block",paddingTop:8}}><input type="checkbox" checked={selectedReports.includes(id)}
                onChange={e=>setReports(e.target.checked?[...selectedReports,id]:selectedReports.filter(x=>x!==id))}/> {label}</label>)}
            {selectedReports.includes("ops:suppliers") && <p>Completed orders count equally. Each score averages on-time delivery, defect-free units and correct units. Flag scores below <input aria-label="Review threshold" type="number" min={1} max={100} value={threshold} style={{width:70}} onChange={e=>setThreshold(Number(e.target.value))}/>% on opening.</p>}
            <button className="btn btn-primary" disabled={busy || !selectedReports.length || !formTitle.trim() || !!draftText.trim()} onClick={()=>void design(false)}>Preview dashboard</button>
          </details>
          <button disabled={busy || selectedReports.length>0 || !formTitle.trim() || !formFields.trim() || !!draftText.trim()} onClick={()=>{
            try {
              const draft = composePersonalWidget(formTitle,formFields);
              setDraftText(JSON.stringify(draft,null,2));
              setDraftParent(draft.parentKey);
              setPreviewManifest(null);
              setDraftErrors([]);
              setMessage("Draft created. Review it in Your private draft below, preview it, then add it to your ERP.");
            } catch (e) { setMessage(e instanceof Error ? e.message : "Check your fields."); }
          }}>Create editable draft</button>
          {draftText.trim() && <p>Save your current draft before clearing the JSON editor to start another tracker.</p>}
          <p>Entries stay in this widget. To request business actions, edit a supported manifest and review its permissions below.</p>
        </section>
        </>)}

        {view === "create" && (<>
        <h2 id="widget-create" style={{ marginTop: "2rem" }}>Create with AI</h2>
        <section style={card}>
          <p>
            Describe the one job you want a tab for, in plain words. The AI drafts a
            private widget for you. Preview it with sample data, then add it to your
            ERP with no review queue. Sharing it with the business or the shared
            library is a separate step you choose. Example:
            &ldquo;Dispatch Approval: list confirmed orders, staff request approval, a
            manager decides, and approval starts the dispatch process.&rdquo;
          </p>
          <textarea
            aria-label="Widget prompt" value={prompt} onChange={(e) => setPrompt(e.target.value)}
            rows={3} style={{ width: "100%", padding: "0.6rem", borderRadius: 8 }}
            placeholder="Describe your widget"
          />
          <button disabled={busy || !prompt.trim()} onClick={async () => {
            const json = await post({ action: "ai-draft", prompt });
            if (json) {
              setDraftText(JSON.stringify(json.manifest, null, 2));
              setDraftChecks(json.checks ?? []);
              setDraftErrors([]);
              setPreviewManifest(json.manifest as Manifest);
              setMessage(`Private draft "${json.manifest.name}" is ready below. Preview it, then add it to your ERP. What it can access: ${json.manifest.permissions.join(", ")}.`);
              setPrompt("");
            }
          }}>Create my widget draft</button>
          <p>For a custom combination of reports and fields, send only your instructions to this business’s configured AI provider. This uses one AI request. Leave confidential details out.</p>
          <button className="btn btn-primary" disabled={busy || !entity || !prompt.trim() || !!draftText.trim()} onClick={()=>void design(true)}>Design with connected AI</button>
        </section>

        </>)}

        {(view === "create" || view === "private") && (<>
        {previewSection}
        <h2 id="design-review">Your private draft</h2>
        <section style={card}>
          <p>
            This is the draft the AI made, or one your own AI tool built. Check it,
            preview it with sample data, then add it as a main tab or a sub-tab.
            Drafts stay private to you in {entityName || "this business"} until you
            choose to share one.
          </p>
          <textarea
            aria-label="Widget manifest JSON" value={draftText}
            onChange={(e) => setDraftText(e.target.value)}
            rows={14} style={{ width: "100%", padding: "0.6rem", borderRadius: 8, fontFamily: "monospace", fontSize: "0.8rem" }}
            placeholder='{"slug":"dispatch-approval","name":"Dispatch Approval","version":"1.0.0", ...}'
          />
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 8, alignItems: "center" }}>
            <label>
              Upload widget.json{" "}
              <input type="file" accept=".json,application/json" aria-label="Upload widget.json"
                onChange={async (e) => {
                  const file = e.target.files?.[0];
                  if (!file) return;
                  setDraftText(await file.text());
                  setDraftErrors([]);
                }} />
            </label>
            <button disabled={busy || !draftText.trim()} onClick={() => void validateDraft()}>Validate</button>
            <button disabled={busy || !draftText.trim()} onClick={async () => {
              const manifest = await validateDraft();
              if (manifest) setPreviewManifest(manifest);
            }}>Preview with sample data</button>
            <button disabled={busy || !draftText.trim()} onClick={async () => {
              const manifest = parseDraft();
              if (!manifest) return;
              const json = await post({ action: "draft-save", manifest });
              if (json) setMessage("Private draft saved. It is yours only until you submit it for review.");
            }}>Save draft</button>
            <button disabled={busy} onClick={async () => {
              const json = await post({ action: "draft-load" });
              if (json?.manifest) {
                setDraftText(JSON.stringify(json.manifest, null, 2));
                setMessage("Loaded your saved private draft.");
              } else if (json) setMessage("No saved private draft in this business yet.");
            }}>Load my draft</button>
          </div>
          {draftErrors.length > 0 && (
            <ul role="alert" style={{ color: "#b91c1c", fontSize: "0.9rem" }}>
              {draftErrors.map((e, i) => <li key={i}>{e}</li>)}
            </ul>
          )}
          {draftChecks.length > 0 && (
            <ul style={{ fontSize: "0.85rem" }}>
              {draftChecks.map((c) => (
                <li key={c.id}>{c.ok ? "Pass" : "Fail"}: {c.label}. {c.detail}</li>
              ))}
            </ul>
          )}
          {previewManifest && <p style={{ fontSize: "0.9rem" }}>Previewing <strong>{previewManifest.name}</strong> with sample data in the preview area above.</p>}
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 12, alignItems: "center" }}>
            <label>
              Placement{" "}
              <select aria-label="Widget placement" value={placement}
                onChange={(e) => setPlacement(e.target.value as "main" | "subtab")}>
                <option value="subtab">Subtab</option>
                <option value="main">Main tab</option>
              </select>
            </label>
            {placement === "subtab" && (
              <label>
                Under{" "}
                <select aria-label="Subtab parent" value={draftParent}
                  onChange={(e) => setDraftParent(e.target.value)}>
                  {placementParents.map((m) => (
                    <option key={m} value={m}>{m.charAt(0).toUpperCase()+m.slice(1)}</option>
                  ))}
                </select>
              </label>
            )}
            <button disabled={busy || !draftText.trim()} onClick={async () => {
              const manifest = parseDraft();
              if (!manifest) return;
              const json = await post({
                action: "save-to-my-library", manifest, placement,
                parentKey: placement === "subtab" ? draftParent : "",
              });
              if (json) {
                setDraftText(JSON.stringify(json.manifest, null, 2));
                setMessage(`"${json.name}" added to your ERP as a ${placement === "main" ? "main tab" : "sub-tab"} (v${json.manifest.version}). Find it in the sidebar.`);
                await load(entity);
              }
            }}>Add to my ERP</button>
            <button disabled={busy || !draftText.trim()} onClick={async () => {
              const manifest = parseDraft();
              if (!manifest) return;
              const json = await post({ action: "submit", manifest });
              if (json) {
                setMessage(`"${json.package.manifest.name}" submitted for review. It stays private until approved.`);
                await load(entity);
              }
            }}>Submit for review</button>
          </div>
          <p style={{ color: "#6b7280", fontSize: "0.85rem" }}>
            Version history: every saved version stays in the library list above. Reinstalling
            a prior version keeps the widget&apos;s data and approval history.
          </p>
        </section>

        </>)}

        {view === "shared" && (<>
        <h2 id="widget-shared">Shared library</h2>
        <p>Offer a widget here when other businesses should be able to add it too. It is checked and reviewed before it is listed.</p>
        <section style={card}>
          <p>
            Built a widget with your AI coding tool? Send it in from GitHub: a repo, a
            pull request, or a widget.json file. It goes through safety checks and a
            review. Approved widgets are listed in the shared library for every
            business to add.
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

        </>)}

        {view === "private" && (<>
        <h2 id="widget-private">Private widgets</h2>
        <p>Private widgets belong to your business only. Nobody else sees them, and there is no approval step.</p>
        <h3>Install a private widget from GitHub</h3>
        <section style={card}>
          <p>
            No approval needed. A private widget belongs to {entityName || "this business"} only
            and never lists for anyone else. It still passes every safety check.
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

        </>)}

        {view === "shared" && (<>
        {pending.length > 0 && (
          <>
            <h3>Review queue</h3>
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
        </>)}

      </main>
    </StandaloneShell>
  );
}
