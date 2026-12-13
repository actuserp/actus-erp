# Actus

Open-source, AI-first ERP for small businesses. Built in public, one module a day for 100 weekdays, starting January 2027.

## What it is

Business Process Improvement Consultant maps a business's processes. Actus is the delivery vehicle that runs them. The ERP is the data and the processes; an AI harness (tools, context, memory, guardrails, approvals, audit log) lets AI act on them safely.

Every module is built so its data can be read by AI and used as context. The data across all modules is the AI context layer, so AI can answer and act from the full business record, not just one module.

Thirteen features in one system: accounting, sales and orders, CRM, purchasing, inventory, reporting, users and roles and audit, projects and jobs, HR basics, process mapping and workflows, Notion-style databases and views, integrations, and website, marketing, advertising, social media, and content calendar.

## The model

Download it, run it, deploy your own copy. Actus is open source and a la carte. You run it locally with Next.js and local Supabase while you build and try things out, then you deploy your own copy on Vercel with your own Supabase account and your own Plaid account. Your data lives in your database, not ours. A hosted edition of Actus is also offered for businesses that would rather not run their own copy. If the stock build is not perfect for your business, your own AI tools can customize it, or you can hire us to customize it.

## Prerequisites

- Node.js LTS (version 20 or later)
- Docker Desktop (for the local Supabase stack)
- Supabase CLI
- Git

## Run it locally

Full Windows walkthrough: [docs/local-supabase-setup.md](docs/local-supabase-setup.md).

```sh
supabase start
copy .env.example .env.local
npm install
npm run db:migrate
npm run seed
npm run dev
```

Then open http://localhost:3000 and create the first admin account on the first-run setup screen.

To check an install end to end, run `npm run doctor` in the install folder. It applies pending migrations, runs the health checks, previews the data repair without applying it, verifies the accounting anchors, and writes one report file. See [docs/doctor.md](docs/doctor.md).

## Deploy your own copy

Self-deploy guide: [docs/deploy.md](docs/deploy.md). Import the repo into Vercel, create your own Supabase project and run the migrations there, set the env vars from `.env.example`, and deploy.

## License

Actus is open source under the MIT license. Built by Business Process Improvement Consultant.
