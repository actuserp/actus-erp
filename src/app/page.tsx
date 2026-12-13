import WaitlistForm from "@/components/WaitlistForm";

const FEATURES: { name: string; blurb: string }[] = [
  { name: "Accounting", blurb: "Invoices, bills, and the books." },
  { name: "Sales and orders", blurb: "Quotes, orders, and fulfillment." },
  { name: "CRM", blurb: "Customers, contacts, and the pipeline." },
  { name: "Purchasing", blurb: "Suppliers, purchase orders, and receiving." },
  { name: "Inventory", blurb: "Stock levels, locations, and counts." },
  {
    name: "Reporting",
    blurb: "Numbers across every module, in one place.",
  },
  {
    name: "Users, roles, and audit",
    blurb: "Who can see and change what, with a record of it.",
  },
  {
    name: "Projects and jobs",
    blurb: "Jobs, tasks, and time, tracked to the work.",
  },
  { name: "HR basics", blurb: "People, roles, and time off." },
  {
    name: "Process trees and workflows",
    blurb: "The tree of how work flows, inside the ERP.",
  },
  {
    name: "Notion-style databases and views",
    blurb: "Tables and views you shape around your business.",
  },
  { name: "Integrations", blurb: "Connect the tools you already use." },
  {
    name: "Website, marketing, advertising, social media, and content calendar",
    blurb: "The public face of the business, planned in the same place.",
  },
];

export default function Home() {
  return (
    <main>
      <header>
        <div className="wordmark">
          Actus<span>.</span>
        </div>
        <h1>Open-source, AI-first ERP for small businesses.</h1>
        <p className="lede">
          Business Process Improvement Consultant maps the process. Actus runs
          it.
        </p>
        <p>
          Every module is built so AI can read its data and use it as
          context. The data across all thirteen modules is the AI context
          layer, so AI can answer and act from the full business record.
        </p>
        <p>
          Your copy, your cloud. Download Actus, run it locally with
          Next.js and local Supabase, then deploy your own copy on Vercel
          with your own Supabase and Plaid accounts. Your data lives in
          your database, not ours.
        </p>
        <p>
          Already running Actus? <a href="/erp">Sign in to your workspace</a>.
          New here? Join the waitlist below, and the January series walks
          through setup from the first process tree.
        </p>
      </header>

      <section aria-labelledby="features-heading">
        <h2 id="features-heading">Thirteen features, one system</h2>
        <p>
          Open source and a la carte. Download it, run it yourself, and
          shape it with your own AI tools. If it is not perfect, you can
          hire us to customize it.
        </p>
        <ul className="feature-list">
          {FEATURES.map((feature) => (
            <li key={feature.name}>
              <strong>{feature.name}</strong>
              <span>{feature.blurb}</span>
            </li>
          ))}
        </ul>
      </section>

      <section aria-labelledby="build-heading">
        <h2 id="build-heading">Built in public, one module a day</h2>
        <div className="days">
          <p>
            Starting January 2027, Actus is built in public over 100
            weekdays, one module a day. Follow along, use the code, and shape
            what gets built next.
          </p>
          <p>
            The waitlist is open now. Leave your email below and we will let
            you know when the series starts.
          </p>
        </div>
      </section>

      <section className="waitlist" aria-labelledby="waitlist-heading">
        <h2 id="waitlist-heading">Join the waitlist</h2>
        <p>
          One email when the series starts in January 2027. Nothing else.
        </p>
        <WaitlistForm />
      </section>

      <footer>
        <p>
          Actus is open source under the MIT license. Built by Business
          Process Improvement Consultant.
        </p>
      </footer>
    </main>
  );
}
