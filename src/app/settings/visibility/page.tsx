// Visibility settings page (Dec 10, 2026, constraint feature).
// Admin only. The owner decides which standalone pages each role
// and each user may see. One toggle per role and per user, per
// governed page; the Constraints tab is the first governed item and
// other pages can use the same mechanism later.
//
// Rules, shown on the page so the owner can see them while setting:
//   - No setting means visible. A new page, role, or user is never
//     hidden by accident.
//   - A setting for one user wins over the setting for their role,
//     so the owner can hide a page for a role and still show it to
//     one person in that role (or the reverse).
// Changes save immediately through POST /api/visibility.
"use client";

import { useCallback, useEffect, useState } from "react";

type VisibilityRow = { itemKey: string; subjectType: "role" | "user"; subjectId: string; visible: boolean };
type GovernedItem = { key: string; label: string; description: string; rows: VisibilityRow[] };
type UserRow = { id: string; name: string; role: string };

type Matrix = { items: GovernedItem[]; roles: string[]; users: UserRow[] };

function rowFor(rows: VisibilityRow[], subjectType: "role" | "user", subjectId: string): VisibilityRow | undefined {
  return rows.find((r) => r.subjectType === subjectType && r.subjectId === subjectId);
}

function effectiveVisible(item: GovernedItem, user: UserRow): boolean {
  const userRow = rowFor(item.rows, "user", user.id);
  if (userRow) return userRow.visible;
  const roleRow = rowFor(item.rows, "role", user.role);
  if (roleRow) return roleRow.visible;
  return true;
}

export default function VisibilitySettingsPage() {
  const [matrix, setMatrix] = useState<Matrix | null>(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState("");
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await fetch("/api/visibility");
      const body = (await res.json()) as Matrix & { error?: string };
      if (!res.ok) {
        setMatrix(null);
        setError(body.error ?? `Could not read the visibility settings (HTTP ${res.status}).`);
        return;
      }
      setMatrix(body);
    } catch {
      setMatrix(null);
      setError("Could not reach the visibility settings. Is the app running?");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const setVisible = useCallback(
    async (itemKey: string, subjectType: "role" | "user", subjectId: string, visible: boolean) => {
      setSaving(`Saving ${subjectType} ${subjectId}…`);
      setError("");
      try {
        const res = await fetch("/api/visibility", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ item: itemKey, subjectType, subjectId, visible }),
        });
        const body = (await res.json()) as VisibilityRow & { error?: string };
        if (!res.ok) {
          setError(body.error ?? `Could not save the setting (HTTP ${res.status}).`);
          return;
        }
        setMatrix((prev) => {
          if (!prev) return prev;
          return {
            ...prev,
            items: prev.items.map((it) => {
              if (it.key !== itemKey) return it;
              const rows = it.rows.filter((r) => !(r.subjectType === subjectType && r.subjectId === subjectId));
              rows.push(body);
              return { ...it, rows };
            }),
          };
        });
        setSaving("Saved.");
      } catch {
        setError("Could not save the setting. Is the app running?");
      }
    },
    []
  );

  return (
    <main style={{ fontFamily: "system-ui", maxWidth: 960, margin: "2rem auto", padding: "0 1rem" }}>
      <h1>Visibility settings</h1>
      <p>
        Who may see which pages. Only the owner changes this. <a href="/erp">Back to the app</a> ·{" "}
        <a href="/constraints">Constraints</a> · <a href="/ai">AI</a> · <a href="/usage">Usage</a> ·{" "}
        <a href="/backup">Backups</a> · <a href="/audit">Audit log</a> · <a href="/health">System health</a>
      </p>
      <p>
        A page with no setting is visible to everyone. A setting for one user wins over the setting
        for their role, so you can hide a page for a role and still show it to one person in that
        role, or the reverse.
      </p>
      <p>
        <button onClick={load} disabled={loading}>
          {loading ? "Loading…" : "Reload"}
        </button>{" "}
        {saving !== "" && <span>{saving}</span>}
      </p>
      {error !== "" && (
        <p>
          <strong>{error}</strong>
        </p>
      )}
      {matrix &&
        matrix.items.map((item) => (
          <section key={item.key}>
            <h2>{item.label}</h2>
            <p>{item.description}</p>
            <h3>By role</h3>
            <table style={{ width: "100%", borderCollapse: "collapse" }}>
              <thead>
                <tr>
                  <th style={{ textAlign: "left", borderBottom: "1px solid #e5e7eb", padding: "0.5rem" }}>Role</th>
                  <th style={{ textAlign: "left", borderBottom: "1px solid #e5e7eb", padding: "0.5rem" }}>Visible</th>
                  <th style={{ textAlign: "left", borderBottom: "1px solid #e5e7eb", padding: "0.5rem" }}>Setting</th>
                </tr>
              </thead>
              <tbody>
                {matrix.roles.map((role) => {
                  const row = rowFor(item.rows, "role", role);
                  return (
                    <tr key={role}>
                      <td style={{ borderBottom: "1px solid #e5e7eb", padding: "0.5rem", fontWeight: 600 }}>{role}</td>
                      <td style={{ borderBottom: "1px solid #e5e7eb", padding: "0.5rem" }}>
                        <input
                          type="checkbox"
                          checked={row ? row.visible : true}
                          onChange={(e) => setVisible(item.key, "role", role, e.target.checked)}
                        />
                      </td>
                      <td style={{ borderBottom: "1px solid #e5e7eb", padding: "0.5rem" }}>
                        {row ? "Set by the owner" : "Default: visible"}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <h3>By user</h3>
            <table style={{ width: "100%", borderCollapse: "collapse" }}>
              <thead>
                <tr>
                  <th style={{ textAlign: "left", borderBottom: "1px solid #e5e7eb", padding: "0.5rem" }}>User</th>
                  <th style={{ textAlign: "left", borderBottom: "1px solid #e5e7eb", padding: "0.5rem" }}>Role</th>
                  <th style={{ textAlign: "left", borderBottom: "1px solid #e5e7eb", padding: "0.5rem" }}>Visible</th>
                  <th style={{ textAlign: "left", borderBottom: "1px solid #e5e7eb", padding: "0.5rem" }}>Sees the page</th>
                </tr>
              </thead>
              <tbody>
                {matrix.users.map((user) => {
                  const row = rowFor(item.rows, "user", user.id);
                  return (
                    <tr key={user.id}>
                      <td style={{ borderBottom: "1px solid #e5e7eb", padding: "0.5rem", fontWeight: 600 }}>{user.name}</td>
                      <td style={{ borderBottom: "1px solid #e5e7eb", padding: "0.5rem" }}>{user.role}</td>
                      <td style={{ borderBottom: "1px solid #e5e7eb", padding: "0.5rem" }}>
                        <input
                          type="checkbox"
                          checked={row ? row.visible : true}
                          onChange={(e) => setVisible(item.key, "user", user.id, e.target.checked)}
                        />
                      </td>
                      <td style={{ borderBottom: "1px solid #e5e7eb", padding: "0.5rem" }}>
                        {effectiveVisible(item, user) ? "Yes" : "No"}
                        {row ? "" : " (default)"}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </section>
        ))}
    </main>
  );
}
