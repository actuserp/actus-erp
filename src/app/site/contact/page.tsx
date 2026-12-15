// Contact page (builder F, feature 28): renders the contact form block.
import { loadForm } from "@/lib/website/render";
import { FormBlock } from "@/components/website/blocks";
import { headers } from "next/headers";
import { getSite } from "@/lib/website/data";

export const dynamic = "force-dynamic";

export default async function ContactPage() {
  const site = await getSite((await headers()).get("host"));
  const form = site ? await loadForm("wf-f1", site.entity) : null;
  return (
    <div style={{ maxWidth: 800, margin: "0 auto", padding: 24 }}>
      <h1>Contact</h1>
      {form ? <FormBlock form={form} /> : <p>The contact form is not available right now.</p>}
    </div>
  );
}
