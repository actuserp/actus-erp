// Website builder (builder F): pure helpers with no Node imports, so
// client components may import them. Server code imports the same
// functions re-exported from src/lib/website/content.ts.

export function embedFor(url: string): { kind: "youtube" | "maps" | "social" | "link"; embedUrl: string } | null {
  if (!url) return null;
  const yt = url.match(/(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/embed\/)([A-Za-z0-9_-]{6,})/);
  if (yt) return { kind: "youtube", embedUrl: `https://www.youtube-nocookie.com/embed/${yt[1]}` };
  if (/google\.(com\/maps|com\/maps\/embed)|maps\.google\.com/.test(url) || /output=embed/.test(url)) {
    return { kind: "maps", embedUrl: url.includes("output=embed") ? url : `https://maps.google.com/maps?q=${encodeURIComponent(url)}&output=embed` };
  }
  if (/instagram\.com|facebook\.com|threads\.net|x\.com|twitter\.com/.test(url)) return { kind: "social", embedUrl: url };
  if (/^https?:\/\//.test(url)) return { kind: "link", embedUrl: url };
  return null;
}
