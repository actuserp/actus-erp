# Deploy your own copy of Actus on Vercel

Actus is self-deployed. You take the repo, deploy it to your own
Vercel account, and connect it to your own Supabase project. Your
data lives in your database, your payments go through your Stripe
account, and your bank feed uses your own Plaid or SimpleFIN
account.

The order matters. You create the Supabase project first, you run
the migrations and the seed from your own computer second, and you
deploy to Vercel third. The first sign-in needs the seeded Demo
Company data in place, so seeding comes before the first visit to
your Vercel address.

Rehearsing this guide, as the maintainer or as a stranger with
fresh accounts, follows the labelled checklist in
`docs/self-hosted-rehearsal.md`. An internal rehearsal is not a
stranger proof, and every report says which one ran.

You need:

- A GitHub account, to hold your copy of the repo
- A Vercel account
- A Supabase account
- Node.js version 22 on your own computer, for the migration, seed,
  and doctor steps
- Git on your own computer

## 1. Make your own copy of the repo

Fork https://github.com/actuserp/actus-erp into your GitHub
account, or clone it and push it to a repo you control. Vercel
imports from your copy, and your copy is where your changes live.

Clone your copy to your computer and enter the folder:

```sh
git clone https://github.com/YOUR-ACCOUNT/YOUR-REPO.git
cd YOUR-REPO
npm ci
```

## 2. Create your Supabase project

Create a project at https://supabase.com/dashboard. Pick a region
close to you and save the database password somewhere safe. You
need that password in step 3, and Supabase shows it only at
creation time. You can reset it later in the dashboard under
Project Settings, Database.

Collect these values from the dashboard:

- Project URL and the anon key and the service_role key, under
  Project Settings, API
- The session pooler connection string, under the Connect button
  at the top of the project page. Choose the session pooler. The
  string looks like
  `postgresql://postgres.PROJECT-REF:PASSWORD@aws-0-REGION.pooler.supabase.com:5432/postgres`.
  Replace the password placeholder with your database password and
  add `?sslmode=require` at the end.

Use the session pooler string for every step in this guide. Actus
holds one database connection per running copy and runs multi-step
transactions on it, and the session pooler keeps that connection
yours for the whole session. The direct connection string uses an
IPv6 address on free projects, and many home networks cannot reach
it. The session pooler works over IPv4.

In the Supabase dashboard, open Authentication, URL Configuration,
and set the Site URL to the Vercel address you expect to use, for
example `https://actus-yourname.vercel.app`. You can update it
after the first deploy when Vercel shows your real address. Sign-in
works without this setting. Password reset emails use it.

## 3. Run the migrations and the seed from your computer

Copy the environment template and fill in your hosted values:

```sh
cp .env.example .env.local
```

On Windows Command Prompt, use `copy .env.example .env.local`.

Set at least these values in `.env.local`, using the values from
step 2:

```text
DATABASE_URL=your session pooler string with ?sslmode=require
NEXT_PUBLIC_SUPABASE_URL=https://PROJECT-REF.supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY=your anon key
SUPABASE_SERVICE_ROLE_KEY=your service_role key
ACTUS_BOOTSTRAP_SECRET=a long random string you generate
CRON_SECRET=a different long random string you generate
```

Generate the random strings with `openssl rand -base64 32`, or use
a password generator. Keep the bootstrap secret handy. You type it
once during first sign-in in step 6.

Then run the three setup commands in this order:

```sh
npm run db:migrate
npm run seed
npm run doctor -- --prelaunch --expectations scripts/doctor-expectations-fresh.json
```

All three commands read `.env.local` the same way and print the target database by host and database name before writing anything, for example `Migrating database: db.example.supabase.co:6543/postgres (from .env.local).` Check that line names your hosted project before you let the command finish. A value already set in your terminal wins over `.env.local`, and `--database-url=<url>` on the migrate and seed commands wins over both. If a hosted Supabase URL is set but `DATABASE_URL` is missing or still a placeholder, the command stops before connecting instead of writing to a local default database. The doctor run above uses `--prelaunch` because the app has not launched yet; it skips only the server listener check.

What each command does:

1. `npm run db:migrate` applies the migration files in
   `supabase/migrations/`, numbered 0001 through 0028, to your
   Supabase project. Running it again is safe. It prints which
   files it applied, or it prints that all migrations were already
   applied. Migration 0003 also creates the private `actus-uploads`
   storage bucket that holds uploaded files and signed PDFs.
2. `npm run seed` loads the public sample data. Your install gets
   one company, Demo Company, with sample customers, deals,
   projects, tasks, meetings, process trees, and a chart of
   accounts. The seed prints a line with the record counts. Running
   the seed again on a seeded database changes nothing and says
   the database is already seeded. Never run the seed with
   `--force` on a database that holds real data. The force flag
   empties the app tables and loads the sample data again, and it
   refuses unless `--confirm-reseed=<host:port/db>` names the exact
   resolved target printed by the command.
3. `npm run doctor` checks the install end to end and writes a
   report file named `actus-report-YYYY-MM-DD-HHmm.md` in the repo
   folder. The doctor applies any pending migrations, runs the
   health checks, previews the data repair without applying it,
   and verifies the accounting anchors. The command above passes
   the fresh-install expectations file, which holds the known good
   values for the public seed, so a fresh install reads clean. The
   default expectations file holds the known good values for the
   maintainer install, with extra companies a fresh install does
   not have. The two structural checks must pass on every install:
   the trial balance balances and the balance sheet balances. Do
   not run the doctor with `--repair` on a fresh install. The
   default run changes nothing beyond applying pending migrations.

Confirm the tables exist in the Supabase dashboard under Table
Editor before moving on. You should see tables such as `meta`,
`crm_records`, `seed_dbs`, and `seed_rows`, plus the
`actus-uploads` bucket under Storage.

## 4. Import the repo into Vercel

In the Vercel dashboard, choose Add New, Project, and import your
copy of the repo. Vercel detects Next.js automatically. Leave the
framework preset, root directory, and build settings at their
defaults. The build command is `npm run build`.

Set the Node.js version to 22 under Project Settings, General,
Node.js Version, when Vercel offers the choice.

Scheduled jobs ship Hobby-compatible: `vercel.json` in the repo
asks Vercel Cron to call the social scheduler once a day at 13:00
UTC and the automations scheduler once a day at 14:00 UTC. The
Vercel Hobby plan allows each cron job at most once a day, and a
more frequent schedule fails the deployment with a message about
daily cron jobs, so the shipped schedules deploy clean on Hobby.
The trade-off is timing: a scheduled social post goes out at the
next daily tick, up to a day after its chosen time. On a paid
Vercel plan, edit `vercel.json` in your copy and tighten the
social schedule to `*/5 * * * *` for five minute publishing. The
automations rules dedupe to once a day per target, so the daily
automations tick is enough on every plan.

## 5. Set the environment variables in Vercel

Add the variables below in the Vercel project under Settings,
Environment Variables, for the Production environment, before the
first deploy. Add them to Preview too when you use preview
deploys, with a separate Supabase project for previews when you
can. Preview deploys that share the production database write to
production data.

Vercel reads environment variables at deploy time. After changing
a variable, redeploy so the new value takes effect.

### Required variables

| Variable | Where the value comes from |
| --- | --- |
| `DATABASE_URL` | The session pooler connection string from step 2, with your database password filled in and `?sslmode=require` at the end |
| `NEXT_PUBLIC_SUPABASE_URL` | Supabase dashboard, Project Settings, API, Project URL |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Supabase dashboard, Project Settings, API, anon public key |
| `SUPABASE_SERVICE_ROLE_KEY` | Supabase dashboard, Project Settings, API, service_role key. Server only. Never share it and never put it in browser code |
| `ACTUS_BOOTSTRAP_SECRET` | A long random string you generate, for example with `openssl rand -base64 32`. Use the same value you put in `.env.local` in step 3. You type it once on the first sign-in screen |
| `ACTUS_WIDGET_SIGNING_SECRET` | Dedicated key that signs Widget Library packages, at least 32 characters, for example `openssl rand -hex 32`. Required: without it widgets cannot be signed or verified and the doctor fails. Keep the same key across restores; rotation is covered in docs/widgets.md |
| `CRON_SECRET` | A different long random string you generate. Vercel Cron sends it as a bearer token when it calls the scheduler routes, and the routes refuse calls without it |

### Variables for encrypted connections

Each of these holds base64 of exactly 32 random bytes. Generate
each one separately with `openssl rand -base64 32`. Keep each
value stable after you save connections. Changing a value makes
the stored secrets for that feature unreadable, and you enter them
again.

| Variable | What it protects |
| --- | --- |
| `ACTUS_SOCIAL_KEY` | Stored LinkedIn and Facebook tokens. Required in production for social publishing |
| `ACTUS_AI_KEY` | Stored AI provider keys. Actus refuses to store or read AI keys in production without it |
| `ACTUS_PLAID_KEY` | Stored Plaid keys and bank access tokens. Actus refuses to save Plaid keys or connect a bank without it |

### Variables you add when you use the feature

| Variable | Where the value comes from |
| --- | --- |
| `SOCIAL_BASE_URL` | Your public Vercel address, for example `https://actus-yourname.vercel.app`. Social sign-in redirect addresses build from it |
| `LINKEDIN_CLIENT_ID`, `LINKEDIN_CLIENT_SECRET` | Your LinkedIn app at https://www.linkedin.com/developers/apps. See docs/social-publishing-setup.md |
| `FACEBOOK_APP_ID`, `FACEBOOK_APP_SECRET` | Your Facebook app at https://developers.facebook.com/apps. See docs/social-publishing-setup.md |
| `STRIPE_SECRET_KEY`, `STRIPE_PUBLISHABLE_KEY` | Your Stripe dashboard, Developers, API keys. Start with test keys. Keys entered in Actus Settings work too, and environment variables win when both are set |
| `STRIPE_WEBHOOK_SECRET` | Your Stripe dashboard, Developers, Webhooks, after you add the endpoint in step 8 |
| `GROQ_API_KEY` | Your Groq key from https://console.groq.com/keys, for AI text features |
| `AI_IMAGE_API_KEY` | Your key for the AI image provider, for website image features |

Leave `ACTUS_HOSTED` unset. An unset value means a self-hosted
install, which is what this guide builds.

Two optional variables exist for special setups. `SUPABASE_URL`
and `SUPABASE_ANON_KEY` override the `NEXT_PUBLIC_` values for
server calls when set. Most installs leave both unset.

## 6. Deploy and sign in for the first time

Deploy from the Vercel dashboard. When the deploy finishes, open
your Vercel address with `/erp` at the end, for example
`https://actus-yourname.vercel.app/erp`. The root address shows
the public Actus page. The workspace lives at `/erp`.

The first visit shows the sign-in screen. Choose the
"Set up your sign-in" link and fill in:

- Your email address
- A password of at least 8 characters, typed twice
- The bootstrap secret, the exact `ACTUS_BOOTSTRAP_SECRET` value
  from step 5

Choose "Set up and sign in". Actus creates your admin login in
Supabase Auth, links it to the seeded Demo Admin profile, and
signs you in. No confirmation email arrives and none is needed.
The setup step creates the login already confirmed, using the
service role key. Setup works once. After your login exists, the
setup screen refuses with "Setup is already complete", and you
sign in with your email and password from then on.

Demo Company opens in the starter workspace: CRM with deals,
contacts, and companies, Processes with process trees and
workflows, Projects with projects and tasks, plus Meetings, My
Day, and the Library. Explore the sample data first. When you are
ready to make the workspace yours, rename Demo Company to your
business name in the company settings and replace the sample
records with your own.

The guided company setup wizard opens on the first visit to
`/erp`, on a Vercel deploy and on a local install alike. Its
progress marker lives in your database, so it survives redeploys,
and a database that was migrated and seeded before the first
visit still reads as a fresh install. Choose "Finish later" to
defer it and explore the starter workspace first. Settings,
Company setup reopens the wizard at the saved step.

## 7. Verify the deploy

Run these checks after the first sign-in:

1. Open `/health` on your Vercel address, for example
   `https://actus-yourname.vercel.app/health`. The page runs six
   checks: database connection, migration version, sign-in
   service, seed status, storage, and environment configuration.
   All six should pass. The environment check names any variable
   that is missing or still holds a template placeholder.
2. Sign out and sign in again with your email and password.
3. Redeploy from the Vercel dashboard and sign in again. Your
   data and your login survive redeploys because both live in
   Supabase.
4. Turn on database backups in the Supabase dashboard under
   Database, Backups, when your plan offers them.

## 8. Connect payments and bank feeds when you are ready

### Stripe

Start in test mode. Put your test secret key and publishable key
in the Vercel variables from step 5, or enter them in Actus under
Integrations, Stripe settings, with the mode set to test. Keys
entered in Settings are stored in your database as plain values,
readable by anyone with database access. Environment variables
keep the keys out of the database, so prefer the variables.

Add the webhook endpoint so paid invoices record themselves:

1. In the Stripe dashboard, open Developers, Webhooks, and add an
   endpoint with the address
   `https://actus-yourname.vercel.app/api/stripe/webhook`.
2. Select the events `checkout.session.completed` and
   `payment_intent.succeeded`.
3. Copy the signing secret Stripe shows for the endpoint into
   `STRIPE_WEBHOOK_SECRET` in Vercel, or into the Stripe settings
   in Actus.
4. Redeploy after changing Vercel variables.
5. Send a test payment from an invoice and confirm the payment
   row and the journal entry appear in Actus.

Move to live keys only after a test payment records correctly.
Stripe charges in US dollars in this build. Refunds made in
Stripe need a matching manual entry in Actus.

### Plaid bank feed

Plaid runs in Sandbox mode in this build. Sandbox connects to
Plaid test banks with test logins, and it proves the flow end to
end. Real bank connections arrive after the Plaid production
application.

Set `ACTUS_PLAID_KEY` in Vercel first, from the table in step 5.
Create your own Plaid account, copy the client_id and the Sandbox
secret from Developers, Keys in the Plaid dashboard, and paste
them in Actus under Bank feeds, per company. The keys are stored
encrypted. See docs/plaid.md for the full walkthrough.

### SimpleFIN bank feed

SimpleFIN needs no environment variable. Create a token at
https://bridge.simplefin.org and paste it in Actus under
Accounting, Bank feeds. You pay the Bridge directly. See
docs/simplefin.md.

## Scheduler routes

Actus runs scheduled work through two routes:

- `GET /api/social/tick` publishes scheduled social posts whose
  time has come. `vercel.json` ships a daily Vercel Cron entry
  for this route. See step 4 for the paid-plan five minute
  opt-in.
- `GET /api/automations/tick` evaluates time-based automation
  rules, such as overdue invoices and the weekly digest.
  `vercel.json` ships a daily Vercel Cron entry for this route
  too. Both routes also answer POST, so a manual run or an
  external scheduler can call either one with a header.

Both routes check `CRON_SECRET`. Vercel Cron sends it as
`Authorization: Bearer YOUR-CRON-SECRET`. A manual or external
caller sends it as the `x-cron-secret` header. The routes refuse
calls with a missing or wrong secret.

## Updating your copy later

Pull the new code into your copy of the repo, then run the setup
commands from your computer against your hosted database before
you deploy:

```sh
npm ci
npm run db:migrate
npm run seed
npm run doctor -- --expectations scripts/doctor-expectations-fresh.json
```

The migration step applies new migration files and skips applied
ones. The seed step changes nothing on a seeded database. The
doctor report confirms the health checks and the accounting
anchors. Then push to the branch Vercel watches, and Vercel
redeploys.

Keep the encryption variables from step 5 unchanged across
updates. A changed value locks the stored secrets for that
feature until you enter them again.

## Troubleshooting

### The deploy fails with a message about daily cron jobs

Your Vercel plan is Hobby and a schedule in `vercel.json` runs
more than once a day, which happens after the paid-plan five
minute opt-in from step 4. Change the schedule back to a daily
time such as `0 13 * * *`, then deploy again.

### The app says the database is not set up, or the meta table is missing

The migrations have not reached the database that `DATABASE_URL`
points at. Check that the `DATABASE_URL` in Vercel and the one in
`.env.local` name the same Supabase project, then run
`npm run db:migrate` and `npm run seed` from your computer.

### Setup says "Default Admin user not found"

The database has tables and no seed data. Run `npm run seed` from
your computer with `.env.local` pointing at your hosted project,
then try setup again.

### Setup says "Invalid bootstrap secret"

The value typed on the setup screen differs from
`ACTUS_BOOTSTRAP_SECRET` in Vercel. Copy the value again, watch
for stray spaces, and redeploy after any variable change.

### Setup says "Setup is already complete"

A login already exists in Supabase Auth for this project. Sign in
with that email and password. The user list in the Supabase
dashboard under Authentication, Users shows which email was used.

### The app says Supabase Auth is not configured

`NEXT_PUBLIC_SUPABASE_URL` or `NEXT_PUBLIC_SUPABASE_ANON_KEY` is
missing in Vercel, or the deploy predates the variables. Set both
and redeploy.

### Setup says the service role key is not set

`SUPABASE_SERVICE_ROLE_KEY` is missing in Vercel. Add it from
Project Settings, API in the Supabase dashboard and redeploy.

### Migration or seed fails to connect

Check the session pooler string: the username carries your project
reference, the password is your database password with special
characters percent-encoded, and the string ends with
`?sslmode=require`. A direct connection string can fail on home
networks because the direct host is IPv6 only on free projects.
Use the session pooler string from the Connect button.

### The doctor reports anchor mismatches on a fresh install

The default expectations file describes the maintainer install.
Run the doctor with the fresh-install file instead:
`npm run doctor -- --expectations scripts/doctor-expectations-fresh.json`.
Judge the structural checks on every install: the trial balance
balances, the balance sheet balances, and the health checks pass.
Once your install holds real data, copy the fresh file, update
the values, and pass your copy with the expectations flag.

### Uploads fail, or the storage check fails on the health page

Migration 0003 creates the `actus-uploads` bucket, and uploads
need `SUPABASE_SERVICE_ROLE_KEY` set in Vercel. Run
`npm run db:migrate`, confirm the bucket under Storage in the
Supabase dashboard, and redeploy.

### The company setup wizard never appears

The wizard marker lives in your database. An install with extra
companies or a renamed company reads as an install with history
and skips the wizard, which protects a working install from a
first-run redirect. On a fresh install, confirm the database
holds only Demo Company, then open `/erp`. Settings, Company
setup opens the wizard by hand on any install.
