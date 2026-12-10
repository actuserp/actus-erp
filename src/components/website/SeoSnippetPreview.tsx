// Live snippet preview (V3): how the page looks in Google results and in
// social shares (Open Graph + Twitter cards). Pure render; used by the
// PostSeoPanel and the SEO screen. Display fallbacks come from
// snippetPreviewModel in seo-analysis.ts so the preview and its tests
// agree on what shows for an empty title or description.

import { snippetPreviewModel } from "@/lib/website/seo-analysis";

export type SnippetPreviewProps = {
  /** What Google shows as the blue link (SEO title + site name). */
  title: string;
  /** Display URL, e.g. "example.com/plans". */
  url: string;
  /** Meta description. */
  description: string;
  /** Site name shown in the Google result. */
  siteName: string;
  /** Optional image URL for the social cards. */
  imageUrl?: string;
};

const box: React.CSSProperties = { border: "1px solid #d8dde3", borderRadius: 8, padding: 12, marginTop: 8, background: "#fff" };

export default function SeoSnippetPreview({ title, url, description, siteName, imageUrl }: SnippetPreviewProps) {
  const view = snippetPreviewModel({ title, url, description, siteName });
  return (
    <div>
      <div style={box}>
        <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 6 }}>Google result</div>
        <div style={{ fontSize: 12, color: "#5f6368" }}>{view.siteName} &rsaquo; {view.url}</div>
        <div style={{ fontSize: 18, color: "#1a0dab", lineHeight: 1.3, margin: "2px 0" }}>{view.title}</div>
        <div style={{ fontSize: 13, color: "#4d5156", lineHeight: 1.4 }}>{view.description}</div>
      </div>
      <div style={{ ...box, background: "#f6f8fa" }}>
        <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 6 }}>Social share (Open Graph)</div>
        {imageUrl ? <div style={{ height: 90, background: "#dfe6ee", borderRadius: 4, marginBottom: 8, display: "flex", alignItems: "center", justifyContent: "center", color: "#5f6368", fontSize: 12 }}>Image: {imageUrl}</div> : null}
        <div style={{ fontSize: 11, textTransform: "uppercase", color: "#5f6368" }}>{view.url}</div>
        <div style={{ fontSize: 15, fontWeight: 600 }}>{view.title}</div>
        <div style={{ fontSize: 13, color: "#4d5156" }}>{view.description}</div>
      </div>
      <div style={box}>
        <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 6 }}>Twitter card (summary_large_image)</div>
        <div style={{ fontSize: 15, fontWeight: 600 }}>{view.title}</div>
        <div style={{ fontSize: 13, color: "#4d5156" }}>{view.description}</div>
      </div>
    </div>
  );
}
