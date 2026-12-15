# Actus ERP audit brief

Build under audit: main `85eca17` (Dec 15, 2026), version pill `v0.1.0 · Dec 15, 2026 · 85eca17`. This zip is the tracked GitHub tree plus generated `src/lib/version.json`. It contains Demo Company seed only. It must not contain a private seed, `.env` files, secrets, local data, or `node_modules`.

## What Actus is

Open-source, AI-first ERP for small and mid-size businesses. Self-deploy on the customer's own Vercel, Supabase, and Plaid accounts, or paid Actus hosted (monthly only: Small Business $500, Medium $1,499, Enterprise from $5,999). No desktop product is offered. Process mapping is the center: the process tree is the home view, steps belong to roles, and a theory-of-constraints layer sits on top. Users bring their own AI subscriptions by API key. MCP read access is read-only and off by default. Automation is native only.

## Start here

1. `README.md` run and deploy instructions.
2. `docs/deploy.md`, `docs/local-supabase-setup.md`, `docs/doctor.md`.
3. `docs/website-builder.md`, `docs/widgets.md`, `docs/constraints.md`, `docs/executable-workflows.md`, `docs/mcp.md`, `docs/multi-entity-v1.md`.
4. `supabase/migrations/` 0001 to 0026. Doctor applies pending migrations.
5. `tests/` 93 test files. CI: `.github/workflows/ci.yml`, Postgres 16, `ACTUS_REQUIRE_POSTGRES=1`.

## Architecture

Next.js 15, React 19, TypeScript, Postgres through Supabase. Records live in `seed_rows` keyed by `db_key` with `cells` JSON; custom columns in `custom_cols` and `custom_values`. Business (entity) scoping is server-side and implied by the active business, never selected per row. The ERP shell is one exact sidebar on every signed-in page. Website pages are structured block JSON rendered by one shared renderer for editor, staging, and public. Draft staging resolves only for a signed-in owner; signed-out draft returns a plain 404. Sitemap lists published, site-owner pages only, child sitemaps by post type, robots carries a Sitemap line and allows AI search crawlers.

## Feature inventory to audit

Accounting with anchors below, sales and orders, CRM, purchasing, reporting, users roles audit, projects and jobs, team channels, HR basics, processes and executable workflows, databases and views with two-way relations, integrations, marketing/advertising, website builder, constraints centerpiece, AI section (Skills, MCP, APIs, Chat), portable templates, custom tabs, right-click tab menu with favorites and offline, Doctor repair with named preview, backup and recovery, invites, e-signature, payroll export gate, Plaid Sandbox sync, Stripe invoice payments, social publishing, onboarding.

Widget Library: a widget is an installable sub-tab a user vibe-codes with an AI tool. Private install from a GitHub URL needs no library approval and belongs to one business only. Library sharing is optional; submissions enter a review queue with security checks, and the maintainer approves core or community, requests changes, or rejects. Add per business or per user, disable, update, uninstall keep or delete data, sandboxed iframe, declared permissions enforced, company isolation. Examples: Audio Podcast, Pipeline Chart, Margin Calculator, Focus Timer, Quick Capture.

## Actus website in the builder

81 draft pages, 0 published, hosting planned January 2027, no domain or DNS yet. 78-page sitemap structure: 34 industries, 19 feature children, nested `/features`, `/industries`, `/use-cases`, `/docs`, long-tail blog slugs, core pages flat. Post types: Pages, Features, Industries, Blog posts, Use cases, Docs, each with single and archive templates and named section field groups, Custom Post Type UI plus ACF style admin, Header and Footer editor, mega header with Features and Industries dropdowns, mega footer linking every mapped page, device preview with per-device overrides and hide per device, WordPress-style editor with one page scroll and Post/Block tabs. SEO: answer-first copy, focus keyphrase per page, FAQ in customer phrasing, internal links, schema, breadcrumbs, llms.txt, AI assistants cheat sheet page, request-a-feature form into CRM, signup attribution question. Copy rule: never mention competitors anywhere in website copy, no branded alternative pages, no listicle ranking of other tools on the site; Best Open Source ERP page covers Actus features, benefits, and problems solved only. Customization is highlighted throughout: custom fields, custom tabs, custom subtabs, relational fields, custom reporting.

## Accounting anchors (must stay exact)

Trial balance $241,138.50 balanced. December 2026 P&L net $73,199 (income $75,606, expenses $2,407). December balance sheet $133,489. AP 5 bills $8,450. Bank accounts 3, $72,256. Pipeline 26 open, $266,200, 67 percent. Journals 31 entries, 63 lines, debits and credits $135,618.50.

## Known limitations, do not re-report as discoveries

Hosting and domain January 2027; website drafts unpublished by design. Stripe test payment with maintainer keys not yet run end to end. Plaid Sandbox only, no real business bank account yet. Flo provider selectable, no Flo endpoint exists yet. E-signature live Storage upload unverified. MCP write access not built, read-only by design. Hosted multi-tenancy row level security is future work; self-deploy is single tenant. Social publishing is composer and scheduling only. Payroll is hours in, pay out, stubs, direct deposit file; no tax engine.

## Audit asks

Score the ERP and the full Actus site separately. Verify claims in code, run the test suite, and try the flows. Prioritize production readiness for a stranger self-deploy, then constraints, executable workflows, AI-native service, portable customization. Every finding needs severity, evidence with file and line, reproduction, user impact, concrete fix, and acceptance test. See `CODEX-AUDIT-INSTRUCTIONS.md` for the exact format.
