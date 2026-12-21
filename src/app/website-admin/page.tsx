// Website dashboard (builder G surface for features 33-72).
// One admin page over the /api/website/* routes: site switcher (68),
// templates (33), bulk SEO (46), analytics (49, 50), comments (67),
// calendar (66), store (51), design settings (34-38, 44, 56), AI (58-63),
// activity (71) and backup (70). The full Website section in the ERP
// rail is builder B's; this page is the self-contained admin surface for
// the G features so they can be used and smoke-tested on their own.
"use client";

import { Suspense, useCallback, useEffect, useState } from "react";
import { CptAdmin } from "@/components/website/CptAdmin";
import { HeaderFooterEditor } from "@/components/website/HeaderFooterEditor";
import StandaloneShell from "@/components/StandaloneShell";
import { guardedFetch } from "@/lib/preview-guard"; // A01: preview never writes

type Json = Record<string, unknown>;

async function api(path: string, init?: RequestInit): Promise<Json> {
  const res = await guardedFetch(path, { method: "GET", ...init, headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) } });
  return res.json() as Promise<Json>;
}

function Section({ title, children, id }: { title: string; children: React.ReactNode; id?: string }) {
  return (
    <section id={id} style={{ border: "1px solid #e5e7eb", borderRadius: 8, padding: "1rem", marginBottom: "1rem" }}>
      <h2 style={{ marginTop: 0 }}>{title}</h2>
      {children}
    </section>
  );
}

function AdminInner() {
  const [sites, setSites] = useState<Json[]>([]);
  const [site, setSite] = useState("Main site");
  const [templates, setTemplates] = useState<Json[]>([]);
  const [seo, setSeo] = useState<Json[]>([]);
  const [summary, setSummary] = useState<Json | null>(null);
  const [searches, setSearches] = useState<Json[]>([]);
  const [comments, setComments] = useState<Json[]>([]);
  const [calendar, setCalendar] = useState<Json[]>([]);
  const [products, setProducts] = useState<Json[]>([]);
  const [stripe, setStripe] = useState<Json | null>(null);
  const [settings, setSettings] = useState<Json | null>(null);
  const [activity, setActivity] = useState<Json[]>([]);
  const [aiStatus, setAiStatus] = useState<Json | null>(null);
  const [msg, setMsg] = useState("");

  const refresh = useCallback(() => {
    api("/api/website/sites").then((j) => setSites((j.sites as Json[]) ?? []));
    api("/api/website/templates").then((j) => setTemplates(((j.starters ?? j.templates) as Json[]) ?? []));
    api("/api/website/seo?view=bulk").then((j) => setSeo((j.rows as Json[]) ?? []));
    api("/api/website/analytics").then((j) => setSummary((j.summary as Json) ?? null));
    api("/api/website/analytics?view=search").then((j) => setSearches((j.searches as Json[]) ?? []));
    api("/api/website/forms?view=comments").then((j) => setComments((j.comments as Json[]) ?? []));
    api("/api/website/content?view=calendar&month=2026-12").then((j) => setCalendar((j.days as Json[]) ?? []));
    api("/api/website/store").then((j) => {
      setProducts((j.products as Json[]) ?? []);
      setStripe((j.stripe as Json) ?? null);
    });
    api("/api/website/settings").then((j) => setSettings(j));
    api("/api/website/activity").then((j) => setActivity((j.activity as Json[]) ?? []));
    api("/api/website/ai").then((j) => setAiStatus(j));
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const importTemplate = async (id: string) => {
    // Import into the active business so the new pages show in that
    // business's editor, dashboard, and Pages table.
    let entity = "";
    try {
      entity = window.localStorage.getItem("actus-entity-choice") || "";
    } catch {
      entity = "";
    }
    const j = await api("/api/website/templates", { method: "POST", body: JSON.stringify({ templateId: id, entity }) });
    setMsg(j.ok ? `Imported ${id}: ${(j.pages as Json[]).length} pages created.` : `Import failed: ${j.error}`);
    refresh();
  };

  const moderate = async (id: string, status: string) => {
    const j = await api("/api/website/forms", { method: "POST", body: JSON.stringify({ action: "moderate", id, status }) });
    setMsg(j.ok ? `Comment ${status.toLowerCase()}.` : `Moderation failed: ${j.error}`);
    refresh();
  };

  const checkout = async (productId: string) => {
    const j = await api("/api/website/store", { method: "POST", body: JSON.stringify({ productId }) });
    setMsg(j.ok ? `Checkout session ready (${j.mode} mode).` : `Checkout unavailable: ${j.error}`);
  };

  return (
    <main style={{ fontFamily: "system-ui", maxWidth: 960, margin: "2rem auto", padding: "0 1rem" }}>
      <h1>Website admin</h1>
      <p>Starter templates, design, SEO, commerce, AI, and workflow tools. Sites, pages, and posts are shared with the website editor.</p>
      {msg ? <p style={{ background: "#ecfdf5", padding: "0.5rem" }}>{msg}</p> : null}

      <Section title="Sites, one website per business">
        <label>
          Active site:{" "}
          <select value={site} onChange={(e) => setSite(e.target.value)}>
            {sites.map((s) => (
              <option key={String(s.id)} value={String(s.name)}>{String(s.name)} — {String(s.entity)} ({String(s.status)})</option>
            ))}
          </select>
        </label>
        <ul>
          {sites.map((s) => (
            <li key={String(s.id)}>
              {String(s.name)} · {String(s.domain)} · staging: {String(s.stagingUrl)}
            </li>
          ))}
        </ul>
      </Section>

      <Section id="starter-templates" title="Website starter templates">
        <ul>
          {templates.map((t) => (
            <li key={String(t.id)}>
              <strong>{String(t.name)}</strong> — {String(t.blurb)} ({String(t.pages)} pages){" "}
              <button onClick={() => importTemplate(String(t.id))}>Import</button>
            </li>
          ))}
        </ul>
      </Section>

      <Section id="post-types" title="Post types, field groups, and section editor"><CptAdmin /></Section>

      <Section id="header-footer" title="Header and Footer editor"><HeaderFooterEditor /></Section>

      <Section title="Bulk SEO editor (46)">
        <table>
          <thead><tr><th>Title</th><th>Slug</th><th>SEO title</th><th>Keyphrase</th><th>Issues</th></tr></thead>
          <tbody>
            {seo.map((r) => (
              <tr key={String(r.id)}>
                <td>{String(r.title)}</td><td>{String(r.slug)}</td><td>{String(r.seoTitle ?? "")}</td><td>{String(r.keyphrase ?? "")}</td><td>{String(r.issues)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Section>

      <Section title="Analytics (49) and search analytics (50)">
        {summary ? (
          <p>
            {String(summary.totalVisits)} visits · {String(summary.totalFormSubmits)} form submits. Top page:{" "}
            {((summary.topPages as Json[])?.[0]?.title as string) ?? "none"} ({String((summary.topPages as Json[])?.[0]?.visits ?? 0)} visits).
          </p>
        ) : null}
        <ul>
          {searches.map((s, i) => (
            <li key={i}>&ldquo;{String(s.query)}&rdquo; — {String(s.count)} searches, avg {String(s.avgResults)} results</li>
          ))}
        </ul>
      </Section>

      <Section title="Comments with moderation (67)">
        <ul>
          {comments.map((c) => (
            <li key={String(c.id)}>
              <strong>{String(c.Author)}</strong> on {String(c.Page)} [{String(c.Status)}]: {String(c.Comment)}{" "}
              <button onClick={() => moderate(String(c.id), "Approved")}>Approve</button>{" "}
              <button onClick={() => moderate(String(c.id), "Spam")}>Spam</button>
            </li>
          ))}
        </ul>
      </Section>

      <Section title="Content calendar — December 2026 (66)">
        <ul>
          {calendar.map((d) => (
            <li key={String(d.date)}>
              {String(d.date)}: {((d.items as Json[]) ?? []).map((i) => `${String(i.title)} (${String(i.status)})`).join("; ")}
            </li>
          ))}
        </ul>
      </Section>

      <Section title="Store (51) — Stripe checkout, test mode only">
        <p>Stripe: {stripe ? (stripe.configured ? `configured (${String(stripe.mode)})` : "not configured — checkout degrades gracefully") : "…"}</p>
        <ul>
          {products.map((p) => (
            <li key={String(p.id)}>
              {String(p.Product)} — ${String(p.Price)} [{String(p.Status)}]{" "}
              <button onClick={() => checkout(String(p.id))}>Checkout</button>
            </li>
          ))}
        </ul>
      </Section>

      <Section title="Design (34–38, 44) and live chat (56)">
        {settings ? (
          <ul>
            <li>Primary color: {String((settings.tokens as Json)?.colors ? String(((settings.tokens as Json).colors as Json).primary) : "")}</li>
            <li>Announcement bar: {String(settings.announcement ?? "")}</li>
            <li>Cookie banner: {String(settings.cookieBanner ?? "")}</li>
            <li>Chatwoot URL: {String(settings.chatwootUrl ?? "") || "(not configured — widget renders nothing)"}</li>
            <li>Menu items: {String(((settings.menu as Json)?.items as Json[])?.length ?? 0)}</li>
            <li>Roles: {((settings.roles as Json[]) ?? []).map((r) => `${String(r.websiteRole)}→${String(r.actusRole)}`).join(", ")}</li>
          </ul>
        ) : null}
      </Section>

      <Section title="AI (58–63)">
        <p>
          Groq key: {aiStatus?.groqConfigured ? "configured" : "not configured — deterministic fallbacks, translate unavailable"}.
        </p>
      </Section>

      <Section title="Activity log (71) and backup (70)">
        <p>
          <a href={`/api/website/backup?site=${encodeURIComponent(site)}`}>Download full backup of {site} (zip)</a>
        </p>
        <ul>
          {activity.slice(0, 6).map((a, i) => (
            <li key={i}>{String(a.When)} — {String(a.Action)} by {String(a.Actor)} on {String(a.Target)}</li>
          ))}
        </ul>
      </Section>
    </main>
  );
}

export default function WebsiteAdminPage() {
  // N1: staff surface inside the exact ERP shell, so the business
  // switcher, custom tabs, and mobile navigation stay put.
  return (
    <StandaloneShell active="website-admin">
      <Suspense>
        <AdminInner />
      </Suspense>
    </StandaloneShell>
  );
}
