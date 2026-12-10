# Deploy your own copy of Actus on Vercel

Actus is self-deployed. There is no hosted Actus to sign up for. You
take the repo, deploy it to your own Vercel account, and connect it to
your own Supabase project. Your data lives in your database, your
payments go through your Stripe account, and your bank feed uses your
own SimpleFIN token. This page is the plan for that deploy. It is not
this batch: local development is covered in
[docs/local-supabase-setup.md](local-supabase-setup.md).

## 1. Push the repo to your own Git host

Push this repo to a GitHub, GitLab, or Bitbucket account you control.
Vercel imports from there.

## 2. Create your own Supabase project

Create a project in the Supabase dashboard at
https://supabase.com/dashboard, or with the CLI (`supabase link`
followed by `supabase db push`). This is your hosted Postgres, Auth,
and Storage. Keep the project password safe: you need it for the
database URL below.

Run the migrations in `supabase/migrations/` (0001, 0002, 0003)
against the hosted project so its schema matches the local one. From
a linked checkout that is:

```sh
supabase db push
```

Confirm the tables exist in the Supabase dashboard under Table Editor
before moving on.

## 3. Import the repo into Vercel

In the Vercel dashboard, choose Add New, Project, and import the repo
you pushed in step 1. Vercel detects Next.js automatically. Leave the
build settings at their defaults: the build command is `npm run build`
and the output is the Next.js app. Deploy once to confirm the build
passes, then set the env vars in step 4 and redeploy.

## 4. Set the env vars in Vercel

Copy the variables from `.env.example` into the Vercel project under
Settings, Environment Variables, with production values. The ones
that change between local and hosted are:

| Variable | Production value |
| --- | --- |
| `DATABASE_URL` | Your Supabase project Postgres URL from Project Settings, Database, using the pooler connection string with `sslmode=require`. Do not use the local `localhost:54322` value. |
| `NEXT_PUBLIC_SUPABASE_URL` | Your project URL, for example `https://abcdefghijklm.supabase.co` |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Your project anon key from Project Settings, API |
| `SUPABASE_SERVICE_ROLE_KEY` | Your project service_role key from Project Settings, API. Server only. |
| `ACTUS_BOOTSTRAP_SECRET` | A fresh long random string, different from local dev |
| `CRON_SECRET` | A fresh long random string, different from local dev |
| `ACTUS_SOCIAL_KEY` | Required in production. Base64 of exactly 32 random bytes (`openssl rand -base64 32`). Without it the app refuses to encrypt or decrypt social tokens in production. In local development it falls back to a temporary in-memory key and refuses new social connections until a persistent key is set. See docs/social-publishing-setup.md. |
| `SOCIAL_BASE_URL` | Your public Vercel URL, for example `https://actus-yourname.vercel.app` |
| `STRIPE_SECRET_KEY`, `STRIPE_PUBLISHABLE_KEY`, `STRIPE_WEBHOOK_SECRET` | Live Stripe keys from your own Stripe account when you take real payments. Test keys first. |
| `GROQ_API_KEY` | Your own Groq key, when you use AI features |
| `LINKEDIN_CLIENT_ID`, `LINKEDIN_CLIENT_SECRET`, `FACEBOOK_APP_ID`, `FACEBOOK_APP_SECRET` | Your own LinkedIn and Facebook app credentials, with the redirect URLs set to your public `SOCIAL_BASE_URL`. See docs/social-publishing-setup.md. |

Set the vars for the Production environment at minimum. Add them to
Preview too if you use preview deploys. Redeploy after changing env
vars: Vercel only picks them up on a new deploy.

## 5. First-run setup on the deploy

Open your Vercel URL. With an empty hosted database the app asks you
to create the first admin account, the same first-run setup as local
development. Unlike local dev, hosted Supabase keeps email
confirmations on, so use a real email address you can confirm.

## 6. Bank feeds on a self-deploy

Bank feeds use SimpleFIN with your own token, the same as local dev:
create a token at https://bridge.simplefin.org, paste it in the app
under Accounting, Bank feeds. You pay the Bridge directly. Plaid
support arrives with the hosted bank feed after Day 100 and is not
part of this deploy. See docs/simplefin.md.

## Scheduler: Vercel Cron for the tick routes

Actus runs scheduled work by calling cron routes on a timer. The routes are:

- GET /api/social/tick (POST also works, for a manual run): runs the social scheduler, publishing posts whose time has come.
- POST /api/automations/tick: evaluates the time-based automation rules, such as overdue invoices, low stock, and the weekly digest.

Both routes are guarded by `CRON_SECRET`, sent in one of two header
forms: Vercel Cron sends it as `Authorization: Bearer <your
CRON_SECRET value>`, and a manual or external caller may send it as
`x-cron-secret: <your CRON_SECRET value>` instead. The route rejects
the call without a matching secret. The middleware session gate does
not apply to these two routes, because the scheduler has no sign-in;
the secret is the credential.

`vercel.json` is shipped in the repo with the social tick cron: GET
/api/social/tick every 5 minutes, so scheduled posts go out close to
their time. Vercel Cron triggers GET requests, which is why the social
tick route answers GET as well as POST. The automations tick has no
cron entry in `vercel.json` yet; that entry belongs with the automation
work. Note that Vercel cron frequency depends on your plan: the Hobby
plan runs cron jobs at most once a day, so frequent ticks need a paid
plan. Check the current Vercel pricing page before choosing a schedule.

For local use there is no hosted cron. Run the social tick by hand with
the header (see docs/social-publishing-setup.md, section 4).

## After the deploy

- Check the Vercel deployment logs for build errors. A failed build
  usually means a missing env var or a type error, not a Vercel
  problem.
- Open the live URL and sign in with the admin account from step 5.
- Back up your Supabase project: turn on daily backups in the
  Supabase dashboard under Database, Backups.
- To update the live copy later, push to the connected Git branch.
  Vercel redeploys automatically.
