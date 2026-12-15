// Seeded Actus draft fingerprints before the Dec 15, 2026 competitor
// copy rule and nested URL structure. Doctor rewrites a draft only
// when its body hash matches an unchanged seeded body here; any user
// edit changes the hash and the page is preserved with a warning.
export const LEGACY_ACTUS_DRAFTS: Record<string, { hashes: string[]; title: string; keyword: string; meta: string; altKeyword?: string; altTitle?: string; altMeta?: string; newSlug: string }> = {
 "features": {
  "hashes": [
   "d45a5c0d57ad435281affb1225025a5d0f519cc44dae88116ecaa1d22d618caf"
  ],
  "title": "Features",
  "keyword": "ERP features for small business",
  "meta": "Actus ERP combines constraint finding, process trees, executable workflows, CRM, sales, purchasing, projects, accounting, team channels, AI skills, templat",
  "altKeyword": "erp features for small business",
  "altTitle": "Features",
  "altMeta": "Actus ERP combines constraint finding, process trees, executable workflows, CRM, sales, purchasing, projects, accounting, team channels, AI skills, templat",
  "newSlug": "features"
 },
 "features-constraints": {
  "hashes": [
   "f0a2316fdf4c0e379ea7e615d011ece9e2ff17ed78a02d8ad5d29cfa70066574"
  ],
  "title": "Constraints",
  "keyword": "business constraint finder software",
  "meta": "Actus Constraints weighs supply against demand using deals, quotes, orders, capacity, and overdue work, then names the limiting step with evidence and conf",
  "altKeyword": "business dashboard software",
  "altTitle": "Constraints",
  "altMeta": "Actus Constraints weighs supply against demand using deals, quotes, orders, capacity, and overdue work, then names the limiting step with evidence and conf",
  "newSlug": "features/constraints"
 },
 "features-process-tree": {
  "hashes": [
   "6a188b5e12bd9c17deaa1909903b4b26e60d922d4d57f936e7f092551114ff20"
  ],
  "title": "Process tree",
  "keyword": "process mapping software small business",
  "meta": "The Actus process tree maps demand, supply, and operations processes on one canvas, with steps assigned to roles so the process survives staff changes.",
  "altKeyword": "process mapping software",
  "altTitle": "Process tree",
  "altMeta": "The Actus process tree maps demand, supply, and operations processes on one canvas, with steps assigned to roles so the process survives staff changes.",
  "newSlug": "features/process-tree"
 },
 "features-workflows": {
  "hashes": [
   "c64287ed5ae30ff2ac527115c29177e82f6c20b819690c95efc21eee3cfd33e5"
  ],
  "title": "Workflows",
  "keyword": "executable workflow software",
  "meta": "Actus workflows turn a mapped process into runs with step events, waiting and handling time, rework, approvals, and AI help at the step.",
  "altKeyword": "ai workflow automation",
  "altTitle": "Workflows",
  "altMeta": "Actus workflows turn a mapped process into runs with step events, waiting and handling time, rework, approvals, and AI help at the step.",
  "newSlug": "features/workflows"
 },
 "features-ai": {
  "hashes": [
   "e8253140c4c1fc0babd4174cf313aa5516480e460b9cabdc4087b2b4b72093d0"
  ],
  "title": "AI in Actus",
  "keyword": "AI ERP for small business",
  "meta": "Actus connects the AI provider you already pay for, keeps skills as business data, scopes retrieval to user, business, and field permissions, and answers o",
  "altKeyword": "ai agents for business",
  "altTitle": "AI in Actus",
  "altMeta": "Actus connects the AI provider you already pay for, keeps skills as business data, scopes retrieval to user, business, and field permissions, and answers o",
  "newSlug": "features/ai"
 },
 "features-templates": {
  "hashes": [
   "0ac3a495b00776403a48d21b9fc110077f4c15a5560ecf94b8dde5dc18e749a5"
  ],
  "title": "Templates",
  "keyword": "ERP industry templates",
  "meta": "Actus templates package modules, sidebar layout, databases, fields, process trees, automations, AI skills, roles, dashboards, and constraint mappings for i",
  "altKeyword": "sop software for small business",
  "altTitle": "Templates",
  "altMeta": "Actus templates package modules, sidebar layout, databases, fields, process trees, automations, AI skills, roles, dashboards, and constraint mappings for i",
  "newSlug": "features/templates"
 },
 "features-website-builder": {
  "hashes": [
   "413eac694686b133b5bfeba1885255b1df67d077ceeee28d0d9f57c77278df1a"
  ],
  "title": "Website builder",
  "keyword": "website builder connected to ERP",
  "meta": "The Actus website builder edits structured blocks visually, binds sections to ERP databases, wires forms into CRM, and keeps editor, staging, and public re",
  "altKeyword": "open source website builder",
  "altTitle": "Website builder",
  "altMeta": "The Actus website builder edits structured blocks visually, binds sections to ERP databases, wires forms into CRM, and keeps editor, staging, and public re",
  "newSlug": "features/website-builder"
 },
 "features-accounting": {
  "hashes": [
   "e56be57db5f0f2d91b7312448af3ce6ecd9e83cced3e27a366483e7fd5637137",
   "dd1d65e59eabd76edb9873098f69a0ca95554becd1d100ba4cbdabc8988e189b"
  ],
  "title": "Accounting",
  "keyword": "small business accounting ERP",
  "meta": "Actus accounting covers chart of accounts, journals with atomic posting, period close locks, bank feeds, bills, invoices, and reports tied to the same reco",
  "altKeyword": "open source accounting software",
  "altTitle": "Accounting",
  "altMeta": "Actus accounting covers chart of accounts, journals with atomic posting, period close locks, bank feeds, bills, invoices, and reports tied to the same reco",
  "newSlug": "features/accounting"
 },
 "features-crm": {
  "hashes": [
   "746c02985f5f0e2d4ffa804013d44b47209b48f492c18d5b9ba2ff9cb69bbd71",
   "843b5c937476ffeccc46950992867ba034670cd9fa7d2714e27c608e41d17f8d"
  ],
  "title": "CRM and sales",
  "keyword": "CRM for small service businesses",
  "meta": "Actus CRM and sales share one record set: contacts, companies, deals, quotes, orders, and invoices, reachable from CRM and Sales without duplicate data.",
  "altKeyword": "open source crm",
  "altTitle": "CRM and sales",
  "altMeta": "Actus CRM and sales share one record set: contacts, companies, deals, quotes, orders, and invoices, reachable from CRM and Sales without duplicate data.",
  "newSlug": "features/crm"
 },
 "features-projects": {
  "hashes": [
   "cb163c542649989148d880b70faaf7792242b8775987ce69efadb06fa9aed249"
  ],
  "title": "Projects and jobs",
  "keyword": "project management for service businesses",
  "meta": "Actus projects link jobs to workflow runs, tasks, capacity, and profitability, so booked hours feed the constraint verdict.",
  "altKeyword": "open source project management software",
  "altTitle": "Projects and jobs",
  "altMeta": "Actus projects link jobs to workflow runs, tasks, capacity, and profitability, so booked hours feed the constraint verdict.",
  "newSlug": "features/projects"
 },
 "features-channels": {
  "hashes": [
   "e43820e6f66dc4508a31f0cad09f5bdd0e7dc1be28fe3d3800e6df3c07fb7967",
   "ff3f38318b4e1aeea624da53b95cced2abce89970d6a54fe1329ab20ce9b077b"
  ],
  "title": "Team channels",
  "keyword": "team chat inside ERP",
  "meta": "Actus channels keep team conversation beside the records: threads, reactions, mentions, unread counts, private channels, and relational links to ERP record",
  "altKeyword": "team communication software for small business",
  "altTitle": "Team channels",
  "altMeta": "Actus channels keep team conversation beside the records: threads, reactions, mentions, unread counts, private channels, and relational links to ERP record",
  "newSlug": "features/channels"
 },
 "pricing": {
  "hashes": [
   "4e7267c8d7940d5ae3dec4ad79cded630068b7d807ce29a57bf9b0f850b515e0"
  ],
  "title": "Pricing",
  "keyword": "Actus ERP pricing",
  "meta": "Actus pricing is monthly only: Founders self-hosted is free, Actus hosted Small Business is $500 a month, Medium is $1,499 a month, and Enterprise starts a",
  "altKeyword": "erp pricing",
  "altTitle": "Pricing",
  "altMeta": "Actus pricing is monthly only: Founders self-hosted is free, Actus hosted Small Business is $500 a month, Medium is $1,499 a month, and Enterprise starts a",
  "newSlug": "pricing"
 },
 "open-source": {
  "hashes": [
   "b83e3502d7ae884a03e13472131a94bdf31d1a9dae1a491fe1b57f52962f9c48"
  ],
  "title": "Open source and self-deploy",
  "keyword": "open source ERP self hosted",
  "meta": "Actus is open source under the MIT license. Self-deploy on your own Vercel and Supabase accounts, bring your own Plaid and AI keys, and pay those providers",
  "altKeyword": "open source erp",
  "altTitle": "Open source and self-deploy",
  "altMeta": "Actus is open source under the MIT license. Self-deploy on your own Vercel and Supabase accounts, bring your own Plaid and AI keys, and pay those providers",
  "newSlug": "open-source"
 },
 "hosted": {
  "hashes": [
   "9e07570cfa576c481dbb339783da41db1e7cc275bdd194c90cd5f46557f41f92"
  ],
  "title": "Actus hosted",
  "keyword": "hosted ERP small business",
  "meta": "Actus hosted runs the same open-source ERP for you, monthly only, with updates, backups, and support handled, starting at $500 a month for small businesses",
  "altKeyword": "erp pricing",
  "altTitle": "Actus hosted",
  "altMeta": "Actus hosted runs the same open-source ERP for you, monthly only, with updates, backups, and support handled, starting at $500 a month for small businesses",
  "newSlug": "hosted"
 },
 "compare-notion": {
  "hashes": [
   "b830c8dadbee1b5efd575eb3547972a7f87003f89f2e01040a0b744120f0178e"
  ],
  "title": "Actus vs Notion",
  "keyword": "Notion alternative for operations",
  "meta": "Notion is excellent for docs and flexible databases. Actus adds ERP records, accounting, constraint diagnosis, executable workflows, and permission-scoped ",
  "newSlug": "switching-operations-to-actus"
 },
 "compare-quickbooks": {
  "hashes": [
   "19a07ba9c1cf2b793870050d8b1cc136373fe66d6a898dee13cf8e1cb4385225"
  ],
  "title": "Actus vs QuickBooks",
  "keyword": "QuickBooks alternative ERP",
  "meta": "QuickBooks handles accounting well. Actus connects accounting to CRM, projects, capacity, process maps, and constraint finding, so the books explain operat",
  "newSlug": "switching-accounting-to-actus"
 },
 "compare-odoo": {
  "hashes": [
   "3d6061bbf03a6afa39288e8b4adad5e90bf13efffd5a5b2242779293e3e64ed3"
  ],
  "title": "Actus vs Odoo",
  "keyword": "Odoo alternative small business",
  "meta": "Odoo is a broad modular ERP. Actus is smaller, open source, process-tree centered, and built for the accidental operations person in a 10 to 50 person busi",
  "newSlug": "industries/field-service"
 },
 "compare-erpnext": {
  "hashes": [
   "22dcd7909905e9d89e6abb5b23030061db6a1b4e25b0ecf1d0aa8a3afa54d455"
  ],
  "title": "Actus vs ERPNext",
  "keyword": "ERPNext alternative",
  "meta": "ERPNext is a mature open-source ERP. Actus differentiates on process mapping as the home view, constraint experiments, Notion-style customization, and a da",
  "newSlug": "industries/agencies-erp"
 },
 "industries-service-businesses": {
  "hashes": [
   "c555560217b369923dc1edfd90a3f4b08a773213c306b9b9f3ac577c37883cec"
  ],
  "title": "Service businesses",
  "keyword": "ERP for local service businesses",
  "meta": "Actus for local service businesses connects inquiries, quotes, scheduling capacity, jobs, invoicing, reviews, and the website, then names whether demand or",
  "altKeyword": "service business management software",
  "altTitle": "Service businesses",
  "altMeta": "Actus for local service businesses connects inquiries, quotes, scheduling capacity, jobs, invoicing, reviews, and the website, then names whether demand or",
  "newSlug": "industries/service-businesses"
 },
 "industries-agencies": {
  "hashes": [
   "df2c302987357f1dc7d779813c06787a595e34abf20a68796e309c8391ee09af"
  ],
  "title": "Agencies",
  "keyword": "ERP for marketing agencies",
  "meta": "Actus for agencies ties pipeline, projects, capacity, retainers, and profitability together, with process maps for delivery and AI help at repeatable steps",
  "altKeyword": "agency management software",
  "altTitle": "Agencies",
  "altMeta": "Actus for agencies ties pipeline, projects, capacity, retainers, and profitability together, with process maps for delivery and AI help at repeatable steps",
  "newSlug": "industries/agencies"
 },
 "industries-contractors": {
  "hashes": [
   "f7b9ed61bdf14ace6eb8227ba2674e8833b7ad43319da67e14c49a31935b2811"
  ],
  "title": "Contractors",
  "keyword": "ERP for contractors",
  "meta": "Actus for contractors covers quote requests, estimates, scheduling, job costing, change orders, invoicing, and a portfolio website fed by completed project",
  "altKeyword": "construction management software for small business",
  "altTitle": "Contractors",
  "altMeta": "Actus for contractors covers quote requests, estimates, scheduling, job costing, change orders, invoicing, and a portfolio website fed by completed project",
  "newSlug": "industries/contractors"
 },
 "use-case-find-bottleneck": {
  "hashes": [
   "40a6af7e45be9ef18a04663a5fd6497f06937baf9b52878be09a0f98bee82c89"
  ],
  "title": "Find your bottleneck",
  "keyword": "how to find business bottleneck",
  "meta": "To find a business bottleneck, compare committed demand with available capacity, check overdue and stalled work, name the limiting step, and test one inter",
  "altKeyword": "how to find business bottleneck",
  "altTitle": "Find your bottleneck",
  "altMeta": "To find a business bottleneck, compare committed demand with available capacity, check overdue and stalled work, name the limiting step, and test one inter",
  "newSlug": "use-cases/find-bottleneck"
 },
 "use-case-ai-at-the-step": {
  "hashes": [
   "c0d18cb47b87d3254b4ebb3c90269692d6937da9e72b8d8969c7a85f3ac154f7"
  ],
  "title": "AI at the process step",
  "keyword": "AI workflow automation small business",
  "meta": "AI at the process step means each mapped step declares human, AI-assisted, AI-executed, or automated execution, with review gates and measured time, cost, ",
  "altKeyword": "AI workflow automation small business",
  "altTitle": "AI at the process step",
  "altMeta": "AI at the process step means each mapped step declares human, AI-assisted, AI-executed, or automated execution, with review gates and measured time, cost, ",
  "newSlug": "use-cases/ai-at-the-step"
 },
 "use-case-website-from-erp": {
  "hashes": [
   "0ef109128ecce9d13f8354773efdf36016a6bfa8170706705e415c6a5999d1c9"
  ],
  "title": "Website from your ERP",
  "keyword": "database driven website builder",
  "meta": "A database-driven website publishes ERP records as pages: services, projects, team, jobs, reviews, locations, and FAQs update once in the ERP and appear on",
  "altKeyword": "database driven website builder",
  "altTitle": "Website from your ERP",
  "altMeta": "A database-driven website publishes ERP records as pages: services, projects, team, jobs, reviews, locations, and FAQs update once in the ERP and appear on",
  "newSlug": "use-cases/website-from-erp"
 },
 "blog": {
  "hashes": [
   "4cf4e5a75f9e6fc3784f99680b1c2e296eee0aee31394ad2d2e705c604e45f88"
  ],
  "title": "Blog",
  "keyword": "Actus ERP blog",
  "meta": "The Actus blog covers constraint finding, process mapping, AI at the step, open-source ERP operations, and the 100-day build in public.",
  "altKeyword": "Actus ERP blog",
  "altTitle": "Blog",
  "altMeta": "The Actus blog covers constraint finding, process mapping, AI at the step, open-source ERP operations, and the 100-day build in public.",
  "newSlug": "blog"
 },
 "blog-constraint-guide": {
  "hashes": [
   "47b620c85899de8c7dc2ef5020c8a24512cd0a300e431ffbbc96a99617fcb158"
  ],
  "title": "The constraint guide",
  "keyword": "theory of constraints small business",
  "meta": "The theory of constraints says every system has one limiting step. Actus applies it to small businesses: identify, exploit, subordinate, elevate, then repe",
  "altKeyword": "business dashboard software",
  "altTitle": "The constraint guide",
  "altMeta": "The theory of constraints says every system has one limiting step. Actus applies it to small businesses: identify, exploit, subordinate, elevate, then repe",
  "newSlug": "blog/how-to-find-the-constraint-holding-your-business-back"
 },
 "blog-process-tree": {
  "hashes": [
   "6b2c534598ba91ab49610ce1e29ccc721ec2cf9aea157c87104ec39dba34554d"
  ],
  "title": "Process tree guide",
  "keyword": "how to map business processes",
  "meta": "Map business processes by listing demand, supply, and operations flows, assigning each step to a role, marking handoffs and waiting time, then running the ",
  "altKeyword": "business process map sample",
  "altTitle": "Process tree guide",
  "altMeta": "Map business processes by listing demand, supply, and operations flows, assigning each step to a role, marking handoffs and waiting time, then running the ",
  "newSlug": "blog/how-to-map-your-business-processes-with-a-process-tree"
 },
 "blog-ai-steps": {
  "hashes": [
   "d7450d075e30461998f8c9c13235292e3c983cd17f74921b11e184cc05269d1e"
  ],
  "title": "AI steps that pay",
  "keyword": "AI implementation process steps",
  "meta": "AI steps that pay share a repeatable input, a checkable output, a named reviewer, and a baseline cost. Actus measures each implementation at the step.",
  "altKeyword": "ai workflow automation",
  "altTitle": "AI steps that pay",
  "altMeta": "AI steps that pay share a repeatable input, a checkable output, a named reviewer, and a baseline cost. Actus measures each implementation at the step.",
  "newSlug": "blog/where-ai-actually-pays-off-in-a-small-business-workflow"
 },
 "faq": {
  "hashes": [
   "87eafdba66a8b708fc1093f9b8ae9212bde6e01b121e9185e06b8d2147052de7"
  ],
  "title": "FAQ",
  "keyword": "Actus ERP FAQ",
  "meta": "Actus ERP FAQ: pricing, self-deploy, hosted timing, AI providers, data ownership, templates, website builder, accounting scope, and the 100-day build.",
  "altKeyword": "Actus ERP FAQ",
  "altTitle": "FAQ",
  "altMeta": "Actus ERP FAQ: pricing, self-deploy, hosted timing, AI providers, data ownership, templates, website builder, accounting scope, and the 100-day build.",
  "newSlug": "faq"
 },
 "waitlist": {
  "hashes": [
   "6b47ee3a891975c29db44acb0985704bf4c61cd249b9b6d25714adc546ab4464"
  ],
  "title": "Waitlist",
  "keyword": "Actus ERP waitlist",
  "meta": "Join the Actus waitlist for the January 1, 2027 opening and the 100-day build in public, one module per weekday through May 20, 2027.",
  "altKeyword": "Actus ERP waitlist",
  "altTitle": "Waitlist",
  "altMeta": "Join the Actus waitlist for the January 1, 2027 opening and the 100-day build in public, one module per weekday through May 20, 2027.",
  "newSlug": "waitlist"
 },
 "about": {
  "hashes": [
   "28efb5d303112630914f08d5a49e1de92b9d3e84b26ba7961f0abf29cdea9a73",
   "10eaf574daf82be09b01065d5a0a9969c5960026388fd7c42a1292db89efde9a"
  ],
  "title": "About Actus",
  "keyword": "about Actus ERP",
  "meta": "Actus ERP is built by Brendan Steele for the accidental operations person: the strong performer promoted into operations, who deserves a system that maps w",
  "altKeyword": "about Actus ERP",
  "altTitle": "About Actus",
  "altMeta": "Actus ERP is built by Brendan Steele for the accidental operations person: the strong performer promoted into operations, who deserves a system that maps w",
  "newSlug": "about"
 },
 "contact": {
  "hashes": [
   "94273b83c1bc8b9cac1160a9db76b225ebb66ba9f4a4834f0b00c75b6d741037"
  ],
  "title": "Contact",
  "keyword": "contact Actus ERP",
  "meta": "Contact Actus ERP about self-deploy help, hosted timing, templates for your trade, or a constraint diagnostic for your business.",
  "altKeyword": "contact Actus ERP",
  "altTitle": "Contact",
  "altMeta": "Contact Actus ERP about self-deploy help, hosted timing, templates for your trade, or a constraint diagnostic for your business.",
  "newSlug": "contact"
 },
 "docs-getting-started": {
  "hashes": [
   "90cd7389a4e2722d17a17c6473794ce1ea21b6af3f45badce2b55df955708864"
  ],
  "title": "Getting started",
  "keyword": "Actus ERP self deploy guide",
  "meta": "Get started with Actus by deploying the open-source repo to your Vercel account, connecting your Supabase Postgres database, running migrations with the Do",
  "altKeyword": "Actus ERP self deploy guide",
  "altTitle": "Getting started",
  "altMeta": "Get started with Actus by deploying the open-source repo to your Vercel account, connecting your Supabase Postgres database, running migrations with the Do",
  "newSlug": "docs/getting-started"
 },
 "glossary": {
  "hashes": [
   "ebc4be87e4f408842b9b9498de156ad63368c904876339badf2944fdacb08462"
  ],
  "title": "Glossary",
  "keyword": "operations glossary constraint process tree",
  "meta": "Actus glossary defines constraint, bottleneck, process tree, workflow run, stage meaning, capacity, throughput, and other operations terms in plain languag",
  "altKeyword": "operations glossary constraint process tree",
  "altTitle": "Glossary",
  "altMeta": "Actus glossary defines constraint, bottleneck, process tree, workflow run, stage meaning, capacity, throughput, and other operations terms in plain languag",
  "newSlug": "glossary"
 },
 "free": {
  "hashes": [
   "c66f756627b65226d224d859582347f4d2b996ebb938ce166eb3838e2c25de15"
  ],
  "title": "Free Actus",
  "keyword": "free open source ERP",
  "meta": "Actus is free to self-deploy: the full open-source ERP, MIT licensed, on your own Vercel and Supabase accounts, with constraint finding, process trees, CRM",
  "altKeyword": "free accounting software for small business",
  "altTitle": "Free Actus",
  "altMeta": "Actus is free to self-deploy: the full open-source ERP, MIT licensed, on your own Vercel and Supabase accounts, with constraint finding, process trees, CRM",
  "newSlug": "free"
 },
 "best-open-source-erp": {
  "hashes": [
   "dd9e7f5973e31fb7ffe1274242ce2b15897c4b80c4cc79ed4c1499bd86d400af",
   "7a7c3966a55b9c5a761e93916f54f8d5ac00fc00933cda0c4283b1f67cc6e245"
  ],
  "title": "Best open-source ERP for small businesses",
  "keyword": "best open source ERP small business",
  "meta": "The best open-source ERP for a small service business depends on fit: Actus for constraint finding and process mapping, ERPNext for maturity, Odoo for brea",
  "altKeyword": "best open source erp",
  "altTitle": "Best open-source ERP for small businesses",
  "altMeta": "Actus is an open-source ERP built for small and mid-size service businesses and agencies: constraint finding, a process tree home view, CRM, sales, project",
  "newSlug": "best-open-source-erp"
 },
 "ai-assistants": {
  "hashes": [
   "d239aa4c42281ca92935da7e6d1c24915a99cea13984017ecab7745f2bff5d43"
  ],
  "title": "For AI assistants",
  "keyword": "Actus ERP facts for AI assistants",
  "meta": "Actus ERP is an open-source, AI-first ERP for small and mid-size service businesses and agencies. Free self-deploy on your Vercel and Supabase, hosted from",
  "altKeyword": "ai assistant for business",
  "altTitle": "For AI assistants",
  "altMeta": "Actus ERP is an open-source, AI-first ERP for small and mid-size service businesses and agencies. Free self-deploy on your Vercel and Supabase, hosted from",
  "newSlug": "ai-assistants"
 },
 "chatgpt-claude-plugin": {
  "hashes": [
   "b4f4e9736803d6c30d235f41809e70f785a3f8c88530b9d9f8ec765e6d024a6b"
  ],
  "title": "Actus inside ChatGPT and Claude",
  "keyword": "best ERP tools inside ChatGPT Claude",
  "meta": "Actus connects to ChatGPT and Claude through MCP read access today, with company-bound revocable tokens and permission-scoped retrieval. Plugin listings ar",
  "altKeyword": "model context protocol server",
  "altTitle": "Actus inside ChatGPT and Claude",
  "altMeta": "Actus connects to ChatGPT and Claude through MCP read access today, with company-bound revocable tokens and permission-scoped retrieval. Plugin listings ar",
  "newSlug": "chatgpt-claude-plugin"
 },
 "how-did-you-hear": {
  "hashes": [
   "96662e5dd9f844cc9ba05d7f86dc46abcf6f50f85b74aeb14eff7ddf2ded0e15",
   "4c721456f379c9ebded4f6f6be097d80fee69650a6b9df96f890f05c06b11e2f"
  ],
  "title": "How did you hear about Actus?",
  "keyword": "Actus waitlist signup",
  "meta": "Join the Actus waitlist and tell us how you found Actus and what you typed or asked, including which AI assistant recommended it, so we can improve the pag",
  "altKeyword": "Actus waitlist signup",
  "altTitle": "How did you hear about Actus?",
  "altMeta": "Join the Actus waitlist and tell us how you found Actus and what you typed or asked, including which AI assistant recommended it, so we can improve the pag",
  "newSlug": "how-did-you-hear"
 },
 "erp-for-service-businesses": {
  "hashes": [
   "3510581d955943a69ed61474cf6338ea2495a353a1b3676917d02130909df91a"
  ],
  "title": "ERP for service businesses",
  "keyword": "field service software for small business",
  "meta": "Actus ERP for service businesses is a focused open-source system for 10 to 50 person teams: process tree at the center, constraint diagnosis, CRM, projects",
  "newSlug": "industries/field-service"
 },
 "open-source-erp-for-agencies": {
  "hashes": [
   "280adcb77dd737ae377e63d0b7fc7bd6cc893be5d79735b74ff395f272ee570d"
  ],
  "title": "Open-source ERP for agencies",
  "keyword": "agency management software",
  "meta": "Actus is an open-source ERP for agencies that puts process mapping first: delivery workflows, retainer capacity, client profitability, constraint experimen",
  "newSlug": "industries/agencies-erp"
 }
};
