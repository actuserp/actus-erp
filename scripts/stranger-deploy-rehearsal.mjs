// C03: stranger deploy rehearsal checklist.
//
// Prints (and optionally records) the exact checklist a stranger
// follows with fresh GitHub, Vercel, and Supabase accounts and
// docs/deploy.md only. This script never deploys, never connects to
// a database, and never reseeds. It exists so the run is labelled
// honestly:
//
//   node scripts/stranger-deploy-rehearsal.mjs --kind internal-rehearsal
//   node scripts/stranger-deploy-rehearsal.mjs --kind stranger-self-hosted \
//     --env-label "fresh accounts, docs only" --out rehearsal.json
//
// An internal rehearsal proves the steps can work on synthetic
// data. Only a stranger run, by a person who did not build Actus
// and got no maintainer help, proves the docs work for a stranger.
// --check-docs verifies docs/deploy.md still carries every step the
// checklist names, so the doc and the checklist cannot drift apart.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkDatabaseTarget, environmentLabel } from "./env-loader.mjs";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const opt = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};

export const STRANGER_CHECKLIST = [
  {
    id: "fresh-accounts",
    step: "Start with fresh GitHub, Vercel, and Supabase accounts (stranger run) or throwaway equivalents (internal rehearsal). No maintainer help, no pre-existing data.",
    docNeedle: "A GitHub account, to hold your copy of the repo",
  },
  {
    id: "copy-repo",
    step: "Fork or clone the repo into your own GitHub account, clone it locally, and run npm ci.",
    docNeedle: "npm ci",
  },
  {
    id: "supabase-project",
    step: "Create your own Supabase project and collect the project URL, anon key, service role key, and session pooler connection string.",
    docNeedle: "session pooler",
  },
  {
    id: "env-local",
    step: "Copy .env.example to .env.local and fill in your hosted values. Generate ACTUS_BOOTSTRAP_SECRET and CRON_SECRET yourself.",
    docNeedle: "ACTUS_BOOTSTRAP_SECRET",
  },
  {
    id: "migrate-seed-doctor",
    step: "Run npm run db:migrate, then npm run seed, then the doctor with the fresh expectations file, an environment label, your expected target, and the rehearsal kind. Check the printed target names your project before each write.",
    docNeedle: "doctor-expectations-fresh.json",
  },
  {
    id: "no-destructive-reseed",
    step: "Run npm run seed a second time. It must say the database is already seeded and change nothing. Never use --force on a database that holds real data.",
    docNeedle: "already seeded",
  },
  {
    id: "vercel-import",
    step: "Import your repo copy into your own Vercel account with default Next.js settings and Node.js 22.",
    docNeedle: "Import the repo into Vercel",
  },
  {
    id: "vercel-env",
    step: "Set the required environment variables in Vercel before the first deploy, including ACTUS_WIDGET_SIGNING_SECRET. Leave ACTUS_HOSTED unset: this is a self-hosted install.",
    docNeedle: "Leave `ACTUS_HOSTED` unset",
  },
  {
    id: "deploy-signin",
    step: "Deploy, open /erp, and set up your sign-in with the bootstrap secret. Demo Company opens in the starter workspace.",
    docNeedle: "Set up your sign-in",
  },
  {
    id: "verify",
    step: "Open /health (all six checks pass), sign out and back in, redeploy, and sign in again. Data and login survive because both live in Supabase.",
    docNeedle: "All six should pass",
  },
  {
    id: "backup-restore",
    step: "Export a backup, restore it into a second blank Supabase project with scripts/recovery-rehearsal.mjs --confirm-blank and --expected-target, and confirm counts, checksums, permissions, and books match.",
    docNeedle: "backups",
  },
  {
    id: "upgrade",
    step: "Pull a newer commit, run npm ci, db:migrate, seed (no change on a seeded database), and the doctor, then redeploy. Encryption variables stay unchanged.",
    docNeedle: "Updating your copy later",
  },
  {
    id: "record-result",
    step: "Record the result with its kind label, environment label, redacted target, commit, and every place the docs failed you. An internal rehearsal must not be reported as a stranger success.",
    docNeedle: "Troubleshooting",
  },
];

function main() {
  const kind = opt("--kind") || "internal-rehearsal";
  if (!["internal-rehearsal", "stranger-self-hosted"].includes(kind)) {
    console.error("Refusing: --kind must be internal-rehearsal or stranger-self-hosted.");
    process.exit(2);
  }
  const env = environmentLabel(process.env, { kind, label: opt("--env-label") || "" });
  if (kind === "stranger-self-hosted" && env.hosted) {
    console.error(
      "Refusing: ACTUS_HOSTED=1 labels a hosted install, which cannot count as a stranger self-hosted deploy."
    );
    process.exit(2);
  }
  const expectedTarget = opt("--expected-target");
  if (expectedTarget) {
    const check = checkDatabaseTarget({
      databaseUrl: process.env.DATABASE_URL,
      expectedTarget,
    });
    if (!check.ok) {
      console.error(check.reason);
      process.exit(2);
    }
  }

  const deployDoc = fs.readFileSync(path.join(root, "docs", "deploy.md"), "utf8");
  const missing = STRANGER_CHECKLIST.filter((item) => !deployDoc.includes(item.docNeedle));
  if (args.includes("--check-docs") && missing.length) {
    console.error(
      "docs/deploy.md is missing checklist steps: " + missing.map((m) => m.id).join(", ")
    );
    process.exit(1);
  }

  const record = {
    kind: env.kind,
    kindLabel: env.kindLabel,
    environment: env.label,
    target: env.target,
    generatedAt: new Date().toISOString(),
    checklist: STRANGER_CHECKLIST.map(({ id, step }) => ({ id, step, done: false })),
    docStepsPresent: missing.length === 0,
    note:
      kind === "stranger-self-hosted"
        ? "Stranger run: fresh accounts, docs only, no maintainer help."
        : "Internal rehearsal only. This does not prove a stranger can follow the docs.",
  };

  console.log(record.kindLabel);
  console.log("Environment: " + record.environment + "; target: " + record.target);
  STRANGER_CHECKLIST.forEach((item, i) => {
    console.log(`${i + 1}. [ ] ${item.id}: ${item.step}`);
  });
  if (missing.length) {
    console.log("Warning: docs/deploy.md is missing steps: " + missing.map((m) => m.id).join(", "));
  }
  const out = opt("--out");
  if (out) {
    fs.writeFileSync(out, JSON.stringify(record, null, 2) + "\n");
    console.log("Checklist record written to " + out);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
