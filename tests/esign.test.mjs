// E-signature helpers (feature f67): pure-function tests, no network.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  canTransition,
  contentHash,
  defaultFields,
  newEnvelopeToken,
  validateFields,
} from "../src/lib/esign.ts";

test("newEnvelopeToken is a long random hex token", () => {
  const a = newEnvelopeToken();
  const b = newEnvelopeToken();
  assert.equal(a.length, 64);
  assert.match(a, /^[0-9a-f]+$/);
  assert.notEqual(a, b);
});

test("contentHash is a stable SHA-256 hex digest", () => {
  assert.equal(contentHash(Buffer.from("hello")), "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824");
  assert.notEqual(contentHash(Buffer.from("hello")), contentHash(Buffer.from("goodbye")));
});

test("validateFields accepts placed fields and rejects bad ones", () => {
  const fields = validateFields([
    { type: "signature", page: 1, x: 0.1, y: 0.8, width: 0.3, height: 0.06 },
    { type: "date", x: 0.5, y: 0.8, width: 0.2, height: 0.06 },
  ]);
  assert.equal(fields.length, 2);
  assert.equal(fields[1].page, 1);
  assert.throws(() => validateFields([]), /at least one field/);
  assert.throws(() => validateFields([{ type: "witness", x: 0.1, y: 0.1, width: 0.2, height: 0.05 }]), /unknown type/);
  assert.throws(() => validateFields([{ type: "signature", x: 1.5, y: 0.1, width: 0.2, height: 0.05 }]), /bad x/);
  assert.throws(() => validateFields([{ type: "signature", page: 0, x: 0.1, y: 0.1, width: 0.2, height: 0.05 }]), /bad page/);
});

test("defaultFields places a signature and a date box on page 1", () => {
  const fields = validateFields(defaultFields());
  assert.deepEqual(
    fields.map((f) => f.type),
    ["signature", "date"]
  );
});

test("canTransition follows Draft to Sent to Viewed to Signed, never backwards", () => {
  assert.equal(canTransition("Draft", "Sent"), true);
  assert.equal(canTransition("Sent", "Viewed"), true);
  assert.equal(canTransition("Sent", "Signed"), true);
  assert.equal(canTransition("Viewed", "Signed"), true);
  assert.equal(canTransition("Signed", "Sent"), false);
  assert.equal(canTransition("Viewed", "Sent"), false);
  assert.equal(canTransition("Signed", "Signed"), false);
  assert.equal(canTransition("Draft", "Signed"), false);
});

// Draft, send, reminder, decline, and expiry helpers (Dec 13, 2026).

import {
  canManageEsign,
  canRemind,
  effectiveStatus,
  hashToken,
  isTerminalStatus,
  isTokenExpired,
  redactAuditDetail,
  tokenExpiresAt,
  validateDeclineReason,
  validateExpiryDays,
  validateRecipient,
} from "../src/lib/esign.ts";

test("hashToken stores a hash, never the plain token", () => {
  const token = newEnvelopeToken();
  const hash = hashToken(token);
  assert.equal(hash.length, 64);
  assert.match(hash, /^[0-9a-f]+$/);
  assert.notEqual(hash, token);
  assert.equal(hash, hashToken(token), "same token, same hash");
  assert.notEqual(hash, hashToken(newEnvelopeToken()));
});

test("validateExpiryDays defaults to 14 and bounds the range", () => {
  assert.equal(validateExpiryDays(undefined), 14);
  assert.equal(validateExpiryDays(""), 14);
  assert.equal(validateExpiryDays(7), 7);
  assert.equal(validateExpiryDays("30"), 30);
  assert.throws(() => validateExpiryDays(0), /1 to 90/);
  assert.throws(() => validateExpiryDays(91), /1 to 90/);
  assert.throws(() => validateExpiryDays(1.5), /whole number/);
});

test("token expiry: open envelopes expire, outcomes stand", () => {
  const sent = new Date("2026-12-13T12:00:00.000Z");
  const expiresAt = tokenExpiresAt(sent, 14);
  assert.equal(expiresAt, "2026-12-27T12:00:00.000Z");
  const before = new Date("2026-12-27T11:59:59.000Z");
  const after = new Date("2026-12-27T12:00:01.000Z");
  assert.equal(isTokenExpired({ status: "Sent", expiresAt }, before), false);
  assert.equal(isTokenExpired({ status: "Sent", expiresAt }, after), true);
  assert.equal(isTokenExpired({ status: "Viewed", expiresAt }, after), true);
  assert.equal(isTokenExpired({ status: "Signed", expiresAt }, after), false);
  assert.equal(isTokenExpired({ status: "Declined", expiresAt }, after), false);
  assert.equal(isTokenExpired({ status: "Draft", expiresAt: null }, after), false);
  assert.equal(effectiveStatus({ status: "Sent", expiresAt }, after), "Expired");
  assert.equal(effectiveStatus({ status: "Viewed", expiresAt }, before), "Viewed");
});

test("canTransition covers draft, decline, and expiry", () => {
  assert.equal(canTransition("Draft", "Sent"), true);
  assert.equal(canTransition("Draft", "Declined"), false);
  assert.equal(canTransition("Sent", "Declined"), true);
  assert.equal(canTransition("Viewed", "Declined"), true);
  assert.equal(canTransition("Sent", "Expired"), true);
  assert.equal(canTransition("Viewed", "Expired"), true);
  assert.equal(canTransition("Expired", "Sent"), true);
  assert.equal(canTransition("Expired", "Signed"), false);
  assert.equal(canTransition("Declined", "Sent"), false);
  assert.equal(canTransition("Signed", "Declined"), false);
  assert.equal(canRemind("Sent"), true);
  assert.equal(canRemind("Viewed"), true);
  assert.equal(canRemind("Expired"), true);
  assert.equal(canRemind("Draft"), false);
  assert.equal(canRemind("Signed"), false);
  assert.equal(canRemind("Declined"), false);
  assert.equal(isTerminalStatus("Signed"), true);
  assert.equal(isTerminalStatus("Declined"), true);
  assert.equal(isTerminalStatus("Expired"), false);
});

test("validateRecipient needs a name and a usable email", () => {
  assert.deepEqual(validateRecipient(" Jordan Ellis ", " jordan@example.com "), {
    signerName: "Jordan Ellis",
    signerEmail: "jordan@example.com",
  });
  assert.throws(() => validateRecipient("", "jordan@example.com"), /recipient name/);
  assert.throws(() => validateRecipient("Jordan Ellis", ""), /valid recipient email/);
  assert.throws(() => validateRecipient("Jordan Ellis", "not-an-email"), /valid recipient email/);
});

test("validateDeclineReason needs a reason and keeps it short", () => {
  assert.equal(validateDeclineReason("  Terms need work. "), "Terms need work.");
  assert.throws(() => validateDeclineReason(""), /reason for declining/);
  assert.throws(() => validateDeclineReason("x".repeat(501)), /under 500/);
});

test("canManageEsign: Viewer and Contractor read, other roles work", () => {
  assert.equal(canManageEsign("Admin"), true);
  assert.equal(canManageEsign("Manager"), true);
  assert.equal(canManageEsign("Staff"), true);
  assert.equal(canManageEsign("Viewer"), false);
  assert.equal(canManageEsign("Contractor"), false);
  assert.equal(canManageEsign(""), false);
  assert.equal(canManageEsign(null), false);
});

test("redactAuditDetail keeps token values out of the trail", () => {
  const token = newEnvelopeToken();
  const detail = redactAuditDetail("Link " + token + " sent.");
  assert.ok(!detail.includes(token));
  assert.ok(detail.includes("[redacted]"));
  assert.equal(redactAuditDetail("Draft saved for Jordan Ellis."), "Draft saved for Jordan Ellis.");
});
