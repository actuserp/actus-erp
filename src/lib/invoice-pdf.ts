// Downloadable invoice PDF (Dec 11, 2026, Batch 4): invoices could
// only be delivered through the Stripe hosted payment page or the
// proposal signing link. This builds a plain PDF invoice with pdf-lib
// (already a dependency for e-signatures) from the stored invoice,
// its lines, the customer master, and the posting entry. Nothing is
// invented: line quantities and line totals are not stored (invoice
// lines link a product only), so the PDF lists each line's product
// name and unit price and takes the totals from the invoice row; the
// invoice date is the posting entry's date, and the seller is the
// entity's legal name. There is no email path in v1 (no email provider
// exists in the app): the user downloads the PDF and sends it
// themselves, and the invoice panel says so plainly.
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import type { ActusDb } from "./db";
import { formatMoney } from "./proposals";

export const INVOICES_DB = "accounting:invoices-and-payments";
export const INVOICE_LINES_DB = "accounting:invoice-lines";
export const PRODUCTS_DB = "purchasing:products-and-stock";
export const ORDERS_DB = "sales:sales-orders";
export const QUOTES_DB = "sales:quotes-and-proposals";
export const ENTRIES_DB = "accounting:journal-entries";
export const ENTITIES_DB = "users:entities";

export type InvoicePdfLine = { name: string; unitPrice: number | null };

export type InvoicePdfData = {
  invoiceId: string;
  number: string;
  status: string;
  postedDate: string;
  dueDate: string;
  sellerName: string;
  billToName: string;
  billToContact: string;
  billToEmail: string;
  billToAddress: string;
  lines: InvoicePdfLine[];
  amount: number;
  amountPaid: number;
  amountOwed: number;
};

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

function parseRef(cell: string): { kind: string; id: string } | null {
  const m = cell.match(/^@(co|ct|sb):(.+)$/);
  if (!m) return null;
  if (m[1] === "sb") {
    const parts = m[2].split(":");
    return { kind: "sb:" + parts.slice(0, -1).join(":"), id: parts[parts.length - 1] };
  }
  return { kind: m[1], id: m[2] };
}

async function readCrmRecord(
  db: ActusDb,
  dbName: string,
  id: string
): Promise<Record<string, unknown> | null> {
  const row = (await db.prepare("SELECT data FROM crm_records WHERE db = ? AND id = ?").get(dbName, id)) as
    | { data: string }
    | undefined;
  if (!row) return null;
  try {
    return JSON.parse(row.data) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** The invoice's data for the PDF, or null when the invoice does not exist. */
export async function loadInvoicePdfData(db: ActusDb, invoiceId: string): Promise<InvoicePdfData | null> {
  const invoices = await readSeedTable(db, INVOICES_DB);
  const cells = invoices.cells.find((c) => String(c[0] ?? "") === invoiceId);
  if (!cells) return null;
  const number = cellByLabel(invoices.cols, cells, "Invoice");
  const companyRef = cellByLabel(invoices.cols, cells, "Company");
  const orderRef = cellByLabel(invoices.cols, cells, "Sales order");
  const amount = numByLabel(invoices.cols, cells, "Amount");
  const amountPaid = numByLabel(invoices.cols, cells, "Amount paid");
  const amountOwed = numByLabel(invoices.cols, cells, "Amount owed");
  const dueDate = cellByLabel(invoices.cols, cells, "Due date");
  const status = cellByLabel(invoices.cols, cells, "Status");
  const entryId = cellByLabel(invoices.cols, cells, "Journal entry");

  // Seller and invoice date come from the posting entry, the same
  // source the reports use for the invoice's entity.
  let entity = "Entity 1";
  let postedDate = "";
  if (entryId) {
    const entries = await readSeedTable(db, ENTRIES_DB);
    const entry = entries.cells.find((c) => String(c[0] ?? "") === entryId);
    if (entry) {
      entity = cellByLabel(entries.cols, entry, "Entity") || "Entity 1";
      postedDate = cellByLabel(entries.cols, entry, "Date");
    }
  }
  let sellerName = "Actus";
  const entities = await readSeedTable(db, ENTITIES_DB);
  const entityRow = entities.cells.find((c) => String(c[1] ?? "") === entity);
  if (entityRow) sellerName = String(entityRow[2] || sellerName);

  // Bill-to: the customer company, plus the contact named on the
  // linked quote when there is one, else the company's first contact.
  const companyId = parseRef(companyRef)?.id ?? "";
  const company = companyId ? await readCrmRecord(db, "companies", companyId) : null;
  const billToName = typeof company?.name === "string" ? company.name : companyRef || "Customer";
  const billToAddress = typeof company?.address === "string" ? company.address : "";
  let contactId = "";
  const orderId = parseRef(orderRef)?.id ?? "";
  if (orderId) {
    const orders = await readSeedTable(db, ORDERS_DB);
    const order = orders.cells.find((c) => String(c[0] ?? "") === orderId);
    const quoteRef = order ? cellByLabel(orders.cols, order, "Quote") : "";
    const quoteId = parseRef(quoteRef)?.id ?? "";
    if (quoteId) {
      const quotes = await readSeedTable(db, QUOTES_DB);
      const quote = quotes.cells.find((c) => String(c[0] ?? "") === quoteId);
      contactId = quote ? parseRef(cellByLabel(quotes.cols, quote, "Contact"))?.id ?? "" : "";
    }
  }
  if (!contactId && companyId) {
    const contacts = (await db
      .prepare("SELECT id, data FROM crm_records WHERE db = 'contacts' ORDER BY position ASC")
      .all()) as { id: string; data: string }[];
    for (const c of contacts) {
      try {
        const rec = JSON.parse(c.data) as { companyId?: string };
        if (rec.companyId === companyId) {
          contactId = c.id;
          break;
        }
      } catch {
        // A bad contact row is skipped, not fatal to the invoice.
      }
    }
  }
  const contact = contactId ? await readCrmRecord(db, "contacts", contactId) : null;
  const billToContact = typeof contact?.name === "string" ? contact.name : "";
  const billToEmail = typeof contact?.email === "string" ? contact.email : "";

  // Lines: each links a product; the product carries the unit price.
  // A line with no product (the Sales tax line) carries its price in
  // the unitprice custom value instead. Quantities and line totals
  // are not shown, so the PDF shows name and unit price only.
  const linesTable = await readSeedTable(db, INVOICE_LINES_DB);
  const products = await readSeedTable(db, PRODUCTS_DB);
  const lines: InvoicePdfLine[] = [];
  for (const l of linesTable.cells) {
    const parent = cellByLabel(linesTable.cols, l, "Invoice");
    if (parseRef(parent)?.id !== invoiceId) continue;
    const name = cellByLabel(linesTable.cols, l, "Line");
    const productRef = cellByLabel(linesTable.cols, l, "Product");
    const productId = parseRef(productRef)?.id ?? "";
    const product = productId
      ? products.cells.find((c) => String(c[0] ?? "") === productId)
      : undefined;
    let unitPrice: number | null = product
      ? numByLabel(products.cols, product, "Unit price")
      : null;
    if (unitPrice === null) {
      const custom = (await db
        .prepare(
          "SELECT value FROM custom_values WHERE db_key = ? AND col_id = 'unitprice' AND row_id = ?"
        )
        .get(INVOICE_LINES_DB, String(l[0] ?? ""))) as { value: string } | undefined;
      if (custom) {
        try {
          const parsed = JSON.parse(custom.value) as unknown;
          if (typeof parsed === "number") unitPrice = parsed;
        } catch {
          // A bad custom value leaves the price blank, not fatal.
        }
      }
    }
    lines.push({ name, unitPrice });
  }

  return {
    invoiceId,
    number,
    status,
    postedDate,
    dueDate,
    sellerName,
    billToName,
    billToContact,
    billToEmail,
    billToAddress,
    lines,
    amount,
    amountPaid,
    amountOwed,
  };
}

const PAGE_W = 612;
const PAGE_H = 792;
const MARGIN = 50;
const BLACK = rgb(0, 0, 0);
const GREY = rgb(0.35, 0.35, 0.35);

/** Render the invoice PDF. One page for a short invoice, more when the
 *  line list needs them; totals stay with the last page. */
export async function buildInvoicePdf(data: InvoicePdfData): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const drawText = (
    page: ReturnType<PDFDocument["addPage"]>,
    text: string,
    x: number,
    y: number,
    size = 11,
    f = font,
    color = BLACK
  ) => {
    page.drawText(text, { x, y, size, font: f, color });
  };
  const money = (n: number) => formatMoney(n);
  let page = doc.addPage([PAGE_W, PAGE_H]);
  let y = PAGE_H - MARGIN;
  drawText(page, "INVOICE", MARGIN, y, 24, bold);
  y -= 22;
  drawText(page, data.number || data.invoiceId, MARGIN, y, 14, bold);
  y -= 20;
  drawText(page, data.sellerName, MARGIN, y, 12, bold);
  y -= 28;
  drawText(page, "Bill to", MARGIN, y, 11, bold);
  y -= 16;
  drawText(page, data.billToName, MARGIN, y);
  y -= 16;
  if (data.billToContact) {
    drawText(page, data.billToContact, MARGIN, y);
    y -= 16;
  }
  if (data.billToEmail) {
    drawText(page, data.billToEmail, MARGIN, y);
    y -= 16;
  }
  if (data.billToAddress) {
    drawText(page, data.billToAddress, MARGIN, y);
    y -= 16;
  }
  y -= 8;
  if (data.postedDate) {
    drawText(page, "Posted: " + data.postedDate, MARGIN, y, 11, font, GREY);
    y -= 16;
  }
  if (data.dueDate) {
    drawText(page, "Due: " + data.dueDate, MARGIN, y, 11, font, GREY);
    y -= 16;
  }
  if (data.status) {
    drawText(page, "Status: " + data.status, MARGIN, y, 11, font, GREY);
    y -= 16;
  }
  y -= 12;
  // Lines table.
  const lineHeight = 18;
  const drawHeader = (p: ReturnType<PDFDocument["addPage"]>, yy: number) => {
    drawText(p, "Description", MARGIN, yy, 11, bold);
    drawText(p, "Unit price", PAGE_W - MARGIN - 90, yy, 11, bold);
  };
  drawHeader(page, y);
  y -= lineHeight;
  const needPage = () => {
    if (y < MARGIN + 90) {
      page = doc.addPage([PAGE_W, PAGE_H]);
      y = PAGE_H - MARGIN;
      drawHeader(page, y);
      y -= lineHeight;
    }
  };
  if (!data.lines.length) {
    drawText(page, "Services as invoiced", MARGIN, y);
    drawText(page, money(data.amount), PAGE_W - MARGIN - 90, y);
    y -= lineHeight;
  }
  for (const l of data.lines) {
    needPage();
    drawText(page, l.name.slice(0, 60), MARGIN, y);
    drawText(page, l.unitPrice === null ? "" : money(l.unitPrice), PAGE_W - MARGIN - 90, y);
    y -= lineHeight;
  }
  y -= 8;
  needPage();
  drawText(page, "Amount", MARGIN, y, 11, bold);
  drawText(page, money(data.amount), PAGE_W - MARGIN - 90, y, 11, bold);
  y -= lineHeight;
  drawText(page, "Amount paid", MARGIN, y);
  drawText(page, money(data.amountPaid), PAGE_W - MARGIN - 90, y);
  y -= lineHeight;
  drawText(page, "Amount owed", MARGIN, y, 11, bold);
  drawText(page, money(data.amountOwed), PAGE_W - MARGIN - 90, y, 11, bold);
  y -= 32;
  drawText(page, "Thank you for your business.", MARGIN, y, 11, font, GREY);
  return doc.save();
}
