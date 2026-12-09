// Payment method fees for invoice collection (module 13, wire round).
// Pure functions, so the invoice panel and any future consumer share the
// same math. Amounts are whole dollars; fees are rounded to the cent.
//
//   Card: Stripe card, 2.9% + $0.30.
//   ACH: Stripe ACH Direct Debit, 0.8% capped at $5.
//   Stripe wire: Stripe Bank Transfers, 0.5% capped at $5 plus $15 per
//     wire. The customer wires to a virtual account Stripe gives them;
//     Stripe auto-reconciles it to the invoice.
//   Manual wire: the customer wires straight to the business bank
//     account. $0 in Stripe fees, manual reconciliation, and the invoice
//     only counts as paid when an admin confirms receipt.

export type PaymentMethod = "card" | "ach" | "stripe-wire" | "manual-wire";

export const PAYMENT_METHODS: { id: PaymentMethod; label: string; note: string }[] = [
  { id: "card", label: "Card", note: "2.9% + $0.30, instant" },
  { id: "ach", label: "ACH", note: "0.8% capped at $5, 5 to 7 business days to settle" },
  { id: "stripe-wire", label: "Stripe wire", note: "0.5% capped at $5 plus $15 per wire, 1 to 3 business days" },
  { id: "manual-wire", label: "Manual wire", note: "$0 in Stripe fees, manual, paid only when an admin confirms receipt" },
];

/** Stripe fee in dollars for one payment of `amount` dollars. */
export function feeFor(method: PaymentMethod, amount: number): number {
  const a = Math.max(0, amount);
  if (method === "card") return Math.round((a * 0.029 + 0.3) * 100) / 100;
  if (method === "ach") return Math.min(5, Math.round(a * 0.008 * 100) / 100);
  if (method === "stripe-wire") return Math.min(5, Math.round(a * 0.005 * 100) / 100) + 15;
  return 0;
}

/** One row of the fee comparison the invoice panel shows. */
export function feeTable(amount: number): { method: PaymentMethod; label: string; fee: number; note: string }[] {
  return PAYMENT_METHODS.map((m) => ({ method: m.id, label: m.label, fee: feeFor(m.id, amount), note: m.note }));
}
