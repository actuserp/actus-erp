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
