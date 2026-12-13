// Invite accept page: /invite/<token>. The token in the link is
// the credential. The page names the business, the role, and the
// invited email, then asks for a name and a password. Accepting
// creates the account and joins the business. An email with an
// existing account keeps its password and signs in as usual.
"use client";

import { use, useEffect, useState } from "react";

type InviteView = {
  email: string;
  role: string;
  businessName: string;
  invitedByName: string;
  expiresAt: string;
  accountExists: boolean | null;
};

type Accepted = {
  name: string;
  role: string;
  businessName: string;
  passwordSet: boolean;
  signedIn: boolean;
};

const pageStyle: React.CSSProperties = {
  fontFamily: "system-ui",
  maxWidth: 480,
  margin: "3rem auto",
  padding: "0 1rem",
  lineHeight: 1.5,
};
const labelStyle: React.CSSProperties = { display: "block", marginTop: "1rem", fontWeight: 600 };
const inputStyle: React.CSSProperties = {
  display: "block",
  width: "100%",
  boxSizing: "border-box",
  marginTop: "0.25rem",
  padding: "0.55rem",
  fontSize: "1rem",
};
const buttonStyle: React.CSSProperties = {
  marginTop: "1.25rem",
  padding: "0.65rem 1.1rem",
  fontSize: "1rem",
  cursor: "pointer",
};

export default function InvitePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = use(params);
  const [invite, setInvite] = useState<InviteView | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [accepting, setAccepting] = useState(false);
  const [done, setDone] = useState<Accepted | null>(null);

  useEffect(() => {
    fetch("/api/invites/view", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token }),
    })
      .then((r) => r.json())
      .then((j) => {
        if (!j.ok) setError(j.error ?? "That invite link is not valid.");
        else setInvite(j.invite);
        setLoading(false);
      })
      .catch(() => {
        setError("Could not reach Actus. Check your connection and reload this page.");
        setLoading(false);
      });
  }, [token]);

  function accept() {
    if (!invite) return;
    setError("");
    if (invite.accountExists !== true) {
      if (name.trim().length < 2) {
        setError("Enter your name so the team knows who joined.");
        return;
      }
      if (password.length < 8) {
        setError("Password must be at least 8 characters.");
        return;
      }
      if (password !== confirm) {
        setError("The two passwords do not match. Type them again.");
        return;
      }
    }
    setAccepting(true);
    fetch("/api/invites/accept", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token, name: name.trim(), password }),
    })
      .then((r) => r.json())
      .then((j) => {
        setAccepting(false);
        if (!j.ok) {
          setError(j.error ?? "That invite could not be accepted.");
          return;
        }
        setDone({
          name: j.name,
          role: j.role,
          businessName: j.businessName,
          passwordSet: Boolean(j.passwordSet),
          signedIn: Boolean(j.signedIn),
        });
      })
      .catch(() => {
        setAccepting(false);
        setError("Could not reach Actus. Check your connection and try again.");
      });
  }

  if (loading) {
    return (
      <main style={pageStyle}>
        <h1>Team invite</h1>
        <p>Loading your invite.</p>
      </main>
    );
  }

  if (done) {
    return (
      <main style={pageStyle}>
        <h1>Welcome to {done.businessName}</h1>
        <p>
          {done.name}, you joined {done.businessName} as {done.role}. The public team channels
          are open to you now. Private channels open when a member adds you.
        </p>
        {done.signedIn ? (
          <p>
            You are signed in. <a href="/erp">Open Actus</a> to get started.
          </p>
        ) : (
          <p>
            {done.passwordSet
              ? "Your account is ready. "
              : "Your existing account keeps its current password. "}
            <a href="/erp">Sign in to Actus</a> to get started.
          </p>
        )}
      </main>
    );
  }

  if (!invite) {
    return (
      <main style={pageStyle}>
        <h1>Team invite</h1>
        <p style={{ color: "#b91c1c" }}>{error || "That invite link is not valid."}</p>
      </main>
    );
  }

  const expiry = new Date(invite.expiresAt).toLocaleDateString("en-US", {
    month: "long",
    day: "numeric",
    year: "numeric",
  });

  return (
    <main style={pageStyle}>
      <h1>Join {invite.businessName}</h1>
      <p>
        {invite.invitedByName
          ? invite.invitedByName + " invited " + invite.email + " to join "
          : "You were invited to join "}
        {invite.businessName} as {invite.role}. This link works once and expires on {expiry}.
      </p>
      {invite.accountExists === true ? (
        <p>
          An account already exists for {invite.email}. Accepting adds {invite.businessName} to
          your account. Your password stays the same, and you sign in as usual after accepting.
        </p>
      ) : (
        <>
          <label style={labelStyle}>
            Your name
            <input
              style={inputStyle}
              value={name}
              onChange={(e) => setName(e.target.value)}
              autoComplete="name"
              placeholder="First and last name"
            />
          </label>
          <label style={labelStyle}>
            Email
            <input style={inputStyle} value={invite.email} readOnly autoComplete="email" />
          </label>
          <label style={labelStyle}>
            Create a password
            <input
              style={inputStyle}
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="new-password"
              placeholder="At least 8 characters"
            />
          </label>
          <label style={labelStyle}>
            Type the password again
            <input
              style={inputStyle}
              type="password"
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
              autoComplete="new-password"
            />
          </label>
        </>
      )}
      {error ? <p style={{ color: "#b91c1c" }}>{error}</p> : null}
      <button type="button" style={buttonStyle} onClick={accept} disabled={accepting}>
        {accepting ? "Joining" : "Accept invite and join " + invite.businessName}
      </button>
      <p style={{ fontSize: "0.85rem", color: "#6b7280" }}>
        Anyone with this link can accept the invite for {invite.email}. Keep the link to
        yourself.
      </p>
    </main>
  );
}
