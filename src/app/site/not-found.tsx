// Public 404 (PR4 special page): one main comes from the site
// layout; this renders inside it with real recovery links.
export default function SiteNotFound() {
  return (
    <div style={{ maxWidth: 800, margin: "0 auto", padding: 24 }}>
      <h1>Page not found</h1>
      <p>That page does not exist or has moved.</p>
      <p>
        <a href="/site/features">Features</a> · <a href="/site/industries">Industries</a> ·{" "}
        <a href="/site/pricing">Pricing</a> · <a href="/site/waitlist">Join the waitlist</a>
      </p>
    </div>
  );
}
