// Bank feed categorization (feature f21): rule-based suggestions plus
// learning from prior manual categorizations. Pure functions with no
// imports, so both the API routes and any future consumer share the same
// logic. The inbox takes rows from two sources: a bank-statement CSV
// import, and the SimpleFIN live feed (src/lib/simplefin.ts). No Plaid
// feed is built here: the local app uses SimpleFIN instead, and Plaid
// stays with the hosted version after Day 100.
//
// Confidence: 0.9 for a keyword-rule hit, 0.8 for a learned hit (same payee
// as a transaction the user already categorized by hand). Rules win over
// learning and are tried in position order, so the first matching rule is
// the suggestion.

export type FeedRule = { id: string; keyword: string; accountId: string; position: number };
export type FeedHistory = { payee: string; accountId: string }[];

export type FeedSuggestion = {
  accountId: string;
  confidence: number;
  ruleId: string | null;
  source: "rule" | "learned";
};

export function normalizePayee(payee: string): string {
  return payee.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

export function suggestFeedCategory(
  payee: string,
  description: string,
  rules: FeedRule[],
  history: FeedHistory
): FeedSuggestion | null {
  const haystack = " " + normalizePayee(payee + " " + description) + " ";
  // Whole-word matching only, longest keyword first (position breaks
  // ties): a short keyword hiding inside a longer merchant name must
  // not win, which is how a Staples purchase could be suggested as
  // fuel and a bank fee as depreciation. "bank fee" (8 chars) beats
  // "bank", and "staples" beats any shorter substring rule.
  const sorted = rules
    .slice()
    .sort((a, b) => normalizePayee(b.keyword).length - normalizePayee(a.keyword).length || a.position - b.position);
  for (const rule of sorted) {
    const kw = normalizePayee(rule.keyword);
    if (kw && haystack.indexOf(" " + kw + " ") !== -1) {
      return { accountId: rule.accountId, confidence: 0.9, ruleId: rule.id, source: "rule" };
    }
  }
  const norm = normalizePayee(payee);
  for (const h of history) {
    if (norm && normalizePayee(h.payee) === norm) {
      return { accountId: h.accountId, confidence: 0.8, ruleId: null, source: "learned" };
    }
  }
  return null;
}

export type FeedTxnRow = {
  id: string;
  bank_account: string;
  date: string;
  payee: string;
  description: string;
  amount: number;
  status: string;
  suggested_account: string | null;
  suggested_confidence: number | null;
  suggested_rule_id: string | null;
  suggested_source: string | null;
  account_id: string | null;
  matched_entry: string | null;
  matched_kind: string | null;
  dismissed_match: string | null;
  // Journal entry posted when the transaction was accepted (Batch 4,
  // migration 0010). Null on inbox rows and on rows accepted before
  // Batch 4, which were categorization-only and never posted.
  posted_entry: string | null;
  // Entity whose connection or import created the row (migration
  // 0012). Null on rows imported before entity scoping.
  entity?: string | null;
};

// The shape loadState returns for a feed transaction, so an imported or
// updated row can be dropped straight into the client's in-memory list.
export function feedTxnJson(r: FeedTxnRow): Record<string, unknown> {
  return {
    id: r.id,
    bankAccount: r.bank_account,
    date: r.date,
    payee: r.payee,
    description: r.description,
    amount: r.amount,
    status: r.status,
    suggestedAccount: r.suggested_account ?? null,
    suggestedConfidence: r.suggested_confidence ?? null,
    suggestedRuleId: r.suggested_rule_id ?? null,
    suggestedSource: r.suggested_source ?? null,
    accountId: r.account_id ?? null,
    matchedEntry: r.matched_entry ?? null,
    matchedKind: r.matched_kind ?? null,
    dismissedMatch: r.dismissed_match ?? null,
    postedEntry: r.posted_entry ?? null,
    entity: r.entity ?? null,
  };
}

// Parse one imported statement row into a feed transaction. The CSV headers
// are matched loosely (Date/Transaction date, Payee/Description, Amount),
// and a parenthesised amount like (125.00) counts as negative, the way
// bank exports write withdrawals.
export function parseFeedRow(headers: string[], row: string[]): { date: string; payee: string; description: string; amount: number } | null {
  const idx = (names: string[]) => {
    for (const n of names) {
      const i = headers.findIndex((h) => h.trim().toLowerCase() === n);
      if (i !== -1) return i;
    }
    return -1;
  };
  const dateIdx = idx(["date", "transaction date", "posted date"]);
  const payeeIdx = idx(["payee", "description", "merchant", "name"]);
  const descIdx = idx(["description", "memo", "details", "narrative"]);
  const amountIdx = idx(["amount", "value", "total"]);
  if (dateIdx === -1 || amountIdx === -1) return null;
  const rawAmount = (row[amountIdx] || "").trim().replace(/[$,]/g, "");
  const neg = /^\(.*\)$/.test(rawAmount);
  const amount = Number(rawAmount.replace(/[()]/g, ""));
  if (!row[dateIdx] || isNaN(amount)) return null;
  const payee = (row[payeeIdx] || "").trim();
  const description = descIdx !== -1 && descIdx !== payeeIdx ? (row[descIdx] || "").trim() : payee;
  return { date: row[dateIdx].trim(), payee: payee || description, description, amount: neg ? -Math.abs(amount) : amount };
}

// A-plan 28 guards (Dec 20, 2026): duplicate import and
// pending-to-posted dedupe, closed-period refusal, account masking.

export type BankImportTxn = {
  providerId?: string;
  accountId: string;
  date: string;
  payee: string;
  amountCents: number;
  state: "pending" | "posted";
};

export function bankTxnKey(txn: BankImportTxn): string {
  if (txn.providerId?.trim()) return `${txn.accountId}|provider|${txn.providerId.trim()}`;
  return `${txn.accountId}|${txn.date}|${normalizePayee(txn.payee)}|${txn.amountCents}`;
}

/** Replay-safe import: the same provider transaction arriving again,
 * or pending then posted, reconciles once. A posted row replaces
 * its pending twin; a corrected date on the same provider id is an
 * update, not a second transaction. */
export function dedupeBankTransactions(existing: BankImportTxn[], incoming: BankImportTxn[]) {
  const byKey = new Map<string, BankImportTxn>();
  for (const txn of existing) byKey.set(bankTxnKey(txn), txn);
  let added = 0;
  let updated = 0;
  let duplicates = 0;
  for (const txn of incoming) {
    const key = bankTxnKey(txn);
    const prior = byKey.get(key);
    if (!prior) {
      byKey.set(key, txn);
      added += 1;
    } else if (prior.state === "pending" && txn.state === "posted") {
      byKey.set(key, txn);
      updated += 1;
    } else if (prior.date !== txn.date && txn.providerId) {
      byKey.set(key, { ...prior, date: txn.date, state: txn.state });
      updated += 1;
    } else {
      duplicates += 1;
    }
  }
  const transactions = [...byKey.values()];
  return {
    transactions,
    added,
    updated,
    duplicates,
    totalCents: transactions.filter((t) => t.state === "posted").reduce((s, t) => s + t.amountCents, 0),
  };
}

export function bankImportDecision(input: { date: string; periodClosedThrough?: string; consentExpired?: boolean }) {
  if (input.consentExpired) return { ok: false, reason: "Bank consent expired. Reconnect the account before importing." };
  if (input.periodClosedThrough && input.date <= input.periodClosedThrough) {
    return { ok: false, reason: "That date falls in a closed period. Post a correction in the open period instead." };
  }
  return { ok: true, reason: "import allowed" };
}

/** Restricted viewers see a masked account label, never the number. */
export function maskedBankAccountLabel(input: { accountNumber: string; bankName?: string; canSeeFull: boolean }) {
  const digits = input.accountNumber.replace(/\D/g, "");
  const masked = digits.length <= 4 ? "****" : "****" + digits.slice(-4);
  return {
    label: `${input.bankName?.trim() ? input.bankName.trim() + " " : ""}${input.canSeeFull ? input.accountNumber : masked}`,
    masked: !input.canSeeFull,
  };
}
