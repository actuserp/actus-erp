// Website page versions (V1): one row per save in website:page-versions.
// GET /api/website/versions?pageId=wa-1 lists a page's versions, newest
// first. POST /api/website/versions { pageId, source, body } creates one.
// A version body is a JSON string of Puck data ({ root, content, zones }),
// the same contract as the page Body cell. Every AI change and manual
// save creates a version; restore is one click from the editor.
// Version ids are wa-v<n>, numbered per page so ids stay readable.

import { getDb } from "@/lib/db";
import { jsonResponse, localToday } from "@/lib/crm-server";
import { parsePuckBody } from "@/lib/website/puck-data";

export const dynamic = "force-dynamic";

const DB_KEY = "website:page-versions";

type VersionRow = {
  id: string;
  label: string;
  created: string;
  source: string;
  body: string;
};

function rowToVersion(cells: unknown[]): VersionRow {
  return {
    id: String(cells[0] ?? ""),
    label: String(cells[1] ?? ""),
    created: String(cells[3] ?? ""),
    source: String(cells[4] ?? ""),
    body: String(cells[5] ?? ""),
  };
}

export async function GET(request: Request) {
  const pageId = new URL(request.url).searchParams.get("pageId");
  if (!pageId) return jsonResponse({ error: "pageId required" }, 400);
  const db = getDb();
  const rows = await db
    .prepare("SELECT cells FROM seed_rows WHERE db_key = ? ORDER BY position DESC")
    .all(DB_KEY) as { cells: string }[];
  const versions = rows
    .map((r) => JSON.parse(r.cells) as unknown[])
    .filter((cells) => String(cells[2] ?? "") === pageId)
    .map(rowToVersion);
  return jsonResponse({ versions });
}

export async function POST(request: Request) {
  let body: { pageId?: string; source?: string; body?: string };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return jsonResponse({ error: "request body must be JSON" }, 400);
  }
  if (typeof body.pageId !== "string" || !body.pageId) {
    return jsonResponse({ error: "pageId required" }, 400);
  }
  if (typeof body.body !== "string" || !parsePuckBody(body.body)) {
    return jsonResponse({ error: "body must be valid Puck JSON" }, 400);
  }
  const source = typeof body.source === "string" && body.source ? body.source : "manual";
  const db = getDb();
  // The page must exist in website:pages.
  const page = await db
    .prepare("SELECT cells FROM seed_rows WHERE db_key = 'website:pages' AND id = ?")
    .get(body.pageId) as { cells: string } | undefined;
  if (!page) return jsonResponse({ error: "page not found" }, 404);
  const pageCells = JSON.parse(page.cells) as unknown[];
  const pageTitle = String(pageCells[1] ?? body.pageId);
  // Next version number for this page.
  const existing = await db
    .prepare("SELECT id FROM seed_rows WHERE db_key = ?")
    .all(DB_KEY) as { id: string }[];
  let maxN = 0;
  for (const row of existing) {
    const m = /^wa-v(\d+)$/.exec(row.id);
    if (m) maxN = Math.max(maxN, Number(m[1]));
  }
  const n = maxN + 1;
  const id = `wa-v${n}`;
  const created = localToday();
  const label = `Version ${n} · ${pageTitle}`;
  const cells: unknown[] = [id, label, body.pageId, created, source, body.body];
  const maxPos = await db.prepare("SELECT COALESCE(MAX(position), -1) AS m FROM seed_rows WHERE db_key = ?").get(DB_KEY) as {
    m: number;
  };
  await db.prepare("INSERT INTO seed_rows (db_key, id, cells, position) VALUES (?, ?, ?, ?)").run(
    DB_KEY,
    id,
    JSON.stringify(cells),
    maxPos.m + 1
  );
  await db.prepare(
    "INSERT INTO record_meta (db_key, row_id, created_at, created_by, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?)"
  ).run(DB_KEY, id, created, "Ron Burgundy", created, "Ron Burgundy");
  return jsonResponse({ version: rowToVersion(cells) });
}
