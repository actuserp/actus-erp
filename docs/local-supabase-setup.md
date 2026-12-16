# Run Actus locally with Next.js + local Supabase

Actus runs on your own machine for development: a Next.js app talking
to Postgres through a local Supabase stack (Supabase CLI + Docker).
No Vercel account and no cloud account are needed for this. When you
are ready to put your own copy online, see [docs/deploy.md](deploy.md).

## What you need

- Windows 10 or 11, 64 bit
- Git
- Node.js version 22
- Docker Desktop
- Supabase CLI version 3 (tested with 3.6.0). Version 3 refuses the old `inbucket` config section; the shipped `supabase/config.toml` already uses the current names, so a fresh install needs no config edits.

## 1. Install Node.js 22

Download the Node.js 22 installer from https://nodejs.org and run it. Actus needs version 22: the seed step loads TypeScript files directly through Node, and the test suite uses features that arrived in version 22. Accept
the defaults. Then check it in a terminal (Command Prompt, PowerShell,
or Windows Terminal all work):

```sh
node --version
npm --version
```

You should see a Node version starting with v22.

## 2. Install Docker Desktop and start it

Download Docker Desktop from https://www.docker.com/products/docker-desktop
and run the installer. When it asks, keep WSL 2 enabled. After the
install, open Docker Desktop and wait until the status in the bottom
left says the engine is running. Supabase runs its Postgres, API, Auth,
Storage, and Studio services as Docker containers, so nothing below
works until Docker itself is running.

Check it in a terminal:

```sh
docker --version
docker ps
```

`docker ps` should run without an error. An empty table is fine.

## 3. Install the Supabase CLI

In a terminal with administrator rights, run:

```sh
winget install Supabase.CLI
```

Close and reopen the terminal, then check it:

```sh
supabase --version
```

If winget is not available, install Scoop from https://scoop.sh and
run `scoop install supabase`, or download the Windows binary from the
Supabase CLI releases page on GitHub and put it on your PATH.

## 4. Get the code

Clone the Actus repo, then enter the folder:

```sh
git clone https://github.com/actuserp/actus-erp.git
cd actus-erp
```

Use your fork address instead when you have one.

`supabase init` has already been run in this repo: `supabase/config.toml` is checked
in. Do not run `supabase init` again. It would overwrite the config
and its ports.

## 5. Start the local Supabase stack

From the repo folder, run:

```sh
supabase start
```

The first run downloads the Supabase images, so it takes a few
minutes. Later runs take seconds. When it finishes it prints the
local connection details. Keep this output open, you need the keys
from it in the next step:

```text
API URL: http://127.0.0.1:54321
GraphQL URL: http://127.0.0.1:54321/graphql/v1
DB URL: postgresql://postgres:postgres@localhost:54322/postgres
Studio URL: http://127.0.0.1:54323
anon key: eyJhbGciOi...
service_role key: eyJhbGciOi...
```

The ports are fixed in `supabase/config.toml`: API on 54321, Postgres
on 54322, Studio on 54323. The database password for local dev is
`postgres`.

## 6. Copy the env template and fill in the local values

```sh
copy .env.example .env.local
```

Open `.env.local` in a text editor and set at least these four, using
the values `supabase start` printed:

```text
DATABASE_URL=postgresql://postgres:postgres@localhost:54322/postgres
NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54321
NEXT_PUBLIC_SUPABASE_ANON_KEY=<the anon key from supabase start>
SUPABASE_SERVICE_ROLE_KEY=<the service_role key from supabase start>
```

Also set a value for `ACTUS_BOOTSTRAP_SECRET`, a long random string
you make up. It guards the first-run setup step. Server auth reads
`SUPABASE_URL` and `SUPABASE_ANON_KEY` when they are set, and otherwise
falls back to the `NEXT_PUBLIC_` values above, so the four vars in this
step are sufficient and no bare `SUPABASE_URL` line is needed locally.
Everything else in `.env.example` is optional until you use that feature: Stripe keys for
payments, Groq for AI features, LinkedIn and Facebook credentials for
social publishing. Each variable has a comment in `.env.example`
saying where its value comes from. Never commit `.env.local`.

## 7. Install dependencies, migrate, and seed

```sh
npm ci
npm run db:migrate
npm run seed
npm run doctor -- --expectations scripts/doctor-expectations-fresh.json
```

`npm run db:migrate` makes sure the migrations in `supabase/migrations/`,
numbered 0001 through 0019, are applied to the local Postgres.
`supabase start` in step 5 already applies them and records them in
its own history. `db:migrate` reads that history first, so on a
CLI-started database it reports them as already applied instead of
running them twice.

`npm run seed` loads the public sample data: one company, Demo
Company, with sample customers, deals, projects, tasks, meetings,
process trees, and a chart of accounts. The seed prints a line with
the record counts. If `npm run seed` says the database is already
seeded, a previous seed is still in place and nothing changed. Add
`-- --force` to reseed from scratch: `npm run seed -- --force`. The
force flag empties the app tables first, so use it only on a local
database you are happy to reset.

`npm run doctor` checks the install end to end and writes a report
file in the repo folder. The command above passes the
fresh-install expectations file, which holds the known good values
for the public seed, so a fresh install reads clean. The default
expectations file holds the known good values for the maintainer
install. The structural checks must pass: the trial balance
balances, the balance sheet balances, and the health checks pass.
See docs/doctor.md.

## 8. Start the app

```sh
npm run dev
```

Open http://localhost:3000/erp in the browser. The root address
shows the public Actus page. The workspace lives at `/erp`.

## 9. First-run setup

The first visit shows the sign-in screen. Choose the "Set up your
sign-in" link and enter your email address, a password of at least
8 characters typed twice, and the `ACTUS_BOOTSTRAP_SECRET` value
from `.env.local`. Choose "Set up and sign in". Actus creates your
admin login, links it to the seeded Demo Admin profile, and signs
you in. No confirmation email arrives and none is needed. Setup
works once. After your login exists, the setup screen refuses with
"Setup is already complete", and you sign in with your email and
password from then on.

Demo Company opens in the starter workspace: CRM, Processes with
process trees, Projects, Meetings, My Day, and the Library. The
guided company setup wizard walks you through naming your business
and choosing a clean start or the demo data.

## Stopping

Press Ctrl+C in the terminal running `npm run dev` to stop the app,
then stop the Supabase stack:

```sh
supabase stop
```

Your data stays in the Docker volumes, so the next `supabase start`
brings the same database back. To wipe local data completely, run
`supabase stop --no-backup` and reseed.

## Troubleshooting

### Docker is not running

`supabase start` fails with an error about the Docker daemon or the
Docker socket. Open Docker Desktop, wait until the engine status says
running, then try `supabase start` again.

### A port is already in use

`supabase start` fails naming port 54321, 54322, or 54323. Something
else is using that port, often another Postgres or an earlier Supabase
stack that was never stopped. Stop the other service, or run
`supabase stop` in any other Actus checkout, then try again. Do not
change the ports in `supabase/config.toml`: the app default
`DATABASE_URL` expects Postgres on 54322.

### Wrong DATABASE_URL

The app fails on first load with an error saying the database is not
set up, or a connection refused error. Check `.env.local`: for local
dev `DATABASE_URL` must be exactly
`postgresql://postgres:postgres@localhost:54322/postgres`, and the
stack must be running (`supabase status` should list the services).
After editing `.env.local`, stop `npm run dev` with Ctrl+C and start
it again. Next.js only reads `.env.local` at startup.

### First-run setup says "Supabase Auth is not configured"

The server cannot see a Supabase URL or anon key. Check `.env.local`:
`NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY` must be
set (the server falls back to them when the bare `SUPABASE_URL` /
`SUPABASE_ANON_KEY` names are unset). After editing `.env.local`, stop
`npm run dev` with Ctrl+C and start it again. Next.js only reads
`.env.local` at startup.

### Seed fails or the app says the meta table is missing

The migrations did not apply. Run `supabase status` to confirm the
stack is up, then run `npm run db:migrate` and look for errors in
its output before seeding again.

### Setup says "Invalid bootstrap secret" or "Default Admin user not found"

"Invalid bootstrap secret" means the typed value differs from
`ACTUS_BOOTSTRAP_SECRET` in `.env.local`. Copy the value again and
watch for stray spaces. "Default Admin user not found" means the
database has tables and no seed data. Run `npm run seed`, then try
setup again.

### Studio

Open http://127.0.0.1:54323 any time the stack is running to browse
the local database tables, Auth users, and Storage buckets in Supabase
Studio.
