"use client";
// The one ERP shell markup (Dec 15, 2026). CrmApp and every
// standalone route render this exact component, and crm-app.js
// renders the sidebar, second column, switcher, and account into
// the same containers with the same CSS. No lookalike sidebar.
import type { RefObject } from "react";
import ChatWidget from "@/components/ChatWidget";

export default function ErpShell({ appRef, versionLabel }: { appRef?: RefObject<HTMLDivElement | null>; versionLabel: string }) {
  return (
    <>
      <div className="app" id="app" ref={appRef}>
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
            <button className="menu-btn" id="menuBtn" type="button" aria-controls="sidebar subSidebar" aria-expanded="false" aria-label="Open navigation">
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
            <span className="mock-tag">{versionLabel}</span>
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

      {/* Floating chatbot widget (Dec 18, 2026 collect item 3):
          bottom right of the whole ERP, admin toggled in AI
          settings, model picker inside. It renders nothing until
          a chatbot AI is connected and the switch is on. */}
      <ChatWidget />

      <div className="toast" id="toast" role="status">
        <span id="toastText"></span>
        <button type="button" className="toast-close" id="toastClose" aria-label="Dismiss notification">
          ×
        </button>
      </div>
    </>
  );
}
