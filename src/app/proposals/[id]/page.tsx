// Proposal page (feature f19, Dec 10, 2026): one quote as a commercial
// document that can be sent for online signature and accepted online.
//
// The page loads from GET /api/proposals/<id> and never touches the
// database directly. Draft proposals show a send form (signer name and
// email); sent ones show the token signing link to copy; signed ones
// show who signed and when, the acceptance hash, and the audit trail.
// No PDF download and no payment collection here: acceptance only
// flips the quote to Accepted.
// No em dashes anywhere in the copy on this page.
"use client";

import { use, useCallback, useEffect, useState } from "react";

type Quote = {
  id: string;
  title: string;
  companyRef: string;
  companyName: string;
  dealRef: string;
  contact: string;
  subtotal: number;
  tax: number;
  total: number;
  status: string;
  validUntil: string;
  terms: string;
  location: string;
  department: string;
  project: string;
};

type Line = { id: string; name: string; product: string };

type Envelope = {
  id: string;
  title: string;
  status: string;
  signerName: string | null;
  signerEmail: string | null;
  createdAt: string;
  sentAt: string | null;
  viewedAt: string | null;
  signedAt: string | null;
  signerIp: string | null;
  contentHash: string | null;
  signingUrl: string;
};

type AuditEvent = { event: string; actor: string; detail: string; createdAt: string };

type ProposalData = { quote: Quote; lines: Line[]; envelope: Envelope | null; audit: AuditEvent[] };

function money(n: number): string {
  return "$" + (Number(n) || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export default function ProposalPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const [data, setData] = useState<ProposalData | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [signerName, setSignerName] = useState("");
  const [signerEmail, setSignerEmail] = useState("");
  const [sending, setSending] = useState(false);
  const [sendNote, setSendNote] = useState("");
  const [copied, setCopied] = useState(false);

  const load = useCallback(() => {
    setLoading(true);
    setError("");
    fetch("/api/proposals/" + encodeURIComponent(id))
      .then((r) => r.json())
      .then((j) => {
        if (!j.ok) {
          setError(j.error ?? "That proposal could not be found.");
        } else {
          setData({ quote: j.quote, lines: j.lines || [], envelope: j.envelope || null, audit: j.audit || [] });
        }
        setLoading(false);
      })
      .catch(() => {
        setError("Could not reach the proposal. Check the connection and try again.");
        setLoading(false);
      });
  }, [id]);

  useEffect(() => {
    load();
  }, [load]);

  const send = () => {
    if (!signerName.trim() && !signerEmail.trim()) {
      setSendNote("Name the signer first.");
      return;
    }
    setSending(true);
    setSendNote("");
    fetch("/api/proposals/send", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ quoteId: id, signerName: signerName.trim(), signerEmail: signerEmail.trim() }),
    })
      .then((r) => r.json())
      .then((j) => {
        setSending(false);
        if (!j.ok) {
          setSendNote(j.error ?? "Could not send that proposal.");
          return;
        }
        setSendNote(j.alreadySent ? "This proposal was already sent. Here is the signing link." : "Signing link created. Copy it below and send it to the signer.");
        load();
      })
      .catch(() => {
        setSending(false);
        setSendNote("Could not reach the server to send that proposal.");
      });
  };

  const copyLink = (url: string) => {
    const link = window.location.origin + url;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(link).then(() => {
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      }).catch(() => setCopied(false));
    }
  };

  const quote = data?.quote;
  const envelope = data?.envelope;
  const signed = envelope?.status === "Signed";

  return (
    <main style={{ fontFamily: "system-ui", maxWidth: 760, margin: "2rem auto", padding: "0 1rem" }}>
      <p style={{ fontSize: "0.85rem", color: "#6b7280" }}>
        <a href="/erp">Back to the ERP</a>
      </p>
      <h1>Proposal</h1>
      {loading ? <p>Loading…</p> : null}
      {!loading && error ? <p style={{ color: "#b91c1c" }}>{error}</p> : null}
      {!loading && quote ? (
        <div>
          <h2>{quote.title}</h2>
          <p>
            Status: <strong>{quote.status}</strong>
            {quote.companyName ? <> · {quote.companyName}</> : null}
            {quote.contact ? <> · Contact: {quote.contact}</> : null}
          </p>
          {quote.validUntil ? <p>Prices valid until {quote.validUntil}.</p> : null}
          {quote.project ? <p>Project: {quote.project}</p> : null}

          <h3>Line items</h3>
          {data.lines.length === 0 ? (
            <p>No line items yet. Add lines to the quote to build the total.</p>
          ) : (
            <table style={{ width: "100%", borderCollapse: "collapse" }}>
              <thead>
                <tr>
                  <th style={{ textAlign: "left", borderBottom: "1px solid #d1d5db", padding: "0.5rem 0" }}>Item</th>
                </tr>
              </thead>
              <tbody>
                {data.lines.map((l) => (
                  <tr key={l.id}>
                    <td style={{ borderBottom: "1px solid #e5e7eb", padding: "0.5rem 0" }}>{l.name}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          <table style={{ marginLeft: "auto", marginTop: "1rem", borderCollapse: "collapse" }}>
            <tbody>
              <tr>
                <td style={{ padding: "0.25rem 1rem 0.25rem 0" }}>Subtotal</td>
                <td style={{ textAlign: "right" }}>{money(quote.subtotal)}</td>
              </tr>
              <tr>
                <td style={{ padding: "0.25rem 1rem 0.25rem 0" }}>Tax</td>
                <td style={{ textAlign: "right" }}>{money(quote.tax)}</td>
              </tr>
              <tr>
                <td style={{ padding: "0.25rem 1rem 0.25rem 0" }}>
                  <strong>Total</strong>
                </td>
                <td style={{ textAlign: "right" }}>
                  <strong>{money(quote.total)}</strong>
                </td>
              </tr>
            </tbody>
          </table>

          {quote.terms ? (
            <div>
              <h3>Terms</h3>
              <p>{quote.terms}</p>
            </div>
          ) : null}

          <h3>Online signing</h3>
          {!envelope && quote.status === "Draft" ? (
            <div>
              <p>Send this proposal for signature. The signer opens the link in the browser with no account and accepts it online.</p>
              <p>
                <label>
                  Signer name{" "}
                  <input value={signerName} onChange={(e) => setSignerName(e.target.value)} placeholder="e.g. Jordan Ellis" style={{ padding: "0.25rem" }} />
                </label>{" "}
                <label>
                  Signer email{" "}
                  <input type="email" value={signerEmail} onChange={(e) => setSignerEmail(e.target.value)} placeholder="signer@example.com" style={{ padding: "0.25rem" }} />
                </label>
              </p>
              <p>
                <button type="button" onClick={send} disabled={sending} style={{ padding: "0.5rem 1rem" }}>
                  {sending ? "Sending…" : "Send for signature"}
                </button>
              </p>
              {sendNote ? <p>{sendNote}</p> : null}
            </div>
          ) : null}
          {!envelope && quote.status !== "Draft" ? (
            <p>This proposal was never sent for signature. Its status is {quote.status}.</p>
          ) : null}
          {envelope && !signed ? (
            <div>
              <p>
                Status: <strong>{envelope.status}</strong>
                {envelope.signerName ? <> · Signer: {envelope.signerName}</> : null}
                {envelope.sentAt ? <> · Sent {envelope.sentAt.slice(0, 10)}</> : null}
                {envelope.viewedAt ? <> · Viewed {envelope.viewedAt.slice(0, 10)}</> : null}
              </p>
              <p>
                Signing link:{" "}
                <a href={envelope.signingUrl} target="_blank" rel="noreferrer">
                  {envelope.signingUrl}
                </a>{" "}
                <button type="button" onClick={() => copyLink(envelope.signingUrl)} style={{ padding: "0.25rem 0.5rem" }}>
                  {copied ? "Copied" : "Copy link"}
                </button>
              </p>
              <p style={{ fontSize: "0.85rem", color: "#6b7280" }}>Not signed yet. Send the link above; the signer needs no account.</p>
              {sendNote ? <p>{sendNote}</p> : null}
            </div>
          ) : null}
          {envelope && signed ? (
            <div>
              <p>
                <strong>Accepted.</strong> Signed by {envelope.signerName || envelope.signerEmail || "the signer"}
                {envelope.signedAt ? <> on {envelope.signedAt.slice(0, 10)}</> : null}.
              </p>
              {envelope.contentHash ? (
                <p style={{ fontSize: "0.85rem", color: "#6b7280" }}>Acceptance hash (SHA-256): {envelope.contentHash.slice(0, 16)}…</p>
              ) : null}
              {data.audit.length > 0 ? (
                <div>
                  <h4>Audit trail</h4>
                  <table style={{ width: "100%", borderCollapse: "collapse" }}>
                    <thead>
                      <tr>
                        <th style={{ textAlign: "left", borderBottom: "1px solid #d1d5db", padding: "0.5rem 0" }}>When</th>
                        <th style={{ textAlign: "left", borderBottom: "1px solid #d1d5db", padding: "0.5rem 0" }}>Event</th>
                        <th style={{ textAlign: "left", borderBottom: "1px solid #d1d5db", padding: "0.5rem 0" }}>Who</th>
                        <th style={{ textAlign: "left", borderBottom: "1px solid #d1d5db", padding: "0.5rem 0" }}>Detail</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.audit.map((a, i) => (
                        <tr key={i}>
                          <td style={{ borderBottom: "1px solid #e5e7eb", padding: "0.5rem 0" }}>{a.createdAt.slice(0, 10)}</td>
                          <td style={{ borderBottom: "1px solid #e5e7eb", padding: "0.5rem 0" }}>{a.event}</td>
                          <td style={{ borderBottom: "1px solid #e5e7eb", padding: "0.5rem 0" }}>{a.actor}</td>
                          <td style={{ borderBottom: "1px solid #e5e7eb", padding: "0.5rem 0" }}>{a.detail}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </main>
  );
}
