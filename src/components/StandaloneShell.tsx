// Standalone shell (Dec 11, 2026, Batch 3). Every page in Actus shows
// the left sidebar: the eight standalone pages (/ai, /constraints,
// /usage, /backup, /audit, /health, /settings/visibility,
// /onboarding) used to be bare pages with only a row of cross-links.
// This shell gives them the same navigation as the app: the workspace
// modules (deep links into /erp by hash route), the standalone tools,
// and the account pages. It is a client component so the client
// standalone pages can render it directly; the module list mirrors
// seed-data/modules.json (tests pin the two together).
//
// The tool links respect the visibility settings: the shell fetches
// the batch visibility answer once and hides a governed page the
// setting hides. Visible until the answer arrives: no setting means
// visible, and a failed fetch keeps the default, so a page is never
// hidden by accident. The pages themselves enforce the setting
// server-side too.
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
  | "waitlist";

// The 13 workspace modules, in rail order, mirroring
// seed-data/modules.json. The link is the /erp hash route for the
// module overview; CRM lands on Deals, the CRM home.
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

// The standalone tools. Every one is governed by the visibility
// settings except Visibility settings itself: the settings page is
// admin-only and is never governed, so the owner can always reach it.
const TOOLS: { key: StandalonePageKey; label: string; href: string; governed: boolean }[] = [
  { key: "ai", label: "AI", href: "/ai", governed: true },
  { key: "constraints", label: "Constraints", href: "/constraints", governed: true },
  { key: "usage", label: "Usage", href: "/usage", governed: true },
  { key: "backup", label: "Backups", href: "/backup", governed: true },
  { key: "audit", label: "Audit log", href: "/audit", governed: true },
  { key: "health", label: "System health", href: "/health", governed: true },
  { key: "visibility", label: "Visibility settings", href: "/settings/visibility", governed: false },
  // Company setup is the signed-in resume entry for onboarding. It
  // opens the wizard at the saved step, or the summary once setup
  // is complete. The page itself checks sign-in and role.
  { key: "onboarding", label: "Company setup", href: "/onboarding", governed: false },
  // Waitlist signups from the public page. Admin only; the page
  // itself checks sign-in and role.
  { key: "waitlist", label: "Waitlist", href: "/waitlist", governed: false },
];

const ACCOUNT_LINKS: { label: string; href: string }[] = [
  { label: "Account", href: "/erp#/account" },
  { label: "Settings", href: "/erp#/settings" },
  { label: "Help", href: "/erp#/help" },
  { label: "What\u2019s new", href: "/erp#/whats-new" },
];

export default function StandaloneShell({ active, children }: { active: StandalonePageKey; children: ReactNode }) {
  const [hidden, setHidden] = useState<Record<string, boolean>>({});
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
      .catch(() => {
        /* keep the default: visible */
      });
    return () => {
      cancelled = true;
    };
  }, []);
  const tools = TOOLS.filter((t) => !t.governed || !hidden[t.key]);
  return (
    <div className={styles.shell}>
      <aside className={styles.sidebar} aria-label="Workspace navigation">
        <a className={styles.brand} href="/erp">
          Actus
        </a>
        <a className={styles.back} href="/erp">
          &larr; Back to the app
        </a>
        <nav className={styles.nav} aria-label="Modules">
          <div className={styles.sectionTitle}>Workspace</div>
          {MODULES.map((m) => (
            <a key={m.id} className={styles.link} href={`/erp#/${m.id}`}>
              {m.label}
            </a>
          ))}
        </nav>
        <nav className={styles.nav} aria-label="Tools">
          <div className={styles.sectionTitle}>Tools</div>
          {tools.map((t) => (
            <a
              key={t.key}
              className={styles.link + (active === t.key ? " " + styles.active : "")}
              href={t.href}
              aria-current={active === t.key ? "page" : undefined}
            >
              {t.label}
            </a>
          ))}
        </nav>
        <nav className={styles.nav} aria-label="Account">
          <div className={styles.sectionTitle}>Account</div>
          {ACCOUNT_LINKS.map((l) => (
            <a key={l.label} className={styles.link} href={l.href}>
              {l.label}
            </a>
          ))}
        </nav>
      </aside>
      <div className={styles.content}>{children}</div>
    </div>
  );
}
