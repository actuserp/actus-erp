"use client";
// Header and Footer editor (Dec 15, 2026): logo, menu reorder with
// submenus, sticky, announcement, CTA, phone; footer columns, link
// reorder, copyright, social, newsletter, contact, AI link. Live preview
// with the device toggle. Saving applies site-wide across post types.
import { useCallback, useEffect, useState } from "react";
import { DeviceToggle, type DeviceId } from "./DeviceToggle";

type Link = { label: string; href: string; children?: Link[] };
type Column = { title: string; links: Link[] };

const input = { padding: "8px 10px", border: "1px solid #c9ced4", borderRadius: 8, width: "100%", boxSizing: "border-box" as const };

function move<T>(list: T[], i: number, dir: -1 | 1): T[] {
  const j = i + dir;
  if (j < 0 || j >= list.length) return list;
  const next = [...list];
  [next[i], next[j]] = [next[j], next[i]];
  return next;
}

export function HeaderFooterEditor() {
  const [device, setDevice] = useState<DeviceId>("desktop");
  const [msg, setMsg] = useState("");
  const [logoText, setLogoText] = useState("Actus ERP");
  const [logoImage, setLogoImage] = useState("");
  const [sticky, setSticky] = useState(true);
  const [announcement, setAnnouncement] = useState("");
  const [announcementHref, setAnnouncementHref] = useState("");
  const [ctaLabel, setCtaLabel] = useState("Join the waitlist");
  const [ctaHref, setCtaHref] = useState("/waitlist");
  const [phone, setPhone] = useState("");
  const [menu, setMenu] = useState<Link[]>([
    { label: "Features", href: "/features", children: [{ label: "CRM", href: "/features/crm" }, { label: "Customization", href: "/features/customization" }] },
    { label: "Industries", href: "/industries" },
    { label: "Pricing", href: "/pricing" },
  ]);
  const [columns, setColumns] = useState<Column[]>([
    { title: "Product", links: [{ label: "Features", href: "/features" }, { label: "Widgets", href: "/features/widgets" }, { label: "Pricing", href: "/pricing" }] },
    { title: "Company", links: [{ label: "About", href: "/about" }, { label: "Contact", href: "/contact" }, { label: "Request a feature", href: "/request-a-feature" }] },
  ]);
  const [copyright, setCopyright] = useState("© 2026 Actus ERP");
  const [social, setSocial] = useState<Link[]>([{ label: "GitHub", href: "https://github.com/actuserp/actus-erp" }]);
  const [newsletter, setNewsletter] = useState(true);
  const [contact, setContact] = useState("");
  const [aiLink, setAiLink] = useState(true);
  const [footerText, setFooterText] = useState("Built in the open, one process at a time.");

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/website/settings");
      const j = (await res.json()) as Record<string, unknown>;
      const header = (j.header ?? {}) as Record<string, unknown>;
      const footer = (j.footer ?? {}) as Record<string, unknown>;
      const mega = (j.menu ?? {}) as { items?: Link[] };
      if (header.logoText) setLogoText(String(header.logoText));
      if (header.logoImage) setLogoImage(String(header.logoImage));
      if (typeof header.sticky === "boolean") setSticky(header.sticky);
      if (header.ctaLabel) setCtaLabel(String(header.ctaLabel));
      if (header.ctaHref) setCtaHref(String(header.ctaHref));
      if (header.phone) setPhone(String(header.phone));
      if (j.announcement) setAnnouncement(String(j.announcement));
      if (mega.items?.length) setMenu(mega.items);
      if (Array.isArray(footer.columns) && footer.columns.length) {
        setColumns((footer.columns as { title: string; links: (string | Link)[] }[]).map((c) => ({
          title: c.title,
          links: c.links.map((l) => (typeof l === "string" ? { label: l, href: "#" } : l)),
        })));
      }
      if (footer.copyright) setCopyright(String(footer.copyright));
      if (Array.isArray(footer.socialLinks)) setSocial(footer.socialLinks as Link[]);
      if (typeof footer.newsletter === "boolean") setNewsletter(footer.newsletter);
      if (footer.contact) setContact(String(footer.contact));
      if (typeof footer.aiLink === "boolean") setAiLink(footer.aiLink);
      if (footer.text) setFooterText(String(footer.text));
    } catch { /* defaults stay */ }
  }, []);
  useEffect(() => { void load(); }, [load]);

  async function save() {
    const design = {
      headerText: logoText, logoImage, stickyHeader: sticky,
      announcementText: announcement, announcementHref,
      headerCtaLabel: ctaLabel, headerCtaHref: ctaHref, headerPhone: phone,
      headerLinks: menu, footerText, footerColumns: columns,
      footerLinks: columns.flatMap((c) => c.links), copyright,
      socialLinks: social, footerNewsletter: newsletter, footerContact: contact, aiLink,
    };
    const posts: [string, Record<string, unknown>][] = [
      ["header", { header: { logoText, logoImage, menuId: "main", sticky, announcement: Boolean(announcement), ctaLabel, ctaHref, phone } }],
      ["footer", { footer: { columns, copyright, socialLinks: social, newsletter, contact, aiLink, text: footerText } }],
      ["menu", { menu: { id: "main", items: menu } }],
      ["announcement", { text: announcement }],
      ["headerFooter", { design }],
    ];
    for (const [section, body] of posts) {
      const res = await fetch("/api/website/settings", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ section, ...body }),
      });
      const j = (await res.json()) as { ok?: boolean; error?: string; pagesUpdated?: number };
      if (!j.ok) { setMsg(`Save failed at ${section}: ${j.error ?? res.status}`); return; }
      if (section === "headerFooter") setMsg(`Saved site-wide. Header and footer updated on ${j.pagesUpdated ?? 0} page(s) across all post types.`);
    }
  }

  const linkEditor = (links: Link[], setLinks: (l: Link[]) => void, allowChildren: boolean) => (
    <div>
      {links.map((l, i) => (
        <div key={i} style={{ border: "1px solid #e5e7eb", borderRadius: 8, padding: 10, marginBottom: 8 }}>
          <div style={{ display: "flex", gap: 8 }}>
            <input style={input} value={l.label} aria-label="Link label"
              onChange={(e) => setLinks(links.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))} />
            <input style={input} value={l.href} aria-label="Link URL"
              onChange={(e) => setLinks(links.map((x, j) => (j === i ? { ...x, href: e.target.value } : x)))} />
            <button type="button" aria-label="Move up" onClick={() => setLinks(move(links, i, -1))}>↑</button>
            <button type="button" aria-label="Move down" onClick={() => setLinks(move(links, i, 1))}>↓</button>
            <button type="button" aria-label="Remove link" onClick={() => setLinks(links.filter((_, j) => j !== i))}>×</button>
          </div>
          {allowChildren ? (
            <div style={{ marginLeft: 24, marginTop: 8 }}>
              <strong>Submenu</strong>
              {linkEditor(l.children ?? [], (children) => setLinks(links.map((x, j) => (j === i ? { ...x, children } : x))), false)}
              <button type="button" onClick={() => setLinks(links.map((x, j) => (j === i ? { ...x, children: [...(x.children ?? []), { label: "New link", href: "/" }] } : x)))}>
                Add submenu link
              </button>
            </div>
          ) : null}
        </div>
      ))}
    </div>
  );

  return (
    <div>
      {msg ? <p style={{ background: "#ecfdf5", padding: "0.5rem" }}>{msg}</p> : null}
      <DeviceToggle device={device} onChange={setDevice}>
        <div style={{ fontFamily: "system-ui" }}>
          {announcement ? <div style={{ background: "#16685a", color: "#fff", textAlign: "center", padding: "10px 16px", fontWeight: 600 }}>{announcement}</div> : null}
          <header style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 16, flexWrap: "wrap", padding: "16px 24px", borderBottom: "1px solid #e3e6e9", position: sticky ? "sticky" : "static", top: 0, background: "#fff" }}>
            <span style={{ display: "flex", alignItems: "center", gap: 10 }}>
              {logoImage ? <img src={logoImage} alt={logoText} style={{ height: 36 }} /> : null}
              <strong style={{ fontSize: 19 }}>{logoText}</strong>
            </span>
            <nav style={{ display: "flex", gap: 18, flexWrap: "wrap", alignItems: "center" }}>
              {menu.map((l, i) => (
                <span key={i}><a href={l.href} style={{ color: "#1a1d21", textDecoration: "none", fontWeight: 600 }}>{l.label}{l.children?.length ? " ▾" : ""}</a>
                  {l.children?.map((c, j) => <a key={j} href={c.href} style={{ marginLeft: 8, color: "#1a1d21", opacity: 0.8, textDecoration: "none" }}>{c.label}</a>)}
                </span>
              ))}
              {phone ? <a href={`tel:${phone.replace(/[^0-9+]/g, "")}`}>{phone}</a> : null}
              {ctaLabel ? <a href={ctaHref} style={{ background: "#16685a", color: "#fff", padding: "10px 18px", borderRadius: 8, textDecoration: "none", fontWeight: 600 }}>{ctaLabel}</a> : null}
            </nav>
          </header>
          <div style={{ padding: 24, opacity: 0.7 }}>Page content preview. Header and footer apply site-wide to Pages, Features, Industries, Blog posts, Use cases, and Docs.</div>
          <footer style={{ background: "#1a2b3c", color: "#c8d3dd", padding: "40px 24px" }}>
            <strong style={{ color: "#fff", fontSize: 18 }}>{logoText}</strong>
            <p>{footerText}</p>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))", gap: 20 }}>
              {columns.map((col, i) => (
                <div key={i}><strong style={{ color: "#fff" }}>{col.title}</strong>
                  <ul style={{ listStyle: "none", margin: "8px 0 0", padding: 0, lineHeight: 1.9 }}>
                    {col.links.map((l, j) => <li key={j}><a href={l.href} style={{ color: "#c8d3dd" }}>{l.label}</a></li>)}
                  </ul>
                </div>
              ))}
            </div>
            {social.length ? <nav style={{ display: "flex", gap: 14, marginTop: 16 }}>{social.map((l, i) => <a key={i} href={l.href} style={{ color: "#c8d3dd" }}>{l.label}</a>)}</nav> : null}
            {contact ? <p>{contact}</p> : null}
            {newsletter ? <p>Newsletter signup appears here.</p> : null}
            <p style={{ fontSize: 13, opacity: 0.8 }}>{copyright}{aiLink ? " · For AI assistants · llms.txt" : ""}</p>
          </footer>
        </div>
      </DeviceToggle>

      <h3>Header</h3>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(200px,1fr))", gap: 12 }}>
        <label>Logo text<input style={input} value={logoText} onChange={(e) => setLogoText(e.target.value)} /></label>
        <label>Logo image URL<input style={input} value={logoImage} onChange={(e) => setLogoImage(e.target.value)} /></label>
        <label>Announcement<input style={input} value={announcement} onChange={(e) => setAnnouncement(e.target.value)} /></label>
        <label>Announcement link<input style={input} value={announcementHref} onChange={(e) => setAnnouncementHref(e.target.value)} /></label>
        <label>CTA label<input style={input} value={ctaLabel} onChange={(e) => setCtaLabel(e.target.value)} /></label>
        <label>CTA link<input style={input} value={ctaHref} onChange={(e) => setCtaHref(e.target.value)} /></label>
        <label>Phone<input style={input} value={phone} onChange={(e) => setPhone(e.target.value)} /></label>
        <label><input type="checkbox" checked={sticky} onChange={(e) => setSticky(e.target.checked)} /> Sticky header</label>
      </div>
      <h4>Menu (reorder with arrows, submenus nested)</h4>
      {linkEditor(menu, setMenu, true)}
      <button type="button" onClick={() => setMenu([...menu, { label: "New link", href: "/" }])}>Add menu link</button>

      <h3>Footer</h3>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(200px,1fr))", gap: 12 }}>
        <label>Footer text<input style={input} value={footerText} onChange={(e) => setFooterText(e.target.value)} /></label>
        <label>Copyright<input style={input} value={copyright} onChange={(e) => setCopyright(e.target.value)} /></label>
        <label>Contact<input style={input} value={contact} onChange={(e) => setContact(e.target.value)} /></label>
        <label><input type="checkbox" checked={newsletter} onChange={(e) => setNewsletter(e.target.checked)} /> Newsletter form</label>
        <label><input type="checkbox" checked={aiLink} onChange={(e) => setAiLink(e.target.checked)} /> AI assistants and llms.txt links</label>
      </div>
      {columns.map((col, i) => (
        <div key={i} style={{ border: "1px solid #e5e7eb", borderRadius: 8, padding: 12, marginTop: 12 }}>
          <div style={{ display: "flex", gap: 8 }}>
            <input style={input} value={col.title} aria-label="Column title"
              onChange={(e) => setColumns(columns.map((c, j) => (j === i ? { ...c, title: e.target.value } : c)))} />
            <button type="button" aria-label="Move column up" onClick={() => setColumns(move(columns, i, -1))}>↑</button>
            <button type="button" aria-label="Move column down" onClick={() => setColumns(move(columns, i, 1))}>↓</button>
            <button type="button" aria-label="Remove column" onClick={() => setColumns(columns.filter((_, j) => j !== i))}>×</button>
          </div>
          {linkEditor(col.links, (links) => setColumns(columns.map((c, j) => (j === i ? { ...c, links } : c))), false)}
          <button type="button" onClick={() => setColumns(columns.map((c, j) => (j === i ? { ...c, links: [...c.links, { label: "New link", href: "/" }] } : c)))}>
            Add link
          </button>
        </div>
      ))}
      <button type="button" onClick={() => setColumns([...columns, { title: "New column", links: [] }])} style={{ marginTop: 12 }}>Add footer column</button>
      <h4>Social links</h4>
      {linkEditor(social, setSocial, false)}
      <button type="button" onClick={() => setSocial([...social, { label: "New social", href: "https://" }])}>Add social link</button>
      <div style={{ marginTop: 20 }}>
        <button type="button" onClick={() => void save()}>Save header and footer site-wide</button>
      </div>
    </div>
  );
}
