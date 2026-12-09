// Saved searches (dashboard charts + runnable reports) and dashboard
// layouts. GET lists them; GET ?format=csv&id=<report id> downloads the
// report as CSV; POST saves/deletes a search or layout, or runs a report
// (which stamps its Last run date to today and returns the live result).

import { getDb } from "@/lib/db";
import { jsonResponse, localToday } from "@/lib/crm-server";
import {
  loadDashboards,
  loadSavedSearches,
  runSavedSearch,
  toCsv,
  displayValue,
  type SavedSearchDef,
} from "@/lib/saved-search";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const db = getDb();
  const url = new URL(request.url);
  const format = url.searchParams.get("format");
  const id = url.searchParams.get("id");
  if (format === "csv" && id) {
    const search = (await loadSavedSearches(db)).find((s) => s.id === id && s.kind === "report");
    if (!search) return jsonResponse({ error: "unknown report" }, 404);
    const result = await runSavedSearch(db, search.def);
    if (!result) return jsonResponse({ error: "unknown database" }, 404);
    const cols = search.def.columns
      ? result.cols.filter((c) => search.def.columns!.includes(c.id))
      : result.cols;
    const headers = cols.map((c) => c.label);
    const rows: string[][] = [];
    for (const r of result.rows) {
      const row: string[] = [];
      for (const c of cols) row.push(await displayValue(db, r.values[c.id]));
      rows.push(row);
    }
    return new Response(toCsv(headers, rows), {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": 'attachment; filename="' + search.id + "-" + search.name.toLowerCase().replace(/[^a-z0-9]+/g, "-") + '.csv"',
      },
    });
  }
  return jsonResponse({ searches: await loadSavedSearches(db), dashboards: await loadDashboards(db) });
}

export async function POST(request: Request) {
  const body = (await request.json()) as {
    action?: string;
    id?: string;
    search?: { id?: string; kind?: string; name?: string; def?: SavedSearchDef; schedule?: string };
    layout?: { id?: string; name?: string; owner?: string; chartIds?: string[] };
  };
  const db = getDb();
  const today = localToday();

  if (body.action === "run-report") {
    const search = (await loadSavedSearches(db)).find((s) => s.id === body.id && s.kind === "report");
    if (!search) return jsonResponse({ error: "unknown report" }, 404);
    const result = await runSavedSearch(db, search.def, today);
    if (!result) return jsonResponse({ error: "unknown database" }, 404);
    await db.prepare("UPDATE saved_searches SET last_run = ? WHERE id = ?").run(today, search.id);
    return jsonResponse({ ok: true, lastRun: today, result });
  }

  if (body.action === "save-search") {
    const s = body.search;
    if (!s || typeof s.name !== "string" || !s.def || typeof s.def.dbKey !== "string") {
      return jsonResponse({ error: "search with name and def.dbKey required" }, 400);
    }
    const id =
      typeof s.id === "string" && s.id
        ? s.id
        : (s.kind === "report" ? "rp" : "ch") + Date.now().toString(36);
    const kind = s.kind === "report" ? "report" : "chart";
    const pos = (await db.prepare("SELECT COALESCE(MAX(position), -1) AS m FROM saved_searches").get()) as { m: number };
    await db.prepare(
      "INSERT INTO saved_searches (id, kind, name, definition, schedule, last_run, position) VALUES (?, ?, ?, ?, ?, ?, ?) " +
        "ON CONFLICT(id) DO UPDATE SET kind = excluded.kind, name = excluded.name, definition = excluded.definition, schedule = excluded.schedule"
    ).run(id, kind, s.name, JSON.stringify(s.def), typeof s.schedule === "string" ? s.schedule : "None", null, pos.m + 1);
    return jsonResponse({ ok: true, id });
  }

  if (body.action === "delete-search") {
    if (typeof body.id !== "string") return jsonResponse({ error: "id required" }, 400);
    await db.prepare("DELETE FROM saved_searches WHERE id = ?").run(body.id);
    // A deleted chart drops out of every dashboard that used it.
    const layouts = await loadDashboards(db);
    for (const l of layouts) {
      if (l.chartIds.includes(body.id)) {
        await db.prepare("UPDATE dashboard_layouts SET chart_ids = ? WHERE id = ?").run(
          JSON.stringify(l.chartIds.filter((c) => c !== body.id)),
          l.id
        );
      }
    }
    return jsonResponse({ ok: true });
  }

  if (body.action === "save-layout") {
    const l = body.layout;
    if (!l || typeof l.name !== "string" || !Array.isArray(l.chartIds)) {
      return jsonResponse({ error: "layout with name and chartIds required" }, 400);
    }
    const id = typeof l.id === "string" && l.id ? l.id : "db" + Date.now().toString(36);
    const pos = (await db.prepare("SELECT COALESCE(MAX(position), -1) AS m FROM dashboard_layouts").get()) as { m: number };
    await db.prepare(
      "INSERT INTO dashboard_layouts (id, name, owner, chart_ids, position) VALUES (?, ?, ?, ?, ?) " +
        "ON CONFLICT(id) DO UPDATE SET name = excluded.name, owner = excluded.owner, chart_ids = excluded.chart_ids"
    ).run(id, l.name, typeof l.owner === "string" ? l.owner : "Ron Burgundy", JSON.stringify(l.chartIds), pos.m + 1);
    return jsonResponse({ ok: true, id });
  }

  if (body.action === "delete-layout") {
    if (typeof body.id !== "string") return jsonResponse({ error: "id required" }, 400);
    await db.prepare("DELETE FROM dashboard_layouts WHERE id = ?").run(body.id);
    return jsonResponse({ ok: true });
  }

  return jsonResponse({ error: "unknown action" }, 400);
}
