# Self-hosted rehearsal: internal versus stranger

Actus is self-deployed on your own Vercel and Supabase accounts
(see `docs/deploy.md`). Two different runs prove two different
things, and every report names which one it was:

- **Internal rehearsal** (`internal-rehearsal`): the maintainer or
  CI ran the steps on synthetic data and throwaway accounts. It
  proves the steps can work. It does not prove a stranger can
  follow the docs.
- **Stranger self-hosted deploy** (`stranger-self-hosted`): a
  person who did not build Actus, with fresh GitHub, Vercel, and
  Supabase accounts, followed `docs/deploy.md` only and got no
  maintainer help. Only this run proves the docs work for a
  stranger.

Never report an internal rehearsal as a stranger success. A hosted
install (`ACTUS_HOSTED=1`) is neither one: hosted is held separate
from the self-hosted path, and the doctor and the checklist script
refuse to label a hosted install as a stranger deploy.

## The checklist

Print the checklist, with its kind label, before starting:

```sh
node scripts/stranger-deploy-rehearsal.mjs --kind internal-rehearsal --check-docs
node scripts/stranger-deploy-rehearsal.mjs --kind stranger-self-hosted \
  --env-label "fresh accounts, docs only" --out rehearsal.json
```

`--check-docs` fails when `docs/deploy.md` no longer carries a step
the checklist names, so the doc and the checklist cannot drift
apart. The script never deploys, never connects to a database, and
never reseeds.

The steps, in order: fresh accounts; copy the repo and `npm ci`;
create your Supabase project; fill in `.env.local`; migrate, seed,
and run the doctor; seed again and confirm nothing changes; import
into Vercel; set the Vercel environment variables with
`ACTUS_HOSTED` left unset; deploy and set up sign-in; verify
`/health`, sign-out and sign-in, and a redeploy; export a backup
and restore it into a second blank project; upgrade to a newer
commit; record the result with its kind label.

## Labels, targets, and secrets

Every report carries an environment label, the rehearsal kind, and
the database target as host and database name only. Environment
variables are reported by name only. A secret pasted into a label
is scrubbed before it can reach a report.

Name the target you expect, and the commands refuse before
connecting when the resolved database is a different one:

```sh
npm run doctor -- --prelaunch \
  --expectations scripts/doctor-expectations-fresh.json \
  --env-label "stranger rehearsal" \
  --rehearsal-kind stranger-self-hosted \
  --expected-target db.YOUR-PROJECT.supabase.co:5432/postgres
```

On a wrong target the doctor applies no migrations, runs no repair
preview, and overwrites nothing. The default doctor run is a
preview only for data repair in any case: the real repair needs
`--repair`, and the doctor never reseeds.

## No destructive reseed

`npm run seed` on a seeded database changes nothing and says so.
The destructive form needs both flags, with the confirmation
naming the exact resolved target:

```sh
npm run seed -- --force --confirm-reseed=db.YOUR-PROJECT.supabase.co:5432/postgres
```

A missing or mismatched confirmation refuses before any
connection. There is no rehearsal step that reseeds a database
holding real data.

## Backup, restore into empty, compare

Export a backup from the rehearsal install, then restore it into a
second blank project (migrations applied, no seeded rows) and
verify:

```sh
ACTUS_REHEARSAL_DATABASE_URL=postgresql://.../blank \
  node scripts/recovery-rehearsal.mjs --backup backup.json \
    --confirm-blank \
    --expected-target db.YOUR-BLANK-PROJECT.supabase.co:5432/postgres \
    --kind internal-rehearsal \
    --env-label "backup restore rehearsal"
```

The rehearsal refuses when the target is the live database
(compared by host, port, and database name, so a different
password cannot disguise it), on a wrong expected target, without
`--confirm-blank`, and when the target already holds seeded rows.
The report compares the backup with an export of the restored
project by counts, per-table checksums, permissions (users,
entities, location grants), and books (journal balance, invoice
and payment totals), and lists attachment links, identities to
recreate in Supabase Auth, and keys to re-enter. Backups never
carry those keys.

## Upgrade from a prior version

A backup taken before newer tables existed still validates: the
missing tables read as empty, existing rows are preserved exactly,
and restore warnings name any newer data a restore would remove.
Upgrading an install is the deploy doc sequence: pull, `npm ci`,
`npm run db:migrate`, `npm run seed` (no change on a seeded
database), doctor, redeploy, with encryption variables unchanged.
