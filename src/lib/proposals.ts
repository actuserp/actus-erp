// Commercial proposals with online signing (feature f19, Dec 10, 2026).
//
// A proposal is a quote presented as a commercial document that can be
// sent for signature and accepted online, without printing or emailing
// a PDF back. The quote row in sales:quotes-and-proposals is the
// proposal: its Status cell is the proposal status (Draft to Sent to
// Accepted), its line items come from sales:quote-lines, and its
// Subtotal, Tax, and Total are the totals on the document.
//
// Signing reuses the existing e-sign system (src/lib/esign.ts and
// src/lib/esign-store.ts), not a second implementation. The difference
// from a PDF contract is only the document: a proposal envelope has no
// PDF file, so the signer accepts the proposal document itself on the
// signing page. The acceptance record is the envelope row (who signed,
// when, signer IP) plus a SHA-256 hash of a canonical snapshot of the
// proposal at send time. If the quote changes after it was sent, the
// snapshot hash no longer matches and signing is refused, so nobody
// can accept terms the sender has since edited.
//
// No PDF generation or download is built here, and no payment is
// collected on acceptance: acceptance only flips the quote to Accepted.

import type { ActusDb } from "./db";
import { contentHash } from "./esign";
import { touchMeta } from "./crm-server";
import { companyName } from "./website/portal";

export const QUOTES_DB_KEY = "sales:quotes-and-proposals";
export const QUOTE_LINES_DB_KEY = "sales:quote-lines";

export const PROPOSAL_STATUSES = ["Draft", "Sent", "Accepted", "Declined"] as const;
export type ProposalStatus = (typeof PROPOSAL_STATUSES)[number];

export type ProposalLine = {
  id: string;
  name: string;
  product: string;
};

export type ProposalQuote = {
  id: string;
  title: string;
  companyRef: string;
  companyName: string;
  dealRef: string;
  contact: string;
  subtotal: number;
  tax: number;
  total: number;
  status: string;
  validUntil: string;
  terms: string;
  location: string;
  department: string;
  project: string;
  entity: string;
};

export type Proposal = {
  quote: ProposalQuote;
  lines: ProposalLine[];
};

/** The marker a quote-lines row uses to point at its quote. */
export function quoteMarker(quoteId: string): string {
  return "@sb:" + QUOTES_DB_KEY + ":" + quoteId;
}

export function parseQuoteMarker(cell: string): string | null {
  const prefix = quoteMarker("");
  return cell.startsWith(prefix) ? cell.slice(prefix.length) : null;
}

/** Money as the app shows it: $1,234.56. */
export function formatMoney(n: number): string {
  return (
    "$" +
    (Number(n) || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  );
}

/** Only a Draft quote can be sent for signature. A Sent quote already
 *  has a signing link; an Accepted or Declined quote is decided. */
export function canSendForSignature(quote: ProposalQuote): boolean {
  return quote.status === "Draft";
}

type SeedTable = { cols: string[]; cells: unknown[][] };

async function readSeedTable(db: ActusDb, dbKey: string): Promise<SeedTable> {
  const def = (await db.prepare("SELECT cols FROM seed_dbs WHERE key = ?").get(dbKey)) as
    | { cols: string }
    | undefined;
  const cols = def ? (JSON.parse(def.cols) as [string, string?][]).map((c) => c[0]) : [];
  const rows = (await db
    .prepare("SELECT cells FROM seed_rows WHERE db_key = ? ORDER BY position ASC")
    .all(dbKey)) as { cells: string }[];
  return { cols, cells: rows.map((r) => JSON.parse(r.cells) as unknown[]) };
}

function cellByLabel(cols: string[], cells: unknown[], label: string): string {
  const i = cols.indexOf(label);
  return i < 0 ? "" : String(cells[i + 1] ?? "");
}

function numByLabel(cols: string[], cells: unknown[], label: string): number {
  return Number(cellByLabel(cols, cells, label)) || 0;
}

function quoteFromCells(cols: string[], cells: unknown[], company: string): ProposalQuote {
  return {
    id: String(cells[0] ?? ""),
    title: cellByLabel(cols, cells, "Quote"),
    companyRef: cellByLabel(cols, cells, "Company"),
    companyName: company,
    dealRef: cellByLabel(cols, cells, "Deal"),
    contact: cellByLabel(cols, cells, "Contact"),
    subtotal: numByLabel(cols, cells, "Subtotal"),
    tax: numByLabel(cols, cells, "Tax"),
    total: numByLabel(cols, cells, "Total"),
    status: cellByLabel(cols, cells, "Status"),
    validUntil: cellByLabel(cols, cells, "Valid until"),
    terms: cellByLabel(cols, cells, "Terms"),
    location: cellByLabel(cols, cells, "Location"),
    department: cellByLabel(cols, cells, "Department"),
    project: cellByLabel(cols, cells, "Project"),
    entity: cellByLabel(cols, cells, "Entity"),
  };
}

/** One quote by id, with its company name resolved, or null. */
export async function loadQuote(db: ActusDb, quoteId: string): Promise<ProposalQuote | null> {
  const table = await readSeedTable(db, QUOTES_DB_KEY);
  const cells = table.cells.find((c) => String(c[0] ?? "") === quoteId);
  if (!cells) return null;
  const companyRef = cellByLabel(table.cols, cells, "Company");
  const company = companyRef ? await companyName(companyRef) : "";
  return quoteFromCells(table.cols, cells, company);
}

/** The line items of one quote, in seed order. A line belongs to the
 *  quote its Quote cell points at. */
export async function loadQuoteLines(db: ActusDb, quoteId: string): Promise<ProposalLine[]> {
  const table = await readSeedTable(db, QUOTE_LINES_DB_KEY);
  const marker = quoteMarker(quoteId);
  return table.cells
    .filter((c) => String(c[2] ?? "") === marker)
    .map((c) => ({ id: String(c[0] ?? ""), name: String(c[1] ?? ""), product: String(c[3] ?? "") }));
}

/** A quote with its lines, or null when the quote does not exist. */
export async function loadProposal(db: ActusDb, quoteId: string): Promise<Proposal | null> {
  const quote = await loadQuote(db, quoteId);
  if (!quote) return null;
  return { quote, lines: await loadQuoteLines(db, quoteId) };
}

/** The canonical snapshot of a proposal: everything the signer
 *  accepts. Key order is fixed, so the hash is stable for the same
 *  proposal and changes when any accepted term changes. */
export function proposalSnapshot(proposal: Proposal): Record<string, unknown> {
  const q = proposal.quote;
  return {
    quoteId: q.id,
    title: q.title,
    company: q.companyRef,
    contact: q.contact,
    lines: proposal.lines.map((l) => l.name),
    subtotal: q.subtotal,
    tax: q.tax,
    total: q.total,
    validUntil: q.validUntil,
    terms: q.terms,
  };
}

/** SHA-256 of the proposal snapshot: the tamper-evidence seal stored
 *  on the envelope at send time and checked again at signing. */
export function proposalAcceptanceHash(proposal: Proposal): string {
  return contentHash(Buffer.from(JSON.stringify(proposalSnapshot(proposal)), "utf8"));
}

/** True when the proposal still matches the hash taken at send time. */
export function proposalSnapshotMatches(proposal: Proposal, hash: string | null): boolean {
  if (!hash) return false;
  return proposalAcceptanceHash(proposal) === hash;
}

/** Move a quote to a new status (the proposal status). Updates the
 *  Status cell in place and refreshes the record metadata, the same
 *  way the other cell-save routes do. */
export async function setQuoteStatus(
  db: ActusDb,
  quoteId: string,
  status: ProposalStatus,
  by: string
): Promise<boolean> {
  const table = await readSeedTable(db, QUOTES_DB_KEY);
  const idx = table.cols.indexOf("Status");
  if (idx < 0) return false;
  const cells = table.cells.find((c) => String(c[0] ?? "") === quoteId);
  if (!cells) return false;
  cells[idx + 1] = status;
  await db
    .prepare("UPDATE seed_rows SET cells = ? WHERE db_key = ? AND id = ?")
    .run(JSON.stringify(cells), QUOTES_DB_KEY, quoteId);
  await touchMeta(db, QUOTES_DB_KEY, quoteId, by);
  return true;
}
