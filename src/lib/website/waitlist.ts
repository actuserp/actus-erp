import type { ActusDb } from "../db";
import { addWaitlistSignup, normalizeAttribution, type WaitlistAttribution } from "../waitlist";
import { loadSites } from "./access";
import { createCrmLead } from "./content";

/** The installation owner opts one public site into CRM capture.
 * Never infer the destination business from submitted form fields. */
export async function joinWebsiteWaitlist(
  db: ActusDb, email: unknown, input: WaitlistAttribution,
  context: {siteId?: string; host: string; name?: unknown}
) {
  if (!context.siteId || input.source !== "website-waitlist") return addWaitlistSignup(db, email, input);
  const site = (await loadSites(db)).find(s => s.id === context.siteId && s.status === "Published");
  const domain = site?.domain.trim().toLowerCase().replace(/^https?:\/\//, "").split("/")[0].split(":")[0];
  if (!site?.entity || !domain || domain !== context.host.toLowerCase()) {
    throw new Error("The configured waitlist site is unavailable.");
  }
  return db.withTransaction(async tx => {
    const result = await addWaitlistSignup(tx, email, input);
    if (result.created) {
      const attr = normalizeAttribution(input);
      await createCrmLead(tx, {
        name: String(context.name ?? "").trim().slice(0,100) || result.email,
        email: result.email, entity: site.entity, formName: "Actus waitlist",
        message: [attr.source, attr.utmSource, attr.utmMedium, attr.utmCampaign, attr.page].filter(Boolean).join(" · "),
      });
    }
    return result;
  });
}
