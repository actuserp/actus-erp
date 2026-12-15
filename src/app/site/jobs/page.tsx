// Job board (builder F, feature 22): fed by hr:job-postings, filters for
// location, department and status, with JobPosting JSON-LD per open job.
import { websiteDb, listSeedRows } from "@/lib/website/store";
import { WEBSITE_DBS } from "@/lib/website/types";
import { JobBoard } from "@/components/website/blocks";
import { headers } from "next/headers";
import { getSite } from "@/lib/website/data";
import { entityTag } from "@/lib/website/access";

export const dynamic = "force-dynamic";

export default async function JobsPage() {
  const db = await websiteDb();
  const site = await getSite((await headers()).get("host"));
  const jobs = (await listSeedRows(db, WEBSITE_DBS.jobs)).rows
    .filter((r) => site && entityTag(r.get("Entity")) === site.entity && r.get("Status") === "Open")
    .map((r) => ({
      id: r.id, title: r.get("Posting"), department: r.get("Department"), location: r.get("Location"),
      status: r.get("Status"), posted: r.get("Posted"), description: r.get("Description"),
    }));
  const open = jobs;
  const jsonLd = {
    "@context": "https://schema.org",
    "@graph": open.map((j) => ({
      "@type": "JobPosting", title: j.title, description: j.description, datePosted: j.posted,
      hiringOrganization: { "@type": "Organization", name: "Actus Workshop" },
      jobLocation: { "@type": "Place", address: j.location },
    })),
  };
  return (
    <div style={{ maxWidth: 800, margin: "0 auto", padding: 24 }}>
      <h1>Jobs</h1>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }} />
      <JobBoard jobs={jobs} />
    </div>
  );
}
