// Backups page (v1, Dec 10, 2026, pre-public four, item 2; encryption
// added Dec 10, 2026, item 4).
// Admin only. Download a backup of the whole install as one JSON file,
// or restore one: upload, preview the counts, then confirm. A restore
// that would remove data (fewer databases, rows, CRM records, or an
// entity the install has) needs an explicit acknowledgment and is
// never silent. The page itself holds no data: without an admin
// session the API answers 401/403 and the page shows the sign-in
// message instead. No scheduled or automatic backups in v1.
//
// Encryption: a backup download can carry a passphrase (at least 8
// characters). With one, the file is an encrypted envelope (scrypt +
// AES-256-GCM, with a SHA-256 checksum); without one, the file is the
// same plain JSON as before, and the page warns plainly that an
// unencrypted backup holds business data and must be stored securely.
// An encrypted restore asks for the passphrase; a wrong passphrase
// (or a damaged file) is refused with a plain-language error. Actus
// never stores the passphrase: lose it and the backup cannot be
// restored. Old unencrypted backups still restore exactly as before.
"use client";

import { Suspense, useCallback, useEffect, useState } from "react";
import StandaloneShell from "@/components/StandaloneShell";
import { guardedFetch } from "@/lib/preview-guard"; // A01: preview never writes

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
const cardStyle: React.CSSProperties = {
  border: "1px solid #e5e7eb", borderRadius: 12, padding: "1rem 1.25rem",
  marginBottom: "1rem", background: "#ffffff", boxShadow: "0 1px 2px rgba(16,24,40,0.06)",
};
const buttonStyle: React.CSSProperties = {
  border: "1px solid #d1d5db", borderRadius: 8, padding: "0.5rem 0.9rem",
  background: "#111827", color: "#ffffff", cursor: "pointer", fontWeight: 600,
};
const inputStyle: React.CSSProperties = {
  border: "1px solid #d1d5db", borderRadius: 8, padding: "0.45rem 0.6rem", width: "22rem", maxWidth: "100%",
};

const ENCRYPTED_BACKUP_KIND = "actus-backup-encrypted";

type LatestBackup = { name: string; location: string; size: string; when: string };

function formatBackupDate(iso: string): string {
  const d = new Date(iso + "T00:00:00");
  return isNaN(d.getTime()) ? iso : d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

function isEncryptedBackup(data: unknown): boolean {
  return (
    typeof data === "object" &&
    data !== null &&
    !Array.isArray(data) &&
    (data as Record<string, unknown>).kind === ENCRYPTED_BACKUP_KIND
  );
}

function BackupInner() {
  const [file, setFile] = useState<File | null>(null);
  const [backupJson, setBackupJson] = useState<unknown>(null);
  const [isEncryptedFile, setIsEncryptedFile] = useState(false);
  const [restorePassphrase, setRestorePassphrase] = useState("");
  const [preview, setPreview] = useState<{ current: BackupCounts; backup: BackupCounts; warnings: string[] } | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [working, setWorking] = useState(false);
  const [acknowledged, setAcknowledged] = useState(false);
  const [restored, setRestored] = useState<BackupCounts | null>(null);
  const [passphrase, setPassphrase] = useState("");
  const [confirmPassphrase, setConfirmPassphrase] = useState("");
  const [unencryptedAck, setUnencryptedAck] = useState(false);
  const [latest, setLatest] = useState<LatestBackup | null>(null);
  const [latestLoaded, setLatestLoaded] = useState(false);

  // The last backup, from Backup and retention: the single source of
  // truth for the date shown below (Batch 5). Every download records a
  // row there, so this line and the table always agree.
  const fetchLatest = useCallback(() => {
    guardedFetch("/api/backup/latest")
      .then((res) => (res.ok ? res.json() : null))
      .then((body) => {
        if (body && typeof body === "object") {
          setLatest((body as { latest?: LatestBackup | null }).latest ?? null);
          setLatestLoaded(true);
        }
      })
      .catch(() => {
        // Not signed in, or not an admin: leave the line hidden.
      });
  }, []);

  useEffect(() => {
    fetchLatest();
  }, [fetchLatest]);

  const resetRestore = useCallback(() => {
    setFile(null);
    setBackupJson(null);
    setIsEncryptedFile(false);
    setRestorePassphrase("");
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
    setRestorePassphrase("");
    file
      .text()
      .then((text) => {
        try {
          const parsed = JSON.parse(text) as unknown;
          setBackupJson(parsed);
          setIsEncryptedFile(isEncryptedBackup(parsed));
        } catch {
          setError("That file is not valid JSON.");
        }
      })
      .catch(() => setError("Could not read that file."));
  }, [file]);

  const downloadBackup = async (encrypted: boolean) => {
    setError("");
    setNotice("");
    setWorking(true);
    try {
      const pass = encrypted ? passphrase : "";
      if (encrypted && pass !== confirmPassphrase) {
        setError("The two passphrases do not match.");
        return;
      }
      const res = await guardedFetch("/api/backup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ passphrase: pass }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        setError(body.error ?? `Backup download failed (HTTP ${res.status}).`);
        return;
      }
      const blob = await res.blob();
      const disposition = res.headers.get("Content-Disposition") ?? "";
      const nameMatch = /filename="([^"]+)"/.exec(disposition);
      const name = nameMatch?.[1] ?? (encrypted ? "actus-backup.encrypted.json" : "actus-backup.json");
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = name;
      a.click();
      URL.revokeObjectURL(url);
      setNotice(
        encrypted
          ? "Encrypted backup downloaded. Keep the passphrase somewhere safe: without it, this file cannot be restored."
          : "Backup downloaded. It is not encrypted: store it somewhere safe, and delete it when you no longer need it."
      );
      fetchLatest();
    } catch {
      setError("Could not reach the backup download. Is the app running?");
    } finally {
      setWorking(false);
    }
  };

  const restoreBody = (extra: Record<string, unknown>) => ({
    backup: backupJson,
    ...(isEncryptedFile ? { passphrase: restorePassphrase } : {}),
    ...extra,
  });

  const previewRestore = async () => {
    if (!backupJson) return;
    if (isEncryptedFile && restorePassphrase === "") {
      setError("This backup is encrypted. Enter the passphrase it was downloaded with.");
      return;
    }
    setWorking(true);
    setError("");
    setNotice("");
    try {
      const res = await guardedFetch("/api/backup/restore", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(restoreBody({ preview: true })),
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
      const res = await guardedFetch("/api/backup/restore", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(restoreBody({ acknowledgeLoss: true })),
      });
      const body = (await res.json()) as { error?: string; errors?: string[]; restored?: BackupCounts };
      if (!res.ok) {
        setError((body.error ?? `Restore failed (HTTP ${res.status}).`) + (body.errors ? " " + body.errors.join(" ") : ""));
        return;
      }
      setRestored(body.restored ?? null);
      setRestorePassphrase("");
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

  const passphraseMismatch = passphrase !== "" && confirmPassphrase !== "" && passphrase !== confirmPassphrase;

  return (
    <main style={{ fontFamily: "system-ui", maxWidth: 960, margin: "2rem auto", padding: "0 1rem", color: "#111827", lineHeight: 1.5 }}>
      <h1>Backups</h1>
      <p>
        Download the whole install as one JSON file, or restore one. A backup holds every data
        table, including a private install's extra entities and workspaces. It does not hold
        encrypted credentials (social and bank connections), short-lived tokens, or the seeded
        marker.
      </p>
      {latestLoaded ? (
        <p>
          <strong>Last backup: </strong>
          {latest
            ? `${formatBackupDate(latest.when)}: ${latest.name} (${latest.size}, ${latest.location}).`
            : "No backups recorded yet."}{" "}
          Every download is recorded in Backup and retention, so this date always matches that
          table's most recent row.
        </p>
      ) : null}

      <section style={cardStyle}><h2 style={{ marginTop: 0 }}>Download a backup</h2>
      <div style={{ ...boxStyle, background: "#fffbeb", border: "1px solid #fcd34d" }}>
        <strong>A backup holds your business data.</strong> Customer, financial, payroll and
        business records are all in the file. An unencrypted backup can be read by anyone who
        gets the file, so store it somewhere safe and delete it when you no longer need it. A
        passphrase protects the file: without the passphrase, the backup cannot be read or
        restored. Actus never stores your passphrase, so keep it somewhere safe too. Losing it
        means losing the backup.
      </div>
      <p>
        <label>
          Passphrase (optional, at least 8 characters):{" "}
          <input
            type="password"
            value={passphrase}
            autoComplete="new-password"
            onChange={(e) => setPassphrase(e.target.value)}
            placeholder="Leave empty for an unencrypted backup"
            style={inputStyle}
          />
        </label>
      </p>
      <p>
        <label>
          Confirm passphrase:{" "}
          <input
            type="password"
            value={confirmPassphrase}
            autoComplete="new-password"
            onChange={(e) => setConfirmPassphrase(e.target.value)}
            style={inputStyle}
          />
        </label>{" "}
        {passphraseMismatch ? <span style={{ color: "#b91c1c" }}>The two passphrases do not match.</span> : null}
      </p>
      <p>
        <button style={buttonStyle} onClick={() => downloadBackup(true)} disabled={working || passphrase.length < 8 || passphraseMismatch}>
          {working ? "Preparing…" : "Download encrypted backup"}
        </button>{" "}
        <button style={buttonStyle} onClick={() => downloadBackup(false)} disabled={working || !unencryptedAck}>
          {working ? "Preparing…" : "Download unencrypted backup"}
        </button>
      </p>
      <p>
        <label>
          <input type="checkbox" checked={unencryptedAck} onChange={(e) => setUnencryptedAck(e.target.checked)} /> I
          understand an unencrypted backup holds my business data in plain text and must be stored securely.
        </label>
      </p>
      <p>
        Encrypted files are named actus-backup-YYYY-MM-DD.encrypted.json; unencrypted files
        actus-backup-YYYY-MM-DD.json. The encrypted file records when it was made and which
        Actus version made it, and its checksum is verified on restore.
      </p>

      </section><section style={cardStyle}><h2 style={{ marginTop: 0 }}>Restore a backup</h2>
      <p>
        Upload a backup file, preview what it holds against this install, then confirm. Restoring
        replaces every data table with the backup's rows. A backup that does not match this install
        is refused, or needs an explicit acknowledgment when it would remove data. Encrypted
        backups ask for their passphrase; old unencrypted backups restore exactly as before.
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
        <div>
          {isEncryptedFile ? (
            <p>
              <label>
                This backup is encrypted. Passphrase:{" "}
                <input
                  type="password"
                  value={restorePassphrase}
                  autoComplete="current-password"
                  onChange={(e) => setRestorePassphrase(e.target.value)}
                  style={inputStyle}
                />
              </label>
            </p>
          ) : null}
          <p>
            <button style={buttonStyle} onClick={previewRestore} disabled={working}>
              {working ? "Checking…" : "Preview restore"}
            </button>{" "}
            <button onClick={resetRestore} disabled={working} type="button">
              Clear
            </button>
          </p>
        </div>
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
            <button style={buttonStyle} onClick={restore} disabled={working || (preview.warnings.length > 0 && !acknowledged)}>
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
      </section>
      <section id="recovery-rehearsal" style={cardStyle}>
        <h2 style={{ marginTop: 0 }}>Recovery rehearsal</h2>
        <p>
          A rehearsal proves a backup restores before you need it. It restores into a blank
          project database, never this live install, then checks counts, journal balance,
          attachment links, identities to recreate, and keys to re-enter.
        </p>
        <ol style={{ paddingLeft: "1.25rem" }}>
          <li>Download a backup above and keep its passphrase with it.</li>
          <li>Create a blank Supabase project and apply migrations to it.</li>
          <li>
            Run the rehearsal script against that blank project only. It refuses to run
            against the live database and refuses a target that already holds rows.
          </li>
          <li>Read the report: counts match, debits equal credits, and missing attachments are named.</li>
        </ol>
        <pre style={{ background: "#f9fafb", border: "1px solid #e5e7eb", borderRadius: 8, padding: "0.75rem", overflowX: "auto", fontSize: "0.85rem" }}>
{`ACTUS_REHEARSAL_DATABASE_URL=<blank project url> \
  node scripts/recovery-rehearsal.mjs --backup backup.json --confirm-blank`}
        </pre>
        <p>Run a rehearsal after any big change and before relying on a backup for a move.</p>
      </section>
    </main>
  );
}

export default function BackupPage() {
  return (
    <StandaloneShell active="backup">
      <Suspense>
        <BackupInner />
      </Suspense>
    </StandaloneShell>
  );
}
