// Contact form block, public site. V1 renders the form but does not send
// anywhere: form submissions (feature 28, form builder) are a later
// build. Submitting shows that plainly instead of pretending it worked.
"use client";

import { useState } from "react";

export function ContactFormBlock({ heading, text }: { heading: string; text: string }) {
  const [sent, setSent] = useState(false);
  return (
    <section className="wb-section wb-contact-form">
      {heading ? <h2>{heading}</h2> : null}
      {text ? <p>{text}</p> : null}
      {sent ? (
        <p className="wb-note">Thanks — this form is not connected yet, so nothing was sent.</p>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setSent(true);
          }}
        >
          <label>
            Name
            <input type="text" name="name" required />
          </label>
          <label>
            Email
            <input type="email" name="email" required />
          </label>
          <label>
            Message
            <textarea name="message" rows={4} required />
          </label>
          <button type="submit" className="wb-btn">
            Send message
          </button>
        </form>
      )}
    </section>
  );
}
