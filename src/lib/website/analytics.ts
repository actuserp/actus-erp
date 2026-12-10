// Website builder: built-in analytics (features 49, 50). No third party:
// visits are rows in website:analytics-events, searches are rows in
// website:search-queries. The dashboard aggregates them per site.

import { DB, insertRow, listRows } from "./store";

export type AnalyticsSummary = {
  totalVisits: number;
  totalFormSubmits: number;
  topPages: { path: string; title: string; visits: number }[];
  bySource: { source: string; visits: number }[];
  byDay: { date: string; visits: number }[];
};

export async function trackEvent(event: string, page: string, path: string, source: string): Promise<void> {
  const today = new Date().toISOString().slice(0, 10);
  await insertRow(DB.analytics, { Event: event, Page: page, Path: path, Date: today, Source: source || "Direct" });
}

export async function logSearch(query: string, results: number, site: string): Promise<void> {
  const today = new Date().toISOString().slice(0, 10);
  await insertRow(DB.search, { Query: query, Results: results, Date: today, Site: site });
}

export async function analyticsSummary(site?: string): Promise<AnalyticsSummary> {
  const rows = await listRows(DB.analytics);
  const pageByPath = new Map<string, string>();
  for (const r of rows) pageByPath.set(String(r.Path), String(r.Page));
  const visits = rows.filter((r) => String(r.Event) === "Page view");
  const submits = rows.filter((r) => String(r.Event) === "Form submit");
  const top = new Map<string, number>();
  for (const r of visits) top.set(String(r.Path), (top.get(String(r.Path)) ?? 0) + 1);
  const sources = new Map<string, number>();
  for (const r of visits) sources.set(String(r.Source), (sources.get(String(r.Source)) ?? 0) + 1);
  const days = new Map<string, number>();
  for (const r of visits) days.set(String(r.Date), (days.get(String(r.Date)) ?? 0) + 1);
  void site; // per-site filtering is by path prefix once sites have distinct slugs; kept for the dashboard switcher.
  return {
    totalVisits: visits.length,
    totalFormSubmits: submits.length,
    topPages: [...top.entries()]
      .map(([path, v]) => ({ path, title: pageByPath.get(path) ?? path, visits: v }))
      .sort((a, b) => b.visits - a.visits),
    bySource: [...sources.entries()].map(([source, visits]) => ({ source, visits })).sort((a, b) => b.visits - a.visits),
    byDay: [...days.entries()].map(([date, visits]) => ({ date, visits })).sort((a, b) => a.date.localeCompare(b.date)),
  };
}

export type SearchAnalytics = { query: string; count: number; avgResults: number; lastDate: string }[];

export async function searchAnalytics(): Promise<SearchAnalytics> {
  const rows = await listRows(DB.search);
  const byQuery = new Map<string, { count: number; total: number; last: string }>();
  for (const r of rows) {
    const q = String(r.Query);
    const cur = byQuery.get(q) ?? { count: 0, total: 0, last: "" };
    cur.count += 1;
    cur.total += Number(r.Results) || 0;
    if (String(r.Date) > cur.last) cur.last = String(r.Date);
    byQuery.set(q, cur);
  }
  return [...byQuery.entries()]
    .map(([query, v]) => ({ query, count: v.count, avgResults: Math.round((v.total / v.count) * 10) / 10, lastDate: v.last }))
    .sort((a, b) => b.count - a.count);
}
