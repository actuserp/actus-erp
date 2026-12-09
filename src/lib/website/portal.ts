// Website builder: client portal (features 54, 55).
// Token-link login, no passwords: a token row in website:portal-access
// maps a token to a company (@co:coN). The portal shows that company's
// invoices (accounting:invoices-and-payments) and projects. Member-only
// gated content (55) is any page whose custom_values col "gated" is
// "true": the preview renderer redirects to the portal login without a
// valid token.

import { getDb } from "@/lib/db";
import { DB, getRow, listRows } from "./store";

export type PortalClient = { token: string; companyRef: string; companyName: string; expires: string; status: string };

export async function companyName(ref: string): Promise<string> {
  const m = ref.match(/^@co:(.+)$/);
  if (!m) return ref;
  const db = getDb();
  const row = await db.prepare("SELECT data FROM crm_records WHERE db = 'companies' AND id = ?").get(m[1]) as
    | { data: string }
    | undefined;
  if (!row) return ref;
  try {
    const rec = JSON.parse(row.data) as { name?: string };
    return rec.name ?? ref;
  } catch {
    return ref;
  }
}

export async function resolvePortalToken(token: string): Promise<PortalClient | null> {
  const row = (await listRows(DB.portal)).find((r) => String(r.Token) === token);
  if (!row) return null;
  if (String(row.Status) !== "Active") return null;
  const expires = String(row.Expires ?? "");
  if (expires && expires < new Date().toISOString().slice(0, 10)) return null;
  const companyRef = String(row.Client ?? "");
  return { token, companyRef, companyName: await companyName(companyRef), expires, status: String(row.Status) };
}

export type PortalInvoice = { id: string; number: string; total: number; status: string; due: string };

export async function portalInvoices(companyRef: string): Promise<PortalInvoice[]> {
  const db = getDb();
  // accounting:invoices-and-payments is a seeded DB; find its column
  // positions by label so this survives column order changes.
  const colsRow = await db.prepare("SELECT cols FROM seed_dbs WHERE key = 'accounting:invoices-and-payments'").get() as
    | { cols: string }
    | undefined;
  if (!colsRow) return [];
  const cols = (JSON.parse(colsRow.cols) as [string, string?][]).map((c) => c[0]);
  const idx = (label: string) => cols.indexOf(label);
  const rows = await db
    .prepare("SELECT cells FROM seed_rows WHERE db_key = 'accounting:invoices-and-payments' ORDER BY position ASC")
    .all() as { cells: string }[];
  return rows
    .map((r) => JSON.parse(r.cells) as unknown[])
    .filter((cells) => String(cells[idx("Company") + 1] ?? "") === companyRef)
    .map((cells) => ({
      id: String(cells[0]),
      number: String(cells[idx("Invoice") + 1] ?? ""),
      total: Number(cells[idx("Total") + 1]) || 0,
      status: String(cells[idx("Status") + 1] ?? ""),
      due: String(cells[idx("Due date") + 1] ?? ""),
    }));
}

export async function portalProjects(companyRef: string): Promise<{ id: string; name: string; status: string }[]> {
  // Projects live in the CRM projects database if present; the seeded
  // "projects" sub-database is the fallback source.
  const db = getDb();
  const has = await db.prepare("SELECT 1 FROM seed_dbs WHERE key = 'projects:projects'").get();
  if (!has) return [];
  const rows = await listRows("projects:projects");
  return rows
    .filter((r) => String(r.Company ?? "") === companyRef || String(r.Client ?? "") === companyRef)
    .map((r) => ({ id: String(r.id), name: String(r.Project ?? r.Name ?? ""), status: String(r.Status ?? "") }));
}

export async function isPageGated(pageId: string): Promise<boolean> {
  const db = getDb();
  const row = await db
    .prepare("SELECT value FROM custom_values WHERE db_key = ? AND col_id = 'gated' AND row_id = ?")
    .get(DB.pages, pageId) as { value: string } | undefined;
  return row?.value === "true";
}

export async function setPageGated(pageId: string, gated: boolean): Promise<void> {
  const db = getDb();
  await db.prepare(
    "INSERT INTO custom_values (db_key, col_id, row_id, value) VALUES (?, 'gated', ?, ?) " +
      "ON CONFLICT(db_key, col_id, row_id) DO UPDATE SET value = excluded.value"
  ).run(DB.pages, pageId, gated ? "true" : "false");
}
