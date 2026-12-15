// Shared app shell (Dec 15, 2026). Brendan: the sidebar stays the
// same the whole time. Every signed-in page, ERP and standalone
// (/health, /backup, /constraints, /ai, /onboarding, /audit,
// /usage, /settings/visibility, /waitlist, /templates), shows the
// one sidebar: business switcher, module rail with icons, custom
// tabs with Add a tab, Library, Meetings, My Tasks, Add or hide
// tabs, and the account button with its menu. The ERP renders its
// own copy of this rail in crm-app.js; this component is the same
// rail for the standalone pages, fed by GET /api/shell. Signed out
// that route answers 401 and the shell shows only the brand and a
// sign-in link: no business names, tabs, or user data.
"use client";

import { useEffect, useState, type ReactNode } from "react";
import styles from "./StandaloneShell.module.css";

export type StandalonePageKey =
  | "ai"
  | "constraints"
  | "usage"
  | "backup"
  | "audit"
  | "health"
  | "visibility"
  | "onboarding"
  | "waitlist"
  | "templates";

// The workspace modules, in rail order, mirroring
// seed-data/modules.json (tests pin the two together). Links are
// the /erp hash routes for each module.
const MODULES: { id: string; label: string }[] = [
  { id: "accounting", label: "Accounting" },
  { id: "sales", label: "Sales / orders" },
  { id: "crm", label: "CRM" },
  { id: "purchasing", label: "Purchasing" },
  { id: "reporting", label: "Reporting" },
  { id: "users", label: "Users / roles / audit" },
  { id: "projects", label: "Projects / jobs" },
  { id: "channels", label: "Channels" },
  { id: "hr", label: "HR basics" },
  { id: "workflows", label: "Processes" },
  { id: "databases", label: "Databases / views" },
  { id: "integrations", label: "Integrations" },
  { id: "marketing", label: "Marketing/advertising" },
  { id: "website", label: "Website" },
];

const MODULE_ICONS: Record<string, string> = {
  accounting: "M4 20V10M10 20V4M16 20v-8M22 20H2",
  sales: "M3 3h2l2.4 12.4A2 2 0 0 0 9.4 17H18a2 2 0 0 0 2-1.6L21.6 7H6M9 21a1 1 0 1 0 0-2 1 1 0 0 0 0 2Zm9 0a1 1 0 1 0 0-2 1 1 0 0 0 0 2Z",
  crm: "M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm13 10v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8",
  purchasing: "M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4ZM3 6h18M16 10a4 4 0 0 1-8 0",
  reporting: "M3 3v18h18M8 17V9m5 8V5m5 12v-6",
  users: "M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z",
  projects: "M2 7a2 2 0 0 1 2-2h4l2 2h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2Z",
  channels: "M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2Z",
  hr: "M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z",
  workflows: "M6 3v12M18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6Zm12-9a9 9 0 0 1-9 9",
  databases: "M12 8c4.4 0 8-1.3 8-3s-3.6-3-8-3-8 1.3-8 3 3.6 3 8 3Zm8-3v14c0 1.7-3.6 3-8 3s-8-1.3-8-3V5m16 7c0 1.7-3.6 3-8 3s-8-1.3-8-3",
  integrations: "M9 17H7A5 5 0 0 1 7 7h2m6 0h2a5 5 0 1 1 0 10h-2m-7-5h8",
  marketing: "m3 11 18-5v12L3 14v-3Zm0 3v6a2 2 0 0 0 4 0v-4.7",
  website: "M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20Zm0 0c2.5-2.5 3.8-5.9 3.8-10S14.5 4.5 12 2c-2.5 2.5-3.8 5.9-3.8 10s1.3 7.5 3.8 10ZM2 12h20",
};

const ACCOUNT_LINKS: { label: string; href: string }[] = [
  { label: "Account", href: "/erp#/account" },
  { label: "Settings", href: "/erp#/settings" },
  { label: "Help", href: "/erp#/help" },
  { label: "What\u2019s new", href: "/erp#/whats-new" },
];

// Standalone tools in the account menu, governed by visibility
// settings except Visibility settings and Company setup.
const TOOLS: { key: StandalonePageKey; label: string; href: string; governed: boolean }[] = [
  { key: "ai", label: "AI", href: "/ai", governed: true },
  { key: "constraints", label: "Constraints", href: "/constraints", governed: true },
  { key: "usage", label: "Usage", href: "/usage", governed: true },
  { key: "backup", label: "Backups", href: "/backup", governed: true },
  { key: "audit", label: "Audit log", href: "/audit", governed: true },
  { key: "health", label: "System health and doctor", href: "/health", governed: true },
  { key: "templates", label: "Templates", href: "/templates", governed: false },
  { key: "visibility", label: "Visibility settings", href: "/settings/visibility", governed: false },
  { key: "onboarding", label: "Company setup", href: "/onboarding", governed: false },
  { key: "waitlist", label: "Waitlist", href: "/waitlist", governed: false },
];

type ShellData = {
  user: { name: string; role: string };
  businesses: { tag: string; name: string }[];
  defaultEntity: string;
  tabs: { id: string; entity: string; label: string; icon: string; kind: string }[];
};

function Icon({ d }: { d: string }) {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={d} />
    </svg>
  );
}

function initials(name: string): string {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]!.toUpperCase()).join("") || "?";
}

export default function StandaloneShell({ active, children }: { active: StandalonePageKey; children: ReactNode }) {
  const [hidden, setHidden] = useState<Record<string, boolean>>({});
  const [shell, setShell] = useState<ShellData | null>(null);
  const [signedOut, setSignedOut] = useState(false);
  const [entity, setEntity] = useState("");
  const [menuOpen, setMenuOpen] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/visibility?items=ai,usage,backup,audit,health,constraints")
      .then((res) => res.json().catch(() => ({})))
      .then((json) => {
        if (cancelled || !json || typeof json.items !== "object" || json.items === null) return;
        const next: Record<string, boolean> = {};
        for (const [key, visible] of Object.entries(json.items as Record<string, unknown>)) {
          if (visible === false) next[key] = true;
        }
        setHidden(next);
      })
      .catch(() => {});
    fetch("/api/shell")
      .then(async (res) => {
        if (cancelled) return;
        if (!res.ok) { setSignedOut(true); return; }
        const json = (await res.json()) as ShellData;
        if (cancelled) return;
        setShell(json);
        let picked = "";
        try { picked = window.localStorage.getItem("actus-entity-choice") || ""; } catch { /* private mode */ }
        setEntity(json.businesses.some((b) => b.tag === picked) ? picked : json.defaultEntity);
      })
      .catch(() => { if (!cancelled) setSignedOut(true); });
    return () => { cancelled = true; };
  }, []);

  const tools = TOOLS.filter((t) => !t.governed || !hidden[t.key]);
  const tabs = shell ? shell.tabs.filter((t) => t.entity === entity) : [];

  function switchBusiness(tag: string) {
    try { window.localStorage.setItem("actus-entity-choice", tag); } catch { /* private mode */ }
    window.location.reload();
  }

  async function signOut() {
    try { await fetch("/api/auth/logout", { method: "POST" }); } catch { /* still leave */ }
    window.location.href = "/erp";
  }

  return (
    <div className={styles.shell}>
      <aside className={styles.sidebar} aria-label="Workspace navigation" data-app-sidebar>
        <a className={styles.brand} href="/erp">Actus</a>
        {signedOut ? (
          <nav className={styles.nav} aria-label="Account">
            <a className={styles.link} href="/erp">Sign in</a>
          </nav>
        ) : (
          <>
            {shell && shell.businesses.length ? (
              <label className={styles.business}>
                <span className={styles.sectionTitle}>Business</span>
                <select
                  aria-label="Business"
                  value={entity}
                  onChange={(e) => switchBusiness(e.target.value)}
                  className={styles.businessSelect}
                >
                  {shell.businesses.map((b) => (
                    <option key={b.tag} value={b.tag}>{b.name}</option>
                  ))}
                </select>
              </label>
            ) : null}
            <nav className={styles.nav} aria-label="Modules">
              {MODULES.map((m) => (
                <a key={m.id} className={styles.link} href={`/erp#/${m.id}`}>
                  <span className={styles.ic}><Icon d={MODULE_ICONS[m.id] ?? "M4 4h16v16H4z"} /></span>
                  <span>{m.label}</span>
                </a>
              ))}
              {tabs.map((t) => (
                <a key={t.id} className={styles.link} href={`/erp#/custom/${t.id}`}>
                  <span className={styles.ic}>
                    {t.icon.startsWith("emoji:") ? <span aria-hidden="true">{t.icon.slice(6)}</span> : <Icon d="M4 4h16v16H4z" />}
                  </span>
                  <span>{t.label}</span>
                </a>
              ))}
              <a className={styles.link} href="/erp#/add-tab">
                <span className={styles.ic}><Icon d="M12 5v14M5 12h14" /></span>
                <span>Add a tab</span>
              </a>
            </nav>
            <nav className={styles.nav + " " + styles.bottom} aria-label="Library and account">
              <a className={styles.link} href="/erp#/workflows/sop-library-and-knowledge-base">
                <span className={styles.ic}><Icon d="M2 7a2 2 0 0 1 2-2h4l2 2h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2Z" /></span>
                <span>Library</span>
              </a>
              <a className={styles.link} href="/erp#/meetings">
                <span className={styles.ic}><Icon d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Zm7 10a7 7 0 0 1-14 0m7 7v3" /></span>
                <span>Meetings</span>
              </a>
              <a className={styles.link} href="/erp#/reporting/my-day">
                <span className={styles.ic}><Icon d="M9 11l3 3L22 4M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11" /></span>
                <span>My Tasks</span>
              </a>
              <a className={styles.link} href="/erp#/account/customization">
                <span className={styles.ic}><Icon d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6" /></span>
                <span>Add or hide tabs</span>
              </a>
              <div className={styles.sep} aria-hidden="true" />
              {shell ? (
                <div className={styles.accountWrap}>
                  <button
                    type="button"
                    className={styles.link + " " + styles.accountBtn}
                    aria-haspopup="menu"
                    aria-expanded={menuOpen}
                    onClick={() => setMenuOpen((v) => !v)}
                  >
                    <span className={styles.avatar} aria-hidden="true">{initials(shell.user.name)}</span>
                    <span>{shell.user.name}</span>
                  </button>
                  {menuOpen ? (
                    <div className={styles.menu} role="menu">
                      {ACCOUNT_LINKS.map((l) => (
                        <a key={l.label} className={styles.menuItem} href={l.href}>{l.label}</a>
                      ))}
                      {tools.map((t) => (
                        <a
                          key={t.key}
                          className={styles.menuItem + (active === t.key ? " " + styles.active : "")}
                          href={t.href}
                          aria-current={active === t.key ? "page" : undefined}
                        >
                          {t.label}
                        </a>
                      ))}
                      <button type="button" className={styles.menuItem} onClick={signOut}>Sign out</button>
                    </div>
                  ) : null}
                </div>
              ) : null}
            </nav>
          </>
        )}
      </aside>
      <div className={styles.content}>{children}</div>
    </div>
  );
}
