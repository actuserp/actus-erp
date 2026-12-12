// System health page (v1, Dec 9, 2026). Admin only, read-only.
// Fetches the report from GET /api/health and renders one row per
// check: pass/fail plus one line of detail. The Recheck button fetches
// it again. The page itself holds no data: without an admin session
// the API answers 401/403 and the page shows the sign-in message
// instead. No background-jobs or social-integrations rows in v1 (they
// need a definition of "healthy" first).
"use client";

import { Suspense, useCallback, useEffect, useState } from "react";
import StandaloneShell from "@/components/StandaloneShell";

type HealthCheck = { id: string; label: string; status: "pass" | "fail"; detail: string };
type HealthReport = { ok: boolean; checkedAt: string; checks: HealthCheck[]; versionLabel?: string };

function HealthInner() {
  const [report, setReport] = useState<HealthReport | null>(null);
  const [error, setError] = useState("");
  const [checking, setChecking] = useState(false);

  const recheck = useCallback(async () => {
    setChecking(true);
    setError("");
    try {
      const res = await fetch("/api/health");
      const body = (await res.json()) as HealthReport & { error?: string };
      if (!res.ok) {
        setReport(null);
        setError(body.error ?? `Health check failed (HTTP ${res.status}).`);
        return;
      }
      setReport(body);
    } catch {
      setReport(null);
      setError("Could not reach the health check. Is the app running?");
    } finally {
      setChecking(false);
    }
  }, []);

  useEffect(() => {
    recheck();
  }, [recheck]);

  const failed = report ? report.checks.filter((c) => c.status === "fail").length : 0;

  return (
    <main style={{ fontFamily: "system-ui", maxWidth: 960, margin: "2rem auto", padding: "0 1rem" }}>
      <h1>System health</h1>
      <p>
        One row per check: pass or fail, plus one line of detail. This page only reports; it never
        migrates, seeds, or repairs anything.
      </p>
      <p>
        <button onClick={recheck} disabled={checking}>
          {checking ? "Checking…" : "Recheck"}
        </button>{" "}
        {report ? (
          <span>
            {report.ok
              ? "All 6 checks passed."
              : `${failed} of ${report.checks.length} checks failed.`}{" "}
            Checked {new Date(report.checkedAt).toLocaleString()}.
            {report.versionLabel ? ` Build ${report.versionLabel}.` : ""}
          </span>
        ) : null}
      </p>
      {error ? (
        <p style={{ background: "#fef2f2", border: "1px solid #fecaca", padding: "0.75rem", borderRadius: 8 }}>
          {error} Sign in as an admin to view system health.
        </p>
      ) : null}
      {!report && !error ? <p>{checking ? "Checking..." : "No health report yet. Use Recheck."}</p> : null}
      {report ? (
        <table style={{ width: "100%", borderCollapse: "collapse" }}>
          <thead>
            <tr>
              <th style={{ textAlign: "left", borderBottom: "1px solid #e5e7eb", padding: "0.5rem" }}>Status</th>
              <th style={{ textAlign: "left", borderBottom: "1px solid #e5e7eb", padding: "0.5rem" }}>Check</th>
              <th style={{ textAlign: "left", borderBottom: "1px solid #e5e7eb", padding: "0.5rem" }}>Detail</th>
            </tr>
          </thead>
          <tbody>
            {report.checks.map((c) => (
              <tr key={c.id}>
                <td style={{ borderBottom: "1px solid #e5e7eb", padding: "0.5rem", whiteSpace: "nowrap" }}>
                  <span
                    style={{
                      display: "inline-block",
                      padding: "0.1rem 0.5rem",
                      borderRadius: 999,
                      fontSize: "0.85rem",
                      fontWeight: 600,
                      color: "#fff",
                      background: c.status === "pass" ? "#16a34a" : "#dc2626",
                    }}
                  >
                    {c.status === "pass" ? "Pass" : "Fail"}
                  </span>
                </td>
                <td style={{ borderBottom: "1px solid #e5e7eb", padding: "0.5rem", fontWeight: 600 }}>{c.label}</td>
                <td style={{ borderBottom: "1px solid #e5e7eb", padding: "0.5rem" }}>{c.detail}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
    </main>
  );
}

export default function HealthPage() {
  return (
    <StandaloneShell active="health">
      <Suspense>
        <HealthInner />
      </Suspense>
    </StandaloneShell>
  );
}
