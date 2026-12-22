// Hosted lab H01-H08. Local synthetic only: no purchases, no public
// deploy, no real charges, no live customer data. Shows the pilot
// model and decision evidence Brendan reviews before any paid invite.
import StandaloneShell from "@/components/StandaloneShell";
import { syntheticLabSummary, pilotDecision, BACKUP_COVERAGE } from "@/lib/hosted-lab";

export const dynamic = "force-dynamic";

export default function HostedLabPage() {
  const lab = syntheticLabSummary();
  const decision = pilotDecision({}, { perInstallationCents: null });
  return (
    <StandaloneShell active="hosted-lab">
      <main style={{ fontFamily: "system-ui", maxWidth: 960, margin: "2rem auto", padding: "0 1rem" }}>
        <h1>Hosted lab</h1>
        <p><strong>Synthetic only.</strong> Separate installation per unrelated customer. Platform stores lifecycle, billing, aggregate usage, and support metadata only. No customer record viewer by default.</p>
        <h2>Synthetic installations</h2>
        <ul>{lab.installations.map((i, n) => <li key={n}>{n === 0 ? "North" : "South"} · {i.installation} · {i.state} · schema {i.schema}</li>)}</ul>
        <h2>Plans, monthly only, never per seat</h2>
        <ul>
          <li>Founders self-hosted: $0</li>
          <li>Small Business: $500/month · referral accrual $100/month at 20%</li>
          <li>Medium: $1,499/month</li>
          <li>Enterprise: custom from $5,999/month</li>
        </ul>
        <p>Referral payouts are disabled until terms review. Sandbox billing only in lab.</p>
        <h2>Support</h2>
        <p>Customer admin approves a short read-only scope, 30 minutes by default. Every request checks grant, scope, and time. Revocation is immediate. Credentials, unrestricted exports, and impersonation are excluded.</p>
        <h2>Backup coverage</h2>
        <ul>{BACKUP_COVERAGE.map(c => <li key={c}>{c}</li>)}</ul>
        <h2>Review installation evidence</h2>
        <p>Run <code>npm run hosted:preflight -- &lt;lab-directory&gt; &lt;release-digest&gt;</code> on the operator machine.
          It checks the two installation bindings, recent health samples and eight rehearsal files.
          A passing report still requires independent review. Customer invitations stay disabled.</p>
        <h2>Paid pilot decision</h2>
        <p>{decision.decision}. Missing evidence: {decision.missing.join(", ")}.</p>
        <p>{decision.note}</p>
      </main>
    </StandaloneShell>
  );
}
