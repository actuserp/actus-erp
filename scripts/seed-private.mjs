// Load the private seed (the user's own businesses) into a database
// that was already seeded from the public Demo-only seed.
// Usage: npm run seed:private
// Extract the private bundle first so seed-data-private/ sits at the
// repo root. Refuses when the bundle is absent, when the database is
// not seeded yet (seed the public seed first), and when the private
// seed is already loaded. Never truncates: every private row is
// upserted by id (see seedPrivateData in src/lib/seed.ts).
//
// Node type-stripping cannot resolve the extensionless relative imports
// the Next bundle uses (src/lib/seed.ts imports ./social-schema, and
// that file will import ./db once its conversion lands). The resolve
// hook registered below maps an extensionless relative import to the
// matching .ts file, so `node scripts/seed-private.mjs` works with no
// loader flag and no package.json change. It only fires for relative
// imports with no file extension, and falls through when no such file
// exists.

import { register } from "node:module";
import fs from "node:fs";
import path from "node:path";

const TS_RESOLVE_HOOK = `import path from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import fs from "node:fs";
export async function resolve(specifier, context, nextResolve) {
  if ((specifier.startsWith("./") || specifier.startsWith("../")) && !/\\.[a-z0-9]+$/i.test(specifier)) {
    const parentPath = fileURLToPath(context.parentURL);
    const base = path.resolve(path.dirname(parentPath), specifier);
    for (const ext of [".ts", ".tsx", ".js", ".mjs"]) {
      if (fs.existsSync(base + ext)) return { url: pathToFileURL(base + ext).href, shortCircuit: true };
    }
  }
  return nextResolve(specifier, context);
}`;
register(`data:text/javascript,${encodeURIComponent(TS_RESOLVE_HOOK)}`);

const { runMigrations } = await import("./db-migrate.mjs");
const { privateSeedDir, seedPrivateData } = await import("../src/lib/seed.ts");
const { getDb, closeDb } = await import("../src/lib/db.ts");

async function main() {
  if (!privateSeedDir()) {
    console.log(
      "No private seed found: extract the private bundle so seed-data-private/ sits at the repo root, then run this again."
    );
    return;
  }
  await runMigrations();
  const db = getDb();
  try {
    const result = await seedPrivateData(db);
    const counts = await db.prepare(
      "SELECT (SELECT COUNT(*) FROM crm_records) AS crm, (SELECT COUNT(*) FROM seed_rows) AS seed, (SELECT COUNT(*) FROM seed_dbs) AS dbs"
    ).get();
    console.log(
      `Private seed loaded (${result.databases} new databases, ${result.rows} rows, ${result.crm} CRM records). ` +
        `Database now holds ${counts.crm} CRM records, ${counts.seed} seeded records, ${counts.dbs} databases.`
    );
  } finally {
    await closeDb();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
