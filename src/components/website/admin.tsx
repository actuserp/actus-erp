// Website admin client island (builder F): bulk actions, duplicate,
// trash/restore, preview-link copy, admin content search.
"use client";

import { useState } from "react";
import { guardedFetch } from "@/lib/preview-guard"; // A01: preview never writes

export function AdminSearch() {
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<{ id: string; title: string; url: string; kind: string; snippet: string }[]>([]);
  const run = async (value: string) => {
    setQ(value);
    if (value.trim().length < 2) { setHits([]); return; }
    const res = await guardedFetch(`/api/website/search?q=${encodeURIComponent(value)}&scope=admin`);
    const data = (await res.json()) as { hits?: typeof hits };
    setHits(data.hits ?? []);
  };
  return (
    <div>
      <input value={q} onChange={(e) => run(e.target.value)} placeholder="Search pages, posts, jobs, products…" aria-label="Search all website content" size={50} />
      <ul>{hits.map((h) => <li key={`${h.kind}-${h.id}`}>{h.kind}: <a href={h.url}>{h.title}</a> — {h.snippet}</li>)}</ul>
    </div>
  );
}

export function AdminTables({ kind, rows }: { kind: "pages" | "posts"; rows: Record<string, string>[] }) {
  const [selected, setSelected] = useState<string[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [previewLinks, setPreviewLinks] = useState<Record<string, string>>({});
  const refresh = () => window.location.reload();
  const bulk = async (action: string) => {
    if (!selected.length) return;
    const res = await guardedFetch("/api/website/content", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind, ids: selected, action }),
    });
    const data = (await res.json()) as { ok?: boolean; done?: number; error?: string };
    if (data.ok) { setNotice(`${action}: ${data.done} done.`); setSelected([]); refresh(); }
    else setNotice(data.error ?? "Bulk action failed");
  };
  const one = async (id: string, path: string, method = "POST") => {
    const res = await guardedFetch(`/api/website/content/${kind}/${id}${path}`, { method });
    const data = (await res.json()) as { ok?: boolean; error?: string; id?: string };
    if (data.ok) { setNotice(path === "/duplicate" ? `Copy created: ${data.id}` : "Done."); refresh(); }
    else setNotice(data.error ?? "Action failed");
  };
  const preview = async (row: Record<string, string>) => {
    const res = await guardedFetch("/api/website/preview", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind, id: row.id }),
    });
    const data = (await res.json()) as { ok?: boolean; token?: string };
    if (data.ok && data.token) {
      const slug = kind === "pages" ? row.Slug : `/blog/${row.Slug}`;
      const url = `/site${slug}?preview=${data.token}`;
      setPreviewLinks({ ...previewLinks, [row.id]: url });
      await navigator.clipboard?.writeText(url).catch(() => undefined);
      setNotice("Preview link copied to clipboard.");
    }
  };
  return (
    <div>
      <div style={{ marginBottom: 8 }}>
        <button type="button" onClick={() => bulk("publish")} disabled={!selected.length}>Bulk publish</button>{" "}
        <button type="button" onClick={() => bulk("trash")} disabled={!selected.length}>Bulk trash</button>{" "}
        <button type="button" onClick={() => bulk("restore")} disabled={!selected.length}>Bulk restore</button>
        {notice ? <span role="status"> {notice}</span> : null}
      </div>
      <table>
        <thead><tr><th></th><th>Title</th><th>Slug</th><th>Status</th><th>Publish at</th><th>Author</th><th>Actions</th></tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id}>
              <td><input type="checkbox" checked={selected.includes(r.id)} aria-label={`Select ${r.Title}`}
                onChange={(e) => setSelected(e.target.checked ? [...selected, r.id] : selected.filter((x) => x !== r.id))} /></td>
              <td>{r.Title}</td>
              <td>{r.Slug}</td>
              <td>{r.Status}</td>
              <td>{r["Publish at"] || "—"}</td>
              <td>{r.Author}</td>
              <td>
                <button type="button" onClick={() => one(r.id, "/duplicate")}>Duplicate</button>{" "}
                <button type="button" onClick={() => one(r.id, "/restore")}>Restore</button>{" "}
                <button type="button" onClick={() => one(r.id, "", "DELETE")}>Trash</button>{" "}
                <button type="button" onClick={() => preview(r)}>Preview link</button>
                {previewLinks[r.id] ? <> <a href={previewLinks[r.id]}>{previewLinks[r.id]}</a></> : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
