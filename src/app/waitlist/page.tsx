import { getDb } from "@/lib/db";
import { getSessionUserFromHeaders } from "@/lib/auth";
import { listWaitlistSignups } from "@/lib/waitlist";
import StandaloneShell from "@/components/StandaloneShell";
import "../onboarding/onboarding.css";

export const dynamic = "force-dynamic";

// Waitlist admin view. The public form at / stores signups; this
// page lists them for a signed-in admin. Signed-out visitors get a
// sign-in prompt and other roles get a plain refusal. The sidebar
// shows on every version of the page.
export default async function WaitlistPage() {
  const session = await getSessionUserFromHeaders().catch(() => null);
  if (!session) {
    return (
      <StandaloneShell active="waitlist">
        <main className="ob-wrap">
          <div className="ob-card">
            <p className="ob-eyebrow">Waitlist</p>
            <h1>Sign in to see the waitlist</h1>
            <p className="ob-sub">
              The waitlist holds email addresses people shared on the public page, so only a
              signed-in admin can open it.
            </p>
            <div className="ob-actions">
              <a className="ob-primary" href="/erp">
                Sign in
              </a>
              <a className="ob-btn" href="/">
                Back to the public page
              </a>
            </div>
          </div>
        </main>
      </StandaloneShell>
    );
  }
  if (session.role !== "Admin") {
    return (
      <StandaloneShell active="waitlist">
        <main className="ob-wrap">
          <div className="ob-card">
            <p className="ob-eyebrow">Waitlist</p>
            <h1>Admins only</h1>
            <p className="ob-sub">
              You are signed in as {session.name}. The waitlist is open to admins, so ask an
              admin on your team to open it.
            </p>
            <div className="ob-actions">
              <a className="ob-primary" href="/erp">
                Back to the app
              </a>
            </div>
          </div>
        </main>
      </StandaloneShell>
    );
  }
  const signups = await listWaitlistSignups(getDb());
  return (
    <StandaloneShell active="waitlist">
      <main className="ob-wrap">
        <div className="ob-card">
          <p className="ob-eyebrow">Waitlist</p>
          <h1>
            {signups.length} {signups.length === 1 ? "person" : "people"} on the waitlist
          </h1>
          <p className="ob-sub">
            Signups from the public page, oldest first. One email goes out when the series
            starts in January 2027.
          </p>
          {signups.length === 0 ? (
            <p className="ob-note">
              No signups yet. Share the public page and new signups will show here.
            </p>
          ) : (
            <ul className="ob-list">
              {signups.map((s) => (
                <li key={s.id}>
                  <strong>{s.email}</strong>
                  {s.createdAt ? ` · joined ${s.createdAt.slice(0, 10)}` : ""}
                  {s.source ? ` · ${s.source}` : ""}{s.utmCampaign ? ` · campaign ${s.utmCampaign}` : ""}{s.page ? ` · ${s.page}` : ""}
                </li>
              ))}
            </ul>
          )}
          <div className="ob-actions">
            <a className="ob-btn" href="/">
              View the public page
            </a>
            <a className="ob-btn" href="/onboarding">
              Company setup
            </a>
          </div>
        </div>
      </main>
    </StandaloneShell>
  );
}
