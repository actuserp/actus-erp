"use client";

import { useEffect, useRef, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { initCrmApp } from "./crm-app";
import versionInfo from "../../lib/version.json";
import WebsiteEditor, { type WebsiteEditorProps } from "../../components/website/WebsiteEditor";
import "../../components/website/website-editor.css";
import AuthScreen from "./AuthScreen";
import { resolveAuthGate, type AuthSession, type GateResult } from "./auth";

// Website editor bridge (V1): the ERP shell is vanilla JS (crm-app.js)
// and owns #pageInner, so the Puck editor mounts as a separate React
// root into the container crm-app.js renders for it. renderWebsiteEditor
// calls __actusMountWebsiteEditor with the page, jobs, and versions;
// renderPage unmounts when navigating away so no stale root survives.
let websiteEditorRoot: Root | null = null;
if (typeof window !== "undefined") {
  const w = window as unknown as {
    __actusMountWebsiteEditor?: (el: HTMLElement, props: WebsiteEditorProps) => void;
    __actusUnmountWebsiteEditor?: () => void;
  };
  w.__actusMountWebsiteEditor = (el, props) => {
    if (websiteEditorRoot) {
      websiteEditorRoot.unmount();
      websiteEditorRoot = null;
    }
    websiteEditorRoot = createRoot(el);
    websiteEditorRoot.render(<WebsiteEditor {...props} />);
  };
  w.__actusUnmountWebsiteEditor = () => {
    if (websiteEditorRoot) {
      websiteEditorRoot.unmount();
      websiteEditorRoot = null;
    }
  };
}

// Version pill for the topbar, from generated src/lib/version.json
// (scripts/write-version.mjs, run by the "prebuild" script). Falls back
// to the dev-build label when the file has no usable fields.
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

// AUTH GATE (login preview): the first-run setup screen names the
// default Admin from the seeded users table, so it reads as a person,
// not a placeholder. initialData.seed is {"users:users": {cols, rows}}
// with rows as arrays whose second cell is the name and third the role.
function defaultAdminName(initialData: Record<string, unknown>): string {
  try {
    const seed = initialData.seed as Record<string, { rows?: unknown[][] }>;
    const rows = seed?.["users:users"]?.rows ?? [];
    const admin = rows.find((r) => r[2] === "Admin");
    const first = admin ?? rows[0];
    if (first && typeof first[1] === "string" && first[1]) return first[1];
  } catch {
    /* fall through to the generic label */
  }
  return "the default admin";
}

// The app shell, reproduced from the Actus CRM mockup with the same ids the
// app code binds to. The mockup's JavaScript renders into the empty
// containers (moduleNav, sideBottom, subSidebar, crumb, pageInner) and owns
// everything below them, so React never re-renders those subtrees.
//
// AUTH GATE: the shell only mounts once the session check passes.
// Before that the user sees the login screen (no session) or the
// first-run setup screen (no credentials exist yet). The session is
// passed into initCrmApp so the client knows who is signed in; the
// session cookie keeps the user signed in across page loads.
export default function CrmApp({ initialData }: { initialData: Record<string, unknown> }) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [gate, setGate] = useState<GateResult>({ kind: "checking" });
  const [gateRun, setGateRun] = useState(0);

  useEffect(() => {
    let cancelled = false;
    resolveAuthGate().then((g) => {
      if (!cancelled) setGate(g);
    });
    return () => {
      cancelled = true;
    };
  }, [gateRun]);

  const session: AuthSession | null = gate.kind === "ready" ? gate.session : null;

  useEffect(() => {
    if (!session) return;
    const root = rootRef.current;
    if (!root || root.dataset.crmInit === "1") return;
    root.dataset.crmInit = "1";
    // Batch A P0: the signed-out page carries no business payload.
    // Once signed in, load the company-scoped boot payload and maps
    // from the session-gated API routes, then start the shell.
    if ((initialData as { signedOut?: boolean }).signedOut) {
      Promise.all([
        fetch("/api/state").then((r) => (r.ok ? r.json() : Promise.reject(new Error("state")))),
        fetch("/api/maps").then((r) => (r.ok ? r.json() : { maps: {} })),
      ])
        .then(([state, maps]) => {
          initCrmApp({ ...state, maps: maps.maps || {}, version: initialData.version }, session);
        })
        .catch(() => {
          root.dataset.crmInit = "";
          setGateRun((n) => n + 1);
        });
      return;
    }
    initCrmApp(initialData, session);
    // The guard above keeps React StrictMode's dev double-effect from
    // initializing (and double-binding every listener) twice.
  }, [session, initialData]);

  if (gate.kind === "checking") {
    return (
      <div className="auth-screen">
        <div className="auth-card">
          <div className="auth-brand">Actus</div>
          <p className="auth-sub">Checking your sign-in…</p>
        </div>
      </div>
    );
  }

  if (gate.kind === "unreachable") {
    return (
      <div className="auth-screen">
        <div className="auth-card">
          <div className="auth-brand">Actus</div>
          <h1 className="auth-title">Actus is not responding</h1>
          <p className="auth-sub">
            The app could not reach the server on this computer. If Actus is still starting up, wait a moment and try
            again.
          </p>
          <button type="button" className="btn btn-primary auth-submit" onClick={() => setGateRun((n) => n + 1)}>
            Try again
          </button>
        </div>
      </div>
    );
  }

  if (gate.kind === "setup" || gate.kind === "login") {
    return (
      <AuthScreen
        mode={gate.kind}
        defaultAdminName={defaultAdminName(initialData)}
        onAuthed={(s) => setGate({ kind: "ready", session: s })}
        onRetry={() => setGateRun((n) => n + 1)}
      />
    );
  }

  return (
    <>
      <div className="app" id="app" ref={rootRef}>
        <div className="side-scrim" id="sideScrim"></div>

        <aside className="sidebar" id="sidebar" aria-label="Workspace navigation">
          {/* MULTI-ENTITY (Part 3): the entity switcher, at the top of the
              sidebar like Notion's workspace switcher. Rendered by
              crm-app.js into #entitySwitcher: one login, pick the active
              entity, new records default to it, and the current entity
              is always visible here. */}
          <div className="entity-switcher" id="entitySwitcher" aria-label="Active entity"></div>
          <nav className="side-section" aria-label="Modules">
            <div id="moduleNav"></div>
          </nav>

          {/* The sidebar foot is rendered by crm-app.js into #sideBottom:
              Library (with Meetings nested under it), Meetings, My Tasks,
              and the account button (initials circle, opening the account
              menu with Account, Settings, Help, What's new, and the
              standalone pages). See renderSideBottom. */}
          <div className="side-foot">
            <div id="sideBottom"></div>
          </div>
        </aside>

        <aside className="subsidebar" id="subSidebar" aria-label="Module pages"></aside>

        <div className="main">
          <div className="topbar">
            <button className="menu-btn" id="menuBtn" type="button" aria-label="Open navigation">
              <svg
                width="18"
                height="18"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
              >
                <line x1="4" y1="7" x2="20" y2="7" />
                <line x1="4" y1="12" x2="20" y2="12" />
                <line x1="4" y1="17" x2="20" y2="17" />
              </svg>
            </button>
            {/* PAGE BACK (Stream 3): one-click return to the previous
                view, driven by the in-app history stack in crm-app.js.
                Disabled until there is a previous view to go back to. */}
            <button className="page-back-btn" id="pageBackBtn" type="button" aria-label="Back to previous page" disabled>
              ← Back
            </button>
            <div className="crumb" id="crumb"></div>
            {/* GLOBAL SEARCH: the input is rendered by crm-app.js into
                #topSearch (renderTopSearch), like #crumb: the shell owns
                the client-side record data, so search runs over it. */}
            <div className="top-search" id="topSearch"></div>
            <div className="spacer"></div>
            <span className="mock-tag">{versionLabel()}</span>
          </div>

          {/* VIEW AS (f73): the admin preview banner. crm-app.js fills
              #previewBanner while an admin previews as another user; it
              is empty and hidden otherwise. It sits above the page so it
              is visible on every screen while previewing. */}
          <div className="preview-banner" id="previewBanner" style={{ display: "none" }}></div>

          <div className="page">
            <div className="page-inner" id="pageInner"></div>
          </div>
        </div>
      </div>

      <div className="scrim" id="scrim"></div>
      <aside className="panel" id="panel" aria-label="Record details">
        <div className="panel-head">
          <button className="panel-back" id="panelBack" type="button" aria-label="Back to previous record" style={{ display: "none" }}>
            ← Back
          </button>
          <span className="ph-lbl" id="panelKind">
            Record
          </span>
          <button className="panel-close" id="panelClose" type="button" aria-label="Close details">
            ✕
          </button>
        </div>
        <div className="panel-body" id="panelBody"></div>
        <div className="panel-actions">
          <button className="btn btn-danger" id="panelDelete" type="button">
            Delete record
          </button>
          <span style={{ flex: 1 }}></span>
          <button className="btn" id="panelDone" type="button">
            Done
          </button>
        </div>
      </aside>

      <div className="popover" id="popover" style={{ display: "none" }} role="menu"></div>
      <div className="modal-scrim" id="modalScrim">
        <div className="modal-card" role="dialog" aria-modal="true" aria-labelledby="modalTitle">
          <h2 id="modalTitle">Edit</h2>
          <p className="m-sub" id="modalSub"></p>
          <div id="modalBody"></div>
          <div className="m-actions">
            <button type="button" className="btn" id="modalCancel">
              Cancel
            </button>
            <button type="button" className="btn btn-primary" id="modalSave">
              Save
            </button>
          </div>
        </div>
      </div>

      <div className="toast" id="toast" role="status">
        <span id="toastText"></span>
        <button type="button" className="toast-close" id="toastClose" aria-label="Dismiss notification">
          ×
        </button>
      </div>
    </>
  );
}
