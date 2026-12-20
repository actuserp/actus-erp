// Purchasing and inventory ledger (A-plan 27, Dec 20, 2026).
//
// Append-only stock movements with reversal links: purchase request
// to approved PO to partial receipts to location stock to production
// consumption to vendor return. Duplicate receipts are blocked by
// receipt key, unsupported negative stock is blocked, and money is
// integer cents throughout so inventory, job, and payable totals
// reconcile to the cent. Valuation is the PO unit cost carried on
// each movement; lots, taxes, and scrap are out of scope here.

export type StockMovementKind = "receipt" | "consumption" | "vendor-return" | "reversal";

export type StockMovement = {
  id: string;
  kind: StockMovementKind;
  itemId: string;
  locationId: string;
  quantity: number;
  unitCostCents: number;
  /** Receipt key, job id, or vendor bill reference, by kind. */
  reference: string;
  reversesId?: string;
  at: string;
};

export type PurchaseOrder = {
  id: string;
  itemId: string;
  locationId: string;
  quantity: number;
  unitCostCents: number;
  approved: boolean;
};

export class PurchasingError extends Error {
  status: number;
  constructor(message: string, status = 409) {
    super(message);
    this.name = "PurchasingError";
    this.status = status;
  }
}

function whole(value: number, label: string): number {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new PurchasingError(`${label} must be a positive whole number.`, 400);
  }
  return value;
}

/** Receive against an approved PO. Partial receipts accumulate, a
 * replayed receipt key returns the first movement, and receiving
 * more than ordered is refused. */
export function receiveStock(input: {
  po: PurchaseOrder;
  movements: StockMovement[];
  receiptKey: string;
  quantity: number;
  at: string;
}): { movement: StockMovement; duplicate: boolean; receivedTotal: number; remainingToReceive: number } {
  if (!input.po.approved) throw new PurchasingError("This purchase order is not approved yet.", 403);
  if (!input.receiptKey.trim()) throw new PurchasingError("A receipt key is required.", 400);
  const prior = input.movements.find((m) => m.kind === "receipt" && m.reference === input.receiptKey);
  const receivedTotal = input.movements
    .filter((m) => m.kind === "receipt" && m.itemId === input.po.itemId && m.locationId === input.po.locationId)
    .reduce((sum, m) => sum + m.quantity, 0);
  if (prior) {
    return { movement: prior, duplicate: true, receivedTotal, remainingToReceive: input.po.quantity - receivedTotal };
  }
  const quantity = whole(input.quantity, "Receipt quantity");
  if (receivedTotal + quantity > input.po.quantity) {
    throw new PurchasingError(
      `Receiving ${quantity} would exceed the ordered ${input.po.quantity} (${receivedTotal} already received).`
    );
  }
  const movement: StockMovement = {
    id: `mov-${input.receiptKey}`,
    kind: "receipt",
    itemId: input.po.itemId,
    locationId: input.po.locationId,
    quantity,
    unitCostCents: input.po.unitCostCents,
    reference: input.receiptKey,
    at: input.at,
  };
  return {
    movement,
    duplicate: false,
    receivedTotal: receivedTotal + quantity,
    remainingToReceive: input.po.quantity - receivedTotal - quantity,
  };
}

/** On-hand by item and location from the movement ledger alone. */
export function stockOnHand(movements: StockMovement[], itemId: string, locationId: string) {
  let quantity = 0;
  let valueCents = 0;
  for (const m of movements) {
    if (m.itemId !== itemId || m.locationId !== locationId) continue;
    let sign = m.kind === "receipt" ? 1 : -1;
    if (m.kind === "reversal") {
      const original = movements.find((o) => o.id === m.reversesId);
      sign = original?.kind === "receipt" ? -1 : 1;
    }
    quantity += sign * m.quantity;
    valueCents += sign * m.quantity * m.unitCostCents;
  }
  return { quantity, valueCents };
}

/** Consume stock into production or return unused stock to the
 * vendor. Both refuse to drive a location negative. */
export function issueStock(input: {
  movements: StockMovement[];
  kind: "consumption" | "vendor-return";
  itemId: string;
  locationId: string;
  quantity: number;
  unitCostCents: number;
  reference: string;
  at: string;
}): { movement: StockMovement; costCents: number; remaining: { quantity: number; valueCents: number } } {
  const quantity = whole(input.quantity, "Quantity");
  if (!input.reference.trim()) throw new PurchasingError("A job or vendor reference is required.", 400);
  const onHand = stockOnHand(input.movements, input.itemId, input.locationId);
  if (quantity > onHand.quantity) {
    throw new PurchasingError(
      `Only ${onHand.quantity} on hand at this location; issuing ${quantity} would drive stock negative.`
    );
  }
  const movement: StockMovement = {
    id: `mov-${input.kind}-${input.reference}-${input.movements.length + 1}`,
    kind: input.kind,
    itemId: input.itemId,
    locationId: input.locationId,
    quantity,
    unitCostCents: input.unitCostCents,
    reference: input.reference,
    at: input.at,
  };
  const costCents = quantity * input.unitCostCents;
  return {
    movement,
    costCents,
    remaining: {
      quantity: onHand.quantity - quantity,
      valueCents: onHand.valueCents - costCents,
    },
  };
}

/** Reverse a movement with a linked compensating movement. The
 * original stays in the ledger; history is never edited. */
export function reverseMovement(input: {
  movements: StockMovement[];
  movementId: string;
  at: string;
}): StockMovement {
  const original = input.movements.find((m) => m.id === input.movementId);
  if (!original) throw new PurchasingError("That movement does not exist.", 404);
  if (input.movements.some((m) => m.kind === "reversal" && m.reversesId === original.id)) {
    throw new PurchasingError("That movement was already reversed.");
  }
  return {
    id: `mov-reversal-${original.id}`,
    kind: "reversal",
    itemId: original.itemId,
    locationId: original.locationId,
    quantity: original.quantity,
    unitCostCents: original.unitCostCents,
    reference: original.reference,
    reversesId: original.id,
    at: input.at,
  };
}

/** Reconcile the three ledgers for one PO: received value equals
 * on-hand value plus production cost plus vendor credit, and the
 * payable is received value minus vendor credit. */
export function reconcilePurchasing(input: {
  po: PurchaseOrder;
  movements: StockMovement[];
}) {
  const mine = input.movements.filter(
    (m) => m.itemId === input.po.itemId && m.locationId === input.po.locationId
  );
  const sum = (kind: StockMovementKind) =>
    mine.filter((m) => m.kind === kind).reduce((s, m) => s + m.quantity * m.unitCostCents, 0);
  const receivedCents = sum("receipt");
  const productionCostCents = sum("consumption");
  const vendorCreditCents = sum("vendor-return");
  const onHand = stockOnHand(mine, input.po.itemId, input.po.locationId);
  const reversalNetCents = mine
    .filter((m) => m.kind === "reversal")
    .reduce((s, m) => {
      const original = mine.find((o) => o.id === m.reversesId);
      const cents = m.quantity * m.unitCostCents;
      return s + (original?.kind === "receipt" ? -cents : cents);
    }, 0);
  return {
    receivedCents,
    productionCostCents,
    vendorCreditCents,
    onHandQuantity: onHand.quantity,
    onHandValueCents: onHand.valueCents,
    payableCents: receivedCents - vendorCreditCents,
    balanced: onHand.valueCents === receivedCents - productionCostCents - vendorCreditCents + reversalNetCents,
  };
}
