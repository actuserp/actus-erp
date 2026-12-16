// Usage tab (Dec 10, 2026). A plain page, like /health, /backup and
// /audit: no data of its own, just the deployment mode and the hosted
// plan reference. Two states:
//   - Hosted: a "Coming soon" panel for the transparent usage view.
//     It lists the meters that will appear and the four tiers as
//     reference. Nothing on this panel is live yet, and no usage
//     numbers on it are real: there is no Vercel or Supabase usage
//     integration in this build, so no meter is shown as if it were
//     measuring anything.
//   - Self-hosted (the default): no hosted usage to show, so the page
//     links out to the BPIC website for support.
// The mode comes from the ACTUS_HOSTED server environment variable
// (see src/lib/deployment.ts). The page is force-dynamic so the
// variable is read per request, not baked in at build time.
// Visibility (Dec 11, 2026, Batch 3): the page itself enforces the
// setting, because it has no data route of its own to gate. A
// signed-in user the setting hides sees a plain note instead of the
// page; a signed-out caller still sees it, since nothing here is
// business data.
import { isHostedDeployment } from "@/lib/deployment";
import { getSessionUserFromHeaders } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { isItemVisible } from "@/lib/visibility";
import { formatBytes, readInstallUsage } from "@/lib/usage";
import StandaloneShell from "@/components/StandaloneShell";

export const dynamic = "force-dynamic";

const BPIC_URL = "https://www.businessprocessimprovementconsultant.com";

const METERS: { name: string; detail: string }[] = [
  {
    name: "Website transfer",
    detail: "How much data your public website served this month, against your plan's included transfer.",
  },
  {
    name: "Edge requests",
    detail: "How many requests your public website served this month, against your plan's included requests.",
  },
  {
    name: "Database size",
    detail: "How large your Actus database is, against your plan's included size.",
  },
  {
    name: "File storage",
    detail: "How much file storage your uploads use, against your plan's included storage.",
  },
  {
    name: "API calls",
    detail: "How many API calls Actus made for you this month, against your plan's included calls.",
  },
  {
    name: "Bank connections",
    detail: "How many bank connections you have linked, against your plan's included connections.",
  },
];

const TIERS: { name: string; price: string; included: string }[] = [
  {
    name: "Founders",
    price: "$0 a month",
    included: "Self-hosted. You deploy Actus yourself and pay Vercel, Supabase, and Plaid directly, so there is no hosted usage to show.",
  },
  {
    name: "Hosted Small Business",
    price: "$500 a month",
    included: "Up to 100 GB website transfer, 2 million edge requests, 8 GB database, 10 GB file storage, 1 million API calls, and 2 bank connections.",
  },
  {
    name: "Medium",
    price: "$1,499 a month",
    included: "Included limits scale with the tier.",
  },
  {
    name: "Enterprise",
    price: "Custom, from $5,999 a month",
    included: "Included limits scale with the tier.",
  },
];

export default async function UsagePage() {
  const hosted = isHostedDeployment();
  const session = await getSessionUserFromHeaders();
  const hidden = session
    ? !(await isItemVisible(getDb(), session.defaultEntity, "usage", session.role, session.userId))
    : false;
  if (hidden) {
    return (
      <StandaloneShell active="usage">
        <main style={{ fontFamily: "system-ui", maxWidth: 960, margin: "2rem auto", padding: "0 1rem" }}>
          <h1>Usage</h1>
          <p>Usage is not visible for your role.</p>
        </main>
      </StandaloneShell>
    );
  }
  const usage = session ? await readInstallUsage(getDb()).catch(() => null) : null;
  const usageRows: [string, string][] = usage
    ? [
        ["Databases", usage.databases.toLocaleString("en-US")],
        ["Records", usage.records.toLocaleString("en-US")],
        ["Users", usage.users.toLocaleString("en-US")],
        ["Entities", usage.entities.toLocaleString("en-US")],
        ["Audit entries", usage.auditEntries.toLocaleString("en-US")],
        ["Stored record data (about)", formatBytes(usage.recordBytes)],
      ]
    : [];
  return (
    <StandaloneShell active="usage">
    <main style={{ fontFamily: "system-ui", maxWidth: 960, margin: "2rem auto", padding: "0 1rem" }}>
      <h1>Usage</h1>
      <h2>This install</h2>
      {usage ? (
        <>
          <p>Real counts from this install&apos;s own database, read just now.</p>
          <table style={{ width: "100%", borderCollapse: "collapse", marginBottom: "1.5rem" }}>
            <tbody>
              {usageRows.map(([label, value]) => (
                <tr key={label}>
                  <td style={{ borderBottom: "1px solid #e5e7eb", padding: "0.5rem", fontWeight: 600 }}>{label}</td>
                  <td style={{ borderBottom: "1px solid #e5e7eb", padding: "0.5rem" }}>{value}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      ) : (
        <p>Sign in to see this install&apos;s database, record, user, and entity counts.</p>
      )}
      {hosted ? (
        <>
          <h2>Hosted lab metering</h2>
          <p>
            Metering core is built in the synthetic hosted lab: measured values or explicit unavailable, duplicate-safe receipts, corrections, 70/90/100 percent alerts, no silent upgrade. Provider stats are not connected yet, so no hosted meter here is a bill.
          </p>
          <p>When it arrives, each meter will show four things:</p>
          <ul>
            <li>Your plan&apos;s included limit for that meter.</li>
            <li>Where you are this month.</li>
            <li>What would trigger the next tier up.</li>
            <li>What that next tier costs.</li>
          </ul>
          <h2>Meters</h2>
          <ul>
            {METERS.map((m) => (
              <li key={m.name}>
                <strong>{m.name}.</strong> {m.detail}
              </li>
            ))}
          </ul>
          <h2>Plans</h2>
          <p>Prices are monthly only.</p>
          <table style={{ width: "100%", borderCollapse: "collapse" }}>
            <thead>
              <tr>
                <th style={{ textAlign: "left", borderBottom: "1px solid #e5e7eb", padding: "0.5rem" }}>Plan</th>
                <th style={{ textAlign: "left", borderBottom: "1px solid #e5e7eb", padding: "0.5rem" }}>Price</th>
                <th style={{ textAlign: "left", borderBottom: "1px solid #e5e7eb", padding: "0.5rem" }}>Included usage</th>
              </tr>
            </thead>
            <tbody>
              {TIERS.map((t) => (
                <tr key={t.name}>
                  <td style={{ borderBottom: "1px solid #e5e7eb", padding: "0.5rem", fontWeight: 600 }}>{t.name}</td>
                  <td style={{ borderBottom: "1px solid #e5e7eb", padding: "0.5rem", whiteSpace: "nowrap" }}>{t.price}</td>
                  <td style={{ borderBottom: "1px solid #e5e7eb", padding: "0.5rem" }}>{t.included}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      ) : (
        <>
          <p>
            You run Actus yourself, so there is no hosted usage to show here. Your costs are the
            ones you pay directly to Vercel, Supabase, and Plaid.
          </p>
          <p>
            If you need support, contact Brendan{" "}
            <a href={BPIC_URL} target="_blank" rel="noreferrer">
              here
            </a>
            .
          </p>
        </>
      )}
    </main>
    </StandaloneShell>
  );
}
