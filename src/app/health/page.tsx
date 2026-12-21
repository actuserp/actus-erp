// System health and doctor page. Admin only. Health checks are read-only; doctor repair preview is read-only and repair runs only after named confirmation.
// Fetches the report from GET /api/health and renders one row per
// check: pass/fail plus one line of detail. The Recheck button fetches
// it again. The page itself holds no data: without an admin session
// the API answers 401/403 and the page shows the sign-in message
// instead. No background-jobs or social-integrations rows in v1 (they
// need a definition of "healthy" first).
"use client";

import { Suspense, useCallback, useEffect, useState } from "react";
import StandaloneShell from "@/components/StandaloneShell";
import { useConfirm } from "@/components/ConfirmModal";
import { guardedFetch } from "@/lib/preview-guard"; // A01: preview never writes

type HealthCheck = { id: string; label: string; status: "pass" | "warn" | "fail"; detail: string };
type HealthReport = { ok: boolean; checkedAt: string; checks: HealthCheck[]; versionLabel?: string; refunds?: {pending:number;closed:number} | null };
type Changeset = { id: string; siteId: string; createdAt: string; converted: number; created: number; designCaptured: boolean };
type BackupGate = { satisfied: boolean; reason: string; latestBackup: { name: string; when: string } | null };
type RestorePreview = { changeset: Changeset; plan: { lines: string[]; conflicts: { id: string; slug: string; reason: string }[] }; restoreHash?: string; backupGate?: BackupGate };
type RepairReport = { ok: boolean; preview: boolean; previewToken?: string; previewHash?: string; backupGate?: BackupGate; changed: boolean; warnings: string[]; remaining?: string[]; items: string[]; counts: { items: number; websitePagesRescoped: number; keptDatabases: number }; summary: string; error?: string };

function HealthInner() {
  const { confirm, confirmModal } = useConfirm();
  const [report, setReport] = useState<HealthReport | null>(null);
  const [error, setError] = useState("");
  const [checking, setChecking] = useState(false);
  const [repair, setRepair] = useState<RepairReport | null>(null);
  const [repairBusy, setRepairBusy] = useState(false);
  const [repairError, setRepairError] = useState("");
  const [repairResult, setRepairResult] = useState<RepairReport | null>(null);
  const [changesets, setChangesets] = useState<Changeset[]>([]);
  const [restorePreview, setRestorePreview] = useState<RestorePreview | null>(null);
  const [restoreNote, setRestoreNote] = useState("");

  const recheck = useCallback(async () => {
    setChecking(true);
    setError("");
    try {
      const res = await guardedFetch("/api/health");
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

  const previewRepair = useCallback(async () => {
    setRepairBusy(true); setRepairError("");
    try {
      const res = await guardedFetch("/api/data-repair", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ preview: true }) });
      const body = (await res.json()) as RepairReport;
      if (!res.ok) { setRepair(null); setRepairError(body.error ?? `Repair preview failed (HTTP ${res.status}).`); return; }
      setRepair(body);
    } catch { setRepairError("Could not reach the doctor repair preview."); }
    finally { setRepairBusy(false); }
  }, []);

  const loadChangesets = useCallback(async () => {
    try {
      const res = await guardedFetch("/api/data-repair", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ listChangesets: true }) });
      const body = (await res.json()) as { changesets?: Changeset[] };
      if (res.ok && body.changesets) setChangesets(body.changesets);
    } catch { /* rollback list is best effort */ }
  }, []);

  const runRepair = useCallback(async () => {
    if (!repair?.changed || repair.items.length === 0) return;
    if (!repair.backupGate?.satisfied) {
      setRepairError(repair.backupGate?.reason ?? "Download a fresh backup first, then refresh the Doctor preview.");
      return;
    }
    if (!(await confirm({
      title: `Run doctor repair ${repair.previewHash ?? ""} for these ${repair.items.length} item(s)?`,
      body: `Exactly these previewed items will run under preview ${repair.previewHash ?? "(unnamed)"}. ${repair.backupGate.reason} Confirming also confirms that backup. If the data changed since the preview, the repair stops and asks for a fresh preview.`,
      items: repair.items,
      confirmLabel: "Run repair",
    }))) return;
    setRepairBusy(true); setRepairError(""); setRepairResult(null);
    try {
      const res = await guardedFetch("/api/data-repair", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ preview: false, previewToken: repair.previewToken, previewHash: repair.previewHash, backupConfirmed: true }) });
      const body = (await res.json()) as RepairReport;
      if (!res.ok) { if (res.status === 409) await previewRepair(); setRepairError(body.error ?? `Repair failed (HTTP ${res.status}).`); return; }
      setRepairResult(body);
      await previewRepair();
      await recheck();
      await loadChangesets();
    } catch { setRepairError("Could not run the doctor repair."); }
    finally { setRepairBusy(false); }
  }, [repair, previewRepair, recheck, confirm, loadChangesets]);

  const previewRestore = useCallback(async (id: string) => {
    setRestoreNote("");
    try {
      const res = await guardedFetch("/api/data-repair", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ restorePreview: id }) });
      const body = (await res.json()) as RestorePreview & { error?: string };
      if (!res.ok) { setRestoreNote(body.error ?? "Restore preview failed."); return; }
      setRestorePreview(body);
    } catch { setRestoreNote("Could not reach the restore preview."); }
  }, []);

  const runRestore = useCallback(async () => {
    if (!restorePreview) return;
    if (!restorePreview.backupGate?.satisfied) {
      setRestoreNote(restorePreview.backupGate?.reason ?? "Download a fresh backup first, then preview the restore again.");
      return;
    }
    if (!(await confirm({
      title: `Restore conversion ${restorePreview.changeset.id} (${restorePreview.restoreHash ?? "unnamed preview"})?`,
      body: `Exactly these previewed restores will run. ${restorePreview.backupGate.reason} Confirming also confirms that backup. Rows edited after conversion conflict and are refused, never overwritten.`,
      items: restorePreview.plan.lines,
      confirmLabel: "Restore conversion",
    }))) return;
    try {
      const res = await guardedFetch("/api/data-repair", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ restoreChangesetId: restorePreview.changeset.id, restoreHash: restorePreview.restoreHash, backupConfirmed: true }) });
      const body = (await res.json()) as { restored?: number; deleted?: number; conflicts?: unknown[]; error?: string };
      if (!res.ok) { setRestoreNote(body.error ?? "Restore failed."); return; }
      setRestoreNote(`Restored ${body.restored ?? 0} page(s), deleted ${body.deleted ?? 0} created draft(s), ${body.conflicts?.length ?? 0} conflict(s) refused.`);
      setRestorePreview(null);
      await loadChangesets();
      await previewRepair();
    } catch { setRestoreNote("Could not run the restore."); }
  }, [restorePreview, confirm, loadChangesets, previewRepair]);

  useEffect(() => {
    recheck();
    previewRepair();
    loadChangesets();
  }, [recheck, previewRepair, loadChangesets]);

  const failed = report ? report.checks.filter((c) => c.status === "fail").length : 0;
  const warned = report ? report.checks.filter((c) => c.status === "warn").length : 0;

  return (
    <main style={{ fontFamily: "system-ui", maxWidth: 960, margin: "2rem auto", padding: "0 1rem" }}>
      {confirmModal}
      <h1>System health</h1>
      <p>Health checks report only. The Doctor section below previews exact repair items first. Nothing repairs until an admin confirms the named items.</p>
      <p>
        Counting rule: health counts the whole install, across every business. The business picker shows only
        businesses you can access, and the Entities table shows the active business only, so those numbers
        differ by design. Each label names its scope.
      </p>
      <p>
        <button onClick={recheck} disabled={checking}>
          {checking ? "Checking…" : "Recheck"}
        </button>{" "}
        {report ? (
          <span>
            {report.ok
              ? "All 6 checks passed."
              : `${failed} of ${report.checks.length} checks failed, ${warned} with a warning.`}{" "}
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
      {report && !report.refunds ? <p role="status">Refund queue unavailable. Check the database migrations.</p> : null}
      {report?.refunds?.pending ? (
        <p role="status">Stripe refunds awaiting reconciliation across this installation: {report.refunds.pending}.
          {" "}{report.refunds.closed} require accounting review for a closed period.
          {" "}Check the scheduled automation log and compare the original invoices with Stripe before taking action.</p>
      ) : null}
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
                      background: c.status === "pass" ? "#16a34a" : c.status === "warn" ? "#b45309" : "#dc2626",
                    }}
                  >
                    {c.status === "pass" ? "Pass" : c.status === "warn" ? "Warn" : "Fail"}
                  </span>
                </td>
                <td style={{ borderBottom: "1px solid #e5e7eb", padding: "0.5rem", fontWeight: 600 }}>{c.label}</td>
                <td style={{ borderBottom: "1px solid #e5e7eb", padding: "0.5rem" }}>{c.detail}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
      <section aria-labelledby="doctor-heading" style={{ marginTop: "2rem", borderTop: "1px solid #e5e7eb", paddingTop: "1rem" }}>
        <h2 id="doctor-heading">Doctor</h2>
        <p>Repair preview is read-only. Review every exact item, then run repair only if the list is right.</p>
        <p>
          <button onClick={previewRepair} disabled={repairBusy}>{repairBusy ? "Working…" : "Refresh repair preview"}</button>{" "}
          <button onClick={runRepair} disabled={repairBusy || !repair?.changed || repair.items.length === 0}>Run repair</button>
        </p>
        {repairError ? <p style={{ background: "#fef2f2", border: "1px solid #fecaca", padding: "0.75rem", borderRadius: 8 }}>{repairError}</p> : null}
        {repairResult ? <p><strong>Last repair result:</strong> {repairResult.summary} {repairResult.remaining?.length === 0 && "The second preview is empty."}</p> : null}
        {repair ? (
          <div>
            <p><strong>{repair.preview ? "Repair preview" : "Repair result"} {repair.previewHash ?? ""}:</strong> {repair.counts.items} item(s), {repair.counts.websitePagesRescoped} website page/site move(s), {repair.counts.keptDatabases} kept database(s) left in place.</p>
            {repair.backupGate ? <p>{repair.backupGate.satisfied ? "Backup gate: " : "Backup needed: "}{repair.backupGate.reason}</p> : null}
            {repair.items.length ? <ul>{repair.items.map((item) => <li key={item}>{item}</li>)}</ul> : <p>Nothing to repair.</p>}
            {repair.warnings?.length ? <><strong>Warnings · left untouched</strong><ul>{repair.warnings.map(w => <li key={w}>{w}</li>)}</ul></> : null}
            <p>{repair.summary}</p>
          </div>
        ) : <p>{repairBusy ? "Loading repair preview..." : "No repair preview yet."}</p>}
      </section>
      <section aria-labelledby="rollback-heading" style={{ marginTop: "2rem", borderTop: "1px solid #e5e7eb", paddingTop: "1rem" }}>
        <h2 id="rollback-heading">Conversion rollback</h2>
        <p>Each Doctor conversion saves a durable change set. Preview a restore first; rows edited after conversion conflict and are never overwritten.</p>
        {changesets.length ? (
          <ul>
            {changesets.map((c) => (
              <li key={c.id}>
                {c.id} · {c.createdAt} · {c.converted} converted, {c.created} created{c.designCaptured ? ", site design captured" : ""}{" "}
                <button onClick={() => previewRestore(c.id)}>Preview restore</button>
              </li>
            ))}
          </ul>
        ) : <p>No conversion change sets saved yet.</p>}
        {restoreNote ? <p>{restoreNote}</p> : null}
        {restorePreview ? (
          <div>
            <p><strong>Restore preview {restorePreview.restoreHash ?? ""}:</strong> {restorePreview.changeset.id}</p>
            {restorePreview.backupGate ? <p>{restorePreview.backupGate.satisfied ? "Backup gate: " : "Backup needed: "}{restorePreview.backupGate.reason}</p> : null}
            <ul>{restorePreview.plan.lines.map((line) => <li key={line}>{line}</li>)}</ul>
            <button onClick={runRestore}>Restore conversion</button>
          </div>
        ) : null}
      </section>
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
