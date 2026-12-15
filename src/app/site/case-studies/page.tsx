// Case studies (builder F, feature 26): results fields per study.
import { websiteDb, listSeedRows } from "@/lib/website/store";
import { WEBSITE_DBS } from "@/lib/website/types";
import { headers } from "next/headers";
import { getSite } from "@/lib/website/data";
import { entityTag } from "@/lib/website/access";

export const dynamic = "force-dynamic";

export default async function CaseStudiesPage() {
  const db = await websiteDb();
  const site = await getSite((await headers()).get("host"));
  const studies = (await listSeedRows(db, WEBSITE_DBS.caseStudies)).rows.filter((r) => site && entityTag(r.get("Entity")) === site.entity).map((r) => ({
    id: r.id, title: r.get("Title"), client: r.get("Client"), category: r.get("Category"),
    results: r.get("Results"), summary: r.get("Summary"),
  }));
  return (
    <div style={{ maxWidth: 800, margin: "0 auto", padding: 24 }}>
      <h1>Case studies</h1>
      {studies.map((s) => (
        <article key={s.id} style={{ border: "1px solid #ddd", borderRadius: 8, padding: 16, marginBottom: 16 }}>
          <h2>{s.title}</h2>
          <p>{s.client} · {s.category}</p>
          <p>{s.summary}</p>
          <p><strong>Results:</strong> {s.results}</p>
        </article>
      ))}
    </div>
  );
}
