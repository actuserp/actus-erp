// Audit-log viewer page (v1, Dec 10, 2026, pre-public four, item 3).
// Admin only. Lists the users:audit-trail entries newest first, with
// search and filters by actor, entity, action and date, before/after
// values where the log has them, and a CSV export of the filtered
// list. The import-history section below it lists past imports and
// restores with their outcome counts; an import with a snapshot can
// be rolled back from here (admin only, with a confirmation step).
// The page itself holds no data: without an admin session the API
// answers 401/403 and the page shows the sign-in message instead.
"use client";

import { Suspense, useCallback, useEffect, useState } from "react";
import StandaloneShell from "@/components/StandaloneShell";
import { useConfirm } from "@/components/ConfirmModal";
import { guardedFetch } from "@/lib/preview-guard"; // A01: preview never writes

type AuditEntry = {
  id: string;
  action: "created" | "edited" | "deleted" | "other";
  change: string;
  record: string;
  by: string;
  when: string;
  entity: string;
  before?: string;
  after?: string;
};

type AuditResponse = {
  entries: AuditEntry[];
  total: number;
  limit: number;
  offset: number;
  actors: string[];
  entities: string[];
};

type HistoryEntry = {
  id: string;
  dbKey: string;
  kind: "import" | "restore";
  label: string;
  createdAt: string;
  createdBy: string;
  status: "completed" | "rolled-back" | "failed";
  rowsCreated: number;
  rowsSkipped: number;
  rowsInvalid: number;
  duplicates: number;
  hasSnapshot: boolean;
  detail: string;
};

const cellStyle: React.CSSProperties = { borderBottom: "1px solid #e5e7eb", padding: "0.5rem", verticalAlign: "top" };
const headStyle: React.CSSProperties = { textAlign: "left", borderBottom: "1px solid #e5e7eb", padding: "0.5rem" };
const inputStyle: React.CSSProperties = { padding: "0.4rem 0.5rem", border: "1px solid #d1d5db", borderRadius: 6 };

function AuditInner() {
  const { confirm, confirmModal } = useConfirm();
  const [entries, setEntries] = useState<AuditEntry[]>([]);
  const [total, setTotal] = useState(0);
  // Set only after a successful load. Before that, or when the load
  // fails (not signed in, not an admin), the count line stays hidden:
  // the initial 0 is not a real count, and showing "0 entries" next
  // to the sign-in error is what made /audit disagree with the Audit
  // trail table (Batch 5).
  const [loaded, setLoaded] = useState(false);
  const [actors, setActors] = useState<string[]>([]);
  const [entities, setEntities] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [q, setQ] = useState("");
  const [actor, setActor] = useState("");
  const [entity, setEntity] = useState("");
  const [action, setAction] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [offset, setOffset] = useState(0);
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [historyError, setHistoryError] = useState("");
  const [rollingBack, setRollingBack] = useState("");
  const [notice, setNotice] = useState("");

  const buildQuery = useCallback(
    (extra: Record<string, string> = {}) => {
      const p = new URLSearchParams();
      if (q) p.set("q", q);
      if (actor) p.set("actor", actor);
      /* No business picked means every business on this page, so
         say so explicitly: the API default is the active business
         (Dec 19, 2026 audit search scoping). */
      p.set("entity", entity || "all");
      if (action) p.set("action", action);
      if (from) p.set("from", from);
      if (to) p.set("to", to);
      for (const [k, v] of Object.entries(extra)) p.set(k, v);
      return p.toString();
    },
    [q, actor, entity, action, from, to]
  );

  const load = useCallback(
    async (nextOffset: number, append: boolean) => {
      setLoading(true);
      setError("");
      try {
        const res = await guardedFetch("/api/audit?" + buildQuery({ limit: "200", offset: String(nextOffset) }));
        const body = (await res.json()) as AuditResponse & { error?: string };
        if (!res.ok) {
          setEntries([]);
          setError(body.error ?? `Audit log failed (HTTP ${res.status}).`);
          return;
        }
        setEntries((prev) => (append ? prev.concat(body.entries) : body.entries));
        setTotal(body.total);
        setActors(body.actors);
        setEntities(body.entities);
        setOffset(nextOffset);
        setLoaded(true);
      } catch {
        setEntries([]);
        setError("Could not reach the audit log. Is the app running?");
      } finally {
        setLoading(false);
      }
    },
    [buildQuery]
  );

  const loadHistory = useCallback(async () => {
    setHistoryError("");
    try {
      const res = await guardedFetch("/api/csv/history");
      const body = (await res.json()) as { entries?: HistoryEntry[]; error?: string };
      if (!res.ok) {
        setHistoryError(body.error ?? `Import history failed (HTTP ${res.status}).`);
        return;
      }
      setHistory(body.entries ?? []);
    } catch {
      setHistoryError("Could not reach the import history. Is the app running?");
    }
  }, []);

  useEffect(() => {
    load(0, false);
  }, [load]);
  useEffect(() => {
    loadHistory();
  }, [loadHistory]);

  const applyFilters = () => load(0, false);
  const csvUrl = "/api/audit?" + buildQuery({ format: "csv" });

  const rollback = async (entry: HistoryEntry) => {
    if (!entry.hasSnapshot || entry.status !== "completed") return;
    if (!(await confirm({
      title: `Roll back this import?`,
      body: `"${entry.label}" will be undone: ${entry.dbKey || "whole install"} returns to exactly how it was before the import.`,
      confirmLabel: "Roll back import",
      danger: true,
    }))) return;
    setRollingBack(entry.id);
    setNotice("");
    try {
      const res = await guardedFetch("/api/csv/rollback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ historyId: entry.id }),
      });
      const body = (await res.json()) as { error?: string; rowsRestored?: number };
      if (!res.ok) {
        setNotice(body.error ?? `Rollback failed (HTTP ${res.status}).`);
        return;
      }
      setNotice(`Rolled back: ${body.rowsRestored ?? 0} rows restored in ${entry.dbKey || "the install"}.`);
      loadHistory();
    } catch {
      setNotice("Could not reach the rollback. Is the app running?");
    } finally {
      setRollingBack("");
    }
  };

  return (
    <main style={{ fontFamily: "system-ui", maxWidth: 1100, margin: "2rem auto", padding: "0 1rem" }}>
      {confirmModal}
      <h1>Audit log</h1>
      <p>
        Every record change, newest first. Filter by actor, business, action, or date, or export the
        filtered list as CSV.
      </p>
      <div style={{ display: "flex", flexWrap: "wrap", gap: "0.5rem", alignItems: "center", marginBottom: "1rem" }}>
        <input
          style={{ ...inputStyle, minWidth: 200 }}
          placeholder="Search changes, records, actors"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <select style={inputStyle} value={actor} onChange={(e) => setActor(e.target.value)} aria-label="Actor">
          <option value="">All actors</option>
          {actors.map((a) => (
            <option key={a} value={a}>
              {a}
            </option>
          ))}
        </select>
        <select style={inputStyle} value={entity} onChange={(e) => setEntity(e.target.value)} aria-label="Business">
          <option value="">All businesses</option>
          {entities.map((e) => (
            <option key={e} value={e}>
              {e}
            </option>
          ))}
        </select>
        <select style={inputStyle} value={action} onChange={(e) => setAction(e.target.value)} aria-label="Action">
          <option value="">All actions</option>
          <option value="created">Created</option>
          <option value="edited">Edited</option>
          <option value="deleted">Deleted</option>
          <option value="other">Other (exports, restores, publishes, payments)</option>
        </select>
        <label>
          From <input style={inputStyle} type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        </label>
        <label>
          To <input style={inputStyle} type="date" value={to} onChange={(e) => setTo(e.target.value)} />
        </label>
        <button onClick={applyFilters} disabled={loading}>
          {loading ? "Loading…" : "Apply filters"}
        </button>
        <a href={csvUrl} download>
          <button type="button">Export CSV</button>
        </a>
      </div>
      {error ? (
        <p style={{ background: "#fef2f2", border: "1px solid #fecaca", padding: "0.75rem", borderRadius: 8 }}>
          {error} Sign in as an admin to view the audit log.{" "}
          <button onClick={() => load(0, false)} disabled={loading}>
            Retry
          </button>
        </p>
      ) : null}
      {loaded ? (
        <p>
          {total} {total === 1 ? "entry" : "entries"} across all businesses, newest first
          {entries.length < total ? ` · showing ${entries.length}` : ""}.
        </p>
      ) : loading ? (
        <p>Loading…</p>
      ) : null}
      {loaded && entries.length === 0 && !error ? (
        <p>No audit entries match. Clear the filters, or check that record changes have been made.</p>
      ) : null}
      {entries.length > 0 ? (
        <table style={{ width: "100%", borderCollapse: "collapse" }}>
          <thead>
            <tr>
              <th style={headStyle}>Date</th>
              <th style={headStyle}>Actor</th>
              <th style={headStyle}>Action</th>
              <th style={headStyle}>Business</th>
              <th style={headStyle}>Record</th>
              <th style={headStyle}>Change</th>
              <th style={headStyle}>Before</th>
              <th style={headStyle}>After</th>
            </tr>
          </thead>
          <tbody>
            {entries.map((e) => (
              <tr key={e.id}>
                <td style={{ ...cellStyle, whiteSpace: "nowrap" }}>{e.when}</td>
                <td style={cellStyle}>{e.by}</td>
                <td style={cellStyle}>{e.action}</td>
                <td style={cellStyle}>{e.entity ? <span style={{ display: "inline-block", padding: "0.1rem 0.5rem", borderRadius: 999, background: "#eef2ff", color: "#3730a3", fontSize: "0.85em", whiteSpace: "nowrap" }}>{e.entity}</span> : ""}</td>
                <td style={cellStyle}>{e.record}</td>
                <td style={cellStyle}>{e.change}</td>
                <td style={cellStyle}>{e.before ?? ""}</td>
                <td style={cellStyle}>{e.after ?? ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
      {entries.length < total ? (
        <p>
          <button onClick={() => load(offset + 200, true)} disabled={loading}>
            {loading ? "Loading…" : "Load more"}
          </button>
        </p>
      ) : null}

      <h2 style={{ marginTop: "2.5rem" }}>Import history</h2>
      <p>
        Past CSV imports and backup restores, newest first. An import with a snapshot can be rolled
        back: the database returns to exactly how it was before that import. Restores have no
        snapshot; undo one by restoring an earlier backup.
      </p>
      {notice ? (
        <p style={{ background: "#f0fdf4", border: "1px solid #bbf7d0", padding: "0.75rem", borderRadius: 8 }}>{notice}</p>
      ) : null}
      {historyError ? (
        <p style={{ background: "#fef2f2", border: "1px solid #fecaca", padding: "0.75rem", borderRadius: 8 }}>
          {historyError}
        </p>
      ) : null}
      {history.length > 0 ? (
        <table style={{ width: "100%", borderCollapse: "collapse" }}>
          <thead>
            <tr>
              <th style={headStyle}>When</th>
              <th style={headStyle}>What</th>
              <th style={headStyle}>Database</th>
              <th style={headStyle}>By</th>
              <th style={headStyle}>Created</th>
              <th style={headStyle}>Duplicates skipped</th>
              <th style={headStyle}>Invalid skipped</th>
              <th style={headStyle}>Status</th>
              <th style={headStyle}></th>
            </tr>
          </thead>
          <tbody>
            {history.map((h) => (
              <tr key={h.id}>
                <td style={{ ...cellStyle, whiteSpace: "nowrap" }}>{h.createdAt ? h.createdAt.slice(0, 10) : ""}</td>
                <td style={cellStyle}>{h.label}</td>
                <td style={cellStyle}>{h.dbKey || "Whole install"}</td>
                <td style={cellStyle}>{h.createdBy}</td>
                <td style={cellStyle}>{h.rowsCreated}</td>
                <td style={cellStyle}>{h.duplicates}</td>
                <td style={cellStyle}>{h.rowsInvalid}</td>
                <td style={cellStyle}>{h.status === "rolled-back" ? "Rolled back" : h.status}</td>
                <td style={cellStyle}>
                  {h.kind === "import" && h.hasSnapshot && h.status === "completed" ? (
                    <button onClick={() => rollback(h)} disabled={rollingBack === h.id}>
                      {rollingBack === h.id ? "Rolling back…" : "Roll back"}
                    </button>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p>No imports or restores recorded yet.</p>
      )}
    </main>
  );
}

export default function AuditPage() {
  return (
    <StandaloneShell active="audit">
      <Suspense>
        <AuditInner />
      </Suspense>
    </StandaloneShell>
  );
}
