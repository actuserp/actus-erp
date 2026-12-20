// Constraints loading state (Dec 19, 2026 audit item 4). Next
// streams this fallback first, inside the exact ERP shell markup
// (ErpShell, the same component CrmApp and StandaloneShell render),
// so the route never opens as a blank white page with dead nav.
// The status card sits in the content area, does not cover the
// sidebar or top bar, and its Back link works before any data
// loads. The page itself keeps the same status visible until the
// shell has booted and the analysis has answered.
import ErpShell from "@/app/erp/ErpShell";
import versionInfo from "@/lib/version.json";
import "@/app/erp/crm.css";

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

export default function ConstraintsLoading() {
  return (
    <>
      <ErpShell versionLabel={versionLabel()} />
      <div
        role="status"
        aria-live="polite"
        style={{
          position: "fixed",
          left: "50%",
          bottom: 24,
          transform: "translateX(-50%)",
          zIndex: 55,
          display: "flex",
          gap: "0.75rem",
          alignItems: "center",
          maxWidth: "min(560px, calc(100vw - 32px))",
          padding: "0.75rem 1rem",
          border: "1px solid #d1d5db",
          borderRadius: 10,
          background: "#fff",
          color: "#111827",
          boxShadow: "0 12px 32px rgba(30, 28, 20, 0.16)",
          fontFamily: "system-ui",
        }}
      >
        <a href="/erp">← Back to ERP</a>
        <span>
          <strong>Constraints.</strong> Checking the business data…
        </span>
      </div>
    </>
  );
}
