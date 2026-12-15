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
  manifest: Manifest; status: string; tier: string; sourceUrl: string;
  reviewNote: string; checks: { id: string; label: string; ok: boolean; detail: string }[];
  screenshots: string[]; createdBy: string; checksum: string;
};
type Install = {
  id: string; slug: string; version: string; scope: string; enabled: boolean;
  tabId: string; updateAvailable: boolean; latestVersion: string;
};

const card: React.CSSProperties = {
  border: "1px solid var(--border, #ddd)", borderRadius: 12, padding: "1rem",
};
const badge = (bg: string): React.CSSProperties => ({
  display: "inline-block", padding: "0.1rem 0.5rem", borderRadius: 999,
  background: bg, color: "#fff", fontSize: "0.75rem", fontWeight: 700, marginRight: 6,
});

function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** Declarative blocks to a sandboxed document. No widget code runs. */
function widgetDocument(manifest: Manifest): string {
  const blocks = manifest.blocks.map((b, i) => {
    switch (b.type) {
      case "heading": return `<h2>${esc(b.title || manifest.name)}</h2>`;
      case "text": return `<p>${esc(b.body || "")}</p>`;
      case "stat": return `<p class="stat">${esc(b.title || "")}</p>`;
      case "audio-player":
        return `<section><h3>${esc(b.title || "Audio")}</h3>
          <audio id="audio${i}" controls preload="none" ${b.src ? `src="${esc(b.src)}"` : ""} style="width:100%"></audio>
          <p id="audioNow${i}" class="muted">${b.src ? "" : "Pick a saved episode below, or save one with its audio URL."}</p></section>`;
      case "chart":
        return `<section><h3>${esc(b.title || "Chart")}</h3><div id="chart${i}" class="chart">Loading…</div></section>`;
      case "calculator": {
        const inputs = (b.inputs || []).map((inp) =>
          `<label>${esc(inp.label)} <input type="number" step="any" data-calc="${i}" data-key="${esc(inp.key)}" value="${inp.value}"></label>`).join("");
        return `<section><h3>${esc(b.title || "Calculator")}</h3>${inputs}
          <p class="result" id="calcOut${i}"></p></section>`;
      }
      case "timer":
        return `<section><h3>${esc(b.title || "Timer")}</h3>
          <p class="timer" id="timer${i}">${String(b.minutes || 25).padStart(2, "0")}:00</p>
          <button data-timer-start="${i}" data-minutes="${b.minutes || 25}">Start</button>
          <button data-timer-reset="${i}">Reset</button></section>`;
      case "form": {
        const fields = (b.fields || []).map((f) => {
          if (f.kind === "select") {
            return `<label>${esc(f.label)} <select name="${esc(f.key)}">${(f.options || []).map((o) => `<option>${esc(o)}</option>`).join("")}</select></label>`;
          }
          return `<label>${esc(f.label)} <input name="${esc(f.key)}" type="${f.kind === "number" ? "number" : f.kind === "date" ? "date" : "text"}"></label>`;
        }).join("");
        return `<section><h3>${esc(b.title || "Form")}</h3><form data-widget-form="${i}">${fields}<button type="submit">Save</button><p data-widget-status role="status" class="muted"></p></form></section>`;
      }
      case "list":
        return `<section><h3>${esc(b.title || "List")}</h3><ul id="list${i}" class="list"></ul></section>`;
      default: return "";
    }
  }).join("\n");
  const spec = JSON.stringify(manifest.blocks).replace(/</g, "\\u003c");
  return `<!DOCTYPE html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; media-src https:; img-src https: data:; connect-src 'none'; form-action 'none'">
<style>
body{font-family:system-ui,sans-serif;margin:0;padding:20px;color:#111827;background:#fff}
h2{margin:0 0 8px}h3{margin:20px 0 8px}label{display:block;margin:8px 0}
input,select{padding:8px;border:1px solid #d1d5db;border-radius:8px;margin-left:8px}
button{background:#16685a;color:#fff;border:0;border-radius:8px;padding:8px 16px;cursor:pointer;margin-right:8px}
.muted{color:#6b7280}.stat{background:#ecfdf5;padding:12px;border-radius:8px}
.result{font-size:28px;font-weight:700}.timer{font-size:44px;font-weight:700;margin:8px 0}
.chart .bar{display:flex;align-items:center;gap:8px;margin:4px 0}
.chart .fill{background:#279763;height:18px;border-radius:4px;min-width:2px}
.list li{margin:6px 0}.list button{background:#e5e7eb;color:#111827;padding:2px 10px}
</style></head><body>${blocks}
<script>
var BLOCKS=${spec};
var entries=[];
function send(type,payload){parent.postMessage(Object.assign({widget:true,type:type},payload||{}),"*");}
function calc(i){
  var b=BLOCKS[i],vals={};
  document.querySelectorAll('[data-calc="'+i+'"]').forEach(function(el){vals[el.dataset.key]=Number(el.value)||0;});
  send("calculate",{index:i,formula:b.formula||"",inputs:vals});
}
BLOCKS.forEach(function(b,i){
  if(b.type==="calculator"){calc(i);document.querySelectorAll('[data-calc="'+i+'"]').forEach(function(el){el.addEventListener("input",function(){calc(i);});});}
  if(b.type==="chart"&&b.source)send("record-counts",{index:i,source:b.source});
  if(b.type==="chart"&&b.series&&b.series.length)drawChart(i,b.series);
});
send("data-get",{});
function drawChart(i,series){
  var host=document.getElementById("chart"+i);if(!host)return;
  var max=Math.max.apply(null,series.map(function(s){return s.value;}).concat([1]));
  host.innerHTML=series.map(function(s){
    return '<div class="bar"><span style="width:110px">'+s.label+'</span><span class="fill" style="width:'+Math.round(s.value/max*55)+'%"></span><strong>'+s.value+'</strong></div>';
  }).join("")||"No records yet.";
}
function drawLists(){
  BLOCKS.forEach(function(b,i){
    if(b.type!=="list")return;
    var host=document.getElementById("list"+i);if(!host)return;
    host.innerHTML=entries.map(function(e,idx){
      var label=e.title||e.note||JSON.stringify(e);
      var play=e.url?' <button data-play="'+idx+'">Play</button>':"";
      return "<li>"+label.replace(/</g,"&lt;")+play+"</li>";
    }).join("")||'<li class="muted">Nothing saved yet.</li>';
    host.querySelectorAll("[data-play]").forEach(function(btn){
      btn.addEventListener("click",function(){
        var e=entries[Number(btn.dataset.play)];
        BLOCKS.forEach(function(bb,bi){
          if(bb.type==="audio-player"){
            var a=document.getElementById("audio"+bi);
            if(a&&e.url){a.src=e.url;a.play();}
            var now=document.getElementById("audioNow"+bi);
            if(now)now.textContent=e.title||"";
          }
        });
      });
    });
  });
}
document.querySelectorAll("[data-widget-form]").forEach(function(form){
  form.addEventListener("submit",function(ev){
    ev.preventDefault();
    var data={};new FormData(form).forEach(function(v,k){data[k]=String(v).trim();});
    var status=form.querySelector("[data-widget-status]");
    if(data.url!==undefined&&!/^https:\/\//.test(data.url||"")){if(status)status.textContent="Enter an https audio URL.";return;}
    if(data.title!==undefined&&!data.title){if(status)status.textContent="Enter a title.";return;}
    entries.unshift(data);drawLists();
    if(status)status.textContent="Saving...";
    send("data-set",{key:"entries",value:entries});
    form.reset();
  });
});
var timers={};
document.querySelectorAll("[data-timer-start]").forEach(function(btn){
  btn.addEventListener("click",function(){
    var i=btn.dataset.timerStart,left=Number(btn.dataset.minutes)*60;
    clearInterval(timers[i]);
    timers[i]=setInterval(function(){
      left--;
      var el=document.getElementById("timer"+i);
      if(el)el.textContent=String(Math.floor(left/60)).padStart(2,"0")+":"+String(left%60).padStart(2,"0");
      if(left<=0){clearInterval(timers[i]);entries.unshift({title:"Focus block finished "+new Date().toLocaleTimeString()});drawLists();send("data-set",{key:"entries",value:entries});}
    },1000);
  });
});
document.querySelectorAll("[data-timer-reset]").forEach(function(btn){
  btn.addEventListener("click",function(){clearInterval(timers[btn.dataset.timerReset]);location.reload();});
});
window.addEventListener("message",function(ev){
  var d=ev.data||{};if(!d.widgetReply)return;
  if(d.type==="calculate"){var out=document.getElementById("calcOut"+d.index);if(out)out.textContent="$"+Number(d.value).toLocaleString(undefined,{maximumFractionDigits:2});}
  if(d.type==="record-counts")drawChart(d.index,d.series||[]);
  if(d.type==="data-get"){entries=(d.data&&d.data.entries)||[];drawLists();}
  if(d.type==="data-set"){document.querySelectorAll("[data-widget-status]").forEach(function(el){el.textContent=d.ok?"Saved.":(d.error||"Save failed.");});}
});
</script></body></html>`;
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
  const [openSlug, setOpenSlug] = useState("");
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
    const slug = q.get("embed") || "";
    if (slug) { setEmbed(true); setOpenSlug(slug); }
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
  const approved = visible.filter((p) => p.status === "approved" || p.status === "private");
  const pending = library.filter((p) => p.status === "pending-review" || p.status === "changes-requested");
  const openPkg = library.find((p) => p.manifest.slug === openSlug);
  const openInstall = installs.find((i) => i.slug === openSlug && i.enabled);

  // Sandboxed widget bridge: permissions enforced here and in the API.
  useEffect(() => {
    async function onMessage(ev: MessageEvent) {
      const d = ev.data as Record<string, unknown> | null;
      if (!d || d.widget !== true || !openPkg) return;
      const reply = (payload: Record<string, unknown>) =>
        frameRef.current?.contentWindow?.postMessage({ widgetReply: true, ...payload }, "*");
      const scope = openInstall?.scope || "business";
      if (d.type === "calculate") {
        const json = await post({ action: "calculate", formula: d.formula, inputs: d.inputs });
        reply({ type: "calculate", index: d.index, value: json?.value ?? 0 });
      } else if (d.type === "data-get") {
        const json = await post({ action: "data-get", slug: openSlug, scope });
        reply({ type: "data-get", data: json?.data ?? {} });
      } else if (d.type === "data-set") {
        const json = await post({ action: "data-set", slug: openSlug, scope, key: d.key, value: d.value });
        reply({ type: "data-set", ok: !!json, error: json ? "" : "Save failed. Check the business selector matches where this widget is installed." });
      } else if (d.type === "record-counts") {
        const json = await post({ action: "record-counts", slug: openSlug, scope, source: d.source });
        reply({ type: "record-counts", index: d.index, series: json?.series ?? [] });
      }
    }
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openPkg, openSlug, entity, openInstall?.scope]);

  async function install(pkg: Pkg, scope: "business" | "user") {
    const ok = await confirm({
      title: `Add "${pkg.manifest.name}" ${scope === "business" ? `to ${entityName || "this business"}` : "just for you"}?`,
      body: `It becomes its own sub-tab. Permissions it asks for: ${pkg.manifest.permissions.join(", ")}. It cannot run code or reach the internet.`,
      confirmLabel: "Add widget",
    });
    if (!ok) return;
    const json = await post({ action: "install", slug: pkg.manifest.slug, scope });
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
    const json = await post({ action: "uninstall", slug: pkg.manifest.slug, scope: inst.scope, deleteData });
    if (json) {
      setMessage(`"${pkg.manifest.name}" removed. Data ${deleteData ? "deleted" : "kept"}.`);
      if (openSlug === pkg.manifest.slug) setOpenSlug("");
      await load(entity);
    }
  }

  if (embed) {
    return openPkg && openInstall ? (
      <iframe ref={frameRef} title={openPkg.manifest.name} sandbox="allow-scripts"
        srcDoc={widgetDocument(openPkg.manifest)}
        style={{ width: "100%", height: "calc(100vh - 8px)", border: 0, background: "#fff" }} />
    ) : <main style={{ padding: "2rem 1rem" }}><p>{message || "Loading widget…"}</p></main>;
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
            const inst = installs.find((i) => i.slug === pkg.manifest.slug);
            return (
              <section key={pkg.manifest.slug + pkg.tier} style={card}>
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
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  {!inst && (
                    <>
                      <button disabled={busy} onClick={() => void install(pkg, "business")}>Add to {entityName || "business"}</button>
                      <button disabled={busy} onClick={() => void install(pkg, "user")}>Add just for me</button>
                    </>
                  )}
                  {inst && (
                    <>
                      <button disabled={busy || !inst.enabled} onClick={() => setOpenSlug(pkg.manifest.slug)}>Open widget</button>
                      <button disabled={busy} onClick={async () => {
                        await post({ action: inst.enabled ? "disable" : "enable", slug: pkg.manifest.slug, scope: inst.scope });
                        await load(entity);
                      }}>{inst.enabled ? "Disable" : "Enable"}</button>
                      {inst.updateAvailable && (
                        <button disabled={busy} onClick={async () => {
                          await post({ action: "update", slug: pkg.manifest.slug, scope: inst.scope });
                          setMessage(`"${pkg.manifest.name}" updated to ${inst.latestVersion}.`);
                          await load(entity);
                        }}>Update to {inst.latestVersion}</button>
                      )}
                      <button disabled={busy} onClick={() => void uninstall(pkg, inst)}>Remove</button>
                    </>
                  )}
                </div>
                {inst && <p style={{ fontSize: "0.85rem" }}>Installed v{inst.version} ({inst.scope}){inst.enabled ? "" : ", disabled"}.</p>}
              </section>
            );
          })}
        </div>
        {approved.length === 0 && <p>No widgets match that search.</p>}

        {openPkg && openInstall && (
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
              Sandboxed runtime. This widget can only use its declared permissions, inside {entityName || "this business"}.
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
              <section key={pkg.manifest.slug + pkg.manifest.version} style={{ ...card, marginBottom: 12 }}>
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
                      await post({ action: "review", slug: pkg.manifest.slug, version: pkg.manifest.version, approve: true, core: true, note: reviewNote });
                      setMessage(`"${pkg.manifest.name}" approved for the core library.`);
                      await load(entity);
                    }}>Approve for core</button>
                    <button disabled={busy} onClick={async () => {
                      await post({ action: "review", slug: pkg.manifest.slug, version: pkg.manifest.version, approve: true, note: reviewNote });
                      setMessage(`"${pkg.manifest.name}" approved as a community widget.`);
                      await load(entity);
                    }}>Approve community</button>
                    <button disabled={busy} onClick={async () => {
                      await post({ action: "review", slug: pkg.manifest.slug, version: pkg.manifest.version, requestChanges: true, note: reviewNote });
                      setMessage(`Changes requested on "${pkg.manifest.name}".`);
                      await load(entity);
                    }}>Request changes</button>
                    <button disabled={busy} onClick={async () => {
                      await post({ action: "review", slug: pkg.manifest.slug, version: pkg.manifest.version, approve: false, note: reviewNote });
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
