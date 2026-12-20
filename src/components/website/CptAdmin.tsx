"use client";
// Custom post type admin (Dec 15, 2026), CPT UI + field-group workflow:
// create a post type in one screen, per-type post lists, field group
// editor, and a post editor with named section panels in page order.
import { useCallback, useEffect, useState } from "react";
import { FieldGroupEditor } from "./FieldGroupEditor";
import { DeviceToggle, type DeviceId } from "./DeviceToggle";
import { cptShowInSidebar } from "@/lib/nav-rules.js";
import { guardedFetch } from "@/lib/preview-guard"; // A01: preview never writes

type Json = Record<string, unknown>;
const SUPPORTS = ["title", "editor", "featured image", "excerpt", "author", "revisions"];

async function api(path: string, init?: RequestInit): Promise<Json> {
  const res = await guardedFetch(path, { headers: { "Content-Type": "application/json" }, ...init });
  return res.json() as Promise<Json>;
}

export function CptAdmin() {
  const [types, setTypes] = useState<Json[]>([]);
  const [databases, setDatabases] = useState<{ key: string; label: string }[]>([]);
  const [groups, setGroups] = useState<Json[]>([]);
  const [pages, setPages] = useState<Json[]>([]);
  const [seo, setSeo] = useState<Json[]>([]);
  const [activeType, setActiveType] = useState("");
  const [editing, setEditing] = useState<Json | null>(null);
  const [sectionValues, setSectionValues] = useState<Record<string, { heading: string; text: string; name: string; sectionKey: string; blockId: string }>>({});
  const [revision, setRevision] = useState("");
  const [seoValues, setSeoValues] = useState({ keyphrase: "", seoTitle: "", metaDescription: "", canonicalUrl: "", robots: "index,follow" });
  const [msg, setMsg] = useState("");
  const [device, setDevice] = useState<DeviceId>("desktop");
  const [overrides, setOverrides] = useState<Record<string, Record<string, Record<string, string>>>>({});
  const [overrideScope, setOverrideScope] = useState<"post" | "template">("post");
  const [form, setForm] = useState({
    label: "", singular: "", slug: "", archive: true, archiveSlug: "", public: true,
    menuPosition: 20, sitemap: true, showInSidebar: true, schema: "WebPage", dbKey: "website:pages",
    supports: [...SUPPORTS],
  });

  const refresh = useCallback(async () => {
    const pt = await api("/api/website/post-types");
    setTypes((pt.postTypes as Json[]) ?? []);
    setDatabases((pt.databases as { key: string; label: string }[]) ?? []);
    const fg = await api("/api/website/field-groups");
    setGroups((fg.fieldGroups as Json[]) ?? []);
    const content = await api("/api/website/content?kind=pages");
    setPages((content.rows as Json[]) ?? []);
    const bulk = await api("/api/website/seo?view=bulk");
    setSeo((bulk.rows as Json[]) ?? []);
  }, []);
  useEffect(() => { void refresh(); }, [refresh]);

  const seeded = types.filter((t) => String(t.id).startsWith("wc-pt-"));
  const active = seeded.find((t) => String(t.id) === activeType) ?? seeded[0];
  const prefix = active ? String(active.slugPattern).replace("/:slug", "").replace(":slug", "") : "";
  const typePages = pages.filter((p) => {
    const slug = String(p.Slug ?? "");
    if (!active) return false;
    if (String(active.id) === "wc-pt-pages") return !slug.includes("/");
    return slug === prefix.slice(1) || slug.startsWith(prefix.slice(1) + "/");
  });
  const typeGroups = groups.filter((g) => String(g.postTypeId) === String(active?.id));

  async function createType() {
    const slugPattern = `/${form.slug.replace(/^\/|\/$/g, "")}/:slug`;
    const j = await api("/api/website/post-types", {
      method: "POST",
      body: JSON.stringify({
        label: form.label, dbKey: form.dbKey, slugPattern, public: form.public, schema: form.schema,
        settings: {
          singular: form.singular, archive: form.archive,
          archiveSlug: form.archiveSlug || `/${form.slug}`, supports: form.supports,
          menuPosition: form.menuPosition, sitemap: form.sitemap, showInSidebar: form.showInSidebar,
        },
      }),
    });
    setMsg(j.ok ? `Post type saved: ${form.label} at ${slugPattern}` : `Save failed: ${String(j.error ?? "")}`);
    void refresh();
  }

  async function openPost(page: Json) {
    // Keyed load by stable page ID: the list carries metadata only.
    const detail = await api("/api/website/pages/" + encodeURIComponent(String(page.id)));
    const full = (detail.page as Json) ?? page;
    setEditing(full);
    setRevision(String(full.revision ?? ""));
    const row = seo.find((r) => String(r.id) === String(page.id));
    setSeoValues({
      keyphrase: String(row?.keyphrase ?? ""), seoTitle: String(row?.seoTitle ?? ""),
      metaDescription: String(row?.metaDescription ?? ""), canonicalUrl: "",
      robots: "index,follow",
    });
    const values: Record<string, { heading: string; text: string; name: string; sectionKey: string; blockId: string }> = {};
    const loadedOverrides: Record<string, Record<string, Record<string, string>>> = {};
    let blocks: { type: string; props: Record<string, unknown> }[] = [];
    page = full;
    try { blocks = (JSON.parse(String(page.Body ?? page.body ?? "{}")) as { content?: typeof blocks }).content ?? []; } catch { blocks = []; }
    // Sections are the page blocks themselves, addressed by stable
    // section key + block ID. Heading text is display copy only.
    for (const block of blocks) {
      const blockId = String(block.props?.id ?? "");
      if (!blockId) continue;
      const sectionKey = String(block.props?.sectionKey ?? blockId);
      const name = String(block.props?.heading ?? block.type);
      values[blockId] = {
        name,
        sectionKey,
        blockId,
        heading: String(block.props?.heading ?? ""),
        text: String(block?.props?.text ?? block?.props?.subheading ?? ""),
      };
      const responsive = block.props?.responsive as Record<string, Record<string, unknown>> | undefined;
      if (responsive && typeof responsive === "object") {
        loadedOverrides[blockId] = Object.fromEntries(
          Object.entries(responsive).map(([deviceId, vals]) => [
            deviceId,
            Object.fromEntries(
              Object.entries(vals ?? {}).map(([k, v]) => [k, v === true ? "yes" : String(v ?? "")])
            ),
          ])
        );
      }
    }
    setSectionValues(values);
    setOverrides(loadedOverrides);
  }

  async function savePost() {
    if (!editing) return;
    const j = await api("/api/website/post-sections", {
      method: "POST",
      body: JSON.stringify({
        pageId: String(editing.id),
        scope: overrideScope,
        postTypeId: String(active?.id ?? ""),
        revision: overrideScope === "post" ? revision : undefined,
        sections: Object.values(sectionValues).map((v) => ({
          sectionKey: v.sectionKey,
          blockId: v.blockId,
          name: v.name,
          heading: v.heading,
          text: v.text,
          responsive: Object.fromEntries(Object.entries(overrides[v.blockId] ?? {}).map(([d, vals]) => [d, {
            ...(vals.paddingY ? { paddingY: Number(vals.paddingY) } : {}),
            ...(vals.fontSize ? { fontSize: Number(vals.fontSize) } : {}),
            ...(vals.textAlign ? { textAlign: vals.textAlign } : {}),
            ...(vals.columns ? { columns: Number(vals.columns) } : {}),
            ...(vals.hide === "yes" ? { hide: true } : vals.hide === "no" ? { hide: false } : {}),
            ...(vals.hideImage === "yes" ? { hideImage: true } : vals.hideImage === "no" ? { hideImage: false } : {}),
          }])),
        })),
        seo: overrideScope === "post" ? seoValues : undefined,
      }),
    });
    if (j.ok && typeof j.revision === "string" && overrideScope === "post") setRevision(j.revision);
    setMsg(j.ok
      ? overrideScope === "template"
        ? "Saved template layout. Bound pages keep their own copy."
        : `Saved sections for ${String(editing.Page ?? editing.Title ?? editing.id)} (draft status unchanged).`
      : `Save failed: ${String(j.error ?? "")}`);
    void refresh();
  }

  const input = { padding: "8px 10px", border: "1px solid #c9ced4", borderRadius: 8, width: "100%", boxSizing: "border-box" as const };

  return (
    <div>
      {msg ? <p style={{ background: "#ecfdf5", padding: "0.5rem" }}>{msg}</p> : null}
      <h3>Post types</h3>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        {seeded.map((t) => (
          <button key={String(t.id)} type="button" onClick={() => { setActiveType(String(t.id)); setEditing(null); }}
            style={{ fontWeight: active && String(active.id) === String(t.id) ? 700 : 400 }}>
            {String(t.label)} ({String(t.slugPattern)})
          </button>
        ))}
      </div>
      <p>Show in the Website sidebar: a type that is on gets its own sidebar item opening its records list. The choice is saved on the type.</p>
      <ul>
        {seeded.map((t) => {
          const on = cptShowInSidebar(t as { id: string; label: string; settings?: { showInSidebar?: boolean } });
          return (
            <li key={"sidebar-" + String(t.id)}>
              <label>
                <input type="checkbox" checked={on} onChange={async (e) => {
                  const j = await api("/api/website/post-types", {
                    method: "POST",
                    body: JSON.stringify({
                      id: String(t.id), label: String(t.label), dbKey: String(t.dbKey),
                      slugPattern: String(t.slugPattern), public: t.public !== false,
                      settings: { showInSidebar: e.target.checked },
                    }),
                  });
                  setMsg(j.ok ? `${String(t.label)} sidebar item ${e.target.checked ? "on" : "off"}.` : `Save failed: ${String(j.error ?? "")}`);
                  void refresh();
                }} /> {String(t.label)}
              </label>
            </li>
          );
        })}
      </ul>

      <details style={{ marginTop: 16 }}>
        <summary><strong>Add new post type</strong> (one screen)</summary>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(200px,1fr))", gap: 12, marginTop: 12 }}>
          <label>Label<input style={input} value={form.label} onChange={(e) => setForm({ ...form, label: e.target.value })} placeholder="Industries" /></label>
          <label>Singular label<input style={input} value={form.singular} onChange={(e) => setForm({ ...form, singular: e.target.value })} placeholder="Industry" /></label>
          <label>Slug<input style={input} value={form.slug} onChange={(e) => setForm({ ...form, slug: e.target.value })} placeholder="industries" /></label>
          <label>Database
            <select style={input} value={form.dbKey} onChange={(e) => setForm({ ...form, dbKey: e.target.value })}>
              <option value="website:pages">Website pages</option>
              {databases.map((d) => <option key={d.key} value={d.key}>{d.label} ({d.key})</option>)}
            </select>
          </label>
          <label>Archive slug<input style={input} value={form.archiveSlug} onChange={(e) => setForm({ ...form, archiveSlug: e.target.value })} placeholder="/industries" /></label>
          <label>Menu position<input style={input} type="number" value={form.menuPosition} onChange={(e) => setForm({ ...form, menuPosition: Number(e.target.value) })} /></label>
          <label>Schema
            <select style={input} value={form.schema} onChange={(e) => setForm({ ...form, schema: e.target.value })}>
              {["WebPage", "Article", "TechArticle", "FAQPage", "JobPosting", "Product"].map((s) => <option key={s}>{s}</option>)}
            </select>
          </label>
        </div>
        <div style={{ display: "flex", gap: 16, flexWrap: "wrap", marginTop: 10 }}>
          <label><input type="checkbox" checked={form.archive} onChange={(e) => setForm({ ...form, archive: e.target.checked })} /> Archive</label>
          <label><input type="checkbox" checked={form.public} onChange={(e) => setForm({ ...form, public: e.target.checked })} /> Public</label>
          <label><input type="checkbox" checked={form.showInSidebar} onChange={(e) => setForm({ ...form, showInSidebar: e.target.checked })} /> Show in Website sidebar</label>
          <label><input type="checkbox" checked={form.sitemap} onChange={(e) => setForm({ ...form, sitemap: e.target.checked })} /> Include in sitemap</label>
          {SUPPORTS.map((s) => (
            <label key={s}><input type="checkbox" checked={form.supports.includes(s)}
              onChange={(e) => setForm({ ...form, supports: e.target.checked ? [...form.supports, s] : form.supports.filter((x) => x !== s) })} /> {s}</label>
          ))}
        </div>
        <button type="button" onClick={() => void createType()} style={{ marginTop: 12 }}>Save post type</button>
      </details>

      {active ? (
        <>
          <h3>{String(active.label)} posts ({typePages.length})</h3>
          <table>
            <thead><tr><th>Title</th><th>Slug</th><th>Status</th><th>SEO keyphrase</th><th>Updated</th><th>Actions</th></tr></thead>
            <tbody>
              {typePages.map((p) => {
                const row = seo.find((r) => String(r.id) === String(p.id));
                return (
                  <tr key={String(p.id)}>
                    <td>{String(p.Page ?? p.Title ?? p.id)}</td>
                    <td>/{String(p.Slug ?? "")}</td>
                    <td>{String(p.Status ?? "")}</td>
                    <td>{String(row?.keyphrase ?? "")}</td>
                    <td>{String(p.Updated ?? "")}</td>
                    <td>
                      <button type="button" onClick={() => void openPost(p)}>Edit sections</button>{" "}
                      <a href={`/website-preview/${encodeURIComponent(/^[a-z0-9][a-z0-9-]*$/.test(String(p.Site ?? "")) ? String(p.Site) : String(p.Site ?? "main").toLowerCase().replace(/[^a-z0-9]+/g, "-"))}/${String(p.Slug ?? "")}`}>Preview</a>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>

          <h3>Field groups for {String(active.label)}</h3>
          <ol>
            {typeGroups.map((g) => (
              <li key={String(g.id)}><strong>{String(g.name)}</strong>: {((g.fields as Json[]) ?? []).map((f) => `${String(f.label)} (${String(f.type)})`).join(", ")}</li>
            ))}
          </ol>
          <FieldGroupEditor
            postTypes={seeded.map((t) => ({ id: String(t.id), label: String(t.label) }))}
            databases={databases}
            onSaved={() => void refresh()}
          />
        </>
      ) : null}

      {editing ? (
        <div style={{ marginTop: 20 }}>
          <h3>Edit: {String(editing.Page ?? editing.Title ?? editing.id)}</h3>
          <p>Sections match the page, in page order. Filling the form builds the page.</p>
          <DeviceToggle device={device} onChange={setDevice}>
            <div style={{ padding: 24, fontFamily: "system-ui" }}>
              {Object.entries(sectionValues).map(([name, v]) => {
                const o = device === "desktop" ? {} : (overrides[name]?.[device] ?? {});
                if (o.hide === "yes") return null;
                return (
                  <section key={name} style={{
                    paddingTop: o.paddingY ? Number(o.paddingY) : 24, paddingBottom: o.paddingY ? Number(o.paddingY) : 24,
                    textAlign: (o.textAlign as "left" | "center" | "right") || "left",
                  }}>
                    <h2 style={{ fontSize: o.fontSize ? Number(o.fontSize) : 28 }}>{v.heading}</h2>
                    <p>{v.text || `${v.name} section`}</p>
                    {o.hideImage === "yes" ? null : <div style={{ background: "#eef0f2", borderRadius: 8, padding: 16 }}>Image</div>}
                  </section>
                );
              })}
            </div>
          </DeviceToggle>
          <p>
            Override scope:{" "}
            <label><input type="radio" checked={overrideScope === "post"} onChange={() => setOverrideScope("post")} /> This post only</label>{" "}
            <label><input type="radio" checked={overrideScope === "template"} onChange={() => setOverrideScope("template")} /> Template (all posts of this type)</label>
            {overrideScope === "template" ? " Template save changes layout only; this page and its copy stay untouched." : ""}
          </p>
          {Object.entries(sectionValues).map(([name, v]) => (
            <details key={name} open style={{ border: "1px solid #e5e7eb", borderRadius: 8, padding: 12, marginBottom: 10 }}>
              <summary><strong>{v.name}</strong></summary>
              <label>Heading<input style={input} value={v.heading}
                onChange={(e) => setSectionValues({ ...sectionValues, [name]: { ...v, heading: e.target.value } })} /></label>
              <label>Text<textarea style={input} rows={3} value={v.text}
                onChange={(e) => setSectionValues({ ...sectionValues, [name]: { ...v, text: e.target.value } })} /></label>
              {device !== "desktop" ? (
                <fieldset style={{ marginTop: 10 }}>
                  <legend>{device === "tablet" ? "Tablet" : "Mobile"} overrides for {v.name}
                    {overrides[name]?.[device] && Object.values(overrides[name][device]).some(Boolean) ? " ● override active" : " (inherits desktop)"}
                  </legend>
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(140px,1fr))", gap: 10 }}>
                    {(["paddingY", "fontSize", "columns"] as const).map((field) => (
                      <label key={field}>{field === "paddingY" ? "Spacing (px)" : field === "fontSize" ? "Heading size (px)" : "Columns (stacking)"}
                        <input style={input} type="number" value={overrides[name]?.[device]?.[field] ?? ""}
                          onChange={(e) => setOverrides({ ...overrides, [name]: { ...overrides[name], [device]: { ...overrides[name]?.[device], [field]: e.target.value } } })} />
                      </label>
                    ))}
                    <label>Alignment
                      <select style={input} value={overrides[name]?.[device]?.textAlign ?? ""}
                        onChange={(e) => setOverrides({ ...overrides, [name]: { ...overrides[name], [device]: { ...overrides[name]?.[device], textAlign: e.target.value } } })}>
                        <option value="">Inherit</option><option>left</option><option>center</option><option>right</option>
                      </select>
                    </label>
                    <label>Section
                      <select style={input} value={overrides[name]?.[device]?.hide ?? ""}
                        onChange={(e) => setOverrides({ ...overrides, [name]: { ...overrides[name], [device]: { ...overrides[name]?.[device], hide: e.target.value } } })}>
                        <option value="">Show (inherit)</option><option value="yes">Hide</option>
                      </select>
                    </label>
                    <label>Image
                      <select style={input} value={overrides[name]?.[device]?.hideImage ?? ""}
                        onChange={(e) => setOverrides({ ...overrides, [name]: { ...overrides[name], [device]: { ...overrides[name]?.[device], hideImage: e.target.value } } })}>
                        <option value="">Show (inherit)</option><option value="yes">Hide</option>
                      </select>
                    </label>
                  </div>
                  <button type="button" style={{ marginTop: 8 }}
                    onClick={() => setOverrides({ ...overrides, [name]: { ...overrides[name], [device]: {} } })}>
                    Reset to inherit
                  </button>
                </fieldset>
              ) : <p style={{ opacity: 0.75 }}>Desktop is the base. Switch to Tablet or Mobile to set overrides; they cascade desktop to tablet to mobile.</p>}
            </details>
          ))}
          <details open style={{ border: "1px solid #e5e7eb", borderRadius: 8, padding: 12 }}>
            <summary><strong>SEO</strong> (prefilled from the master keyword map)</summary>
            <label>Focus keyphrase<input style={input} value={seoValues.keyphrase} onChange={(e) => setSeoValues({ ...seoValues, keyphrase: e.target.value })} /></label>
            <label>SEO title<input style={input} value={seoValues.seoTitle} onChange={(e) => setSeoValues({ ...seoValues, seoTitle: e.target.value })} /></label>
            <label>Meta description<textarea style={input} rows={2} value={seoValues.metaDescription} onChange={(e) => setSeoValues({ ...seoValues, metaDescription: e.target.value })} /></label>
            <label>Canonical URL<input style={input} value={seoValues.canonicalUrl} onChange={(e) => setSeoValues({ ...seoValues, canonicalUrl: e.target.value })} /></label>
            <label>Robots
              <select style={input} value={seoValues.robots} onChange={(e) => setSeoValues({ ...seoValues, robots: e.target.value })}>
                <option>index,follow</option><option>noindex,follow</option><option>noindex,nofollow</option>
              </select>
            </label>
          </details>
          <button type="button" onClick={() => void savePost()} style={{ marginTop: 12 }}>Save sections</button>
        </div>
      ) : null}
    </div>
  );
}
