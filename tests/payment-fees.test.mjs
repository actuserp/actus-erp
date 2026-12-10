// Payment method fees: the invoice panel math.
import { test } from "node:test";
import assert from "node:assert/strict";
import { feeFor, feeTable } from "../src/lib/payment-fees.ts";

test("card is 2.9% plus 30 cents", () => {
  assert.equal(feeFor("card", 10000), 290.3);
  assert.equal(feeFor("card", 1000), 29.3);
  assert.equal(feeFor("card", 0), 0.3);
});

test("ACH is 0.8% capped at $5", () => {
  assert.equal(feeFor("ach", 1000), 5);
  assert.equal(feeFor("ach", 100), 0.8);
});

test("Stripe wire is 0.5% capped at $5 plus $15", () => {
  assert.equal(feeFor("stripe-wire", 10000), 20);
  assert.equal(feeFor("stripe-wire", 100), 15.5);
});

test("manual wire is $0 in Stripe fees", () => {
  assert.equal(feeFor("manual-wire", 10000), 0);
});

test("feeTable covers all four methods for $10,000", () => {
  const rows = feeTable(10000);
  assert.deepEqual(
    rows.map((r) => [r.label, r.fee]),
    [
      ["Card", 290.3],
      ["ACH", 5],
      ["Stripe wire", 20],
      ["Manual wire", 0],
    ]
  );
});
