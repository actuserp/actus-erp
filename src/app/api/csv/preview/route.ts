import { getDb } from "@/lib/db";
import { jsonResponse, parseDbKey } from "@/lib/crm-server";
import { authJson, getSessionUser } from "@/lib/auth";
import { buildImportPreview, loadImportContext } from "@/lib/csv-import";
import { parseCsv } from "@/lib/saved-search";

export const dynamic = "force-dynamic";

// POST /api/csv/preview — what a CSV import would do, before anything is
// written. Body: { dbKey, csv, mapping }. Returns the row-by-row
// classification (create / duplicate / invalid), the counts, and the
// validation errors with line numbers, so the user can fix the file
// before importing. CRM databases are export-only, like the import.
export async function POST(request: Request) {
  // Session gate (Dec 10, 2026, auth gaps): the preview reads the live
  // database to classify rows, so it needs a signed-in Active user,
  // same as the import it previews. Any Active role may preview.
  const session = await getSessionUser(request);
  if (!session) return authJson({ error: "Not signed in" }, 401);
  const body = (await request.json()) as {
    dbKey?: string;
    csv?: string;
    mapping?: Record<string, string>;
  };
  const db = getDb();
  if (typeof body.dbKey !== "string" || typeof body.csv !== "string" || !body.mapping) {
    return jsonResponse({ error: "dbKey, csv and mapping required" }, 400);
  }
  const parsed = await parseDbKey(db, body.dbKey);
  if (!parsed) return jsonResponse({ error: "unknown database" }, 404);
  if (parsed.kind === "crm") {
    return jsonResponse({ error: "CRM databases are export-only; import into a seeded database" }, 400);
  }
  const grid = parseCsv(body.csv);
  if (grid.length < 2) return jsonResponse({ error: "CSV needs a header row and at least one data row" }, 400);
  const ctx = await loadImportContext(db, body.dbKey);
  if (!ctx) return jsonResponse({ error: "unknown database" }, 404);
  const byId = new Set(ctx.columns.map((c) => c.id));
  for (const h of grid[0]) {
    const colId = body.mapping[h];
    if (colId === undefined || colId === null || colId === "") continue;
    if (!byId.has(colId)) {
      return jsonResponse({ error: `CSV column "${h}" is mapped to unknown column "${colId}"` }, 400);
    }
  }
  const preview = buildImportPreview(body.csv, body.dbKey, ctx.columns, ctx.existingFirstCells, body.mapping);
  return jsonResponse(preview);
}
