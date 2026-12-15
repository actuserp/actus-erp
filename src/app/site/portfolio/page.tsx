// Portfolio / gallery (builder F, feature 27).
import { websiteDb, listSeedRows } from "@/lib/website/store";
import { WEBSITE_DBS } from "@/lib/website/types";
import { headers } from "next/headers";
import { getSite } from "@/lib/website/data";
import { entityTag } from "@/lib/website/access";
import { OptimizedImage } from "@/components/website/blocks";

export const dynamic = "force-dynamic";

export default async function PortfolioPage() {
  const db = await websiteDb();
  const site = await getSite((await headers()).get("host"));
  const items = (await listSeedRows(db, WEBSITE_DBS.portfolio)).rows.filter((r) => site && entityTag(r.get("Entity")) === site.entity).map((r) => ({
    id: r.id, title: r.get("Title"), category: r.get("Category"), image: r.get("Image"), description: r.get("Description"),
  }));
  const categories = [...new Set(items.map((i) => i.category))];
  return (
    <div style={{ maxWidth: 800, margin: "0 auto", padding: 24 }}>
      <h1>Portfolio</h1>
      {categories.map((c) => (
        <section key={c}>
          <h2>{c}</h2>
          <ul style={{ listStyle: "none", padding: 0, display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 16 }}>
            {items.filter((i) => i.category === c).map((i) => (
              <li key={i.id}>
                <OptimizedImage src={i.image} alt={i.title} width={400} height={300} />
                <strong>{i.title}</strong><p>{i.description}</p>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
