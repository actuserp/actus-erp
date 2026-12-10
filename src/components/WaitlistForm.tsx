"use client";

import { useState } from "react";

// TODO: wire waitlist storage before the January 2027 launch. The form
// currently does not save anything anywhere. On submit it tells the visitor
// the waitlist is not live yet and their email was not stored. Before launch,
// add a storage target (for example a mailing list) and send the email there,
// then update the message below to confirm the signup. This is only the
// waitlist for the website. The ERP itself stays local first: its data lives
// on the user's computer, never in a cloud backend.
export default function WaitlistForm() {
  const [email, setEmail] = useState("");
  const [submitted, setSubmitted] = useState(false);

  function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitted(true);
  }

  if (submitted) {
    return (
      <div className="notice" role="status">
        <p>
          The waitlist is not live yet, so your email was not stored. Check
          back when the series starts in January 2027.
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
      <button type="submit">Join the waitlist</button>
    </form>
  );
}
