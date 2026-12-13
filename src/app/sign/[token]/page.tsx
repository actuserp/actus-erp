// Signing page: /sign/<token>. No account, no password: the token in
// the link is the only credential. The signer reads the PDF, types or
// draws a signature, fills any text fields, and signs. Actus records
// the audit trail and saves the signed PDF.
"use client";

import { use, useEffect, useRef, useState } from "react";

type Field = { id: string; type: string; page: number; x: number; y: number; width: number; height: number };
type Envelope = {
  id: string;
  title: string;
  status: string;
  businessName?: string;
  signerName: string | null;
  signerEmail: string | null;
  fileName: string | null;
  fileUrl: string | null;
  expiresAt?: string | null;
  declinedAt?: string | null;
  declineReason?: string | null;
};
type Proposal = {
  id: string;
  title: string;
  companyName: string;
  contact: string;
  lines: string[];
  subtotal: number;
  tax: number;
  total: number;
  validUntil: string;
  terms: string;
  status: string;
};

function money(n: number): string {
  return "$" + (Number(n) || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export default function SignPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = use(params);
  const [envelope, setEnvelope] = useState<Envelope | null>(null);
  const [proposal, setProposal] = useState<Proposal | null>(null);
  const [fields, setFields] = useState<Field[]>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [name, setName] = useState("");
  const [typed, setTyped] = useState("");
  const [textValues, setTextValues] = useState<Record<string, string>>({});
  const [done, setDone] = useState<{ signedUrl?: string } | null>(null);
  const [signing, setSigning] = useState(false);
  const [closed, setClosed] = useState<string>("");
  const [declineReason, setDeclineReason] = useState("");
  const [declining, setDeclining] = useState(false);
  const [declined, setDeclined] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const drawingRef = useRef(false);

  useEffect(() => {
    fetch("/api/esign/view", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token }),
    })
      .then((r) => r.json())
      .then((j) => {
        if (!j.ok) {
          setError(j.error ?? "That signing link is not valid.");
        } else if (j.alreadySigned) {
          setClosed("This document is already signed.");
        } else if (j.declined) {
          setClosed(
            "This document was declined" +
              (j.envelope?.declinedAt ? " on " + String(j.envelope.declinedAt).slice(0, 10) : "") +
              (j.envelope?.declineReason ? ". Reason: " + j.envelope.declineReason : ".")
          );
        } else if (j.expired) {
          setClosed("This signing link has expired. Ask the sender for a fresh link.");
        } else {
          setEnvelope(j.envelope);
          setProposal(j.proposal || null);
          setFields(j.fields || []);
          setName(j.envelope.signerName || "");
          setTyped(j.envelope.signerName || "");
        }
        setLoading(false);
      })
      .catch(() => {
        setError("Could not reach the signing page.");
        setLoading(false);
      });
  }, [token]);

  const canvasPos = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect) return { x: 0, y: 0 };
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  };

  const sign = () => {
    if (!name.trim()) {
      setError("Type your name to sign.");
      return;
    }
    const canvas = canvasRef.current;
    const image = canvas ? canvas.toDataURL("image/png") : "";
    const blank = canvas ? canvas.toDataURL("image/png").length < 200 : true;
    if (!typed.trim() && blank) {
      setError("Type or draw your signature first.");
      return;
    }
    setSigning(true);
    setError("");
    fetch("/api/esign/sign", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        token,
        signerName: name.trim(),
        signatureText: typed.trim(),
        signatureImage: blank ? "" : image,
        fieldValues: textValues,
      }),
    })
      .then((r) => r.json())
      .then((j) => {
        setSigning(false);
        if (!j.ok) {
          setError(j.error ?? "Could not sign that document.");
          return;
        }
        setDone({ signedUrl: j.signedUrl });
      })
      .catch(() => {
        setSigning(false);
        setError("Could not reach the server to sign.");
      });
  };

  const decline = () => {
    if (!name.trim()) {
      setError("Type your name to decline.");
      return;
    }
    if (!declineReason.trim()) {
      setError("Give a reason for declining.");
      return;
    }
    setDeclining(true);
    setError("");
    fetch("/api/esign/decline", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token, signerName: name.trim(), reason: declineReason.trim() }),
    })
      .then((r) => r.json())
      .then((j) => {
        setDeclining(false);
        if (!j.ok) {
          setError(j.error ?? "Could not record that decline.");
          return;
        }
        setDeclined(true);
      })
      .catch(() => {
        setDeclining(false);
        setError("Could not reach the server to decline.");
      });
  };

  return (
    <main style={{ fontFamily: "system-ui", maxWidth: 760, margin: "2rem auto", padding: "0 1rem" }}>
      <h1>Sign a document</h1>
      {loading ? <p>Loading…</p> : null}
      {!loading && closed && !done && !declined ? <p>{closed}</p> : null}
      {!loading && declined ? (
        <p>
          <strong>Declined.</strong> Your reason was recorded and sent back with this document record.
        </p>
      ) : null}
      {!loading && error && !done ? <p style={{ color: "#b91c1c" }}>{error}</p> : null}
      {!loading && done ? (
        <div>
          <p><strong>Signed.</strong> Thank you, the signed copy is saved.</p>
          {done.signedUrl ? (
            <p><a href={done.signedUrl}>Download the signed PDF</a></p>
          ) : (
            <p>Your acceptance is recorded.</p>
          )}
        </div>
      ) : null}
      {!loading && envelope && !done && !declined ? (
        <div>
          <h2>{envelope.title}</h2>
          <p>Signer: {envelope.signerName || envelope.signerEmail || "Signer"}</p>
          {envelope.businessName ? <p>From: {envelope.businessName}</p> : null}
          {envelope.expiresAt ? (
            <p style={{ fontSize: "0.85rem", color: "#6b7280" }}>
              This signing link expires {String(envelope.expiresAt).slice(0, 10)}.
            </p>
          ) : null}
          {envelope.fileUrl ? (
            <iframe src={envelope.fileUrl} title={envelope.title} style={{ width: "100%", height: 480, border: "1px solid #d1d5db" }} />
          ) : null}
          {proposal ? (
            <div>
              {proposal.companyName ? <p>{proposal.companyName}</p> : null}
              {proposal.contact ? <p>Contact: {proposal.contact}</p> : null}
              {proposal.validUntil ? <p>Prices valid until {proposal.validUntil}.</p> : null}
              <h3>Line items</h3>
              {proposal.lines.length === 0 ? (
                <p>No line items listed.</p>
              ) : (
                <ul>
                  {proposal.lines.map((l, i) => (
                    <li key={i}>{l}</li>
                  ))}
                </ul>
              )}
              <p>
                Subtotal {money(proposal.subtotal)} · Tax {money(proposal.tax)} · <strong>Total {money(proposal.total)}</strong>
              </p>
              {proposal.terms ? (
                <div>
                  <h3>Terms</h3>
                  <p>{proposal.terms}</p>
                </div>
              ) : null}
            </div>
          ) : null}
          {fields.length > 0 ? (
            <div>
              <h3>Fields to complete</h3>
              <ul>
                {fields.map((f) => (
                  <li key={f.id}>
                    {f.type} (page {f.page})
                    {f.type === "text" ? (
                      <input
                        value={textValues[f.id] || ""}
                        onChange={(e) => setTextValues({ ...textValues, [f.id]: e.target.value })}
                        placeholder="Type here"
                        style={{ marginLeft: "0.5rem", padding: "0.25rem" }}
                      />
                    ) : null}
                    {f.type === "date" ? (
                      <input
                        type="date"
                        value={textValues[f.id] || ""}
                        onChange={(e) => setTextValues({ ...textValues, [f.id]: e.target.value })}
                        style={{ marginLeft: "0.5rem", padding: "0.25rem" }}
                      />
                    ) : null}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          <h3>Your signature</h3>
          <p>
            <label>
              Your name{" "}
              <input value={name} onChange={(e) => setName(e.target.value)} style={{ padding: "0.25rem" }} />
            </label>
          </p>
          <p>
            <label>
              Type your signature{" "}
              <input value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="Type your name as your signature" style={{ padding: "0.25rem", width: "100%" }} />
            </label>
          </p>
          <p>Or draw it:</p>
          <canvas
            ref={canvasRef}
            width={440}
            height={120}
            style={{ border: "1px solid #d1d5db", touchAction: "none", background: "#fff" }}
            onPointerDown={(e) => {
              drawingRef.current = true;
              const ctx = canvasRef.current?.getContext("2d");
              const p = canvasPos(e);
              ctx?.beginPath();
              ctx?.moveTo(p.x, p.y);
            }}
            onPointerMove={(e) => {
              if (!drawingRef.current) return;
              const ctx = canvasRef.current?.getContext("2d");
              const p = canvasPos(e);
              ctx?.lineTo(p.x, p.y);
              ctx?.stroke();
            }}
            onPointerUp={() => {
              drawingRef.current = false;
            }}
          />
          <p>
            <button type="button" onClick={() => canvasRef.current?.getContext("2d")?.clearRect(0, 0, 440, 120)}>
              Clear drawing
            </button>
          </p>
          {error ? <p style={{ color: "#b91c1c" }}>{error}</p> : null}
          <button type="button" onClick={sign} disabled={signing} style={{ padding: "0.5rem 1rem" }}>
            {signing ? "Signing…" : proposal ? "Accept and sign this proposal" : "Sign this document"}
          </button>
          <p style={{ fontSize: "0.85rem", color: "#6b7280" }}>
            By signing you agree this is your signature on this document. Actus records when you opened this link and when you signed.
          </p>
          <h3>Decline this document</h3>
          <p>
            <label>
              Reason for declining{" "}
              <textarea
                value={declineReason}
                onChange={(e) => setDeclineReason(e.target.value)}
                placeholder="Tell the sender why"
                rows={3}
                style={{ display: "block", width: "100%", padding: "0.25rem", marginTop: "0.25rem" }}
              />
            </label>
          </p>
          <button type="button" onClick={decline} disabled={declining} style={{ padding: "0.5rem 1rem" }}>
            {declining ? "Declining…" : "Decline"}
          </button>
        </div>
      ) : null}
    </main>
  );
}
