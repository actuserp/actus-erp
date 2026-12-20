// Per-post SEO panel (V3). Mounts in the post/page editor sidebar:
//   <PostSeoPanel targetId={post.id} />
// (Builder B's editor owns the sidebar; this panel is the standalone
// component it mounts, with the target page/post/job id as its only prop.)
// It edits the website:post-seo row for that target through
// /api/website/seo, shows the live snippet preview, and runs the
// readability + SEO analysis against page text the editor passes in.
//
// Props: targetId (required), bodyText / headings / images (optional,
// for the analysis; omit them and the panel shows the saved fields and
// preview only).

"use client";

import { useEffect, useState } from "react";
import SeoSnippetPreview from "./SeoSnippetPreview";
import type { SeoAnalysis } from "@/lib/website/seo-analysis";
import { guardedFetch } from "@/lib/preview-guard"; // A01: preview never writes

export type PostSeoPanelProps = {
  targetId: string;
  bodyText?: string;
  headings?: string[];
  images?: { src: string; alt: string }[];
};

type SavedRow = {
  targetId: string;
  keyphrase: string;
  seoTitle: string;
  metaDescription: string;
  canonicalUrl: string;
  robots: string;
  cornerstone: boolean;
  breadcrumbs: boolean;
};

const inputStyle: React.CSSProperties = { display: "block", width: "100%", padding: 6, marginTop: 4, border: "1px solid #c9ced4", borderRadius: 4 };

export default function PostSeoPanel({ targetId, bodyText = "", headings = [], images = [] }: PostSeoPanelProps) {
  const [row, setRow] = useState<SavedRow | null>(null);
  const [siteName, setSiteName] = useState("");
  const [meta, setMeta] = useState<{ title: string; canonicalUrl: string } | null>(null);
  const [analysis, setAnalysis] = useState<SeoAnalysis | null>(null);
  const [note, setNote] = useState("");
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let cancelled = false;
    guardedFetch(`/api/website/seo?targetId=${encodeURIComponent(targetId)}`)
      .then((r) => r.json())
      .then((j) => {
        if (cancelled || !j.ok) return;
        setRow(
          j.row ?? { targetId, keyphrase: "", seoTitle: "", metaDescription: "", canonicalUrl: "", robots: "index, follow", cornerstone: false, breadcrumbs: true }
        );
        setSiteName(j.settings?.siteName ?? "");
        setMeta(j.meta ?? null);
        setLoaded(true);
      })
      .catch(() => setLoaded(true));
    return () => {
      cancelled = true;
    };
  }, [targetId]);

  if (!loaded || !row) return <div>Loading SEO settings…</div>;

  const set = (key: keyof SavedRow, value: string | boolean) => setRow({ ...row, [key]: value });
  const displayTitle = row.seoTitle ? `${row.seoTitle} | ${siteName}` : meta?.title ?? "";
  const displayUrl = (meta?.canonicalUrl ?? `/${targetId}`).replace(/^https?:\/\//, "").replace(/^\//, "");

  const save = async () => {
    setNote("Saving…");
    const res = await guardedFetch("/api/website/seo", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...row }),
    });
    const j = await res.json();
    setNote(j.ok ? "SEO saved." : "Could not save: " + (j.error ?? "unknown error"));
  };

  const runAnalysis = async () => {
    setNote("Checking…");
    const res = await guardedFetch("/api/website/seo", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ targetId, analyze: { bodyText, headings, images } }),
    });
    const j = await res.json();
    if (j.ok) {
      setAnalysis(j.analysis as SeoAnalysis);
      setNote("");
    } else {
      setNote("Could not run the check: " + (j.error ?? "unknown error"));
    }
  };

  return (
    <div data-testid="post-seo-panel" data-target-id={targetId}>
      <h3 style={{ margin: "0 0 8px" }}>SEO</h3>
      <label>
        Focus keyphrase
        <input style={inputStyle} value={row.keyphrase} onChange={(e) => set("keyphrase", e.target.value)} placeholder="e.g. murphy bed plans" />
      </label>
      <label style={{ display: "block", marginTop: 8 }}>
        SEO title
        <input style={inputStyle} value={row.seoTitle} onChange={(e) => set("seoTitle", e.target.value)} placeholder="What Google shows" />
        <span style={{ fontSize: 12, color: "#5f6368" }}>{row.seoTitle.length} characters (aim for 30 to 60).</span>
      </label>
      <label style={{ display: "block", marginTop: 8 }}>
        Meta description
        <textarea style={inputStyle} value={row.metaDescription} onChange={(e) => set("metaDescription", e.target.value)} rows={3} placeholder="What Google shows under the title" />
        <span style={{ fontSize: 12, color: "#5f6368" }}>{row.metaDescription.length} characters (aim for 120 to 160).</span>
      </label>
      <label style={{ display: "block", marginTop: 8 }}>
        Canonical URL
        <input style={inputStyle} value={row.canonicalUrl} onChange={(e) => set("canonicalUrl", e.target.value)} placeholder="Leave blank to use the page URL" />
      </label>
      <label style={{ display: "block", marginTop: 8 }}>
        Robots
        <select style={inputStyle} value={row.robots} onChange={(e) => set("robots", e.target.value)}>
          <option value="index, follow">index, follow (show in search)</option>
          <option value="noindex, follow">noindex, follow (hide from search)</option>
          <option value="noindex, nofollow">noindex, nofollow (hide completely)</option>
        </select>
      </label>
      <label style={{ display: "block", marginTop: 8 }}>
        Breadcrumbs
        <select style={inputStyle} value={row.breadcrumbs ? "yes" : "no"} onChange={(e) => set("breadcrumbs", e.target.value === "yes")}>
          <option value="yes">Show (Home › this page)</option>
          <option value="no">Hide (no breadcrumb trail)</option>
        </select>
      </label>
      <label style={{ display: "block", marginTop: 8 }}>
        <input type="checkbox" checked={row.cornerstone} onChange={(e) => set("cornerstone", e.target.checked)} /> Cornerstone content (checked more strictly)
      </label>
      <div style={{ marginTop: 10, display: "flex", gap: 8 }}>
        <button type="button" onClick={save} style={{ padding: "6px 12px" }}>Save SEO</button>
        <button type="button" onClick={runAnalysis} style={{ padding: "6px 12px" }}>Run SEO check</button>
      </div>
      {note ? <p style={{ fontSize: 13 }}>{note}</p> : null}
      <SeoSnippetPreview title={displayTitle} url={displayUrl} description={row.metaDescription} siteName={siteName} />
      {analysis ? (
        <div data-testid="seo-analysis" style={{ marginTop: 12 }}>
          <div style={{ fontWeight: 700 }}>SEO score: {analysis.score} / 100</div>
          <ul style={{ paddingLeft: 18, fontSize: 13 }}>
            {analysis.checks.map((c) => (
              <li key={c.id}>
                <strong>{c.status === "pass" ? "✓" : c.status === "warn" ? "!" : "✗"} {c.label}:</strong> {c.detail}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
