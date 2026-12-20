// Post-type manager UI for the website builder V2.
//
// Lists the post types (GET /api/website/post-types) and designates any
// existing Actus database as a post type: pick the database, give it a
// label and a slug pattern (e.g. /jobs/:slug), mark it public or not,
// pick its JSON-LD schema and its single template. Saving POSTs to
// /api/website/post-types; the database itself is untouched, the post
// type is only a row in website:post-types.
//
// Props:
//   databases: { key, label }[]   every Actus database that can become one
//   templates: { id, name, kind, postTypeId }[]  single templates to pick
//   onChanged?: () => void

"use client";

import { useState } from "react";
import type { PostType } from "@/lib/website/types";
import { cptShowInSidebar } from "@/lib/nav-rules.js";
import { guardedFetch } from "@/lib/preview-guard"; // A01: preview never writes

export function PostTypeManager(props: {
  databases: { key: string; label: string }[];
  templates: { id: string; name: string; kind: string; postTypeId: string }[];
  onChanged?: () => void;
}) {
  const [postTypes, setPostTypes] = useState<PostType[]>([]);
  const [label, setLabel] = useState("");
  const [dbKey, setDbKey] = useState(props.databases[0]?.key ?? "");
  const [slugPattern, setSlugPattern] = useState("/jobs/:slug");
  const [isPublic, setIsPublic] = useState(true);
  const [showInSidebar, setShowInSidebar] = useState(true);
  const [schema, setSchema] = useState("JobPosting");
  const [singleTemplateId, setSingleTemplateId] = useState("");
  const [status, setStatus] = useState("");

  async function refresh() {
    const res = await guardedFetch("/api/website/post-types");
    const data = (await res.json()) as { ok?: boolean; postTypes?: PostType[] };
    if (data.postTypes) setPostTypes(data.postTypes);
  }

  async function save() {
    setStatus("Saving…");
    try {
      const res = await guardedFetch("/api/website/post-types", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          label,
          dbKey,
          slugPattern,
          public: isPublic,
          settings: { showInSidebar },
          schema: schema || null,
          singleTemplateId: singleTemplateId || null,
        }),
      });
      const data = (await res.json()) as { ok?: boolean; postType?: PostType; error?: string };
      if (!data.ok || !data.postType) throw new Error(data.error ?? "save failed");
      setStatus(`Saved: ${data.postType.label} → ${data.postType.slugPattern}`);
      setLabel("");
      await refresh();
      props.onChanged?.();
    } catch (err) {
      setStatus("Error: " + (err instanceof Error ? err.message : "save failed"));
    }
  }

  return (
    <div className="wc-post-type-manager">
      <button type="button" onClick={() => void refresh()}>
        Load post types
      </button>
      <ul>
        {postTypes.map((p) => (
          <li key={p.id}>
            <strong>{p.label}</strong> — {p.dbKey} — <code>{p.slugPattern}</code> — {p.public ? "Public" : "Private"}
            {p.schema ? ` — schema: ${p.schema}` : ""}{" "}
            <label>
              <input type="checkbox" checked={cptShowInSidebar(p)} onChange={async (e) => {
                await guardedFetch("/api/website/post-types", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({
                    id: p.id, label: p.label, dbKey: p.dbKey, slugPattern: p.slugPattern,
                    public: p.public, settings: { showInSidebar: e.target.checked },
                  }),
                });
                await refresh();
                props.onChanged?.();
              }} /> Show in Website sidebar
            </label>
          </li>
        ))}
      </ul>
      <h4>Designate a database as a post type</h4>
      <label>
        Label <input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="e.g. Jobs" />
      </label>{" "}
      <label>
        Database{" "}
        <select value={dbKey} onChange={(e) => setDbKey(e.target.value)}>
          {props.databases.map((d) => (
            <option key={d.key} value={d.key}>
              {d.label} ({d.key})
            </option>
          ))}
        </select>
      </label>{" "}
      <label>
        Slug pattern <input value={slugPattern} onChange={(e) => setSlugPattern(e.target.value)} placeholder="/jobs/:slug" />
      </label>{" "}
      <label>
        Public <input type="checkbox" checked={isPublic} onChange={(e) => setIsPublic(e.target.checked)} />
      </label>{" "}
      <label>
        Show in Website sidebar <input type="checkbox" checked={showInSidebar} onChange={(e) => setShowInSidebar(e.target.checked)} />
      </label>{" "}
      <label>
        Schema{" "}
        <select value={schema} onChange={(e) => setSchema(e.target.value)}>
          <option value="">None</option>
          <option value="JobPosting">JobPosting</option>
          <option value="Review">Review</option>
          <option value="Article">Article</option>
          <option value="Product">Product</option>
        </select>
      </label>{" "}
      <label>
        Single template{" "}
        <select value={singleTemplateId} onChange={(e) => setSingleTemplateId(e.target.value)}>
          <option value="">Default rendering</option>
          {props.templates
            .filter((t) => t.kind === "single")
            .map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
        </select>
      </label>{" "}
      <button type="button" onClick={() => void save()}>
        Save post type
      </button>
      {status ? <p>{status}</p> : null}
    </div>
  );
}
