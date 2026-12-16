// Actus draft SEO targets (Dec 15, 2026 keyword research, 7,517
// unique terms). Volumes are average monthly searches, November
// figure where the research called it out. Page language targets
// field service and agency buyers, process mapping, and AI
// implementation. The Doctor refreshes the Actus draft only when
// its body is still the unchanged starter below, never user edits.
import { actusStarterPage } from "./builder";
import { stringifyPuckBody } from "./puck-data";

export const ACTUS_SEO_KEYWORDS = [
  { term: "erp small business", volume: 2400 },
  { term: "erp software for small business", volume: 2400 },
  { term: "free accounting software for small business", volume: 4400 },
  { term: "open source crm", volume: 1900, november: 2900 },
  { term: "payroll small business", volume: 3600 },
  { term: "business dashboard", volume: 1000 },
  { term: "field service software small business", volume: 590, november: 1600 },
  { term: "open source erp", volume: 590 },
  { term: "open source accounting", volume: 590 },
  { term: "service business management", volume: 480 },
  { term: "business process improvement consultant", volume: 390, november: 880 },
] as const;

export const ACTUS_SEO_TITLE =
  "Actus ERP: open source ERP for small business";
export const ACTUS_SEO_DESCRIPTION =
  "Actus is open source ERP for small business: field service software, service business management, process mapping, CRM, accounting, payroll, and a business dashboard in one place, with AI implementation built in.";

const OLD_ACTUS_STARTER_BODY = "{\"root\":{\"props\":{\"title\":\"Actus ERP\",\"design\":{\"fontHeading\":\"system-ui, -apple-system, sans-serif\",\"fontBody\":\"system-ui, -apple-system, sans-serif\",\"colorPrimary\":\"#1d4ed8\",\"colorSecondary\":\"#0f766e\",\"colorBackground\":\"#ffffff\",\"colorText\":\"#1a1d21\",\"sectionPadding\":56,\"headerText\":\"Actus ERP\",\"headerLinks\":[{\"label\":\"Constraints\",\"href\":\"#constraints\"},{\"label\":\"Process tree\",\"href\":\"#process-tree\"},{\"label\":\"Pricing\",\"href\":\"#pricing\"}],\"footerText\":\"Actus ERP. Built in the open, one process at a time.\",\"footerLinks\":[{\"label\":\"Join the waitlist\",\"href\":\"/\"}],\"customCss\":\"\"}}},\"content\":[{\"type\":\"Hero\",\"props\":{\"id\":\"Hero-mxnlo13w-1\",\"heading\":\"Run the whole business from one process tree.\",\"subheading\":\"Actus maps how work flows, finds the constraint holding growth back, and keeps CRM, sales, projects, accounting, and your website in one place.\",\"ctaLabel\":\"Join the waitlist\",\"ctaHref\":\"/\",\"align\":\"left\",\"background\":\"dark\"}},{\"type\":\"Features\",\"props\":{\"id\":\"Features-mxnlo13w-2\",\"heading\":\"Start with the constraint\",\"subheading\":\"Actus weighs supply against demand with your own numbers, names the limiting step, and turns the fix into a tracked experiment.\",\"items\":[{\"title\":\"Evidence first\",\"text\":\"Deals, quotes, orders, capacity, and overdue work feed one diagnosis with a confidence level.\"},{\"title\":\"One bottleneck\",\"text\":\"The verdict names the side and the step that limits growth, with the signals behind it.\"},{\"title\":\"Tracked follow-through\",\"text\":\"Every prescription becomes an experiment with an owner, a target, and a review date.\"}]}},{\"type\":\"Features\",\"props\":{\"id\":\"Features-mxnlo13w-3\",\"heading\":\"The process tree is the home view\",\"subheading\":\"Demand, supply, and operations processes sit on one tree. Steps belong to roles, and each workflow carries its owner, tools, and handoffs.\",\"items\":[{\"title\":\"Map the work\",\"text\":\"Draw each process once. The tree shows how a lead becomes a delivered, paid job.\"},{\"title\":\"Assign roles\",\"text\":\"Steps name the role responsible, so the process survives staff changes.\"},{\"title\":\"Run the workflow\",\"text\":\"Executable workflows turn the map into tasks, approvals, and AI help at the step.\"}]}},{\"type\":\"Features\",\"props\":{\"id\":\"Features-mxnlo13w-4\",\"heading\":\"Workflows and AI, inside the ERP\",\"subheading\":\"Connect the AI provider you already pay for. Skills live in Actus as data, linked to the workflow tasks that use them.\",\"items\":[{\"title\":\"Any provider\",\"text\":\"ChatGPT, Claude, Groq, and Flo connect with your own API keys, encrypted per business.\"},{\"title\":\"Permission scoped\",\"text\":\"Retrieval respects the signed-in user, their business, and the fields their role may see.\"},{\"title\":\"Honest answers\",\"text\":\"The assistant answers from ERP data and says so plainly when the data does not cover a question.\"}]}},{\"type\":\"Features\",\"props\":{\"id\":\"Features-mxnlo13w-5\",\"heading\":\"Templates for local service businesses\",\"subheading\":\"Start from a working setup for your trade, then shape it. Website templates for plumbers, consultants, and landscapers open in the same visual editor as this page.\",\"items\":[{\"title\":\"Business templates\",\"text\":\"Tabs, databases, workflows, and dashboards installed in one step, recorded per business.\"},{\"title\":\"Website builder\",\"text\":\"Pages built from structured blocks, published to your site, with forms that create CRM leads.\"},{\"title\":\"Database sections\",\"text\":\"Services, team, jobs, projects, and reviews on the site stay in step with the records behind them.\"}]}},{\"type\":\"Pricing\",\"props\":{\"id\":\"Pricing-mxnlo13w-6\",\"heading\":\"Pricing\",\"subheading\":\"Monthly only. Download Actus free and host it yourself, or let us host it for you.\",\"plans\":[{\"name\":\"Founders\",\"price\":\"$0\",\"period\":\"self-hosted\",\"features\":[\"Free download\",\"Deploy on your own Vercel and Supabase\",\"Your data stays in your accounts\"],\"highlighted\":false},{\"name\":\"Hosted Small Business\",\"price\":\"$500\",\"period\":\"per month\",\"features\":[\"Actus hosted for you\",\"Updates handled\",\"Email support\"],\"highlighted\":true},{\"name\":\"Hosted Medium\",\"price\":\"$1,499\",\"period\":\"per month\",\"features\":[\"Higher usage limits\",\"Priority support\",\"Onboarding help\"],\"highlighted\":false},{\"name\":\"Enterprise\",\"price\":\"From $5,999\",\"period\":\"per month\",\"features\":[\"Custom limits\",\"Dedicated support\",\"Migration planning\"],\"highlighted\":false}]}},{\"type\":\"ContactForm\",\"props\":{\"id\":\"ContactForm-mxnlo13w-7\",\"heading\":\"Join the waitlist\",\"subheading\":\"Tell us about your business. We reply with next steps and a first look at the build.\",\"buttonLabel\":\"Join the waitlist\",\"formId\":\"wf-f1\"}},{\"type\":\"Footer\",\"props\":{\"id\":\"Footer-mxnlo13w-8\",\"businessName\":\"Actus ERP\",\"tagline\":\"Built in the open, one process at a time.\",\"phone\":\"\",\"email\":\"\"}}],\"zones\":{}}";

// The homepage starter before Builder PR2 (Dec 15, 2026). A draft
// still carrying this exact body, block IDs aside, is unchanged and
// refreshable to the new homepage; any owner edit makes it theirs.
const PREVIOUS_ACTUS_STARTER_BODY = "{\"root\":{\"props\":{\"title\":\"Actus ERP: open source ERP for small business\",\"design\":{\"fontHeading\":\"system-ui, -apple-system, sans-serif\",\"fontBody\":\"system-ui, -apple-system, sans-serif\",\"colorPrimary\":\"#1d4ed8\",\"colorSecondary\":\"#0f766e\",\"colorBackground\":\"#ffffff\",\"colorText\":\"#1a1d21\",\"sectionPadding\":56,\"headerText\":\"Actus ERP\",\"headerLinks\":[{\"label\":\"Constraints\",\"href\":\"#constraints\"},{\"label\":\"Process tree\",\"href\":\"#process-tree\"},{\"label\":\"Pricing\",\"href\":\"#pricing\"}],\"footerText\":\"Actus ERP. Built in the open, one process at a time.\",\"footerLinks\":[{\"label\":\"Join the waitlist\",\"href\":\"/\"}],\"customCss\":\"\"}}},\"content\":[{\"type\":\"Hero\",\"props\":{\"id\":\"Hero-mxotk44c-1\",\"heading\":\"Open source ERP for small business, run from one process tree.\",\"subheading\":\"Actus is field service software for small business and service business management for agencies. Process mapping shows how work flows, the constraint view finds what holds growth back, and open source CRM, sales, projects, open source accounting, payroll for small business, and your website live in one business dashboard.\",\"ctaLabel\":\"Join the waitlist\",\"ctaHref\":\"/\",\"align\":\"left\",\"background\":\"dark\"}},{\"type\":\"Features\",\"props\":{\"id\":\"Features-mxotk44c-2\",\"heading\":\"Start with the constraint\",\"subheading\":\"Actus weighs supply against demand with your own numbers, names the limiting step, and turns the fix into a tracked experiment.\",\"items\":[{\"title\":\"Evidence first\",\"text\":\"Deals, quotes, orders, capacity, and overdue work feed one diagnosis with a confidence level.\"},{\"title\":\"One bottleneck\",\"text\":\"The verdict names the side and the step that limits growth, with the signals behind it.\"},{\"title\":\"Tracked follow-through\",\"text\":\"Every prescription becomes an experiment with an owner, a target, and a review date.\"}]}},{\"type\":\"Features\",\"props\":{\"id\":\"Features-mxotk44c-3\",\"heading\":\"Process mapping: the process tree is the home view\",\"subheading\":\"Demand, supply, and operations processes sit on one tree. Steps belong to roles, and each workflow carries its owner, tools, and handoffs.\",\"items\":[{\"title\":\"Map the work\",\"text\":\"Draw each process once. The tree shows how a lead becomes a delivered, paid job.\"},{\"title\":\"Assign roles\",\"text\":\"Steps name the role responsible, so the process survives staff changes.\"},{\"title\":\"Run the workflow\",\"text\":\"Executable workflows turn the map into tasks, approvals, and AI help at the step.\"}]}},{\"type\":\"Features\",\"props\":{\"id\":\"Features-mxotk44c-4\",\"heading\":\"AI implementation, inside the ERP\",\"subheading\":\"Connect the AI provider you already pay for. Skills live in Actus as data, linked to the workflow tasks that use them.\",\"items\":[{\"title\":\"Any provider\",\"text\":\"ChatGPT, Claude, Groq, and Flo connect with your own API keys, encrypted per business.\"},{\"title\":\"Permission scoped\",\"text\":\"Retrieval respects the signed-in user, their business, and the fields their role may see.\"},{\"title\":\"Honest answers\",\"text\":\"The assistant answers from ERP data and says so plainly when the data does not cover a question.\"}]}},{\"type\":\"Features\",\"props\":{\"id\":\"Features-mxotk44c-5\",\"heading\":\"Field service and agency templates\",\"subheading\":\"Start from a working setup for your trade or agency, then shape it. Accounting and payroll in the same system as jobs, quotes, and invoices.\",\"items\":[{\"title\":\"Business templates\",\"text\":\"Custom fields, custom tabs and subtabs, relational fields, and custom reporting installed in one step, recorded per business.\"},{\"title\":\"Website builder\",\"text\":\"Pages built from structured blocks, published to your site, with forms that create CRM leads.\"},{\"title\":\"Database sections\",\"text\":\"Services, team, jobs, projects, and reviews on the site stay in step with the records behind them.\"}]}},{\"type\":\"Pricing\",\"props\":{\"id\":\"Pricing-mxotk44c-6\",\"heading\":\"Pricing\",\"subheading\":\"Monthly only. Download the open source ERP free and host it yourself, or let us host it for you. Built with a business process improvement consultant view of how small and mid-size businesses actually run.\",\"plans\":[{\"name\":\"Founders\",\"price\":\"$0\",\"period\":\"self-hosted\",\"features\":[\"Free download\",\"Deploy on your own Vercel and Supabase\",\"Your data stays in your accounts\"],\"highlighted\":false},{\"name\":\"Hosted Small Business\",\"price\":\"$500\",\"period\":\"per month\",\"features\":[\"Actus hosted for you\",\"Updates handled\",\"Email support\"],\"highlighted\":true},{\"name\":\"Hosted Medium\",\"price\":\"$1,499\",\"period\":\"per month\",\"features\":[\"Higher usage limits\",\"Priority support\",\"Onboarding help\"],\"highlighted\":false},{\"name\":\"Enterprise\",\"price\":\"From $5,999\",\"period\":\"per month\",\"features\":[\"Custom limits\",\"Dedicated support\",\"Migration planning\"],\"highlighted\":false}]}},{\"type\":\"ContactForm\",\"props\":{\"id\":\"ContactForm-mxotk44c-7\",\"heading\":\"Join the waitlist\",\"subheading\":\"Tell us about your business. We reply with next steps and a first look at the build.\",\"buttonLabel\":\"Join the waitlist\",\"formId\":\"wf-f1\"}},{\"type\":\"Footer\",\"props\":{\"id\":\"Footer-mxotk44c-8\",\"businessName\":\"Actus ERP\",\"tagline\":\"Built in the open, one process at a time.\",\"phone\":\"\",\"email\":\"\"}}],\"zones\":{}}";

function canonical(value: unknown): string {
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  if (value && typeof value === "object") {
    return "{" + Object.keys(value as Record<string, unknown>).sort()
      .map((k) => JSON.stringify(k) + ":" + canonical((value as Record<string, unknown>)[k]))
      .join(",") + "}";
  }
  return JSON.stringify(value) ?? "null";
}

function stripBlockIds(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripBlockIds);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (k === "id" && typeof v === "string" && /^(Hero|Features|Pricing|ContactForm|Footer)-/.test(v)) continue;
      out[k] = stripBlockIds(v);
    }
    return out;
  }
  return value;
}

export function isUnchangedActusStarterBody(body: unknown): boolean {
  if (typeof body !== "string" || !body.trim()) return false;
  try {
    if (canonical(JSON.parse(body)) === canonical(JSON.parse(OLD_ACTUS_STARTER_BODY))) return true;
    if (canonical(stripBlockIds(JSON.parse(body))) === canonical(stripBlockIds(JSON.parse(PREVIOUS_ACTUS_STARTER_BODY)))) return true;
    // Dec 15, 2026 competitor copy rule: the SEO starter shipped with
    // a branded sentence. That exact seeded body, with the sentence
    // swapped to current copy, is still unchanged and refreshable.
    const swapped = body
      .replace(
        "A practical QuickBooks alternative with accounting and payroll in the same system as jobs, quotes, and invoices.",
        "Accounting and payroll in the same system as jobs, quotes, and invoices."
      )
      .replace(
        "Tabs, databases, workflows, and dashboards installed in one step, recorded per business.",
        "Custom fields, custom tabs and subtabs, relational fields, and custom reporting installed in one step, recorded per business."
      );
    return swapped !== body
      && canonical(JSON.parse(swapped)) === canonical(JSON.parse(actusSeoStarterBody()));
  } catch {
    return false;
  }
}

export function actusSeoStarterBody(): string {
  return stringifyPuckBody(actusStarterPage());
}
