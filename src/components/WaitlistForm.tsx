"use client";

import { useState } from "react";

// Waitlist form for the public landing page. Submitting stores the
// email through POST /api/waitlist (waitlist_signups, migration
// 0016). A repeat join keeps one row and says so. Errors stay on
// the form with the typed email kept, so the visitor can fix it
// and send again.
export default function WaitlistForm() {
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState<"" | "joined" | "already">("");

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const res = await fetch("/api/waitlist", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email }),
      });
      const json = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        alreadyJoined?: boolean;
        error?: string;
      };
      if (!res.ok || !json.ok) {
        setError(json.error || "Could not save your signup. Try again in a moment.");
        setBusy(false);
        return;
      }
      setDone(json.alreadyJoined ? "already" : "joined");
    } catch {
      setError("Could not reach the server. Check your connection and try again.");
    }
    setBusy(false);
  }

  if (done) {
    return (
      <div className="notice" role="status">
        <p>
          {done === "already"
            ? "That email is already on the waitlist. One email will go out when the series starts in January 2027."
            : "You are on the waitlist. One email will go out when the series starts in January 2027."}
        </p>
      </div>
    );
  }

  return (
    <form onSubmit={handleSubmit}>
      <label htmlFor="waitlist-email" className="sr-only">
        Email address
      </label>
      <input
        id="waitlist-email"
        type="email"
        required
        value={email}
        onChange={(event) => setEmail(event.target.value)}
        placeholder="you@yourbusiness.com"
        autoComplete="email"
      />
      <button type="submit" disabled={busy}>
        {busy ? "Joining..." : "Join the waitlist"}
      </button>
      {error ? (
        <p className="notice" role="alert">
          {error}
        </p>
      ) : null}
    </form>
  );
}
