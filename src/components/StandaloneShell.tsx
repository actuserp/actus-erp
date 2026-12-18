"use client";
// Standalone routes inside the exact main ERP shell (Dec 15, 2026).
// Brendan: the sidebar stays the same the whole time, and a
// lookalike is not wanted. This component renders ErpShell, the
// same markup CrmApp renders, imports the same crm.css, and boots
// crm-app.js in external-page mode so the business switcher, rail
// icons and order, second column, custom tabs, Library, Meetings,
// My Tasks, Add or hide tabs, and account are the ERP's own.
// Only the content in #pageInner changes. Signed out, no shell
// data loads: brand, sign-in link, and the page content only.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import ErpShell from "@/app/erp/ErpShell";
import { initCrmApp } from "@/app/erp/crm-app";
import { fetchSession, type AuthSession } from "@/app/erp/auth";
import versionInfo from "@/lib/version.json";
import "@/app/erp/crm.css";

export type StandalonePageKey =
  | "drive"
  | "ai"
  | "constraints"
  | "usage"
  | "backup"
  | "audit"
  | "health"
  | "visibility"
  | "onboarding"
  | "waitlist"
  | "templates"
  | "widgets"
  | "website-admin"
  | "website-preview"
  | "hosted-lab";

function versionLabel(): string {
  const v = versionInfo as { version?: string; buildDate?: string; commit?: string };
  if (!v || !v.version || !v.commit) return "v0.1.0 · dev build";
  const date = v.buildDate
    ? new Date(v.buildDate + "T00:00:00Z").toLocaleDateString("en-US", {
        month: "short",
        day: "numeric",
        year: "numeric",
        timeZone: "UTC",
      })
    : "";
  return `v${v.version}${date ? " · " + date : ""} · ${v.commit}`;
}

export default function StandaloneShell({ active, children }: { active: StandalonePageKey; children: ReactNode }) {
  const appRef = useRef<HTMLDivElement>(null);
  const [session, setSession] = useState<AuthSession | null | undefined>(undefined);
  const [pageHost, setPageHost] = useState<HTMLElement | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let cancelled = false;
    fetchSession()
      .then(({ session: s }) => { if (!cancelled) setSession(s); })
      .catch(() => { if (!cancelled) setSession(null); });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (!session) return;
    const root = appRef.current;
    if (!root || root.dataset.crmInit === "1") return;
    root.dataset.crmInit = "1";
    let cancelled = false;
    setFailed(false);
    Promise.all([
      fetch("/api/state").then((r) => (r.ok ? r.json() : Promise.reject(new Error("state")))),
      fetch("/api/maps").then((r) => (r.ok ? r.json() : { maps: {} })),
    ])
      .then(([state, maps]) => {
        if (cancelled) return;
        initCrmApp({ ...state, maps: maps.maps || {}, version: versionInfo }, session, { externalPage: active });
        setPageHost(document.getElementById("pageInner"));
      })
      .catch(() => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; root.dataset.crmInit = ""; };
  }, [session, active]);

  if (failed) return (
    <main role="alert">
      <p>Could not load the ERP sidebar. Your page is still available after reconnecting.</p>
      <button onClick={() => window.location.reload()}>Retry</button>{" "}
      <a href="/erp">Back to ERP</a>
    </main>
  );
  if (session === null) {
    return (
      <div>
        <header style={{ display: "flex", gap: 16, alignItems: "center", padding: "14px 20px" }}>
          <a href="/erp" style={{ fontWeight: 700, color: "inherit", textDecoration: "none" }}>Actus</a>
          <a href="/erp">Sign in</a>
        </header>
        <div>{children}</div>
      </div>
    );
  }

  return (
    <>
      <ErpShell appRef={appRef} versionLabel={versionLabel()} />
      {pageHost ? createPortal(children, pageHost) : null}
    </>
  );
}
