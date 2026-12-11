// Quote-to-cash chain integrity (Dec 11, 2026, Batch 4): the check
// that proves the customer/vendor/product master and the chain built
// on it actually link, on whatever database it runs against.
//
// What the Dec 10 live audit saw (0 quotes, 22 quote lines worth
// $78,036, 0 suppliers, 0 products, job costing and client
// profitability $0 despite $75,606 in invoices) is an entity-filter
// view, not missing seed rows: the audit ran with the BPIC entity
// (Entity 2) active, and every seeded quote, supplier, product, and
// job belongs to the Entity 1 demo master (the only Entity 2 records
// are the BPIC company itself and Brendan Steele, who has no email).
// The $78,036 is exactly the nine seeded quotes' subtotals. On a
// fresh install the chain links end to end; this check asserts that,
// so a future seed change that orphans a line fails loudly instead of
// silently zeroing a report. The live install's own Entity 2 master
// (real BPIC customers, vendors, and products) is data entry and
// Batch 5 targeted repair, not a seed change: the seed cannot know the
// user's real customers.
import type { ActusDb } from "./db";

export type ChainBreak = {
  kind: string;
  id: string;
  detail: string;
};

export type ChainCheck = {
  ok: boolean;
  counts: {
    companies: number;
    contacts: number;
    deals: number;
    suppliers: number;
    products: number;
    quotes: number;
    quoteLines: number;
    orders: number;
    invoices: number;
    invoiceLines: number;
    vendorBills: number;
    jobs: number;
  };
  breaks: ChainBreak[];
};

function refId(cell: unknown, prefix: string): string | null {
  const s = String(cell || "");
  return s.startsWith(prefix) ? s.slice(prefix.length) : null;
}

/** The id at the end of a "@sb:db:key:id" marker, or null. */
function sbId(cell: unknown): string | null {
  const s = String(cell || "");
  if (!s.startsWith("@sb:")) return null;
  const parts = s.slice(4).split(":");
  return parts[parts.length - 1] || null;
}

async function seedCells(db: ActusDb, dbKey: string): Promise<unknown[][]> {
  return (
    (await db.prepare("SELECT cells FROM seed_rows WHERE db_key = ? ORDER BY position ASC").all(dbKey)) as {
      cells: string;
    }[]
  ).map((r) => JSON.parse(r.cells) as unknown[]);
}

async function crmIds(db: ActusDb, dbName: string): Promise<Set<string>> {
  const rows = (await db.prepare("SELECT id FROM crm_records WHERE db = ?").all(dbName)) as { id: string }[];
  return new Set(rows.map((r) => r.id));
}

export async function checkQuoteToCashChain(db: ActusDb): Promise<ChainCheck> {
  const breaks: ChainBreak[] = [];
  const companies = await crmIds(db, "companies");
  const contacts = await crmIds(db, "contacts");
  const deals = await crmIds(db, "deals");
  const quotes = await seedCells(db, "sales:quotes-and-proposals");
  const quoteLines = await seedCells(db, "sales:quote-lines");
  const orders = await seedCells(db, "sales:sales-orders");
  const invoices = await seedCells(db, "accounting:invoices-and-payments");
  const invoiceLines = await seedCells(db, "accounting:invoice-lines");
  const bills = await seedCells(db, "accounting:vendor-bills");
  const suppliers = await seedCells(db, "purchasing:suppliers-and-vendors");
  const products = await seedCells(db, "purchasing:products-and-stock");
  const jobs = await seedCells(db, "projects:jobs");
  const entries = await seedCells(db, "accounting:journal-entries");
  const payments = await seedCells(db, "accounting:payments");

  const quoteIds = new Set(quotes.map((q) => String(q[0])));
  const orderIds = new Set(orders.map((o) => String(o[0])));
  const invoiceIds = new Set(invoices.map((i) => String(i[0])));
  const supplierIds = new Set(suppliers.map((s) => String(s[0])));
  const productIds = new Set(products.map((p) => String(p[0])));
  const jobIds = new Set(jobs.map((j) => String(j[0])));
  const entryIds = new Set(entries.map((e) => String(e[0])));

  // Quotes: [id, title, company, deal, contact, subtotal, tax, total,
  // status, validUntil, terms, location, department, project, entity]
  for (const q of quotes) {
    const id = String(q[0]);
    const co = refId(q[2], "@co:");
    if (co && !companies.has(co)) breaks.push({ kind: "quote-company", id, detail: `Quote ${id} names company ${co}, which does not exist.` });
    const deal = refId(q[3], "@dl:");
    if (deal && !deals.has(deal)) breaks.push({ kind: "quote-deal", id, detail: `Quote ${id} names deal ${deal}, which does not exist.` });
    const ct = refId(q[4], "@ct:");
    if (ct && !contacts.has(ct)) breaks.push({ kind: "quote-contact", id, detail: `Quote ${id} names contact ${ct}, which does not exist.` });
  }
  // Quote lines: [id, name, quote marker, product marker]
  for (const l of quoteLines) {
    const id = String(l[0]);
    const quote = sbId(l[2]);
    if (!quote || !quoteIds.has(quote)) {
      breaks.push({ kind: "quote-line-quote", id, detail: `Quote line ${id} names quote ${quote ?? "(none)"}, which does not exist.` });
    }
    const product = sbId(l[3]);
    if (product && !productIds.has(product)) {
      breaks.push({ kind: "quote-line-product", id, detail: `Quote line ${id} names product ${product}, which does not exist.` });
    }
  }
  // Orders: [id, title, company, deal, quote, ...]. An order with no
  // quote is a standalone order, not a break.
  for (const o of orders) {
    const id = String(o[0]);
    const co = refId(o[2], "@co:");
    if (co && !companies.has(co)) breaks.push({ kind: "order-company", id, detail: `Order ${id} names company ${co}, which does not exist.` });
    const quote = sbId(o[4]);
    if (quote && !quoteIds.has(quote)) breaks.push({ kind: "order-quote", id, detail: `Order ${id} names quote ${quote}, which does not exist.` });
    const deal = refId(o[3], "@dl:");
    if (deal && !deals.has(deal)) breaks.push({ kind: "order-deal", id, detail: `Order ${id} names deal ${deal}, which does not exist.` });
  }
  // Invoices: [id, number, company, order, amount, paid, owed, due,
  // status, location, department, project, journal entry, job]
  for (const i of invoices) {
    const id = String(i[0]);
    const co = refId(i[2], "@co:");
    if (co && !companies.has(co)) breaks.push({ kind: "invoice-company", id, detail: `Invoice ${id} names company ${co}, which does not exist.` });
    const order = sbId(i[3]);
    if (order && !orderIds.has(order)) breaks.push({ kind: "invoice-order", id, detail: `Invoice ${id} names order ${order}, which does not exist.` });
    const job = sbId(i[13]);
    if (job && !jobIds.has(job)) breaks.push({ kind: "invoice-job", id, detail: `Invoice ${id} names job ${job}, which does not exist.` });
    const je = String(i[12] || "");
    if (je && !entryIds.has(je)) breaks.push({ kind: "invoice-entry", id, detail: `Invoice ${id} names journal entry ${je}, which does not exist.` });
  }
  // Invoice lines: [id, name, invoice marker, product marker]
  for (const l of invoiceLines) {
    const id = String(l[0]);
    const invoice = sbId(l[2]);
    if (!invoice || !invoiceIds.has(invoice)) {
      breaks.push({ kind: "invoice-line-invoice", id, detail: `Invoice line ${id} names invoice ${invoice ?? "(none)"}, which does not exist.` });
    }
    const product = sbId(l[3]);
    if (product && !productIds.has(product)) {
      breaks.push({ kind: "invoice-line-product", id, detail: `Invoice line ${id} names product ${product}, which does not exist.` });
    }
  }
  // Vendor bills: [id, number, vendor marker, date, due, amount, paid,
  // owed, status, location, department, project, expense account, entry]
  for (const b of bills) {
    const id = String(b[0]);
    const vendor = sbId(b[2]);
    if (vendor && !supplierIds.has(vendor)) {
      breaks.push({ kind: "bill-vendor", id, detail: `Bill ${id} names vendor ${vendor}, which does not exist.` });
    }
    const je = String(b[13] || "");
    if (je && !entryIds.has(je)) breaks.push({ kind: "bill-entry", id, detail: `Bill ${id} names journal entry ${je}, which does not exist.` });
  }
  // Payments: [id, number, invoice marker, amount, date, method, entry]
  for (const p of payments) {
    const id = String(p[0]);
    const invoice = sbId(p[2]);
    if (invoice && !invoiceIds.has(invoice)) {
      breaks.push({ kind: "payment-invoice", id, detail: `Payment ${id} names invoice ${invoice}, which does not exist.` });
    }
  }
  return {
    ok: breaks.length === 0,
    counts: {
      companies: companies.size,
      contacts: contacts.size,
      deals: deals.size,
      suppliers: suppliers.length,
      products: products.length,
      quotes: quotes.length,
      quoteLines: quoteLines.length,
      orders: orders.length,
      invoices: invoices.length,
      invoiceLines: invoiceLines.length,
      vendorBills: bills.length,
      jobs: jobs.length,
    },
    breaks,
  };
}
