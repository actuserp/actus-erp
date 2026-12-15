// Shared website block library (Dec 14, 2026).
//
// One component per block type, used by the Puck editor, the staging
// preview, and the public /site pages. A block looks and behaves the
// same in all three places because there is only one render path.
// Live data (jobs, database-section records) arrives through context,
// serialized by the server for public pages and fetched by the editor
// shell for previews. Forms post to the existing form backend, which
// creates the CRM contact and deal.

"use client";

import { createContext, useContext, useEffect, useState, type CSSProperties, type ReactNode } from "react";
import type { PuckComponentData, PuckData } from "@/lib/website/puck-data";
import {
  designFromRoot,
  mapDatabaseRecords,
  mergeDesign,
  resolveDesign,
  safeHref,
  scopeCustomCss,
  type DatabaseRecord,
  type WebsiteDesign,
} from "@/lib/website/builder";
import { ACTUS_FOOTER, ACTUS_HEADER_LINKS } from "@/lib/website/actus-footer";

export type WebsiteJob = {
  id: string;
  title: string;
  department: string;
  location: string;
  status: string;
  posted: string;
  description: string;
};

export type WebsiteBlockData = {
  stagingBase?: string;
  jobs: WebsiteJob[];
  // DatabaseSection records keyed by block id, already entity scoped
  // and projected to declared public fields on the server.
  records: Record<string, DatabaseRecord[]>;
  // DirectorySearch and RelatedPages items keyed by block id,
  // resolved on the server from public pages of the site.
  directory?: Record<string, { title: string; text: string; href: string; image?: string }[]>;
};

export const WebsiteDataContext = createContext<WebsiteBlockData>({ jobs: [], records: {} });

export function WebsiteDataProvider({
  data,
  children,
}: {
  data: WebsiteBlockData;
  children: ReactNode;
}) {
  return <WebsiteDataContext.Provider value={data}>{children}</WebsiteDataContext.Provider>;
}

type Props = Record<string, unknown>;

const str = (p: Props, k: string): string => (typeof p[k] === "string" ? (p[k] as string) : "");
const num = (p: Props, k: string, fallback: number): number => {
  const n = Number(p[k]);
  return Number.isFinite(n) ? n : fallback;
};
const arr = <T,>(p: Props, k: string): T[] => (Array.isArray(p[k]) ? (p[k] as T[]) : []);

export function stagingHref(href: string, stagingBase?: string): string {
  const h = safeHref(href);
  if (!stagingBase || !h.startsWith("/") || h.startsWith("//")) return h;
  if (h.startsWith("/website-preview/") || h === "/sitemap.xml" || h === "/llms.txt" || h.startsWith("/api/")) return h;
  if (h === "/") return stagingBase;
  const [path, hash] = h.split("#");
  return `${stagingBase}${path}${hash ? `#${hash}` : ""}`;
}
function useHref() { const d = useContext(WebsiteDataContext); return (h: string) => stagingHref(h, d.stagingBase); }

function sectionStyle(p: Props, design: WebsiteDesign): CSSProperties {
  const pad = Math.min(200, Math.max(0, num(p, "paddingY", design.sectionPadding)));
  const bg = str(p, "backgroundColor");
  const style: CSSProperties = {
    padding: `${pad}px 24px`,
    fontFamily: design.fontBody,
    color: design.colorText,
  };
  if (/^#[0-9a-fA-F]{3,8}$/.test(bg)) style.background = bg;
  const image = str(p, "backgroundImage");
  if (image && /^(https?:\/\/|\/)/.test(image)) {
    style.backgroundImage = `url("${image.replace(/"/g, "")}")`;
    style.backgroundSize = "cover";
    if (p.parallax) style.backgroundAttachment = "fixed";
    style.backgroundPosition = "center";
  }
  return style;
}

const inner: CSSProperties = { maxWidth: 960, margin: "0 auto" };

function Heading({ p, design }: { p: Props; design: WebsiteDesign }) {
  const heading = str(p, "heading");
  const sub = str(p, "subheading");
  if (!heading && !sub) return null;
  return (
    <>
      {heading ? (
        <h2 style={{ fontFamily: design.fontHeading, fontSize: 28, margin: "0 0 8px", lineHeight: 1.2 }}>{heading}</h2>
      ) : null}
      {sub ? <p style={{ fontSize: 16, opacity: 0.75, margin: "0 0 28px", lineHeight: 1.5 }}>{sub}</p> : null}
    </>
  );
}

function CtaButton({ label, href, design }: { label: string; href: string; design: WebsiteDesign }) {
  const resolve = useHref();
  if (!label) return null;
  return (
    <a
      href={resolve(/waitlist/i.test(label) && (href === "/" || href === "") ? "/#contact" : href)}
      style={{
        display: "inline-block",
        background: design.colorPrimary,
        color: "#fff",
        padding: "12px 24px",
        borderRadius: 8,
        textDecoration: "none",
        fontWeight: 600,
      }}
    >
      {label}
    </a>
  );
}

// ---- Forms wired to the existing backend --------------------------------

function LeadForm({
  p,
  design,
  kind,
}: {
  p: Props;
  design: WebsiteDesign;
  kind: "contact" | "quote" | "booking" | "feature";
}) {
  const [state, setState] = useState<"idle" | "sending" | "sent" | "error">("idle");
  const [error, setError] = useState("");
  const formId = str(p, "formId") || (kind === "quote" ? "wf-f2" : "wf-f1");
  const service = str(p, "service");
  const inputStyle: CSSProperties = {
    padding: "10px 12px",
    border: "1px solid #c9ced4",
    borderRadius: 8,
    fontSize: 15,
    width: "100%",
    boxSizing: "border-box",
  };
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (state === "sending") return;
    setState("sending");
    setError("");
    const data = new FormData(e.currentTarget);
    // The form backend keys fields by id. The seeded contact and quote
    // forms use name, email, and message or details.
    if (!data.get("message") && data.get("details")) data.set("message", String(data.get("details")));
    try {
      const res = await fetch(`/api/website/forms/${encodeURIComponent(formId)}/submit`, {
        method: "POST",
        body: data,
      });
      const json = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string; missing?: string[] };
      if (!res.ok || !json.ok) {
        throw new Error(
          json.missing?.length
            ? `Please fill in: ${json.missing.join(", ")}.`
            : json.error || `Sending failed (${res.status}). Please try again.`
        );
      }
      setState("sent");
    } catch (err) {
      setState("error");
      setError(err instanceof Error ? err.message : "Sending failed. Please try again.");
    }
  }
  if (state === "sent") {
    return (
      <p role="status" style={{ fontSize: 16 }}>
        Thanks. Your message is in, and we will reply within one working day.
      </p>
    );
  }
  return (
    <form onSubmit={submit} style={{ display: "grid", gap: 12, maxWidth: 520 }}>
      <input required name="name" placeholder="Your name" aria-label="Your name" style={inputStyle} />
      <input required type="email" name="email" placeholder="Email" aria-label="Email" style={inputStyle} />
      {kind === "feature" ? (
        <>
          <input required name="businessType" placeholder="Business type (trade and team size)" aria-label="Business type" style={inputStyle} />
          <textarea required name="problem" placeholder="The problem: where does work wait or break?" aria-label="Problem" rows={3} style={inputStyle} />
          <textarea required name="workaround" placeholder="Current workaround" aria-label="Current workaround" rows={3} style={inputStyle} />
          <select required name="frequency" aria-label="How often does this happen?" style={inputStyle} defaultValue="">
            <option value="" disabled>How often does this happen?</option>
            <option>Daily</option><option>Weekly</option><option>Monthly</option><option>A few times a year</option>
          </select>
        </>
      ) : null}
      {kind === "booking" ? (
        <>
          <input required type="date" name="date" aria-label="Preferred date" style={inputStyle} />
          <input type="time" name="time" aria-label="Preferred time" style={inputStyle} />
        </>
      ) : null}
      {kind !== "feature" ? (
      <textarea
        required={kind !== "booking"}
        name="message"
        placeholder={kind === "quote" ? `Tell us about the job${service ? ` (${service})` : ""}` : "How can we help?"}
        aria-label="Message"
        rows={4}
        style={inputStyle}
      />
      ) : null}
      {service ? <input type="hidden" name="service" value={service} /> : null}
      {/* Honeypot: people never see or fill this. The backend rejects it. */}
      <input
        type="text"
        name="website_url_hp"
        tabIndex={-1}
        autoComplete="off"
        aria-hidden="true"
        style={{ position: "absolute", left: -9999, width: 1, height: 1, opacity: 0 }}
      />
      <button
        type="submit"
        disabled={state === "sending"}
        style={{
          background: design.colorPrimary,
          color: "#fff",
          border: "none",
          padding: "12px 24px",
          borderRadius: 8,
          fontWeight: 600,
          cursor: "pointer",
          justifySelf: "start",
        }}
      >
        {state === "sending"
          ? "Sending..."
          : str(p, "buttonLabel") || (kind === "quote" ? "Request a quote" : kind === "booking" ? "Request a booking" : "Send message")}
      </button>
      {state === "error" ? (
        <p role="alert" style={{ color: "#b42318", margin: 0, fontSize: 14 }}>
          {error}
        </p>
      ) : null}
    </form>
  );
}


// ---- Widget showcase blocks (Dec 15, 2026) -------------------------------
function DirectorySearch({ p, design }: { p: Props; design: WebsiteDesign }) {
  const data = useContext(WebsiteDataContext);
  const own = arr<{ title?: string; text?: string; href?: string }>(p, "items");
  const items = own.length ? own : (data.directory?.[String(p.id ?? "")] ?? []);
  const [q, setQ] = useState("");
  const shown = items.filter((i) => !q || `${i.title} ${i.text}`.toLowerCase().includes(q.toLowerCase()));
  return (
    <div style={sectionStyle(p, design)}><div style={inner}>
      <Heading p={p} design={design} />
      <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search the directory" aria-label="Search the directory"
        style={{ padding: "10px 12px", border: "1px solid #c9ced4", borderRadius: 8, width: "100%", boxSizing: "border-box", marginBottom: 14 }} />
      <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 10 }}>
        {shown.map((i, n) => (<li key={n} style={{ border: "1px solid #e3e6e9", borderRadius: 10, padding: 14 }}>
          <a href={safeHref(i.href)} style={{ fontWeight: 700, color: design.colorPrimary }}>{i.title}</a>
          <p style={{ margin: "4px 0 0", opacity: 0.8 }}>{i.text}</p></li>))}
      </ul>
      {shown.length === 0 ? <p style={{ opacity: 0.75 }}>No matches. Try another search.</p> : null}
    </div></div>
  );
}
function NewsletterForm({ p, design }: { p: Props; design: WebsiteDesign }) {
  const [state, setState] = useState<"idle" | "sending" | "sent" | "error">("idle");
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault(); setState("sending");
    const data = new FormData(e.currentTarget);
    try {
      const res = await fetch("/api/website/newsletter", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: data.get("name"), email: data.get("email") }) });
      if (!res.ok) throw new Error("failed");
      setState("sent");
    } catch { setState("error"); }
  }
  if (state === "sent") return <div style={sectionStyle(p, design)}><div style={inner}><p role="status">You are on the list. Welcome aboard.</p></div></div>;
  return (
    <div style={sectionStyle(p, design)}><div style={inner}>
      <Heading p={p} design={design} />
      <form onSubmit={submit} style={{ display: "flex", gap: 10, flexWrap: "wrap", maxWidth: 640 }}>
        <input name="name" placeholder="Your name" aria-label="Your name" style={{ padding: "10px 12px", border: "1px solid #c9ced4", borderRadius: 8, flex: "1 1 160px" }} />
        <input required type="email" name="email" placeholder="Email" aria-label="Email" style={{ padding: "10px 12px", border: "1px solid #c9ced4", borderRadius: 8, flex: "1 1 220px" }} />
        <button type="submit" disabled={state === "sending"} style={{ background: design.colorPrimary, color: "#fff", border: "none", padding: "12px 22px", borderRadius: 8, fontWeight: 600, cursor: "pointer" }}>
          {state === "sending" ? "Joining..." : str(p, "buttonLabel") || "Join the newsletter"}
        </button>
      </form>
      {state === "error" ? <p role="alert" style={{ color: "#b42318" }}>Signup failed. Please try again.</p> : null}
    </div></div>
  );
}
function CookieNotice({ p, design }: { p: Props; design: WebsiteDesign }) {
  const [gone, setGone] = useState(false);
  useEffect(() => { try { setGone(localStorage.getItem("actus-cookie-ok") === "1"); } catch { /* private mode */ } }, []);
  if (gone) return null;
  return (
    <div role="region" aria-label="Cookie notice" style={{ position: "fixed", left: 16, right: 16, bottom: 16, zIndex: 60, background: "#1a2b3c", color: "#fff", borderRadius: 12, padding: "14px 18px", display: "flex", gap: 14, alignItems: "center", flexWrap: "wrap", fontFamily: design.fontBody }}>
      <span style={{ flex: "1 1 280px" }}>{str(p, "text") || "We use cookies to remember your preferences and measure visits."}</span>
      <button type="button" onClick={() => { try { localStorage.setItem("actus-cookie-ok", "1"); } catch { /* ignore */ } setGone(true); }}
        style={{ background: design.colorSecondary, color: "#fff", border: "none", padding: "10px 18px", borderRadius: 8, fontWeight: 600, cursor: "pointer" }}>Accept</button>
    </div>
  );
}

// ---- Interactive blocks ---------------------------------------------------

function Countdown({ p, design }: { p: Props; design: WebsiteDesign }) {
  const target = str(p, "targetDate");
  const [left, setLeft] = useState("");
  useEffect(() => {
    const tick = () => {
      const diff = new Date(target).getTime() - Date.now();
      if (!target || Number.isNaN(diff)) return setLeft("");
      if (diff <= 0) return setLeft("Ended");
      const d = Math.floor(diff / 86400000);
      const h = Math.floor((diff % 86400000) / 3600000);
      const m = Math.floor((diff % 3600000) / 60000);
      const s = Math.floor((diff % 60000) / 1000);
      setLeft(`${d}d ${h}h ${m}m ${s}s`);
    };
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [target]);
  return (
    <div style={sectionStyle(p, design)}>
      <div style={{ ...inner, textAlign: "center" }}>
        <p style={{ margin: "0 0 8px", fontSize: 16 }}>{str(p, "label") || "Countdown"}</p>
        <p style={{ margin: 0, fontSize: 36, fontWeight: 700, fontFamily: design.fontHeading }}>
          {left || target}
        </p>
      </div>
    </div>
  );
}

function BeforeAfter({ p, design }: { p: Props; design: WebsiteDesign }) {
  const [split, setSplit] = useState(50);
  const before = str(p, "beforeImage");
  const after = str(p, "afterImage");
  return (
    <div style={sectionStyle(p, design)}>
      <div style={inner}>
        <Heading p={p} design={design} />
        <div style={{ position: "relative", overflow: "hidden", borderRadius: 10, background: "#eef1f4", minHeight: 220 }}>
          {after ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={after} alt={str(p, "afterLabel") || "After"} style={{ width: "100%", display: "block" }} />
          ) : (
            <div style={{ padding: 40, textAlign: "center" }}>{str(p, "afterLabel") || "After"}</div>
          )}
          <div style={{ position: "absolute", inset: 0, width: `${split}%`, overflow: "hidden", background: "#dde3e8" }}>
            {before ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={before} alt={str(p, "beforeLabel") || "Before"} style={{ width: "100%", display: "block" }} />
            ) : (
              <div style={{ padding: 40, textAlign: "center" }}>{str(p, "beforeLabel") || "Before"}</div>
            )}
          </div>
          <span style={{ position: "absolute", top: 10, left: 10, background: "#fff", padding: "2px 8px", borderRadius: 6, fontSize: 13 }}>
            {str(p, "beforeLabel") || "Before"}
          </span>
          <span style={{ position: "absolute", top: 10, right: 10, background: "#fff", padding: "2px 8px", borderRadius: 6, fontSize: 13 }}>
            {str(p, "afterLabel") || "After"}
          </span>
        </div>
        <input
          type="range"
          min={0}
          max={100}
          value={split}
          onChange={(e) => setSplit(Number(e.target.value))}
          aria-label="Before and after slider"
          style={{ width: "100%", marginTop: 12 }}
        />
      </div>
    </div>
  );
}

function TabsBlock({ p, design }: { p: Props; design: WebsiteDesign }) {
  const tabs = arr<{ label?: string; content?: string }>(p, "tabs");
  const [active, setActive] = useState(0);
  return (
    <div style={sectionStyle(p, design)}>
      <div style={inner}>
        <Heading p={p} design={design} />
        <div role="tablist" style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 16 }}>
          {tabs.map((t, i) => (
            <button
              key={i}
              role="tab"
              aria-selected={i === active}
              onClick={() => setActive(i)}
              style={{
                padding: "8px 16px",
                borderRadius: 999,
                border: `1px solid ${design.colorPrimary}`,
                background: i === active ? design.colorPrimary : "transparent",
                color: i === active ? "#fff" : design.colorPrimary,
                cursor: "pointer",
                fontWeight: 600,
              }}
            >
              {t.label || `Tab ${i + 1}`}
            </button>
          ))}
        </div>
        <p style={{ fontSize: 16, lineHeight: 1.6, margin: 0 }}>{tabs[active]?.content || ""}</p>
      </div>
    </div>
  );
}

function SortableTableBlock({ p, design }: { p: Props; design: WebsiteDesign }) {
  const columns = arr<string>(p, "columns").map(String);
  const rows = arr<unknown[]>(p, "rows");
  const [sort, setSort] = useState<{ col: number; dir: 1 | -1 } | null>(null);
  const sorted = sort
    ? [...rows].sort((a, b) =>
        String(a[sort.col] ?? "").localeCompare(String(b[sort.col] ?? ""), undefined, { numeric: true }) * sort.dir
      )
    : rows;
  return (
    <div style={sectionStyle(p, design)}>
      <div style={{ ...inner, overflowX: "auto" }}>
        <Heading p={p} design={design} />
        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 15 }}>
          <thead>
            <tr>
              {columns.map((c, i) => (
                <th key={i} style={{ textAlign: "left", borderBottom: "2px solid #d8dde3", padding: "10px 12px" }}>
                  <button
                    onClick={() => setSort({ col: i, dir: sort?.col === i && sort.dir === 1 ? -1 : 1 })}
                    style={{ background: "none", border: "none", fontWeight: 700, cursor: "pointer", padding: 0, fontSize: 15 }}
                    aria-label={`Sort by ${c}`}
                  >
                    {c}
                    {sort?.col === i ? (sort.dir === 1 ? " ↑" : " ↓") : ""}
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {sorted.map((row, i) => (
              <tr key={i}>
                {columns.map((_, j) => (
                  <td key={j} style={{ borderBottom: "1px solid #e3e6e9", padding: "10px 12px" }}>
                    {String(row[j] ?? "")}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ---- The block switch ------------------------------------------------------

export function WebsiteBlockView({
  block,
  design,
}: {
  block: PuckComponentData;
  design: WebsiteDesign;
}) {
  const p = block.props as Props;
  const data = useContext(WebsiteDataContext);
  const resolveHref = (h: string) => stagingHref(h, data.stagingBase);
  const wrap = (node: ReactNode) => {
    const animation = str(p, "animation");
    // Anchor ids from the block heading (Dec 15, 2026 live defect:
    // header links #constraints, #process-tree, #pricing changed the
    // hash but nothing scrolled, because no section carried the id).
    const headingText = str(p, "heading").toLowerCase();
    const anchorId = ["Hero","Header","Footer"].includes(block.type) ? "" : str(p, "anchorId")
      || (headingText.includes("constraint") ? "constraints"
        : headingText.includes("process tree") ? "process-tree"
        : block.type === "Pricing" || headingText === "pricing" ? "pricing"
        : headingText.replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, ""));
    const cls = animation && animation !== "none" ? `actus-anim-${animation}` : undefined;
    const video = str(p, "backgroundVideo");
    return (
      <div className={cls} id={anchorId || undefined} style={{ position: "relative", scrollMarginTop: 84 }} data-block-type={block.type} data-block-id={String(p.id ?? "")}>
        {video && /^(https?:\/\/|\/)/.test(video) ? (
          <video
            src={video}
            autoPlay
            muted
            loop
            playsInline
            style={{ position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: "cover", opacity: 0.35 }}
          />
        ) : null}
        <div style={{ position: "relative" }}>{node}</div>
      </div>
    );
  };

  switch (block.type) {
    case "Hero": {
      const dark = str(p, "background") !== "light";
      const bg = str(p, "backgroundColor");
      return wrap(
        <div
          style={{
            ...sectionStyle(p, design),
            background: /^#[0-9a-fA-F]{3,8}$/.test(bg) ? bg : dark ? "#1a2b3c" : "#f4f6f8",
            color: dark ? "#ffffff" : design.colorText,
            textAlign: str(p, "align") === "center" ? "center" : "left",
          }}
        >
          <div style={inner}>
            {str(p, "image") ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={str(p, "image")} alt={str(p, "alt")} style={{ width: "100%", borderRadius: 10, marginBottom: 24 }} />
            ) : null}
            <h1 style={{ fontFamily: design.fontHeading, fontSize: 40, lineHeight: 1.15, margin: "0 0 16px" }}>
              {str(p, "heading")}
            </h1>
            {str(p, "subheading") ? (
              <p style={{ fontSize: 18, lineHeight: 1.5, margin: "0 0 28px", opacity: 0.85, maxWidth: 680 }}>
                {str(p, "subheading")}
              </p>
            ) : null}
            <CtaButton label={str(p, "ctaLabel") || str(p, "ctaText")} href={str(p, "ctaHref")} design={design} />
          </div>
        </div>
      );
    }
    case "Header": {
      const links = arr<{ label?: string; href?: string; children?: { label?: string; href?: string }[] }>(p, "links");
      return wrap(
        <header
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            gap: 16,
            flexWrap: "wrap",
            padding: "16px 24px",
            borderBottom: "1px solid #e3e6e9",
            fontFamily: design.fontBody,
            position: p.sticky ? "sticky" : "static",
            top: 0,
            background: design.colorBackground,
            zIndex: 5,
          }}
        >
          <span style={{ display: "flex", alignItems: "center", gap: 10 }}>
            {str(p, "logoImage") || design.logoImage ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={str(p, "logoImage") || design.logoImage} alt={str(p, "logoText") || design.headerText} style={{ height: 36, width: "auto" }} />
            ) : null}
            <strong style={{ fontFamily: design.fontHeading, fontSize: 19 }}>{str(p, "logoText") || str(p, "businessName")}</strong>
          </span>
          <nav style={{ display: "flex", gap: 18, flexWrap: "wrap", alignItems: "center" }}>
            {links.map((l, i) => (
              <span key={i} style={{ position: "relative" }} className="actus-submenu">
                <a href={resolveHref(l.href ?? "#")} style={{ color: design.colorText, textDecoration: "none", fontWeight: 600 }}>
                  {l.label}{l.children?.length ? " ▾" : ""}
                </a>
                {l.children?.length ? (
                  <span className="actus-dropdown" role="menu">
                    {l.children.map((c, j) => (
                      <a key={j} role="menuitem" href={resolveHref(c.href ?? "#")} style={{ color: design.colorText, textDecoration: "none", opacity: 0.9, padding: "6px 8px", borderRadius: 6 }}>{c.label}</a>
                    ))}
                  </span>
                ) : null}
              </span>
            ))}
            {design.headerPhone ? <a href={`tel:${design.headerPhone.replace(/[^0-9+]/g, "")}`} style={{ color: design.colorText, fontWeight: 600 }}>{design.headerPhone}</a> : null}
            {design.headerCtaLabel ? <CtaButton label={design.headerCtaLabel} href={design.headerCtaHref || "/waitlist"} design={design} /> : null}
          </nav>
        </header>
      );
    }
    case "Features":
    case "Columns": {
      const items = arr<{ title?: string; text?: string }>(p, "items");
      const cols = Math.min(4, Math.max(1, num(p, "columns", 3)));
      return wrap(
        <div style={sectionStyle(p, design)}>
          <div style={inner}>
            <Heading p={p} design={design} />
            <div style={{ display: "grid", gridTemplateColumns: `repeat(auto-fit, minmax(${Math.floor(880 / cols)}px, 1fr))`, gap: 20 }}>
              {items.map((item, i) => (
                <div key={i} style={{ border: "1px solid #e3e6e9", borderRadius: 10, padding: 20 }}>
                  <h3 style={{ fontFamily: design.fontHeading, fontSize: 17, margin: "0 0 8px" }}>{item.title}</h3>
                  {item.text ? <p style={{ fontSize: 15, opacity: 0.75, margin: 0, lineHeight: 1.5 }}>{item.text}</p> : null}
                </div>
              ))}
            </div>
          </div>
        </div>
      );
    }
    case "Pricing": {
      const plans = arr<{ name?: string; price?: string; period?: string; features?: string | string[]; highlighted?: boolean }>(p, "plans");
      return wrap(
        <div style={sectionStyle(p, design)}>
          <div style={inner}>
            <Heading p={p} design={design} />
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 20 }}>
              {plans.map((plan, i) => {
                const features = Array.isArray(plan.features)
                  ? plan.features
                  : String(plan.features || "").split("\n").map((s) => s.trim()).filter(Boolean);
                return (
                  <div
                    key={i}
                    style={{
                      border: plan.highlighted ? `2px solid ${design.colorPrimary}` : "1px solid #e3e6e9",
                      borderRadius: 10,
                      padding: 20,
                    }}
                  >
                    <h3 style={{ fontFamily: design.fontHeading, fontSize: 17, margin: "0 0 4px" }}>{plan.name}</h3>
                    <p style={{ fontSize: 28, fontWeight: 700, margin: "0 0 4px" }}>
                      {plan.price}
                      {plan.period ? <span style={{ fontSize: 14, fontWeight: 400, opacity: 0.7 }}> {plan.period}</span> : null}
                    </p>
                    <ul style={{ margin: "12px 0 0", paddingLeft: 18, fontSize: 14, opacity: 0.8, lineHeight: 1.7 }}>
                      {features.map((f, j) => (
                        <li key={j}>{f}</li>
                      ))}
                    </ul>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      );
    }
    case "Testimonials": {
      const items = arr<{ quote?: string; author?: string; name?: string; role?: string }>(p, "items");
      return wrap(
        <div style={sectionStyle(p, design)}>
          <div style={inner}>
            <Heading p={p} design={design} />
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))", gap: 20 }}>
              {items.map((item, i) => (
                <figure key={i} style={{ margin: 0, border: "1px solid #e3e6e9", borderRadius: 10, padding: 20 }}>
                  <blockquote style={{ margin: "0 0 12px", fontSize: 16, lineHeight: 1.55 }}>&ldquo;{item.quote}&rdquo;</blockquote>
                  <figcaption style={{ fontSize: 14, opacity: 0.75 }}>
                    <strong>{item.author || item.name}</strong>
                    {item.role ? `, ${item.role}` : ""}
                  </figcaption>
                </figure>
              ))}
            </div>
          </div>
        </div>
      );
    }
    case "Faq": {
      const items = arr<{ question?: string; answer?: string }>(p, "items");
      return wrap(
        <div style={sectionStyle(p, design)}>
          <div style={inner}>
            <Heading p={p} design={design} />
            {items.map((item, i) => (
              <details key={i} style={{ borderBottom: "1px solid #e3e6e9", padding: "14px 0" }}>
                <summary style={{ fontSize: 16, fontWeight: 600, cursor: "pointer" }}>{item.question}</summary>
                <p style={{ fontSize: 15, opacity: 0.8, lineHeight: 1.6, margin: "8px 0 0" }}>{item.answer}</p>
              </details>
            ))}
          </div>
        </div>
      );
    }
    case "Gallery": {
      const images = arr<{ src?: string; alt?: string }>(p, "images");
      return wrap(
        <div style={sectionStyle(p, design)}>
          <div style={inner}>
            <Heading p={p} design={design} />
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 12 }}>
              {images.map((img, i) => (
                // eslint-disable-next-line @next/next/no-img-element
                <img key={i} src={img.src || ""} alt={img.alt || ""} style={{ width: "100%", height: 180, objectFit: "cover", borderRadius: 8 }} />
              ))}
            </div>
          </div>
        </div>
      );
    }
    case "ContactForm":
      return wrap(
        <div style={sectionStyle(p, design)} id="contact">
          <div style={inner}>
            <Heading p={{ heading: str(p, "heading"), subheading: str(p, "subheading") || str(p, "text") }} design={design} />
            <LeadForm p={p} design={design} kind={str(p, "formKind") === "feature" ? "feature" : "contact"} />
          </div>
        </div>
      );
    case "QuoteRequest":
      return wrap(
        <div style={sectionStyle(p, design)} id="quote">
          <div style={inner}>
            <Heading
              p={{ heading: str(p, "heading") || "Request a quote", subheading: str(p, "subheading") || (str(p, "service") ? `For ${str(p, "service")}.` : "") }}
              design={design}
            />
            <LeadForm p={p} design={design} kind="quote" />
          </div>
        </div>
      );
    case "Booking":
      return wrap(
        <div style={sectionStyle(p, design)} id="booking">
          <div style={inner}>
            <Heading
              p={{ heading: str(p, "heading") || "Book a visit", subheading: str(p, "subheading") || (str(p, "service") ? `For ${str(p, "service")}.` : "") }}
              design={design}
            />
            <LeadForm p={p} design={design} kind="booking" />
          </div>
        </div>
      );
    case "ClickToCall": {
      const phone = str(p, "phone");
      const whatsapp = str(p, "whatsapp").replace(/[^0-9]/g, "");
      return wrap(
        <div style={sectionStyle(p, design)}>
          <div style={{ ...inner, display: "flex", gap: 12, flexWrap: "wrap" }}>
            {phone ? <CtaButton label={`Call ${phone}`} href={`tel:${phone.replace(/[^0-9+]/g, "")}`} design={design} /> : null}
            {whatsapp ? <CtaButton label="WhatsApp" href={`https://wa.me/${whatsapp}`} design={design} /> : null}
          </div>
        </div>
      );
    }
    case "Text":
      return wrap(
        <div style={sectionStyle(p, design)}>
          <div style={inner}>
            <p style={{ fontSize: 16, lineHeight: 1.65, margin: 0, whiteSpace: "pre-wrap" }}>{str(p, "text")}</p>
          </div>
        </div>
      );
    case "Heading": {
      const level = Math.min(3, Math.max(1, num(p, "level", 2)));
      const Tag = (`h${level}`) as "h1" | "h2" | "h3";
      return wrap(
        <div style={sectionStyle(p, design)}>
          <div style={inner}>
            <Tag style={{ fontFamily: design.fontHeading, margin: 0, lineHeight: 1.2 }}>{str(p, "text") || str(p, "heading")}</Tag>
          </div>
        </div>
      );
    }
    case "Image":
      return wrap(
        <div style={sectionStyle(p, design)}>
          <div style={inner}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={str(p, "src") || str(p, "image")} alt={str(p, "alt")} style={{ width: "100%", borderRadius: 10 }} />
            {str(p, "caption") ? <p style={{ fontSize: 14, opacity: 0.7 }}>{str(p, "caption")}</p> : null}
          </div>
        </div>
      );
    case "Button":
      return wrap(
        <div style={{ ...sectionStyle(p, design), textAlign: str(p, "align") === "center" ? "center" : "left" }}>
          <div style={inner}>
            <CtaButton label={str(p, "label") || str(p, "text")} href={str(p, "href")} design={design} />
          </div>
        </div>
      );
    case "BeforeAfter":
      return wrap(<BeforeAfter p={p} design={design} />);
    case "Countdown":
      return wrap(<Countdown p={p} design={design} />);
    case "Tabs":
      return wrap(<TabsBlock p={p} design={design} />);
    case "Accordion": {
      const items = arr<{ title?: string; content?: string }>(p, "items");
      return wrap(
        <div style={sectionStyle(p, design)}>
          <div style={inner}>
            <Heading p={p} design={design} />
            {items.map((item, i) => (
              <details key={i} style={{ borderBottom: "1px solid #e3e6e9", padding: "14px 0" }}>
                <summary style={{ fontSize: 16, fontWeight: 600, cursor: "pointer" }}>{item.title}</summary>
                <p style={{ fontSize: 15, opacity: 0.8, lineHeight: 1.6, margin: "8px 0 0" }}>{item.content}</p>
              </details>
            ))}
          </div>
        </div>
      );
    }
    case "SortableTable":
      return wrap(<SortableTableBlock p={p} design={design} />);
    case "ChatSlot":
      return wrap(
        <div style={sectionStyle(p, design)}>
          <div style={{ ...inner, border: "1px dashed #c9ced4", borderRadius: 10, padding: 20 }}>
            {str(p, "text") || "Live chat appears here when a chat provider is connected in Website settings."}
          </div>
        </div>
      );
    case "Spacer":
      return <div style={{ height: Math.min(240, Math.max(0, num(p, "height", 32))) }} data-block-type="Spacer" />;
    case "Footer": {
      const links = arr<{ label?: string; href?: string }>(p, "links");
      return wrap(
        <footer style={{ background: "#1a2b3c", color: "#c8d3dd", padding: "56px 24px 32px", fontFamily: design.fontBody }}>
          <div style={{ maxWidth: 1240, margin: "0 auto" }}>
            <p style={{ color: "#fff", fontWeight: 700, fontSize: 18, margin: "0 0 4px", fontFamily: design.fontHeading }}>
              {str(p, "businessName")}
            </p>
            {str(p, "tagline") || str(p, "text") ? <p style={{ margin: "0 0 12px" }}>{str(p, "tagline") || str(p, "text")}</p> : null}
            <p style={{ margin: 0, fontSize: 14 }}>{[str(p, "phone"), str(p, "email")].filter(Boolean).join("  ·  ")}</p>
            {links.length && !arr(p, "columns").length ? (
              <nav style={{ display: "flex", gap: 16, marginTop: 14, flexWrap: "wrap" }}>
                {links.map((l, i) => (
                  <a key={i} href={resolveHref(l.href ?? "#")} style={{ color: "#c8d3dd" }}>
                    {l.label}
                  </a>
                ))}
              </nav>
            ) : null}
            {arr<{ title?: string; links?: { label?: string; href?: string }[] }>(p, "columns").length ? (
              <>
                <style>{`.ws-mega-footer{display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:28px;margin-top:28px}.ws-mega-footer summary{color:#fff;font-weight:700;list-style:none;cursor:pointer;padding:6px 0}.ws-mega-footer summary::-webkit-details-marker{display:none}.ws-mega-footer ul{list-style:none;margin:6px 0 0;padding:0;line-height:1.75;font-size:14px}.ws-mega-footer a{color:#c8d3dd;text-decoration:none}.ws-mega-footer a:hover{color:#fff;text-decoration:underline}@media(max-width:1024px){.ws-mega-footer{grid-template-columns:repeat(3,minmax(0,1fr))}}@media(max-width:640px){.ws-mega-footer{grid-template-columns:1fr;gap:4px}.ws-mega-footer details{border-top:1px solid #33475c}.ws-mega-footer summary{min-height:44px;display:flex;align-items:center;justify-content:space-between}.ws-mega-footer summary:after{content:"+";font-size:20px}.ws-mega-footer details[open] summary:after{content:"−"}}`}</style>
                <nav aria-label="Footer" className="ws-mega-footer">
                  {arr<{ title?: string; links?: { label?: string; href?: string }[] }>(p, "columns").map((col, i) => (
                    <details key={i} open>
                      <summary>{col.title}</summary>
                      <ul>
                        {(col.links ?? []).map((l, j) => <li key={j}><a href={resolveHref(l.href ?? "#")}>{l.label}</a></li>)}
                      </ul>
                    </details>
                  ))}
                </nav>
              </>
            ) : null}
            {arr<{ label?: string; href?: string }>(p, "socialLinks").length ? (
              <nav aria-label="Social links" style={{ display: "flex", gap: 14, marginTop: 16, flexWrap: "wrap" }}>
                {arr<{ label?: string; href?: string }>(p, "socialLinks").map((l, i) => (
                  <a key={i} href={resolveHref(l.href ?? "#")} style={{ color: "#c8d3dd" }}>{l.label}</a>
                ))}
              </nav>
            ) : null}
            {str(p, "contact") ? <p style={{ marginTop: 12 }}>{str(p, "contact")}</p> : null}
            {p.newsletter ? <NewsletterForm p={{ heading: "Newsletter", buttonLabel: "Join" }} design={design} /> : null}
            <p style={{ marginTop: 16, fontSize: 13, opacity: 0.8 }}>
              {str(p, "copyright") || `© ${new Date().getFullYear()} ${str(p, "businessName")}`}
              {p.aiLink !== false ? <> · <a href={resolveHref("/ai-assistants")} style={{ color: "#c8d3dd" }}>For AI assistants</a> · <a href="/llms.txt" style={{ color: "#c8d3dd" }}>llms.txt</a></> : null}
            </p>
          </div>
        </footer>
      );
    }
    case "JobsList": {
      const visible = data.jobs.filter((j) => p.showClosed || j.status === "Open");
      return wrap(
        <div style={sectionStyle(p, design)}>
          <div style={inner}>
            <Heading p={p} design={design} />
            {visible.length === 0 ? (
              <p style={{ opacity: 0.75 }}>No open roles right now. Check back soon.</p>
            ) : (
              <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 12 }}>
                {visible.map((job) => (
                  <li key={job.id} style={{ border: "1px solid #e3e6e9", borderRadius: 10, padding: 18 }}>
                    <div style={{ display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
                      <strong style={{ fontSize: 17 }}>{job.title}</strong>
                      <span style={{ fontSize: 13, opacity: 0.7 }}>
                        {[job.department, job.location, job.status !== "Open" ? job.status : ""].filter(Boolean).join(" · ")}
                      </span>
                    </div>
                    {job.description ? <p style={{ fontSize: 15, opacity: 0.8, lineHeight: 1.55, margin: "8px 0 0" }}>{job.description}</p> : null}
                    {job.posted ? <p style={{ fontSize: 13, opacity: 0.6, margin: "8px 0 0" }}>Posted {job.posted}</p> : null}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      );
    }
    case "DatabaseSection": {
      const rows = data.records[String(p.id ?? "")] ?? [];
      const mapped = mapDatabaseRecords(rows, {
        titleField: str(p, "titleField") || "Title",
        subtitleField: str(p, "subtitleField"),
        bodyField: str(p, "bodyField"),
        imageField: str(p, "imageField"),
        linkField: str(p, "linkField"),
        publishField: str(p, "publishField"),
        limit: num(p, "limit", 12),
      });
      const layout = str(p, "layout") || "grid";
      return wrap(
        <div style={sectionStyle(p, design)}>
          <div style={inner}>
            <Heading p={p} design={design} />
            {mapped.length === 0 ? (
              <p style={{ opacity: 0.75 }}>Nothing published here yet. Add records in Actus and check the publish box to show them.</p>
            ) : (
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: layout === "list" ? "1fr" : "repeat(auto-fit, minmax(240px, 1fr))",
                  gap: 16,
                }}
              >
                {mapped.map((r, i) => (
                  <article key={i} style={{ border: "1px solid #e3e6e9", borderRadius: 10, padding: 18 }}>
                    {r.image ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={r.image} alt="" style={{ width: "100%", height: 150, objectFit: "cover", borderRadius: 8, marginBottom: 12 }} />
                    ) : null}
                    <h3 style={{ fontFamily: design.fontHeading, fontSize: 17, margin: "0 0 4px" }}>
                      {r.href ? (
                        <a href={r.href} style={{ color: design.colorPrimary }}>
                          {r.title}
                        </a>
                      ) : (
                        r.title
                      )}
                    </h3>
                    {r.subtitle ? <p style={{ fontSize: 13, opacity: 0.7, margin: "0 0 8px" }}>{r.subtitle}</p> : null}
                    {r.body ? <p style={{ fontSize: 15, opacity: 0.85, lineHeight: 1.55, margin: 0 }}>{r.body}</p> : null}
                  </article>
                ))}
              </div>
            )}
          </div>
        </div>
      );
    }
    case "ReusableBlock": {
      let nested: PuckComponentData[] = [];
      try {
        const parsed = JSON.parse(str(p, "blocksJson") || "[]") as unknown;
        if (Array.isArray(parsed)) nested = parsed as PuckComponentData[];
      } catch {
        nested = [];
      }
      return wrap(
        <div>
          {nested.map((b, i) => (
            <WebsiteBlockView key={String(b.props?.id ?? i)} block={b} design={design} />
          ))}
        </div>
      );
    }

    case "VideoEmbed": {
      const url = str(p, "url");
      const embed = url.includes("youtube.com/watch?v=") ? `https://www.youtube-nocookie.com/embed/${url.split("v=")[1].split("&")[0]}`
        : url.includes("youtu.be/") ? `https://www.youtube-nocookie.com/embed/${url.split("youtu.be/")[1].split("?")[0]}`
        : url.includes("vimeo.com/") ? `https://player.vimeo.com/video/${url.split("vimeo.com/")[1].split("?")[0]}` : "";
      return wrap(<div style={sectionStyle(p, design)}><div style={inner}><Heading p={p} design={design} />
        {embed ? <div style={{ aspectRatio: "16 / 9" }}><iframe title={str(p, "heading") || "Video"} src={embed} style={{ width: "100%", height: "100%", border: 0, borderRadius: 12 }} allow="accelerometer; autoplay; encrypted-media; picture-in-picture" allowFullScreen /></div>
        : <p style={{ opacity: 0.75 }}>Add a video URL to show the embed.</p>}</div></div>);
    }
    case "EmbedHtml": {
      const src = str(p, "src");
      const ok = /^https:\/\//.test(src);
      return wrap(<div style={sectionStyle(p, design)}><div style={inner}><Heading p={p} design={design} />
        {ok ? <iframe title={str(p, "heading") || "Embedded content"} src={src} style={{ width: "100%", height: Math.min(900, Math.max(160, num(p, "height", 420))), border: "1px solid #e3e6e9", borderRadius: 12 }} loading="lazy" />
        : <p style={{ opacity: 0.75 }}>Add an https embed URL. Raw scripts are never injected.</p>}</div></div>);
    }
    case "TableOfContents": {
      const items = arr<{ label?: string; href?: string }>(p, "items");
      return wrap(<nav aria-label="Table of contents" style={sectionStyle(p, design)}><div style={inner}><Heading p={p} design={design} />
        <ol style={{ lineHeight: 1.9 }}>{items.map((i, n) => <li key={n}><a href={safeHref(i.href)} style={{ color: design.colorPrimary }}>{i.label}</a></li>)}</ol></div></nav>);
    }
    case "RelatedPages": {
      const own = arr<{ title?: string; text?: string; href?: string; image?: string }>(p, "items");
      const items = own.length ? own : (data.directory?.[String(p.id ?? "")] ?? []);
      return wrap(<div style={sectionStyle(p, design)}><div style={inner}><Heading p={p} design={design} />
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 14 }}>
          {items.map((i, n) => <a key={n} href={safeHref(i.href)} style={{ border: "1px solid #e3e6e9", borderRadius: 12, padding: 16, textDecoration: "none", color: design.colorText }}>
            {i.image ? <img src={i.image} alt={i.title || ""} style={{ width: "100%", height: 140, objectFit: "cover", borderRadius: 8, marginBottom: 10 }} /> : null}<strong>{i.title}</strong><p style={{ opacity: 0.8, margin: "6px 0 0" }}>{i.text}</p></a>)}
        </div></div></div>);
    }
    case "AuthorBox":
      return wrap(<div style={sectionStyle(p, design)}><div style={{ ...inner, display: "flex", gap: 16, alignItems: "center", border: "1px solid #e3e6e9", borderRadius: 12, padding: 18 }}>
        <div aria-hidden="true" style={{ width: 56, height: 56, borderRadius: "50%", background: design.colorPrimary, color: "#fff", display: "grid", placeItems: "center", fontWeight: 700, fontSize: 20 }}>{(str(p, "name") || "A").slice(0, 1)}</div>
        <div><strong>{str(p, "name")}</strong>{str(p, "role") ? <div style={{ opacity: 0.75 }}>{str(p, "role")}</div> : null}
        <p style={{ margin: "6px 0 0", opacity: 0.85 }}>{str(p, "bio")}</p></div></div></div>);
    case "DirectorySearch":
      return wrap(<DirectorySearch p={p} design={design} />);
    case "NewsletterForm":
      return wrap(<NewsletterForm p={p} design={design} />);
    case "CookieNotice":
      return <CookieNotice p={p} design={design} />;
    case "AnnouncementBar":
      return wrap(<div role="region" aria-label="Announcement" style={{ background: design.colorPrimary, color: "#fff", textAlign: "center", padding: "10px 16px", fontFamily: design.fontBody, fontWeight: 600 }}>
        {str(p, "text")} {str(p, "href") ? <a href={safeHref(str(p, "href"))} style={{ color: "#fff", textDecoration: "underline" }}>{str(p, "label") || "Learn more"}</a> : null}</div>);
    case "DashboardCharts": {
      const items = arr<{ label?: string; value?: number }>(p, "items");
      const max = Math.max(1, ...items.map((i) => Number(i.value) || 0));
      return wrap(<div style={sectionStyle(p, design)}><div style={inner}><Heading p={p} design={design} />
        <div style={{ display: "grid", gap: 10 }}>{items.map((i, n) => (
          <div key={n} style={{ display: "grid", gridTemplateColumns: "140px 1fr 48px", gap: 10, alignItems: "center" }}>
            <span>{i.label}</span>
            <div style={{ background: "#eef0f2", borderRadius: 999, height: 16 }}><div style={{ width: `${Math.round(((Number(i.value) || 0) / max) * 100)}%`, background: design.colorSecondary, height: 16, borderRadius: 999 }} /></div>
            <strong>{i.value}</strong></div>))}</div></div></div>);
    }
    case "CustomCss": {
      const css = scopeCustomCss(str(p, "css"));
      return css ? <style dangerouslySetInnerHTML={{ __html: css }} /> : null;
    }
    default:
      return (
        <div style={sectionStyle(p, design)}>
          <div style={inner}>
            <p style={{ opacity: 0.7 }}>Block type {block.type} is not installed yet, so this section is hidden.</p>
          </div>
        </div>
      );
  }
}

const ANIMATION_CSS = `
@keyframes actus-fade-up { from { opacity: 0; transform: translateY(14px); } to { opacity: 1; transform: none; } }
@keyframes actus-fade-in { from { opacity: 0; } to { opacity: 1; } }
.actus-site .actus-anim-fade-up { animation: actus-fade-up 0.6s ease both; }
.actus-site .actus-dropdown { display: none; position: absolute; left: 50%; transform: translateX(-50%); top: calc(100% + 10px); min-width: 560px; max-width: 92vw; grid-template-columns: repeat(3, 1fr); gap: 2px 14px; background: #fff; border: 1px solid #e3e6e9; border-radius: 12px; box-shadow: 0 18px 44px rgba(0,0,0,.16); padding: 16px; z-index: 50; }
.actus-site .actus-submenu:hover .actus-dropdown, .actus-site .actus-submenu:focus-within .actus-dropdown { display: grid; } .actus-site .actus-dropdown::before { content: ""; position: absolute; left: 0; right: 0; top: -12px; height: 12px; }
.actus-site .actus-dropdown a:hover { background: #f0f7f3; }
@media (max-width: 640px) { .actus-site .actus-dropdown { min-width: 280px; grid-template-columns: 1fr 1fr; left: 0; transform: none; } }
.actus-site .actus-anim-fade-in { animation: actus-fade-in 0.6s ease both; }
@media (max-width: 640px) {
  .actus-site h1 { font-size: 30px !important; }
}
`;

/**
 * Full page render shared by staging preview and the public site.
 * Global header and footer come from the design in root props when
 * the page does not carry its own Header or Footer block.
 */
export function WebsitePageBlocks({
  data,
  siteName,
  siteDesign,
  chrome = true,
}: {
  data: PuckData;
  siteName?: string;
  /** Design stored once for the site; page root values win over it. */
  siteDesign?: Record<string, unknown> | null;
  /** False when the surrounding layout already renders the one
   *  header, main, and footer (public /site routes). */
  chrome?: boolean;
}) {
  const pageDesign = (data.root?.props?.design ?? {}) as Record<string, unknown>;
  const isActus = siteName === "Actus ERP" || pageDesign.headerText === "Actus ERP" || siteDesign?.headerText === "Actus ERP";
  // Actus constants are initial defaults only (Builder PR1): any saved
  // value, including explicit false and empty, wins over them.
  const actusDefaults = isActus
    ? {
        headerText: "Actus ERP",
        headerLinks: ACTUS_HEADER_LINKS,
        footerText: ACTUS_FOOTER.text,
        footerLinks: ACTUS_FOOTER.links,
        footerColumns: ACTUS_FOOTER.columns,
        copyright: ACTUS_FOOTER.copyright,
        socialLinks: ACTUS_FOOTER.socialLinks,
        footerNewsletter: ACTUS_FOOTER.newsletter,
        footerContact: ACTUS_FOOTER.contact,
        aiLink: true,
      }
    : null;
  const design: WebsiteDesign = resolveDesign(data.root?.props, siteDesign, actusDefaults);
  void mergeDesign;
  useEffect(() => {
    const scrollToHash = () => {
      const id = window.location.hash.replace(/^#/, "");
      if (!id) return;
      document.getElementById(decodeURIComponent(id))?.scrollIntoView({ behavior: "smooth", block: "start" });
    };
    const t = window.setTimeout(scrollToHash, 60);
    window.addEventListener("hashchange", scrollToHash);
    return () => { window.clearTimeout(t); window.removeEventListener("hashchange", scrollToHash); };
  }, []);
  // Exactly one header, one main, one footer: page Header and Footer
  // blocks are layout, not content, so the first of each is hoisted
  // out of main and duplicates never render.
  const headerBlock = data.content.find((b) => b.type === "Header");
  const footerBlock = data.content.find((b) => b.type === "Footer");
  const content = data.content.filter((b) => b.type !== "Header" && b.type !== "Footer");
  const customCss = scopeCustomCss(design.customCss);
  // Per-device overrides (Dec 15, 2026): block props.responsive
  // { tablet: {...}, mobile: {...} } cascade desktop -> tablet -> mobile.
  // Fields: paddingY, fontSize, textAlign, columns, hide, hideImage.
  const deviceRules = (device: "tablet" | "mobile") => data.content.map((b) => {
    const id = String(b.props.id ?? "").replace(/[^a-zA-Z0-9_-]/g, "");
    const r = ((b.props.responsive ?? {}) as Record<string, Record<string, unknown>>)[device];
    if (!id || !r) return "";
    const sel = `.actus-site [data-block-id="${id}"]`;
    const rules: string[] = [];
    if (r.hide) rules.push(`${sel} { display: none !important; }`);
    if (r.hideImage) rules.push(`${sel} img { display: none !important; }`);
    const pad = Number(r.paddingY);
    if (Number.isFinite(pad) && r.paddingY !== undefined && r.paddingY !== "")
      rules.push(`${sel} > div { padding-top: ${Math.min(160, Math.max(0, pad))}px !important; padding-bottom: ${Math.min(160, Math.max(0, pad))}px !important; }`);
    const fs = Number(r.fontSize);
    if (Number.isFinite(fs) && r.fontSize !== undefined && r.fontSize !== "")
      rules.push(`${sel} h1, ${sel} h2 { font-size: ${Math.min(72, Math.max(14, fs))}px !important; }`);
    if (r.textAlign === "center" || r.textAlign === "left" || r.textAlign === "right")
      rules.push(`${sel} { text-align: ${r.textAlign} !important; }`);
    const cols = Number(r.columns);
    if (Number.isFinite(cols) && cols >= 1 && cols <= 4)
      rules.push(`${sel} [style*="grid-template-columns"] { grid-template-columns: repeat(${cols}, 1fr) !important; }`);
    return rules.join("\n");
  }).filter(Boolean).join("\n");
  const tabletRules = deviceRules("tablet");
  const responsiveMobileRules = deviceRules("mobile");
  // Mobile overrides: per-block padding and visibility under 640px.
  const mobileRules = data.content
    .map((b) => {
      const id = String(b.props.id ?? "").replace(/[^a-zA-Z0-9_-]/g, "");
      if (!id) return "";
      const rules: string[] = [];
      const pad = Number(b.props.mobilePaddingY);
      if (Number.isFinite(pad) && b.props.mobilePaddingY !== undefined && b.props.mobilePaddingY !== "") {
        rules.push(`.actus-site [data-block-id="${id}"] > div { padding-top: ${Math.min(160, Math.max(0, pad))}px !important; padding-bottom: ${Math.min(160, Math.max(0, pad))}px !important; }`);
      }
      if (b.props.hideOnMobile) rules.push(`.actus-site [data-block-id="${id}"] { display: none !important; }`);
      return rules.join("\n");
    })
    .filter(Boolean)
    .join("\n");
  return (
    <div
      className="actus-site"
      style={{
        background: design.colorBackground,
        color: design.colorText,
        fontFamily: design.fontBody,
      }}
    >
      <style dangerouslySetInnerHTML={{ __html: ANIMATION_CSS + (tabletRules ? `@media (max-width: 1024px){${tabletRules}}` : "") + (mobileRules || responsiveMobileRules ? `@media (max-width: 640px){${mobileRules}\n${responsiveMobileRules}}` : "") + customCss }} />
      {design.announcementText ? (
        <WebsiteBlockView block={{ type: "AnnouncementBar", props: { id: "global-announcement", text: design.announcementText, href: design.announcementHref, label: design.announcementHref ? "Learn more" : "" } }} design={design} />
      ) : null}
      {chrome && headerBlock ? (
        <WebsiteBlockView block={headerBlock} design={design} />
      ) : chrome && design.headerText ? (
        <WebsiteBlockView
          block={{ type: "Header", props: { id: "global-header", logoText: design.headerText, logoImage: design.logoImage, links: design.headerLinks, sticky: design.stickyHeader !== false } }}
          design={design}
        />
      ) : null}
      {chrome ? (
        <main>
          {content.map((b) => (
            <WebsiteBlockView key={String(b.props.id)} block={b} design={design} />
          ))}
          {data.zones
            ? Object.entries(data.zones).map(([name, blocks]) => (
                <div key={name} data-zone={name}>
                  {blocks.map((b) => (
                    <WebsiteBlockView key={String(b.props.id)} block={b} design={design} />
                  ))}
                </div>
              ))
            : null}
        </main>
      ) : (
        <>
          {content.map((b) => (
            <WebsiteBlockView key={String(b.props.id)} block={b} design={design} />
          ))}
          {data.zones
            ? Object.entries(data.zones).map(([name, blocks]) => (
                <div key={name} data-zone={name}>
                  {blocks.map((b) => (
                    <WebsiteBlockView key={String(b.props.id)} block={b} design={design} />
                  ))}
                </div>
              ))
            : null}
        </>
      )}
      {chrome && footerBlock ? (
        <WebsiteBlockView block={footerBlock} design={design} />
      ) : chrome && (design.footerText || design.footerColumns?.length) ? (
        <WebsiteBlockView
          block={{ type: "Footer", props: { id: "global-footer", businessName: design.headerText, text: design.footerText, links: design.footerLinks, columns: design.footerColumns, copyright: design.copyright, socialLinks: design.socialLinks, newsletter: design.footerNewsletter, contact: design.footerContact, aiLink: design.aiLink !== false } }}
          design={design}
        />
      ) : null}
    </div>
  );
}
