// Client portal (feature 54): /portal?token=...
// Token-link login, no passwords. Shows the client's invoices and
// projects, fetched from /api/website/portal.
"use client";

import { Suspense, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";

type PortalData = {
  client: { company: string; companyRef: string; expires: string };
  invoices: { id: string; number: string; total: number; status: string; due: string }[];
  projects: { id: string; name: string; status: string }[];
};

function PortalInner() {
  const params = useSearchParams();
  const token = params.get("token") ?? "";
  const [data, setData] = useState<PortalData | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [inputToken, setInputToken] = useState(token);

  useEffect(() => {
    if (!token) {
      setLoading(false);
      return;
    }
    fetch("/api/website/portal?token=" + encodeURIComponent(token))
      .then((r) => r.json())
      .then((j) => {
        if (j.ok) setData(j);
        else setError(j.error ?? "Could not open the portal.");
        setLoading(false);
      })
      .catch(() => {
        setError("Could not reach the portal.");
        setLoading(false);
      });
  }, [token]);

  return (
    <main style={{ fontFamily: "system-ui", maxWidth: 720, margin: "2rem auto", padding: "0 1rem" }}>
      <h1>Client portal</h1>
      {loading ? <p>Loading…</p> : null}
      {!loading && !data ? (
        <>
          <p>Enter the token from your portal link to see your invoices and projects. No password needed.</p>
          {error ? <p style={{ color: "#b91c1c" }}>{error}</p> : null}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              window.location.href = "/portal?token=" + encodeURIComponent(inputToken);
            }}
          >
            <input value={inputToken} onChange={(e) => setInputToken(e.target.value)} placeholder="Portal token" style={{ width: "100%", padding: "0.5rem" }} />
            <button type="submit" style={{ marginTop: "0.5rem" }}>Open portal</button>
          </form>
          <p style={{ fontSize: "0.85rem", color: "#6b7280" }}>Demo token: portal-demo-token-001</p>
        </>
      ) : null}
      {data ? (
        <>
          <h2>{data.client.company}</h2>
          <p>Portal access expires {data.client.expires}.</p>
          <h3>Invoices</h3>
          {data.invoices.length === 0 ? <p>No invoices.</p> : (
            <table>
              <thead><tr><th>Invoice</th><th>Total</th><th>Status</th><th>Due</th></tr></thead>
              <tbody>
                {data.invoices.map((inv) => (
                  <tr key={inv.id}><td>{inv.number}</td><td>${inv.total.toLocaleString()}</td><td>{inv.status}</td><td>{inv.due}</td></tr>
                ))}
              </tbody>
            </table>
          )}
          <h3>Projects</h3>
          {data.projects.length === 0 ? <p>No projects.</p> : (
            <ul>
              {data.projects.map((p) => (
                <li key={p.id}>{p.name} — {p.status}</li>
              ))}
            </ul>
          )}
        </>
      ) : null}
    </main>
  );
}

export default function PortalPage() {
  return (
    <Suspense>
      <PortalInner />
    </Suspense>
  );
}
