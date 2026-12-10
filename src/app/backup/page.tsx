// Backups page (v1, Dec 10, 2026, pre-public four, item 2).
// Admin only. Download a backup of the whole install as one JSON file,
// or restore one: upload, preview the counts, then confirm. A restore
// that would remove data (fewer databases, rows, CRM records, or an
// entity the install has) needs an explicit acknowledgment and is
// never silent. The page itself holds no data: without an admin
// session the API answers 401/403 and the page shows the sign-in
// message instead. No scheduled or automatic backups in v1, and no
// encryption: the file holds the install's data in plain JSON, so
// keep it somewhere safe.
"use client";

import { Suspense, useCallback, useEffect, useState } from "react";

type BackupCounts = {
  databases: number;
  seedRows: number;
  crmRecords: number;
  auditEntries: number;
  entities: string[];
  views: number;
  importHistory: number;
  totalRows: number;
};

const boxStyle: React.CSSProperties = { padding: "0.75rem", borderRadius: 8, marginBottom: "1rem" };

function BackupInner() {
  const [file, setFile] = useState<File | null>(null);
  const [backupJson, setBackupJson] = useState<unknown>(null);
  const [preview, setPreview] = useState<{ current: BackupCounts; backup: BackupCounts; warnings: string[] } | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [working, setWorking] = useState(false);
  const [acknowledged, setAcknowledged] = useState(false);
  const [restored, setRestored] = useState<BackupCounts | null>(null);

  const resetRestore = useCallback(() => {
    setFile(null);
    setBackupJson(null);
    setPreview(null);
    setAcknowledged(false);
    setRestored(null);
  }, []);

  useEffect(() => {
    if (!file) return;
    setError("");
    setNotice("");
    setPreview(null);
    setAcknowledged(false);
    setRestored(null);
    file
      .text()
      .then((text) => {
        try {
          setBackupJson(JSON.parse(text) as unknown);
        } catch {
          setError("That file is not valid JSON.");
        }
      })
      .catch(() => setError("Could not read that file."));
  }, [file]);

  const previewRestore = async () => {
    if (!backupJson) return;
    setWorking(true);
    setError("");
    setNotice("");
    try {
      const res = await fetch("/api/backup/restore", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ backup: backupJson, preview: true }),
      });
      const body = (await res.json()) as {
        error?: string;
        errors?: string[];
        warnings?: string[];
        current?: BackupCounts;
        backup?: BackupCounts;
      };
      if (!res.ok) {
        setError((body.error ?? `Restore preview failed (HTTP ${res.status}).`) + (body.errors ? " " + body.errors.join(" ") : ""));
        return;
      }
      if (!body.current || !body.backup) {
        setError("The restore preview came back without counts.");
        return;
      }
      setPreview({ current: body.current, backup: body.backup, warnings: body.warnings ?? [] });
    } catch {
      setError("Could not reach the restore. Is the app running?");
    } finally {
      setWorking(false);
    }
  };

  const restore = async () => {
    if (!backupJson) return;
    if (preview && preview.warnings.length > 0 && !acknowledged) return;
    setWorking(true);
    setError("");
    setNotice("");
    try {
      const res = await fetch("/api/backup/restore", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ backup: backupJson, acknowledgeLoss: true }),
      });
      const body = (await res.json()) as { error?: string; errors?: string[]; restored?: BackupCounts };
      if (!res.ok) {
        setError((body.error ?? `Restore failed (HTTP ${res.status}).`) + (body.errors ? " " + body.errors.join(" ") : ""));
        return;
      }
      setRestored(body.restored ?? null);
      setNotice("Backup restored. Refresh the app to see the restored data.");
      setPreview(null);
    } catch {
      setError("Could not reach the restore. Is the app running?");
    } finally {
      setWorking(false);
    }
  };

  const countsRow = (label: string, a: number, b: number) => (
    <tr>
      <td style={{ borderBottom: "1px solid #e5e7eb", padding: "0.4rem 0.5rem" }}>{label}</td>
      <td style={{ borderBottom: "1px solid #e5e7eb", padding: "0.4rem 0.5rem", textAlign: "right" }}>{a.toLocaleString("en-US")}</td>
      <td style={{ borderBottom: "1px solid #e5e7eb", padding: "0.4rem 0.5rem", textAlign: "right" }}>{b.toLocaleString("en-US")}</td>
    </tr>
  );

  return (
    <main style={{ fontFamily: "system-ui", maxWidth: 960, margin: "2rem auto", padding: "0 1rem" }}>
      <h1>Backups</h1>
      <p>
        Download the whole install as one JSON file, or restore one. A backup holds every data
        table, including a private install's extra entities and workspaces. It does not hold
        encrypted credentials (social and bank connections), short-lived tokens, or the seeded
        marker. <a href="/erp">Back to the app</a> · <a href="/audit">Audit log</a> ·{" "}
        <a href="/health">System health</a>
      </p>

      <h2>Download a backup</h2>
      <p>
        <a href="/api/backup" download>
          <button type="button">Download backup</button>
        </a>{" "}
        The file is named actus-backup-YYYY-MM-DD.json. Keep it somewhere safe: it holds the
        install's data in plain JSON.
      </p>

      <h2>Restore a backup</h2>
      <p>
        Upload a backup file, preview what it holds against this install, then confirm. Restoring
        replaces every data table with the backup's rows. A backup that does not match this install
        is refused, or needs an explicit acknowledgment when it would remove data.
      </p>
      {error ? (
        <p style={{ ...boxStyle, background: "#fef2f2", border: "1px solid #fecaca" }}>{error}</p>
      ) : null}
      {notice ? (
        <p style={{ ...boxStyle, background: "#f0fdf4", border: "1px solid #bbf7d0" }}>{notice}</p>
      ) : null}
      <p>
        <input
          type="file"
          accept=".json,application/json"
          onChange={(e) => setFile(e.target.files?.[0] ?? null)}
        />
      </p>
      {file && backupJson ? (
        <p>
          <button onClick={previewRestore} disabled={working}>
            {working ? "Checking…" : "Preview restore"}
          </button>{" "}
          <button onClick={resetRestore} disabled={working} type="button">
            Clear
          </button>
        </p>
      ) : null}
      {preview ? (
        <div>
          <table style={{ width: "100%", borderCollapse: "collapse", marginBottom: "1rem" }}>
            <thead>
              <tr>
                <th style={{ textAlign: "left", borderBottom: "1px solid #e5e7eb", padding: "0.4rem 0.5rem" }}></th>
                <th style={{ textAlign: "right", borderBottom: "1px solid #e5e7eb", padding: "0.4rem 0.5rem" }}>This install</th>
                <th style={{ textAlign: "right", borderBottom: "1px solid #e5e7eb", padding: "0.4rem 0.5rem" }}>Backup</th>
              </tr>
            </thead>
            <tbody>
              {countsRow("Databases", preview.current.databases, preview.backup.databases)}
              {countsRow("Seeded rows", preview.current.seedRows, preview.backup.seedRows)}
              {countsRow("CRM records", preview.current.crmRecords, preview.backup.crmRecords)}
              {countsRow("Audit entries", preview.current.auditEntries, preview.backup.auditEntries)}
              {countsRow("Views", preview.current.views, preview.backup.views)}
              {countsRow("Import history", preview.current.importHistory, preview.backup.importHistory)}
              <tr>
                <td style={{ borderBottom: "1px solid #e5e7eb", padding: "0.4rem 0.5rem" }}>Entities</td>
                <td style={{ borderBottom: "1px solid #e5e7eb", padding: "0.4rem 0.5rem", textAlign: "right" }}>
                  {preview.current.entities.join(", ") || "none"}
                </td>
                <td style={{ borderBottom: "1px solid #e5e7eb", padding: "0.4rem 0.5rem", textAlign: "right" }}>
                  {preview.backup.entities.join(", ") || "none"}
                </td>
              </tr>
            </tbody>
          </table>
          {preview.warnings.length > 0 ? (
            <div style={{ ...boxStyle, background: "#fef2f2", border: "1px solid #fecaca" }}>
              <strong>This backup does not match the install:</strong>
              <ul style={{ margin: "0.5rem 0 0.5rem 1.25rem" }}>
                {preview.warnings.map((w) => (
                  <li key={w}>{w}</li>
                ))}
              </ul>
              <label>
                <input type="checkbox" checked={acknowledged} onChange={(e) => setAcknowledged(e.target.checked)} /> I
                understand restoring will remove or add the data above.
              </label>
            </div>
          ) : (
            <p>The backup matches this install. Restoring will replace every data table with the backup's rows.</p>
          )}
          <p>
            <button onClick={restore} disabled={working || (preview.warnings.length > 0 && !acknowledged)}>
              {working ? "Restoring…" : "Restore backup"}
            </button>
          </p>
        </div>
      ) : null}
      {restored ? (
        <p style={{ ...boxStyle, background: "#f0fdf4", border: "1px solid #bbf7d0" }}>
          Restored {restored.databases} databases, {restored.seedRows.toLocaleString("en-US")} seeded rows, and{" "}
          {restored.crmRecords} CRM records ({restored.entities.join(", ") || "no entities"}).
        </p>
      ) : null}
    </main>
  );
}

export default function BackupPage() {
  return (
    <Suspense>
      <BackupInner />
    </Suspense>
  );
}
