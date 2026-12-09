"use client";

// Error boundary for the onboarding route (/onboarding). When the wizard
// throws during render, Next renders this instead of the default
// "Application error" page, so the user gets a plain-language message and
// a way back instead of "see the browser console" (Dec 8, 2026 walkthrough
// P1: the "Review setup" crash page offered no recovery path).
export default function OnboardingError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <main className="ob-wrap">
      <div className="ob-card">
        <p className="ob-eyebrow">Setup hit a problem</p>
        <h1>Something went wrong opening setup</h1>
        <p className="ob-error" role="alert">
          Actus could not open the setup wizard. Your business data is safe; nothing was changed.
          {error?.digest ? ` (Reference: ${error.digest})` : ""}
        </p>
        <p className="ob-sub">
          This is usually a temporary display problem. Try again, or go back to the app and reopen setup from Settings, then Company setup.
        </p>
        <div className="ob-actions">
          <button type="button" className="ob-primary" onClick={() => reset()}>
            Try again
          </button>
          <button type="button" className="ob-btn" onClick={() => { window.location.href = "/onboarding"; }}>
            Back to setup summary
          </button>
          <button type="button" className="ob-link" onClick={() => { window.location.href = "/erp"; }}>
            Go to the app
          </button>
        </div>
      </div>
    </main>
  );
}
