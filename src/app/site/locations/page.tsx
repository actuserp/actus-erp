// Location pages with maps (builder F, feature 24).
import { websiteDb, listSeedRows } from "@/lib/website/store";
import { WEBSITE_DBS } from "@/lib/website/types";
import { headers } from "next/headers";
import { getSite } from "@/lib/website/data";
import { entityTag } from "@/lib/website/access";
import { EmbedBlock } from "@/components/website/blocks";

export const dynamic = "force-dynamic";

export default async function LocationsPage() {
  const db = await websiteDb();
  const site = await getSite((await headers()).get("host"));
  const locations = (await listSeedRows(db, WEBSITE_DBS.locations)).rows.filter((r) => site && entityTag(r.get("Entity")) === site.entity).map((r) => ({
    id: r.id, name: r.get("Location"), address: r.get("Address"), city: r.get("City"),
    hours: r.get("Hours"), phone: r.get("Phone"), map: r.get("Map"),
  }));
  return (
    <div style={{ maxWidth: 800, margin: "0 auto", padding: 24 }}>
      <h1>Locations</h1>
      {locations.map((l) => (
        <section key={l.id} style={{ marginBottom: 32 }}>
          <h2>{l.name}</h2>
          <p>{l.address}, {l.city}<br />{l.hours}<br />{l.phone}</p>
          <EmbedBlock url={l.map} />
        </section>
      ))}
    </div>
  );
}
