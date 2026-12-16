# Actus doctor

The doctor checks one Actus install end to end and writes one plain language report file. Run it from the install folder:

```sh
npm run doctor
```

## What it checks

1. **Version.** The installed commit from `src/lib/version.json` against the newest commit on GitHub main whose continuous integration check passed. When GitHub cannot be reached, the step reports unknown and the run continues.
2. **Database migrations.** Pending files in `supabase/migrations` are applied through the same runner as `npm run db:migrate`, against the same explicit target database the migrate and seed commands resolve from the process environment over `.env.local` over `.env`. The report names that target by host and database name only, and counts migrations from the actual history tables. Applying is idempotent, so a second run reports that nothing was pending.
3. **Health checks.** The same six checks as the health page: database connection, migration version, sign-in service, seed status, storage, and environment configuration. The doctor also verifies the server is answering on port 3000; after launch a stopped server fails the run. Before the first launch, pass `--prelaunch` to skip only that listener check. Every other check, including anchor balance, still runs and still fails the run in prelaunch mode. The checks run directly against the database, so they work while the server is down.
4. **Data repair preview.** The data repair runs as a dry run and the preview is saved as JSON beside the report. Nothing is applied by default.
5. **Anchor verification.** Trial balance, current month profit and loss, balance sheet, accounts payable aging, pipeline, Demo customer relationship management counts, and bank feed counts by entity, read through the app data layer and compared with `scripts/doctor-expectations.json`. The trial balance and the balance sheet must balance on every run. Totals and counts move with time and normal use, so a mismatch there is flagged for a human to judge.
6. **Error collection.** A server log tail when a log file exists, recent failed automation runs, environment variables by name only, database connection status, and whether port 3000 is listening.

## The report

Each run writes `actus-report-YYYY-MM-DD-HHmm.md` in the install folder root, with `actus-repair-preview-YYYY-MM-DD-HHmm.json` beside it. The report ends with a verdict line: all good, or the list of items needing attention. Send both files when asking for help. The report contains no keys, passwords, tokens, or environment values.

Exit code 0 means all good. Exit code 1 means items need attention. Exit code 2 means the doctor itself could not run.

## Applying the data repair

A default run changes nothing beyond applying pending migrations. The real data repair needs an explicit choice:

```sh
npm run doctor -- --repair
```

In an interactive terminal the doctor also asks before applying, and only a typed yes applies anything. The `--no-prompt` flag turns the question off. The Actus desktop icon launcher uses that flag, so launching Actus can never block on a question and can never repair data on its own.

## Other flags

```sh
npm run doctor -- --out <path>            write the report to <path>
npm run doctor -- --expectations <path>   use a different expectations file
npm run doctor -- --skip-migrations       check only, apply nothing
npm run doctor -- --prelaunch             before first launch: skip only the server listener check
npm run doctor -- --port <number>         server port to probe, default 3000
npm run doctor -- --env-label <label>     name this environment in the report
npm run doctor -- --expected-target <host/db>  refuse before connecting on a wrong target
npm run doctor -- --rehearsal-kind <kind> internal-rehearsal or stranger-self-hosted
```

The report header names the environment label, the rehearsal kind,
and the redacted database target. An internal rehearsal is not a
stranger proof; see `docs/self-hosted-rehearsal.md`. On a wrong
expected target the doctor applies no migrations, runs no repair
preview, and overwrites nothing.

## Guardrails

The doctor never reseeds. It never writes to `data/` or to any environment file. It reads `.env.local` and `.env` the way Next.js does, so its checks see the same configuration the server sees, and that read is its only contact with those files. A failing step is captured in the report and never stops the later steps.

## Expectations

`scripts/doctor-expectations.json` holds the known good anchor values for the install the delivery process maintains. Update it in the same batch that intentionally moves an anchor, including the `updatedAt` date and the `period` month. When the current month moves past `period`, the doctor flags the expectations as stale instead of comparing a new month against an old month's numbers.

`scripts/doctor-expectations-fresh.json` holds the known good values for a fresh public install: the public seed only, Demo Company as Entity 1, nine untagged sample bank feed rows. A first run on a new install passes it with the expectations flag, `npm run doctor -- --expectations scripts/doctor-expectations-fresh.json`, so the maintainer values never read as false alarms there. Keep the fresh file in step with the default file in any batch that moves a shared anchor. A different install can copy either file, update the values, and pass its own copy with the expectations flag.
