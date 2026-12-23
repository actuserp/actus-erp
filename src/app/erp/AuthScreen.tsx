"use client";

import { useState } from "react";
import { GENERIC_AUTH_ERROR, login, setupAccount, type AuthSession } from "./auth";

// Login and first-run setup screens, shown before the app opens when
// there is no valid session. The hosted version would look the same:
// a centered card, Actus branding, clear labels, and one generic
// error that never says whether the email exists. No password is ever
// shown or stored here; the session cookie the server sets is what
// keeps the user signed in across page loads.
export default function AuthScreen({
  mode: initialMode,
  defaultAdminName,
  onAuthed,
  onRetry,
}: {
  mode: "login" | "setup";
  defaultAdminName: string;
  onAuthed: (session: AuthSession) => void;
  onRetry?: () => void;
}) {
  // The gate picks the starting screen (setup on first run, login
  // otherwise), but the screens link to each other: on a fresh install
  // the backend has no /api/auth/status yet, so the gate can only show
  // the login screen and the setup screen is reached from its link.
  // Submitting setup when credentials already exist answers 409
  // ("Setup is already complete") and the link back is right here.
  const [mode, setMode] = useState<"login" | "setup">(initialMode);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [bootstrapSecret, setBootstrapSecret] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  function flipMode(next: "login" | "setup") {
    setMode(next);
    setError("");
    setPassword("");
    setConfirm("");
    setBootstrapSecret("");
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    const cleanEmail = email.trim();
    if (!cleanEmail || !password) {
      setError("Enter your email and password.");
      return;
    }
    if (mode === "setup") {
      if (password.length < 8) {
        setError("Choose a password of at least 8 characters.");
        return;
      }
      if (password !== confirm) {
        setError("The two passwords don't match.");
        return;
      }
      if (!bootstrapSecret.trim()) {
        setError("Enter the bootstrap secret from the server environment (ACTUS_BOOTSTRAP_SECRET).");
        return;
      }
    }
    setBusy(true);
    setError("");
    const out =
      mode === "setup" ? await setupAccount(cleanEmail, password, bootstrapSecret.trim()) : await login(cleanEmail, password);
    setBusy(false);
    if (!out.ok) {
      setError(out.error || GENERIC_AUTH_ERROR);
      return;
    }
    if (out.session) onAuthed(out.session);
    else if (onRetry) onRetry();
    else setError("Signed in, but the session could not be read. Reload the page to continue.");
  }

  return (
    <div className="auth-screen">
      <div className="auth-card">
        <div className="auth-brand">Actus</div>
        {mode === "setup" ? (
          <>
            <h1 className="auth-title">Set up your sign-in</h1>
            <p className="auth-sub">
              This is the first time Actus has been opened here.{" "}
              {defaultAdminName && defaultAdminName !== "the default admin"
                ? defaultAdminName + " is the default admin. "
                : "Set up the default admin account. "}
              Choose the
              email and password you will sign in with from now on. After this step, company setup opens so you
              can name your business and build your first process tree. Every setup step can be skipped and
              finished later.
            </p>
          </>
        ) : (
          <>
            <h1 className="auth-title">Sign in to Actus</h1>
            <p className="auth-sub">Sign in to open your workspace.</p>
          </>
        )}
        <form onSubmit={submit}>
          <div className="m-field">
            <label htmlFor="authEmail">Email</label>
            <input
              id="authEmail"
              type="email"
              autoComplete="email"
              autoFocus
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </div>
          <div className="m-field">
            <label htmlFor="authPassword">Password</label>
            <input
              id="authPassword"
              type="password"
              autoComplete={mode === "setup" ? "new-password" : "current-password"}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </div>
          {mode === "setup" ? (
            <>
              <div className="m-field">
                <label htmlFor="authConfirm">Password again</label>
                <input
                  id="authConfirm"
                  type="password"
                  autoComplete="new-password"
                  value={confirm}
                  onChange={(e) => setConfirm(e.target.value)}
                />
              </div>
              <div className="m-field">
                <label htmlFor="authBootstrapSecret">Bootstrap secret</label>
                <p className="auth-sub">
                  This is the ACTUS_BOOTSTRAP_SECRET value set where Actus is deployed, in the server
                  environment. It proves this first sign-in is yours. It is only asked for once.
                </p>
                <input
                  id="authBootstrapSecret"
                  type="password"
                  autoComplete="off"
                  value={bootstrapSecret}
                  onChange={(e) => setBootstrapSecret(e.target.value)}
                />
              </div>
            </>
          ) : null}
          {error ? (
            <p className="auth-error" role="alert">
              {error}
            </p>
          ) : null}
          <button type="submit" className="btn btn-primary auth-submit" disabled={busy}>
            {busy ? "Please wait…" : mode === "setup" ? "Set up and sign in" : "Sign in"}
          </button>
        </form>
        <p className="auth-note">
          {mode === "setup" ? (
            <>
              Already set up?{" "}
              <button type="button" className="auth-link" onClick={() => flipMode("login")}>
                Sign in
              </button>
            </>
          ) : (
            <>
              First time using Actus here?{" "}
              <button type="button" className="auth-link" onClick={() => flipMode("setup")}>
                Set up your sign-in
              </button>
            </>
          )}
        </p>
        <p className="auth-note">
          Your data lives in your own database, on this computer for a local install or in your Supabase project
          for a deployed copy. Signing in here only unlocks this copy.
        </p>
      </div>
    </div>
  );
}
