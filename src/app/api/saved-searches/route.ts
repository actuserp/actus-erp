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
import { legacyFieldsFromChart, normalizeBlocks, normalizeChartConfig } from "@/lib/charting";
import { getSessionUser, supabaseAuthConfigured } from "@/lib/auth";
import { hiddenColumnIds, resolveActingUser } from "@/lib/column-access";
import { locationGrantsByEntity } from "@/lib/company-access";
import { listLocationGrants } from "@/lib/accounting-reports";

export const dynamic = "force-dynamic";

// Location grants for the caller, or null when unrestricted
// (Admin, Owner, or no grant rows). Server-run reports and their
// CSV narrow to the granted locations, like list views do.
async function callerLocationGrants(db: ReturnType<typeof getDb>, caller: Awaited<ReturnType<typeof resolveActingUser>>) {
  if (!caller || caller.role === "Admin" || caller.role === "Owner") return null;
  return locationGrantsByEntity(caller.role, await listLocationGrants(db, [caller.name, caller.email || "", caller.userId || ""]));
}


export async function GET(request: Request) {
  const db = getDb();
  const session = await getSessionUser(request);
  if (!session && supabaseAuthConfigured()) return jsonResponse({error:"Not signed in"}, 401);
  const allowed = (row: {entity?: string | null}) => !session || session.entities.includes(row.entity || session.defaultEntity);
  const url = new URL(request.url);
  const format = url.searchParams.get("format");
  const id = url.searchParams.get("id");
  if (format === "csv" && id) {
    const search = (await loadSavedSearches(db)).find((s) => s.id === id && s.kind === "report");
    if (!search) return jsonResponse({ error: "unknown report" }, 404);
    if (!allowed(search)) return jsonResponse({error:"Business access required"}, 403);
    const caller = await resolveActingUser(db, session);
    const hidden = await hiddenColumnIds(db, search.def.dbKey, caller);
    const entity = search.entity || session?.defaultEntity || "Entity 1";
    const result = await runSavedSearch(db, search.def, localToday(), hidden, entity, await callerLocationGrants(db, caller));
    if (result?.accessDenied) return jsonResponse({error:"Report access denied"}, 403);
    if (!result) return jsonResponse({ error: "unknown database" }, 404);
    const cols = search.def.columns
      ? result.cols.filter((c) => search.def.columns!.includes(c.id))
      : result.cols;
    const headers = cols.map((c) => c.label);
    const rows: string[][] = [];
    for (const r of result.rows) {
      const row: string[] = [];
      for (const c of cols) row.push(await displayValue(db, r.values[c.id], entity));
      rows.push(row);
    }
    return new Response(toCsv(headers, rows), {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": 'attachment; filename="' + search.id + "-" + search.name.toLowerCase().replace(/[^a-z0-9]+/g, "-") + '.csv"',
      },
    });
  }
  return jsonResponse({ searches: (await loadSavedSearches(db)).filter(allowed), dashboards: (await loadDashboards(db)).filter(allowed) });
}

export async function POST(request: Request) {
  const body = (await request.json()) as {
    action?: string;
    id?: string;
    search?: { id?: string; kind?: string; name?: string; def?: SavedSearchDef; schedule?: string; entity?: string | null };
    layout?: { id?: string; name?: string; owner?: string; chartIds?: string[]; entity?: string | null; blocks?: unknown };
    actor?: string;
  };
  const db = getDb();
  const today = localToday();
  const session = await getSessionUser(request);
  if (!session && supabaseAuthConfigured()) return jsonResponse({error:"Not signed in"}, 401);
  const caller = await resolveActingUser(db, session, session ? null : body.actor);
  const allowed = (entity: string) => !caller?.entities || caller.entities.includes(entity);
  const fallback = caller?.defaultEntity || caller?.entities?.[0] || "Entity 1";
  const denied = () => jsonResponse({ error: "Business access required" }, 403);

  if (body.action === "run-report") {
    const search = (await loadSavedSearches(db)).find((s) => s.id === body.id && s.kind === "report");
    if (!search) return jsonResponse({ error: "unknown report" }, 404);
    const entity = search.entity || fallback;
    if (!allowed(entity)) return denied();
    const hidden = await hiddenColumnIds(db, search.def.dbKey, caller);
    const result = await runSavedSearch(db, search.def, today, hidden, entity, await callerLocationGrants(db, caller));
    if (result?.accessDenied) return jsonResponse({error:"Report access denied"}, 403);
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
    // A chart config is stored normalized, with the legacy fields kept
    // in sync so reports and older readers see the same chart.
    if (kind === "chart" && s.def.chart) {
      s.def.chart = normalizeChartConfig(s.def.chart);
      const legacy = legacyFieldsFromChart(s.def.chart);
      s.def.groupBy = legacy.groupBy;
      s.def.metric = legacy.metric;
      s.def.chartType = legacy.chartType;
      s.def.filters = s.def.chart.filters as SavedSearchDef["filters"];
    }
    const pos = (await db.prepare("SELECT COALESCE(MAX(position), -1) AS m FROM saved_searches").get()) as { m: number };
    const searchEntity = s.entity || fallback;
    if (!allowed(searchEntity)) return denied();
    const saved = await db.prepare(
      "INSERT INTO saved_searches (id, kind, name, definition, schedule, last_run, position, entity) VALUES (?, ?, ?, ?, ?, ?, ?, ?) " +
      "ON CONFLICT(id) DO UPDATE SET kind = excluded.kind, name = excluded.name, definition = excluded.definition, schedule = excluded.schedule, entity = excluded.entity " +
      "WHERE saved_searches.entity = excluded.entity OR saved_searches.entity IS NULL"
    ).run(id, kind, s.name, JSON.stringify(s.def), typeof s.schedule === "string" ? s.schedule : "None", null, pos.m + 1, searchEntity);
    if (!saved.changes) return denied();
    return jsonResponse({ ok: true, id });
  }

  if (body.action === "delete-search") {
    if (typeof body.id !== "string") return jsonResponse({ error: "id required" }, 400);
    const search = (await loadSavedSearches(db)).find(s => s.id === body.id);
    if (!search || !allowed(search.entity || fallback)) return denied();
    const deleted = await db.prepare("DELETE FROM saved_searches WHERE id = ? AND entity IS NOT DISTINCT FROM ?").run(body.id, search.entity ?? null);
    if (!deleted.changes) return denied();
    // A deleted chart drops out of every dashboard that used it,
    // blocks included.
    const layouts = await loadDashboards(db);
    for (const l of layouts) {
      if ((l.entity || fallback) === (search.entity || fallback) && l.chartIds.includes(body.id)) {
        const blocks = l.blocks.filter((b) => b.chartId !== body.id);
        try {
          await db.prepare("UPDATE dashboard_layouts SET chart_ids = ?, blocks = ? WHERE id = ?").run(
            JSON.stringify(blocks.map((b) => b.chartId)),
            JSON.stringify(blocks),
            l.id
          );
        } catch {
          await db.prepare("UPDATE dashboard_layouts SET chart_ids = ? WHERE id = ?").run(
            JSON.stringify(blocks.map((b) => b.chartId)),
            l.id
          );
        }
      }
    }
    return jsonResponse({ ok: true });
  }

  if (body.action === "save-layout") {
    const l = body.layout;
    if (!l || typeof l.name !== "string" || (!Array.isArray(l.chartIds) && !Array.isArray(l.blocks))) {
      return jsonResponse({ error: "layout with name and chartIds required" }, 400);
    }
    const id = typeof l.id === "string" && l.id ? l.id : "db" + Date.now().toString(36);
    const blocks = normalizeBlocks(l.blocks, Array.isArray(l.chartIds) ? l.chartIds : []);
    const chartIds = blocks.map((b) => b.chartId);
    const entity = l.entity || fallback;
    if (!allowed(entity)) return denied();
    const pos = (await db.prepare("SELECT COALESCE(MAX(position), -1) AS m FROM dashboard_layouts").get()) as { m: number };
    const saved = await db.prepare(
      "INSERT INTO dashboard_layouts (id, name, owner, chart_ids, position, entity, blocks) VALUES (?, ?, ?, ?, ?, ?, ?) " +
      "ON CONFLICT(id) DO UPDATE SET name = excluded.name, owner = excluded.owner, chart_ids = excluded.chart_ids, entity = excluded.entity, blocks = excluded.blocks " +
      "WHERE dashboard_layouts.entity = excluded.entity OR dashboard_layouts.entity IS NULL"
    ).run(id, l.name, caller?.name || l.owner || "Ron Burgundy", JSON.stringify(chartIds), pos.m + 1, entity, JSON.stringify(blocks));
    if (!saved.changes) return denied();
    return jsonResponse({ ok: true, id });
  }

  if (body.action === "delete-layout") {
    if (typeof body.id !== "string") return jsonResponse({ error: "id required" }, 400);
    const layout = (await loadDashboards(db)).find(l => l.id === body.id);
    if (!layout || !allowed(layout.entity || fallback)) return denied();
    const deleted = await db.prepare("DELETE FROM dashboard_layouts WHERE id = ? AND entity IS NOT DISTINCT FROM ?").run(body.id, layout.entity ?? null);
    if (!deleted.changes) return denied();
    return jsonResponse({ ok: true });
  }

  return jsonResponse({ error: "unknown action" }, 400);
}
