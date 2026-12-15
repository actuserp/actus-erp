// Guard: refuse to run the test suite when no live Postgres is
// reachable and ACTUS_REQUIRE_POSTGRES=1.
//
// The node:test files skip their live-Postgres tests when no database
// answers (see tests/test-db.mjs), which is the right default on a
// developer machine without the Supabase stack. In CI the Postgres
// service container must be there; a green run that silently skipped
// every database-backed test would be a false pass. The workflow sets
// ACTUS_REQUIRE_POSTGRES=1, and scripts/run-tests.mjs calls this
// before the test suite, so CI fails loudly with this message instead
// of skipping. Exits 0 when a Postgres answers (and prints which one).
import { findLivePostgres } from "../tests/test-db.mjs";
import { redactDatabaseUrls } from "./redact-database-url.mjs";

const found = await findLivePostgres();
if (!found) {
  console.error(
    "ACTUS_REQUIRE_POSTGRES=1 but no live Postgres is reachable at " +
      "ACTUS_TEST_DATABASE_URL, DATABASE_URL, localhost:54322, or localhost:5432. " +
      "In CI this means the Postgres service container failed to start; " +
      "locally, start the Supabase stack (`supabase start`) or a local Postgres, " +
      "or unset ACTUS_REQUIRE_POSTGRES to let the live tests skip."
  );
  process.exit(1);
}
console.log(`Postgres reachable at ${redactDatabaseUrls(found.url)}`);
await found.admin.end();
