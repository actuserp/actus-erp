// Event calendar (builder F, feature 23): fed by the existing
// marketing:events database (no new events DB was needed).
import { websiteDb, listSeedRows } from "@/lib/website/store";
import { WEBSITE_DBS } from "@/lib/website/types";

export const dynamic = "force-dynamic";

export default async function EventsPage() {
  const db = await websiteDb();
  const events = (await listSeedRows(db, WEBSITE_DBS.events)).rows
    .map((r) => ({ id: r.id, name: r.get("Event"), date: r.get("Date"), signups: r.get("Signups"), status: r.get("Status") }))
    .sort((a, b) => a.date.localeCompare(b.date));
  const byMonth = new Map<string, typeof events>();
  for (const e of events) {
    const m = e.date.slice(0, 7);
    byMonth.set(m, [...(byMonth.get(m) ?? []), e]);
  }
  return (
    <main style={{ maxWidth: 800, margin: "0 auto", padding: 24 }}>
      <h1>Events</h1>
      {[...byMonth.entries()].map(([month, list]) => (
        <section key={month}>
          <h2>{month}</h2>
          <ul>{list.map((e) => (
            <li key={e.id}><strong>{e.date}</strong> — {e.name} ({e.status}, {e.signups} signed up)</li>
          ))}</ul>
        </section>
      ))}
    </main>
  );
}
