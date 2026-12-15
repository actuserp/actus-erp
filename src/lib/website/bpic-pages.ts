// Seeded BPIC website pages (Dec 15, 2026 live content fix).
// The known BPIC Home, Careers, Services, and Contact rows shipped
// with Murphy bed and My Business sample copy. Doctor refreshes a
// page only when its Body is the unchanged seeded sample below,
// compared JSON-for-JSON. Any user edit makes the body differ and
// the refresh skips it, so user content is never overwritten.

export type BpicSeededPage = {
  id: string;
  title: string;
  slug: string;
  oldBody: string;
  newBody: string;
};

function body(title: string, content: unknown[]): string {
  return JSON.stringify({ root: { props: { title } }, content, zones: {} });
}

export const BPIC_SEEDED_PAGES: BpicSeededPage[] = [
  {
    id: "wa-1",
    title: "Home",
    slug: "home",
    oldBody: "{\"root\": {\"props\": {\"title\": \"Home\"}}, \"content\": [{\"type\": \"Hero\", \"props\": {\"id\": \"Hero-seed-1\", \"heading\": \"Murphy beds and cabinetry, built for small rooms.\", \"subheading\": \"Design, build, and install in Fort Mill, SC. Book a showroom visit or get a quote.\", \"ctaLabel\": \"Get a quote\", \"ctaHref\": \"#contact\", \"align\": \"left\", \"background\": \"dark\"}}, {\"type\": \"Features\", \"props\": {\"id\": \"Features-seed-2\", \"heading\": \"What we do\", \"subheading\": \"Three things, done properly.\", \"items\": [{\"title\": \"Design\", \"text\": \"A plan for your room before a board is cut.\"}, {\"title\": \"Build\", \"text\": \"Murphy beds and cabinets, installed by our own crew.\"}, {\"title\": \"Care\", \"text\": \"Adjustments and upkeep that keep it working like new.\"}]}}, {\"type\": \"Testimonials\", \"props\": {\"id\": \"Testimonials-seed-3\", \"heading\": \"What customers say\", \"items\": [{\"quote\": \"They turned our spare room into a guest room we actually use.\", \"author\": \"Dana Whitfield\", \"role\": \"Homeowner\"}, {\"quote\": \"On time, on budget, and the crew left the place tidier than they found it.\", \"author\": \"Marcus Bell\", \"role\": \"Homeowner\"}]}}, {\"type\": \"ContactForm\", \"props\": {\"id\": \"ContactForm-seed-4\", \"heading\": \"Get in touch\", \"subheading\": \"Tell us about your room and we will call you back within one working day.\", \"buttonLabel\": \"Send message\"}}, {\"type\": \"Footer\", \"props\": {\"id\": \"Footer-seed-5\", \"businessName\": \"My Business\", \"tagline\": \"Murphy beds and cabinetry, built for small rooms.\", \"phone\": \"(555) 010-4471\", \"email\": \"hello@mybusiness.example.com\"}}], \"zones\": {}}",
    newBody: body("Home", [{"type": "Hero", "props": {"id": "Hero-bpic-home", "heading": "Your business runs on processes. We map them, find the constraint, and fix what slows growth.", "subheading": "Business Process Improvement Consultant helps small and mid-size businesses turn scattered workflows into a clear process tree, starting with a $1,000 flat diagnostic.", "ctaLabel": "Start with the diagnostic", "ctaHref": "#contact", "align": "left", "background": "dark"}}, {"type": "Features", "props": {"id": "Features-bpic-home", "heading": "The $1,000 flat diagnostic", "subheading": "One flat fee covers as many workflows as you want mapped.", "items": [{"title": "Map current state", "text": "Flo maps your workflows with your team, step by step, role by role."}, {"title": "Find the constraint", "text": "We name the step limiting growth and show the evidence behind it."}, {"title": "Get the proposal", "text": "You receive a written diagnostic and a proposal leadership can approve."}]}}, {"type": "Features", "props": {"id": "Features-bpic-home-2", "heading": "Built for the accidental operations person", "subheading": "You earned the operations role by doing great work. The diagnostic gives you the map, the numbers, and the plan to lead the fix.", "items": [{"title": "Two calls", "text": "A 30-minute intro call and a one-hour consult, with async work between them."}, {"title": "Read-only access", "text": "Secure read-only access lets us see the systems your team already uses."}, {"title": "Support when you want it", "text": "Ongoing support plans start at $1,500 a month for three to six months."}]}}, {"type": "ContactForm", "props": {"id": "ContactForm-bpic-home", "heading": "Start with the diagnostic", "subheading": "Tell us where work gets stuck. We reply with next steps.", "buttonLabel": "Send message"}}, {"type": "Footer", "props": {"id": "Footer-bpic-1", "businessName": "Business Process Improvement Consultant", "tagline": "Map the work. Find the constraint. Fix the process.", "phone": "", "email": ""}}]),
  },
  {
    id: "wa-2",
    title: "Careers",
    slug: "careers",
    oldBody: "{\"root\": {\"props\": {\"title\": \"Careers\"}}, \"content\": [{\"type\": \"Hero\", \"props\": {\"id\": \"Hero-seed-1\", \"heading\": \"Join the My Business crew.\", \"subheading\": \"We are hiring installers and cabinet makers for the spring season. Every role below is live from our hiring board.\", \"ctaLabel\": \"See open roles\", \"ctaHref\": \"#jobs\", \"align\": \"left\", \"background\": \"light\"}}, {\"type\": \"JobsList\", \"props\": {\"id\": \"JobsList-seed-2\", \"heading\": \"Open roles\", \"subheading\": \"Join the team.\", \"showClosed\": false}}, {\"type\": \"Footer\", \"props\": {\"id\": \"Footer-seed-3\", \"businessName\": \"My Business\", \"tagline\": \"Murphy beds and cabinetry, built for small rooms.\", \"phone\": \"(555) 010-4471\", \"email\": \"hello@mybusiness.example.com\"}}], \"zones\": {}}",
    newBody: body("Careers", [{"type": "Hero", "props": {"id": "Hero-bpic-careers", "heading": "Careers at Business Process Improvement Consultant", "subheading": "We help small and mid-size businesses map their processes and remove the constraint holding growth back.", "ctaLabel": "Contact us", "ctaHref": "#contact", "align": "left", "background": "light"}}, {"type": "Features", "props": {"id": "Features-bpic-careers", "heading": "Open roles", "subheading": "There are no open roles right now. When a role opens, it will be listed here.", "items": [{"title": "Process-minded", "text": "You like turning messy workflows into clear steps with owners."}, {"title": "Systems-minded", "text": "You connect tools so work moves without copy and paste."}, {"title": "Client-minded", "text": "You explain findings plainly and help teams adopt the fix."}]}}, {"type": "ContactForm", "props": {"id": "ContactForm-bpic-careers", "heading": "Introduce yourself", "subheading": "Tell us about your operations and systems experience.", "buttonLabel": "Send message"}}, {"type": "Footer", "props": {"id": "Footer-bpic-1", "businessName": "Business Process Improvement Consultant", "tagline": "Map the work. Find the constraint. Fix the process.", "phone": "", "email": ""}}]),
  },
  {
    id: "wb-page-services",
    title: "Services",
    slug: "services",
    oldBody: "{\"root\":{\"props\":{\"title\":\"Services\"}},\"content\":[{\"type\":\"Hero\",\"props\":{\"id\":\"Hero-1\",\"heading\":\"Services\",\"subheading\":\"Design, build and install, with the paperwork handled.\"}},{\"type\":\"Features\",\"props\":{\"id\":\"Features-1\",\"heading\":\"What we do\",\"items\":[{\"title\":\"Custom cabinetry\",\"text\":\"Cabinets built to the room, not cut down to fit it.\"},{\"title\":\"Murphy bed installs\",\"text\":\"Wall beds that open smoothly and close out of the way.\"},{\"title\":\"Small-space design\",\"text\":\"Layouts that make a small room do two jobs.\"}]}},{\"type\":\"Pricing\",\"props\":{\"id\":\"Pricing-1\",\"heading\":\"Starting points\",\"plans\":[{\"name\":\"Consult\",\"price\":\"Free\",\"features\":[\"Walkthrough\",\"Measurements\",\"Written quote\"]},{\"name\":\"Build\",\"price\":\"From $1,200\",\"features\":[\"Materials included\",\"Install\",\"One-year warranty\"]}]}}],\"zones\":{}}",
    newBody: body("Services", [{"type": "Hero", "props": {"id": "Hero-bpic-services", "heading": "Services", "subheading": "A $1,000 flat diagnostic first, then support scoped to the constraint we find together.", "ctaLabel": "Start with the diagnostic", "ctaHref": "#contact", "align": "left", "background": "dark"}}, {"type": "Features", "props": {"id": "Features-bpic-services", "heading": "What we do", "items": [{"title": "Process diagnostic", "text": "Map current state workflows, find the constraint, and price the fix. $1,000 flat."}, {"title": "Future state design", "text": "Design the improved process in Notion, your current tools, or a custom build."}, {"title": "Implementation support", "text": "Monthly support starting at $1,500 a month to put the future state in place."}]}}, {"type": "Pricing", "props": {"id": "Pricing-bpic-services", "heading": "Pricing", "subheading": "The diagnostic is one flat fee. Support is scoped after the diagnostic.", "plans": [{"name": "Diagnostic", "price": "$1,000", "period": "flat fee", "features": ["As many workflows as you want mapped", "Flo AI chat included", "30-minute intro call and one-hour consult", "Written diagnostic and proposal"], "highlighted": true}, {"name": "Support plan", "price": "From $1,500", "period": "per month", "features": ["Three to six months", "Implementation help", "Process and systems support"], "highlighted": false}]}}, {"type": "ContactForm", "props": {"id": "ContactForm-bpic-services", "heading": "Start with the diagnostic", "subheading": "Tell us which workflow hurts most.", "buttonLabel": "Send message"}}, {"type": "Footer", "props": {"id": "Footer-bpic-1", "businessName": "Business Process Improvement Consultant", "tagline": "Map the work. Find the constraint. Fix the process.", "phone": "", "email": ""}}]),
  },
  {
    id: "wb-page-contact",
    title: "Contact",
    slug: "contact",
    oldBody: "{\"root\":{\"props\":{\"title\":\"Contact\"}},\"content\":[{\"type\":\"Hero\",\"props\":{\"id\":\"Hero-1\",\"heading\":\"Contact us\",\"subheading\":\"Tell us about the project and we will get back within one business day.\"}},{\"type\":\"ContactForm\",\"props\":{\"id\":\"ContactForm-1\",\"heading\":\"Send a message\",\"text\":\"We reply within one business day.\"}},{\"type\":\"Footer\",\"props\":{\"id\":\"Footer-1\",\"text\":\"Main site\",\"links\":[{\"label\":\"Home\",\"href\":\"/site\"},{\"label\":\"About\",\"href\":\"/site/about\"},{\"label\":\"Services\",\"href\":\"/site/services\"}]}}],\"zones\":{}}",
    newBody: body("Contact", [{"type": "Hero", "props": {"id": "Hero-bpic-contact", "heading": "Contact Business Process Improvement Consultant", "subheading": "Tell us where work gets stuck. The first step is the $1,000 flat diagnostic.", "ctaLabel": "Send a message", "ctaHref": "#contact", "align": "left", "background": "light"}}, {"type": "ContactForm", "props": {"id": "ContactForm-bpic-contact", "heading": "Send a message", "subheading": "We reply with next steps and a fit check.", "buttonLabel": "Send message"}}, {"type": "Footer", "props": {"id": "Footer-bpic-1", "businessName": "Business Process Improvement Consultant", "tagline": "Map the work. Find the constraint. Fix the process.", "phone": "", "email": ""}}]),
  }
];

function canonical(value: string): string {
  try {
    return JSON.stringify(JSON.parse(value));
  } catch {
    return value;
  }
}

/** The seeded BPIC page for a row id or title and slug, if known. */
export function bpicSeededPage(id: string, title: string, slug: string): BpicSeededPage | null {
  const normSlug = slug.trim().toLowerCase().replace(/^\//, "");
  return (
    BPIC_SEEDED_PAGES.find((p) => p.id === id) ??
    BPIC_SEEDED_PAGES.find(
      (p) => p.title.toLowerCase() === title.trim().toLowerCase() && p.slug === normSlug
    ) ??
    null
  );
}

/**
 * True only when the body is still the unchanged seeded Murphy and
 * My Business sample. A user edit, however small, returns false.
 */
export function isUnchangedBpicSeedBody(page: BpicSeededPage, bodyValue: string): boolean {
  return canonical(bodyValue) === canonical(page.oldBody);
}

export function isRefreshedBpicBody(page: BpicSeededPage, bodyValue: string): boolean {
  return canonical(bodyValue) === canonical(page.newBody);
}
