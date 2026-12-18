# Actus

Open-source, AI-first ERP for small and mid-size businesses. Map your processes on one tree, find the constraint holding growth back, and run the whole operation in one system.

## What it is

Business Process Improvement Consultant maps a business's processes. Actus is the delivery vehicle that runs them. The ERP is the data and the processes; an AI harness (tools, context, memory, guardrails, approvals, audit log) lets AI act on them safely.

Every module is built so its data can be read by AI and used as context. The data across all modules is the AI context layer, so AI can answer and act from the full business record, not just one module.

Thirteen features in one system: accounting, sales and orders, CRM, purchasing, inventory, reporting, users and roles and audit, projects and jobs, HR basics, process mapping and workflows, Notion-style databases and views, integrations, and website, marketing, advertising, social media, and content calendar.

## The model

Download it, run it, deploy your own copy. Actus is open source and a la carte. You run it locally with Next.js and local Supabase while you build and try things out, then you deploy your own copy on Vercel with your own Supabase account and your own Plaid account. Your data lives in your database, not ours. A hosted edition of Actus is also offered for businesses that would rather not run their own copy. If the stock build is not perfect for your business, your own AI tools can customize it, or you can hire us to customize it.

## Prerequisites

- Node.js version 22
- Docker Desktop (for the local Supabase stack)
- Supabase CLI version 3, tested with 3.6.0 (for the local Supabase stack)
- Git

## Run it locally

Full Windows walkthrough: [docs/local-supabase-setup.md](docs/local-supabase-setup.md).

```sh
git clone https://github.com/actuserp/actus-erp.git
cd actus-erp
supabase start
cp .env.example .env.local
npm ci
npm run db:migrate
npm run seed
npm run doctor -- --prelaunch --expectations scripts/doctor-expectations-fresh.json
npm run dev
```

Fill in `.env.local` from the `supabase start` output before the migrate step, as covered in the walkthrough. On Windows Command Prompt, copy the template with `copy .env.example .env.local`.

Then open http://localhost:3000/erp and choose "Set up your sign-in". Enter your email, a password of at least 8 characters, and the `ACTUS_BOOTSTRAP_SECRET` value from `.env.local`. The seed loads one company, Demo Company, and it opens in the starter workspace with CRM, Processes and process trees, Projects, Meetings, My Day, and the Library.

To check a fresh install end to end before the first launch, run `npm run doctor -- --prelaunch --expectations scripts/doctor-expectations-fresh.json` in the install folder. It applies pending migrations, runs the health checks, previews the data repair without applying it, verifies the accounting anchors, and writes one report file. See [docs/doctor.md](docs/doctor.md).

## Deploy your own copy

Self-deploy guide: [docs/deploy.md](docs/deploy.md). The short version: create your own Supabase project, run `npm run db:migrate`, `npm run seed`, and `npm run doctor` from your computer against that project, set the environment variables in Vercel, then import your copy of the repo and deploy. Open your Vercel address with `/erp` at the end and set up your sign-in with the bootstrap secret.

## Development checks

From a fresh checkout with no `.next` folder and no generated version file, one command generates both and type checks the whole repo with library checks on:

```sh
npm ci
npm run typecheck
```

`npm run typecheck` writes `src/lib/version.json` from `package.json` and git, generates the Next.js route types, then runs `tsc --noEmit --skipLibCheck false`. It exits zero on a clean tree. The version pill then reads the package version, build date, and commit from that generated file.

## Auditing Actus

Start with [AUDIT-BRIEF.md](AUDIT-BRIEF.md): build state, architecture, feature inventory, website and SEO state, accounting anchors, and known limitations. [CODEX-AUDIT-INSTRUCTIONS.md](CODEX-AUDIT-INSTRUCTIONS.md) is the exact audit scope and findings format for an AI reviewer.

## License

Actus is open source under the MIT license. Built by Business Process Improvement Consultant.
