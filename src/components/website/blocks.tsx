// Website builder (builder F): public blocks and widgets.
// All components take plain data props; server pages fetch the seed rows
// and pass them in, so these components stay free of database access.
// "use client" because sliders, accordions, forms and the link picker
// are interactive; the static ones simply render.
"use client";

import Image from "next/image";
import { useMemo, useState } from "react";
import { sanitizeHtml } from "@/lib/website/sanitize";
import { embedFor } from "@/lib/website/embeds";
import type { WebsiteBlock } from "@/lib/website/types";
import { guardedFetch } from "@/lib/preview-guard"; // A01: staff media edits blocked in preview; public forms allowlisted

// ---- Feature 7: image optimization (next/image: built-in optimization,
// WebP where supported, lazy loading by default) ----
export function OptimizedImage({ src, alt, width = 800, height = 600 }: { src: string; alt: string; width?: number; height?: number }) {
  if (!src) return null;
  return <Image src={src} alt={alt} width={width} height={height} loading="lazy" style={{ maxWidth: "100%", height: "auto" }} />;
}

// ---- Feature 8: video backgrounds and embeds ----
export function VideoBlock({ src, poster, autoplay, loop, muted }: { src: string; poster?: string; autoplay?: boolean; loop?: boolean; muted?: boolean }) {
  if (!src) return null;
  return (
    <video src={src} poster={poster} controls={!autoplay} autoPlay={autoplay} loop={loop} muted={muted ?? autoplay} playsInline
      style={{ width: "100%", borderRadius: 8 }} />
  );
}

// ---- Feature 14: embed block (YouTube, maps, social posts) ----
export function EmbedBlock({ url }: { url: string }) {
  const embed = embedFor(url);
  if (!embed) return <p><a href={url}>{url}</a></p>;
  if (embed.kind === "youtube" || embed.kind === "maps") {
    return (
      <iframe src={embed.embedUrl} title={embed.kind === "youtube" ? "Video" : "Map"} loading="lazy"
        style={{ width: "100%", aspectRatio: "16/9", border: 0, borderRadius: 8 }} allowFullScreen />
    );
  }
  return (
    <blockquote style={{ borderLeft: "3px solid #ccc", paddingLeft: 12 }}>
      <a href={embed.embedUrl}>View this post</a>
    </blockquote>
  );
}

// ---- Feature 13: custom HTML/code block, sanitized ----
export function CustomHtmlBlock({ html }: { html: string }) {
  const clean = useMemo(() => sanitizeHtml(html), [html]);
  return <div dangerouslySetInnerHTML={{ __html: clean }} />;
}

// ---- Feature 12: table of contents with anchors ----
export function TableOfContents({ items }: { items: { level: number; text: string; anchor: string }[] }) {
  if (!items.length) return null;
  return (
    <nav aria-label="On this page" style={{ border: "1px solid #ddd", borderRadius: 8, padding: 12 }}>
      <strong>On this page</strong>
      <ul style={{ margin: "8px 0 0", paddingLeft: 18 }}>
        {items.map((it) => (
          <li key={it.anchor} style={{ marginLeft: (it.level - 2) * 16 }}>
            <a href={`#${it.anchor}`}>{it.text}</a>
          </li>
        ))}
      </ul>
    </nav>
  );
}

// ---- Feature 15: related posts ----
export function RelatedPosts({ posts }: { posts: { id: string; title: string; slug: string; excerpt: string }[] }) {
  if (!posts.length) return null;
  return (
    <section>
      <h2>Related posts</h2>
      <ul>
        {posts.map((p) => (
          <li key={p.id}><a href={`/site/blog/${p.slug}`}>{p.title}</a><p>{p.excerpt}</p></li>
        ))}
      </ul>
    </section>
  );
}

// ---- Feature 16: author box ----
export function AuthorBox({ name, role, bio, postCount }: { name: string; role?: string; bio?: string; postCount?: number }) {
  return (
    <aside style={{ border: "1px solid #ddd", borderRadius: 8, padding: 16 }}>
      <strong>{name}</strong>{role ? ` — ${role}` : ""}
      {bio ? <p>{bio}</p> : null}
      <p><a href={`/site/author/${encodeURIComponent(name)}`}>More from {name}{typeof postCount === "number" ? ` (${postCount} posts)` : ""}</a></p>
    </aside>
  );
}

// ---- Feature 19: testimonial slider fed by the testimonials database ----
export function TestimonialSlider({ items }: { items: { id: string; name: string; role: string; company: string; quote: string; rating: number }[] }) {
  const [i, setI] = useState(0);
  if (!items.length) return null;
  const t = items[i % items.length];
  return (
    <section aria-label="Testimonials" style={{ border: "1px solid #ddd", borderRadius: 8, padding: 16 }}>
      <blockquote>{t.quote}</blockquote>
      <p><strong>{t.name}</strong>{t.role ? `, ${t.role}` : ""}{t.company ? ` — ${t.company}` : ""}</p>
      <p aria-label={`${t.rating} out of 5 stars`}>{"★".repeat(t.rating)}{"☆".repeat(Math.max(0, 5 - t.rating))}</p>
      <div>
        <button type="button" onClick={() => setI((i - 1 + items.length) % items.length)}>Previous</button>{" "}
        <button type="button" onClick={() => setI((i + 1) % items.length)}>Next</button>
        <span> {i + 1} of {items.length}</span>
      </div>
    </section>
  );
}

// ---- Feature 20: FAQ accordion fed by the FAQ database ----
export function FaqAccordion({ items }: { items: { id: string; question: string; answer: string; category: string }[] }) {
  const [open, setOpen] = useState<string | null>(null);
  if (!items.length) return null;
  return (
    <section>
      <h2>Frequently asked questions</h2>
      {items.map((f) => (
        <div key={f.id} style={{ borderBottom: "1px solid #ddd" }}>
          <button type="button" onClick={() => setOpen(open === f.id ? null : f.id)} aria-expanded={open === f.id}
            style={{ width: "100%", textAlign: "left", padding: "10px 0", background: "none", border: 0, cursor: "pointer", fontSize: 16 }}>
            {f.question}
          </button>
          {open === f.id ? <p>{f.answer}</p> : null}
        </div>
      ))}
    </section>
  );
}

// ---- Feature 21: pricing tables fed by the offers database ----
export function PricingTable({ plans }: { plans: { id: string; plan: string; price: number; period: string; features: string; cta: string; featured: boolean }[] }) {
  if (!plans.length) return null;
  return (
    <section style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: 16 }}>
      {plans.map((p) => (
        <article key={p.id} style={{ border: p.featured ? "2px solid #2563eb" : "1px solid #ddd", borderRadius: 8, padding: 16 }}>
          <h3>{p.plan}{p.featured ? " (Most popular)" : ""}</h3>
          <p><strong>${Number(p.price).toLocaleString()}</strong> {p.period}</p>
          <ul>{p.features.split(",").map((f) => <li key={f.trim()}>{f.trim()}</li>)}</ul>
          <p><a href="/site/contact">{p.cta}</a></p>
        </article>
      ))}
    </section>
  );
}

// ---- Feature 22: job board with filters ----
export function JobBoard({ jobs }: { jobs: { id: string; title: string; department: string; location: string; status: string; posted: string; description: string }[] }) {
  const [location, setLocation] = useState("");
  const [department, setDepartment] = useState("");
  const [type, setType] = useState("");
  const locations = [...new Set(jobs.map((j) => j.location))];
  const departments = [...new Set(jobs.map((j) => j.department))];
  const filtered = jobs.filter((j) =>
    (!location || j.location === location) &&
    (!department || j.department === department) &&
    (!type || j.status === type));
  return (
    <section>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 12 }}>
        <label>Location <select value={location} onChange={(e) => setLocation(e.target.value)}>
          <option value="">All locations</option>{locations.map((l) => <option key={l} value={l}>{l}</option>)}
        </select></label>
        <label>Department <select value={department} onChange={(e) => setDepartment(e.target.value)}>
          <option value="">All departments</option>{departments.map((d) => <option key={d} value={d}>{d}</option>)}
        </select></label>
        <label>Status <select value={type} onChange={(e) => setType(e.target.value)}>
          <option value="">All</option><option value="Open">Open</option><option value="Closed">Closed</option>
        </select></label>
      </div>
      {filtered.length === 0 ? <p>No jobs match those filters.</p> : (
        <ul>{filtered.map((j) => (
          <li key={j.id}>
            <strong>{j.title}</strong> — {j.department}, {j.location} ({j.status})
            <p>{j.description}</p>
          </li>
        ))}</ul>
      )}
    </section>
  );
}

// ---- Feature 18: filterable directory (team, locations, services) ----
export function DirectoryListing({ items, kinds }: { items: { id: string; name: string; detail: string; group: string }[]; kinds: string[] }) {
  const [group, setGroup] = useState("");
  const [q, setQ] = useState("");
  const filtered = items.filter((it) =>
    (!group || it.group === group) &&
    (!q || `${it.name} ${it.detail}`.toLowerCase().includes(q.toLowerCase())));
  return (
    <section>
      <div style={{ display: "flex", gap: 8, marginBottom: 12 }}>
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search the directory" aria-label="Search the directory" />
        <select value={group} onChange={(e) => setGroup(e.target.value)} aria-label="Filter by group">
          <option value="">All groups</option>
          {kinds.map((k) => <option key={k} value={k}>{k}</option>)}
        </select>
      </div>
      <ul>{filtered.map((it) => <li key={it.id}><strong>{it.name}</strong> — {it.detail}</li>)}</ul>
    </section>
  );
}

// ---- Feature 17: live site search box ----
export function SearchBox() {
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<{ id: string; title: string; url: string; kind: string }[]>([]);
  const run = async (value: string) => {
    setQ(value);
    if (value.trim().length < 2) { setHits([]); return; }
    const res = await guardedFetch(`/api/website/search?q=${encodeURIComponent(value)}&scope=public`);
    const data = (await res.json()) as { hits?: { id: string; title: string; url: string; kind: string }[] };
    setHits(data.hits ?? []);
  };
  return (
    <div>
      <input value={q} onChange={(e) => run(e.target.value)} placeholder="Search the site" aria-label="Search the site" />
      {hits.length > 0 && (
        <ul>{hits.map((h) => <li key={`${h.kind}-${h.id}`}><a href={h.url}>{h.title}</a> <small>({h.kind})</small></li>)}</ul>
      )}
    </div>
  );
}

// ---- Feature 11: internal link picker (pages, posts, jobs) ----
export function InternalLinkPicker({ onPick }: { onPick: (url: string, label: string) => void }) {
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<{ id: string; title: string; url: string; kind: string }[]>([]);
  const run = async (value: string) => {
    setQ(value);
    if (value.trim().length < 2) { setHits([]); return; }
    const res = await guardedFetch(`/api/website/search?q=${encodeURIComponent(value)}&scope=admin`);
    const data = (await res.json()) as { hits?: { id: string; title: string; url: string; kind: string }[] };
    setHits(data.hits ?? []);
  };
  return (
    <div>
      <input value={q} onChange={(e) => run(e.target.value)} placeholder="Link to a page, post or job" aria-label="Pick a page, post or job to link to" />
      {hits.length > 0 && (
        <ul>{hits.map((h) => (
          <li key={`${h.kind}-${h.id}`}><button type="button" onClick={() => onPick(h.url, h.title)}>{h.title} <small>({h.kind})</small></button></li>
        ))}</ul>
      )}
    </div>
  );
}

// ---- Features 28, 30, 31: form block with conditional logic + uploads ----
export function FormBlock({ form }: { form: { id: string; name: string; type: string; fields: { id: string; label: string; type: string; required?: boolean; options?: string[]; showIf?: { field: string; equals: string } }[] } }) {
  const [values, setValues] = useState<Record<string, string>>({});
  const [fileName, setFileName] = useState("");
  const [done, setDone] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const visible = form.fields.filter((f) => !f.showIf || values[f.showIf.field] === f.showIf.equals);
  const submit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError(null);
    const fd = new FormData(e.currentTarget);
    const res = await guardedFetch(`/api/website/forms/${form.id}/submit`, { method: "POST", body: fd });
    const data = (await res.json()) as { ok?: boolean; error?: string; missing?: string[]; dealId?: string };
    if (!res.ok || !data.ok) { setError(data.missing ? `Missing: ${data.missing.join(", ")}` : data.error ?? "Submission failed"); return; }
    setDone(`Thanks, your ${form.type.toLowerCase()} was received. Reference ${data.dealId ?? ""}.`);
  };
  if (done) return <p role="status">{done}</p>;
  return (
    <form onSubmit={submit}>
      <h2>{form.name}</h2>
      {visible.map((f) => (
        <p key={f.id}>
          <label>{f.label}{f.required ? " *" : ""}<br />
            {f.type === "textarea" ? (
              <textarea name={f.id} required={f.required} value={values[f.id] ?? ""} onChange={(e) => setValues({ ...values, [f.id]: e.target.value })} />
            ) : f.type === "select" ? (
              <select name={f.id} required={f.required} value={values[f.id] ?? ""} onChange={(e) => setValues({ ...values, [f.id]: e.target.value })}>
                <option value="">Choose…</option>{(f.options ?? []).map((o) => <option key={o} value={o}>{o}</option>)}
              </select>
            ) : f.type === "file" ? (
              <input type="file" name={f.id} accept=".pdf,.jpg,.jpeg,.png" onChange={(e) => setFileName(e.target.files?.[0]?.name ?? "")} />
            ) : (
              <input type={f.type === "email" ? "email" : f.type === "tel" ? "tel" : "text"} name={f.id} required={f.required}
                value={values[f.id] ?? ""} onChange={(e) => setValues({ ...values, [f.id]: e.target.value })} />
            )}
          </label>
          {f.type === "file" && fileName ? <small> {fileName}</small> : null}
        </p>
      ))}
      {error ? <p role="alert" style={{ color: "red" }}>{error}</p> : null}
      <button type="submit">Send</button>
    </form>
  );
}

// ---- Feature 32: newsletter signup block ----
export function NewsletterBlock() {
  const [email, setEmail] = useState("");
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = await guardedFetch("/api/website/newsletter", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email }) });
    const data = (await res.json()) as { ok?: boolean; error?: string };
    if (!res.ok || !data.ok) { setError(data.error ?? "Signup failed"); return; }
    setDone(true);
  };
  if (done) return <p role="status">You are signed up. Welcome aboard.</p>;
  return (
    <form onSubmit={submit}>
      <label>Get the newsletter <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required placeholder="you@example.com" /></label>{" "}
      <button type="submit">Subscribe</button>
      {error ? <p role="alert" style={{ color: "red" }}>{error}</p> : null}
    </form>
  );
}

// ---- Feature 6: media library with folders + bulk alt-text editing ----
export function MediaLibrary({ initial }: { initial: { folders: string[]; rows: { id: string; file: string; folder: string; alt: string; type: string; size: string; url: string }[] } }) {
  const [folder, setFolder] = useState("");
  const [rows, setRows] = useState(initial.rows);
  const [alts, setAlts] = useState<Record<string, string>>({});
  const [saved, setSaved] = useState<string | null>(null);
  const shown = rows.filter((r) => !folder || r.folder === folder);
  const saveAlts = async () => {
    const updates = Object.entries(alts).map(([id, alt]) => ({ id, alt }));
    if (!updates.length) return;
    const res = await guardedFetch("/api/website/media", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ updates }) });
    const data = (await res.json()) as { ok?: boolean; done?: number };
    if (data.ok) {
      setRows(rows.map((r) => (alts[r.id] !== undefined ? { ...r, alt: alts[r.id] } : r)));
      setAlts({});
      setSaved(`${data.done ?? 0} alt texts saved.`);
    }
  };
  return (
    <section>
      <div>
        <label>Folder <select value={folder} onChange={(e) => setFolder(e.target.value)}>
          <option value="">All folders</option>
          {initial.folders.map((f) => <option key={f} value={f}>{f}</option>)}
        </select></label>{" "}
        <button type="button" onClick={saveAlts}>Save alt text</button>
        {saved ? <span role="status"> {saved}</span> : null}
      </div>
      <ul>{shown.map((r) => (
        <li key={r.id}>
          <OptimizedImage src={r.url} alt={r.alt || r.file} width={200} height={150} /> {r.file} ({r.type}, {r.size})
          <br />
          <label>Alt text <input value={alts[r.id] ?? r.alt} onChange={(e) => setAlts({ ...alts, [r.id]: e.target.value })} size={50} /></label>
        </li>
      ))}</ul>
    </section>
  );
}

// ---- Block renderer: turns a page's stored blocks into the public page ----
export function PageBlocks({ blocks, context }: {
  blocks: WebsiteBlock[];
  context: {
    testimonials?: { id: string; name: string; role: string; company: string; quote: string; rating: number }[];
    faqs?: { id: string; question: string; answer: string; category: string }[];
    plans?: { id: string; plan: string; price: number; period: string; features: string; cta: string; featured: boolean }[];
    form?: { id: string; name: string; type: string; fields: { id: string; label: string; type: string; required?: boolean; options?: string[]; showIf?: { field: string; equals: string } }[] } | null;
    related?: { id: string; title: string; slug: string; excerpt: string }[];
    directory?: { id: string; name: string; detail: string; group: string }[];
    directoryKinds?: string[];
  };
}) {
  const toc = useMemo(() => {
    const items = blocks.filter((b) => b.type === "heading" && typeof b.text === "string").map((b) => {
      const text = String(b.text);
      return { level: Number(b.level ?? 2), text, anchor: text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") };
    });
    return items;
  }, [blocks]);
  return (
    <>
      {blocks.map((b, i) => {
        if (b.type === "hero") return (
          <header key={i}><h1>{String(b.title ?? "")}</h1>{b.subtitle ? <p>{String(b.subtitle)}</p> : null}</header>
        );
        if (b.type === "heading") {
          const anchor = String(b.text ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
          return <h2 key={i} id={anchor}>{String(b.text ?? "")}</h2>;
        }
        if (b.type === "paragraph") return <p key={i}>{String(b.text ?? "")}</p>;
        if (b.type === "video") return <VideoBlock key={i} src={String(b.src ?? "")} poster={b.poster ? String(b.poster) : undefined} autoplay={Boolean(b.autoplay)} loop={Boolean(b.loop)} />;
        if (b.type === "embed") return <EmbedBlock key={i} url={String(b.url ?? "")} />;
        if (b.type === "html") return <CustomHtmlBlock key={i} html={String(b.html ?? "")} />;
        if (b.type === "toc") return <TableOfContents key={i} items={toc} />;
        if (b.type === "testimonials") return <TestimonialSlider key={i} items={context.testimonials ?? []} />;
        if (b.type === "faq") return <FaqAccordion key={i} items={context.faqs ?? []} />;
        if (b.type === "pricing") return <PricingTable key={i} plans={context.plans ?? []} />;
        if (b.type === "form") return context.form ? <FormBlock key={i} form={context.form} /> : null;
        if (b.type === "newsletter") return <NewsletterBlock key={i} />;
        if (b.type === "related") return <RelatedPosts key={i} posts={context.related ?? []} />;
        if (b.type === "team-directory") return <DirectoryListing key={i} items={context.directory ?? []} kinds={context.directoryKinds ?? []} />;
        return null;
      })}
    </>
  );
}
// Website builder: interactive blocks as React components (features
// 36, 37, 39, 40, 41, 42, 43, 56, 57). These are the same blocks the
// preview renderer emits as server HTML; the editor (builder A) can drop
// these in for the live canvas. All client components, no external deps.



import { useEffect } from "react";

// 39. Scroll animations: reveal on scroll (IntersectionObserver) and a
// simple parallax wrapper (translate by scroll fraction).
export function Reveal({ children, delay = 0 }: { children: React.ReactNode; delay?: number }) {
  const [visible, setVisible] = useState(false);
  return (
    <div
      ref={(el) => {
        if (!el || visible) return;
        const obs = new IntersectionObserver(
          (entries) => {
            if (entries[0]?.isIntersecting) {
              setVisible(true);
              obs.disconnect();
            }
          },
          { threshold: 0.15 }
        );
        obs.observe(el);
      }}
      style={{
        opacity: visible ? 1 : 0,
        transform: visible ? "none" : "translateY(16px)",
        transition: `opacity 0.6s ease ${delay}ms, transform 0.6s ease ${delay}ms`,
      }}
    >
      {children}
    </div>
  );
}

export function Parallax({ children, factor = 0.2 }: { children: React.ReactNode; factor?: number }) {
  const [offset, setOffset] = useState(0);
  useEffect(() => {
    const onScroll = () => setOffset(window.scrollY * factor);
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, [factor]);
  return <div style={{ transform: `translateY(${offset}px)` }}>{children}</div>;
}

// 40. Before/after image slider.
export function BeforeAfterSlider({
  beforeImage,
  afterImage,
  beforeLabel = "Before",
  afterLabel = "After",
}: {
  beforeImage: string;
  afterImage: string;
  beforeLabel?: string;
  afterLabel?: string;
}) {
  const [split, setSplit] = useState(50);
  return (
    <div style={{ position: "relative", overflow: "hidden", maxWidth: 800 }}>
      {afterImage ? (
        <img src={afterImage} alt={afterLabel} style={{ display: "block", width: "100%" }} />
      ) : (
        <div style={{ background: "#d1d5db", height: 300, display: "flex", alignItems: "center", justifyContent: "center" }}>{afterLabel} image</div>
      )}
      <div style={{ position: "absolute", inset: 0, overflow: "hidden", width: `${split}%`, borderRight: "3px solid #fff" }}>
        {beforeImage ? (
          <img src={beforeImage} alt={beforeLabel} style={{ display: "block", width: 800, maxWidth: "none" }} />
        ) : (
          <div style={{ background: "#9ca3af", height: 300, width: 800, display: "flex", alignItems: "center", justifyContent: "center" }}>{beforeLabel} image</div>
        )}
      </div>
      <span style={{ position: "absolute", top: 8, left: 8, background: "#111827", color: "#fff", padding: "2px 8px", fontSize: 12 }}>{beforeLabel}</span>
      <span style={{ position: "absolute", top: 8, right: 8, background: "#111827", color: "#fff", padding: "2px 8px", fontSize: 12 }}>{afterLabel}</span>
      <input type="range" min={0} max={100} value={split} onChange={(e) => setSplit(Number(e.target.value))} aria-label="Before and after slider" style={{ position: "absolute", inset: 0, width: "100%", opacity: 0.6 }} />
    </div>
  );
}

// 41. Countdown timer.
export function CountdownTimer({ targetDate, label }: { targetDate: string; label?: string }) {
  const target = useMemo(() => new Date(targetDate).getTime(), [targetDate]);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  const diff = Math.max(0, target - now);
  const d = Math.floor(diff / 86400000);
  const h = Math.floor((diff % 86400000) / 3600000);
  const m = Math.floor((diff % 3600000) / 60000);
  const s = Math.floor((diff % 60000) / 1000);
  return (
    <div>
      {label ? <p>{label}</p> : null}
      <p style={{ fontSize: 28, fontVariantNumeric: "tabular-nums" }}>
        {d}d {h}h {m}m {s}s
      </p>
    </div>
  );
}

// 42. Tabs and accordion.
export function Tabs({ tabs }: { tabs: { label: string; content: string }[] }) {
  const [active, setActive] = useState(0);
  return (
    <div>
      <div role="tablist" style={{ display: "flex", gap: 8 }}>
        {tabs.map((t, i) => (
          <button key={t.label} role="tab" aria-selected={i === active} onClick={() => setActive(i)} style={{ fontWeight: i === active ? 700 : 400 }}>
            {t.label}
          </button>
        ))}
      </div>
      <div role="tabpanel">{tabs[active]?.content}</div>
    </div>
  );
}

export function Accordion({ items }: { items: { title: string; content: string }[] }) {
  const [open, setOpen] = useState<number | null>(0);
  return (
    <div>
      {items.map((item, i) => (
        <div key={item.title} style={{ borderBottom: "1px solid #e5e7eb" }}>
          <button onClick={() => setOpen(open === i ? null : i)} aria-expanded={open === i} style={{ width: "100%", textAlign: "left", padding: "0.75rem 0" }}>
            {item.title}
          </button>
          {open === i ? <p>{item.content}</p> : null}
        </div>
      ))}
    </div>
  );
}

// 43. Sortable table.
export function SortableTable({ columns, rows }: { columns: string[]; rows: unknown[][] }) {
  const [sort, setSort] = useState<{ col: number; dir: 1 | -1 } | null>(null);
  const sorted = useMemo(() => {
    if (!sort) return rows;
    return [...rows].sort((a, b) => {
      const av = String(a[sort.col] ?? "");
      const bv = String(b[sort.col] ?? "");
      return av.localeCompare(bv) * sort.dir;
    });
  }, [rows, sort]);
  return (
    <table>
      <thead>
        <tr>
          {columns.map((c, i) => (
            <th key={c}>
              <button onClick={() => setSort({ col: i, dir: sort?.col === i && sort.dir === 1 ? -1 : 1 })}>
                {c} {sort?.col === i ? (sort.dir === 1 ? "↑" : "↓") : ""}
              </button>
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {sorted.map((r, i) => (
          <tr key={i}>
            {r.map((cell, j) => (
              <td key={j}>{String(cell)}</td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

// 37. Cookie consent banner.
export function CookieBanner({ text }: { text: string }) {
  const [show, setShow] = useState(false);
  useEffect(() => {
    try {
      setShow(!localStorage.getItem("actus-cookie-consent"));
    } catch {
      setShow(true);
    }
  }, []);
  if (!show || !text) return null;
  return (
    <div style={{ position: "fixed", bottom: 0, left: 0, right: 0, background: "#111827", color: "#fff", padding: "0.75rem 1rem", display: "flex", gap: "1rem", alignItems: "center", justifyContent: "space-between", zIndex: 50 }}>
      <span>{text}</span>
      <button
        onClick={() => {
          try {
            localStorage.setItem("actus-cookie-consent", "accepted");
          } catch {
            // Private mode: just hide it for this visit.
          }
          setShow(false);
        }}
      >
        Accept
      </button>
    </div>
  );
}

// 36. Announcement bar.
export function AnnouncementBar({ text }: { text: string }) {
  if (!text) return null;
  return <div style={{ background: "#f59e0b", color: "#111827", padding: "0.4rem 1rem", textAlign: "center", fontSize: "0.9rem" }}>{text}</div>;
}

// 56. Live chat widget slot (Chatwoot). Renders nothing when no URL is
// configured; with a URL it loads the Chatwoot SDK.
export function ChatWidget({ chatwootUrl }: { chatwootUrl: string }) {
  useEffect(() => {
    if (!chatwootUrl) return;
    const script = document.createElement("script");
    script.src = chatwootUrl.replace(/\/$/, "") + "/packs/js/sdk.js";
    script.defer = true;
    document.head.appendChild(script);
    return () => {
      document.head.removeChild(script);
    };
  }, [chatwootUrl]);
  if (!chatwootUrl) return null;
  return null;
}

// 57. Click-to-call and WhatsApp buttons.
export function ContactButtons({ phone, whatsapp }: { phone: string; whatsapp?: string }) {
  const digits = phone.replace(/[^0-9+]/g, "");
  const wa = (whatsapp ?? "").replace(/[^0-9]/g, "");
  return (
    <div style={{ display: "flex", gap: 8 }}>
      <a href={`tel:${digits}`}>Call {phone}</a>
      {wa ? <a href={`https://wa.me/${wa}`}>WhatsApp</a> : null}
    </div>
  );
}
