// Event calendar (builder F, feature 23): fed by the existing
// marketing:events database (no new events DB was needed).
import { websiteDb, listSeedRows } from "@/lib/website/store";
import { WEBSITE_DBS } from "@/lib/website/types";
import { headers } from "next/headers";
import { getSite } from "@/lib/website/data";
import { entityTag } from "@/lib/website/access";

export const dynamic = "force-dynamic";

export default async function EventsPage() {
  const db = await websiteDb();
  const site = await getSite((await headers()).get("host"));
  const events = (await listSeedRows(db, WEBSITE_DBS.events)).rows
    .filter((r) => site && entityTag(r.get("Entity")) === site.entity && ["Published", "Open", "Active", "Live"].includes(r.get("Status")))
    .map((r) => ({ id: r.id, name: r.get("Event"), date: r.get("Date"), status: r.get("Status") }))
    .sort((a, b) => a.date.localeCompare(b.date));
  const byMonth = new Map<string, typeof events>();
  for (const e of events) {
    const m = e.date.slice(0, 7);
    byMonth.set(m, [...(byMonth.get(m) ?? []), e]);
  }
  return (
    <div style={{ maxWidth: 800, margin: "0 auto", padding: 24 }}>
      <h1>Events</h1>
      {[...byMonth.entries()].map(([month, list]) => (
        <section key={month}>
          <h2>{month}</h2>
          <ul>{list.map((e) => (
            <li key={e.id}><strong>{e.date}</strong> — {e.name} ({e.status})</li>
          ))}</ul>
        </section>
      ))}
    </div>
  );
}
