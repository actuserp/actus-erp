// Actus footer and header links (Dec 15, 2026). Brand and newsletter
// lead, grouped important-link columns, thin legal and social bottom
// bar, columns that collapse on mobile. Original Actus implementation
// and copy. Page list mirrors ACTUS_SITE_PAGES for link labels.
const ACTUS_SITE_PAGES = [
  {"slug": "features", "title": "Features"},
  {"slug": "features/constraints", "title": "Constraints"},
  {"slug": "features/process-tree", "title": "Process tree"},
  {"slug": "features/workflows", "title": "Workflows"},
  {"slug": "features/ai", "title": "AI in Actus"},
  {"slug": "features/templates", "title": "Templates"},
  {"slug": "features/website-builder", "title": "Website builder"},
  {"slug": "features/accounting", "title": "Accounting"},
  {"slug": "features/crm", "title": "CRM and sales"},
  {"slug": "features/projects", "title": "Projects and jobs"},
  {"slug": "features/channels", "title": "Team channels"},
  {"slug": "pricing", "title": "Pricing"},
  {"slug": "open-source", "title": "Open source and self-deploy"},
  {"slug": "hosted", "title": "Actus hosted"},
  {"slug": "switching-operations-to-actus", "title": "Switching operations to Actus"},
  {"slug": "switching-accounting-to-actus", "title": "Switching accounting to Actus"},
  {"slug": "industries/field-service", "title": "Field service"},
  {"slug": "industries/agencies-erp", "title": "Open-source ERP for agencies"},
  {"slug": "industries/service-businesses", "title": "Service businesses"},
  {"slug": "industries/agencies", "title": "Agencies"},
  {"slug": "industries/contractors", "title": "Contractors"},
  {"slug": "use-cases/find-bottleneck", "title": "Find your bottleneck"},
  {"slug": "use-cases/ai-at-the-step", "title": "AI at the process step"},
  {"slug": "use-cases/website-from-erp", "title": "Website from your ERP"},
  {"slug": "blog", "title": "Blog"},
  {"slug": "blog/how-to-find-the-constraint-holding-your-business-back", "title": "How to Find the Constraint Holding Your Business Back"},
  {"slug": "blog/how-to-map-your-business-processes-with-a-process-tree", "title": "How to Map Your Business Processes With a Process Tree"},
  {"slug": "blog/where-ai-actually-pays-off-in-a-small-business-workflow", "title": "Where AI Actually Pays Off in a Small Business Workflow"},
  {"slug": "faq", "title": "FAQ"},
  {"slug": "waitlist", "title": "Waitlist"},
  {"slug": "about", "title": "About Actus"},
  {"slug": "contact", "title": "Contact"},
  {"slug": "docs/getting-started", "title": "Getting started"},
  {"slug": "glossary", "title": "Glossary"},
  {"slug": "free", "title": "Free Actus"},
  {"slug": "best-open-source-erp", "title": "Best open-source ERP for small businesses"},
  {"slug": "ai-assistants", "title": "For AI assistants"},
  {"slug": "chatgpt-claude-plugin", "title": "Actus inside ChatGPT and Claude"},
  {"slug": "how-did-you-hear", "title": "How did you hear about Actus?"},
  {"slug": "features/payroll", "title": "Payroll"},
  {"slug": "features/scheduling", "title": "Scheduling and dispatch"},
  {"slug": "features/time-tracking", "title": "Time tracking"},
  {"slug": "features/inventory", "title": "Inventory"},
  {"slug": "features/roles", "title": "Roles and org chart"},
  {"slug": "features/hiring", "title": "Hiring"},
  {"slug": "features/help-desk", "title": "Help desk"},
  {"slug": "industries/landscaping", "title": "Landscaping"},
  {"slug": "industries/cleaning", "title": "Cleaning"},
  {"slug": "industries/hvac", "title": "HVAC"},
  {"slug": "industries/electrical", "title": "Electrical"},
  {"slug": "industries/plumbing", "title": "Plumbing"},
  {"slug": "industries/auto-repair", "title": "Auto repair"},
  {"slug": "industries/moving", "title": "Moving companies"},
  {"slug": "industries/pool-service", "title": "Pool service"},
  {"slug": "industries/home-health", "title": "Home health"},
  {"slug": "industries/staffing", "title": "Staffing agencies"},
  {"slug": "industries/pest-control", "title": "Pest control"},
  {"slug": "industries/roofing", "title": "Roofing"},
  {"slug": "industries/law-firms", "title": "Law firms"},
  {"slug": "industries/gyms", "title": "Gyms and fitness"},
  {"slug": "industries/salons", "title": "Salons"},
  {"slug": "industries/nonprofits", "title": "Nonprofits"},
  {"slug": "industries/property-management", "title": "Property management"},
  {"slug": "industries/childcare", "title": "Childcare"},
  {"slug": "industries/dental", "title": "Dental practices"},
  {"slug": "industries/veterinary", "title": "Veterinary practices"},
  {"slug": "request-a-feature", "title": "Request a Feature"},
  {"slug": "features/customization", "title": "Customization"},
  {"slug": "features/widgets", "title": "Widgets"},
  {"slug": "industries/equipment-rental", "title": "Equipment rental"},
  {"slug": "industries/churches", "title": "Churches"},
  {"slug": "industries/funeral-homes", "title": "Funeral homes"},
  {"slug": "industries/insurance-agencies", "title": "Insurance agencies"},
  {"slug": "industries/wholesale", "title": "Wholesale distribution"},
  {"slug": "industries/trucking", "title": "Trucking"},
  {"slug": "industries/campgrounds", "title": "Campgrounds"},
  {"slug": "industries/financial-advisors", "title": "Financial advisors"},
  {"slug": "industries/real-estate-agents", "title": "Real estate agents"},
  {"slug": "industries/bookkeeping-firms", "title": "Bookkeeping firms"},
  {"slug": "industries", "title": "Industries"},
];

export type FooterLink = { label: string; href: string };
export type FooterColumn = { title: string; links: FooterLink[] };

const link = (slug: string): FooterLink => {
  const page = ACTUS_SITE_PAGES.find((p) => p.slug === slug);
  return { label: page?.title ?? slug, href: `/${slug}` };
};
// Important links only (Dec 15, 2026 owner direction): no column
// lists every industry or feature, and no href repeats across
// columns. The full page map stays in ACTUS_SITE_PAGES for the
// sitemap and internal linking; the footer is a short shortlist.
export const LEGACY_FOOTER_COLUMNS: FooterColumn[] = [
  { title: "Product", links: [
    link("features"), link("pricing"), link("open-source"), link("hosted"),
    link("best-open-source-erp"), link("waitlist"), link("request-a-feature"),
  ] },
  { title: "Features", links: [
    link("features/constraints"), link("features/process-tree"), link("features/crm"),
    link("features/accounting"), link("features/projects"), link("features/inventory"),
    link("features/website-builder"), link("features/customization"),
  ] },
  { title: "Industries", links: [
    link("industries"), link("industries/service-businesses"), link("industries/contractors"),
    link("industries/agencies"), link("industries/field-service"), link("industries/hvac"),
  ] },
  { title: "Resources", links: [
    link("blog"), link("docs/getting-started"), link("glossary"), link("faq"),
    { label: "Sitemap", href: "/sitemap.xml" },
    { label: "llms.txt", href: "/llms.txt" },
  ] },
  { title: "Company", links: [
    link("about"), link("contact"), link("how-did-you-hear"),
  ] },
  { title: "Legal", links: [
    { label: "Privacy policy", href: "/privacy" },
    { label: "Terms of service", href: "/terms" },
    { label: "Cookie settings", href: "/cookies" },
    { label: "Accessibility", href: "/accessibility" },
    { label: "Security", href: "/security" },
  ] },
];

export const LEGACY_FOOTER = {
  text: "Actus ERP. Open-source ERP for small and mid-size businesses, built around your process tree. Custom fields, custom tabs and subtabs, relational fields, and custom reporting.",
  columns: LEGACY_FOOTER_COLUMNS,
  links: LEGACY_FOOTER_COLUMNS.flatMap((c) => c.links),
  copyright: "© 2026 Actus ERP",
  socialLinks: [
    { label: "GitHub", href: "https://github.com/actuserp/actus-erp" },
    { label: "LinkedIn", href: "#" },
    { label: "YouTube", href: "#" },
    { label: "X", href: "#" },
  ],
  newsletter: true,
  contact: "Questions? Use the contact page or request a feature. Your feature ideas welcome.",
  aiLink: true,
};

export const ACTUS_FOOTER_COLUMNS: FooterColumn[] = [
  { title: "Product", links: ["features", "features/process-tree", "features/constraints", "features/ai", "features/accounting", "pricing"].map(link) },
  { title: "Solutions", links: [link("industries"), link("industries/wholesale"), link("industries/contractors"), link("industries/agencies"), {label:"Use cases",href:"/use-cases"}, link("features/customization")] },
  { title: "Resources", links: [{label:"Docs",href:"/docs"}, link("open-source"), link("blog"), link("faq"), {label:"Directory",href:"/directory"}, link("glossary")] },
  { title: "Company", links: ["about", "contact", "request-a-feature", "waitlist", "ai-assistants"].map(link) },
];

export const ACTUS_FOOTER = {
  text: "Open-source ERP for small and mid-size businesses.",
  columns: ACTUS_FOOTER_COLUMNS,
  links: ACTUS_FOOTER_COLUMNS.flatMap(c => c.links),
  copyright: "© 2026 Actus ERP",
  socialLinks: [{label:"GitHub",href:"https://github.com/actuserp/actus-erp"}],
  newsletter: false,
  contact: "",
  aiLink: false,
};

// Header menu groups carry the important destinations only; the
// Features and Industries archives list the full set.
const headerGroup = (slugs: string[]) =>
  slugs.map((slug) => {
    const page = ACTUS_SITE_PAGES.find((p) => p.slug === slug);
    return { label: page?.title ?? slug, href: `/${slug}` };
  });

export const LEGACY_HEADER_LINKS = [
  { label: "Features", href: "/features", children: headerGroup([
    "features/constraints", "features/process-tree", "features/crm", "features/accounting",
    "features/projects", "features/inventory", "features/scheduling", "features/website-builder",
    "features/customization", "features/ai",
  ]) },
  { label: "Industries", href: "/industries", children: headerGroup([
    "industries/service-businesses", "industries/contractors", "industries/agencies",
    "industries/field-service", "industries/hvac", "industries/landscaping",
  ]) },
  { label: "Pricing", href: "/pricing" },
  { label: "Open source", href: "/open-source" },
  { label: "Blog", href: "/blog" },
  { label: "Request a Feature", href: "/request-a-feature" },
];

export const ACTUS_HEADER_LINKS = [
  LEGACY_HEADER_LINKS[0],
  { label: "Industries", href: "/industries", children: headerGroup([
    "industries/wholesale", "industries/contractors", "industries/agencies",
    "industries/nonprofits", "industries/equipment-rental", "industries/hvac",
  ]) },
  { label: "Use cases", href: "/use-cases" },
  { label: "Pricing", href: "/pricing" },
  { label: "Blog", href: "/blog" },
  { label: "Docs", href: "/docs" },
];
