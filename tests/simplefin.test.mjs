// SimpleFIN protocol helpers (Phase 2b): pure-function tests, no network.
// Run with: node --test tests/simplefin.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  clampRange,
  decodeClaimToken,
  epochToDate,
  fetchWithRedirects,
  isSafeHost,
  mapAccountSet,
  parseAccessUrl,
} from "../src/lib/simplefin.ts";

const claimUrl = "https://bridge.simplefin.org/simplefin/claim/abc123";
const token = Buffer.from(claimUrl, "utf8").toString("base64");

test("decodeClaimToken round-trips a Bridge token", () => {
  assert.equal(decodeClaimToken(token), claimUrl);
  assert.equal(decodeClaimToken("  " + token + "  "), claimUrl);
});

test("decodeClaimToken rejects empty and non-HTTPS tokens", () => {
  assert.throws(() => decodeClaimToken(""), /Paste a SimpleFIN token/);
  const bad = Buffer.from("http://example.com/claim", "utf8").toString("base64");
  assert.throws(() => decodeClaimToken(bad), /Only HTTPS/);
});

test("isSafeHost blocks localhost and private ranges, allows public hosts", () => {
  for (const h of ["localhost", "127.0.0.1", "10.0.0.5", "192.168.1.1", "172.17.0.1", "169.254.1.1", "foo.local", "::1"]) {
    assert.equal(isSafeHost(h), false, h);
  }
  for (const h of ["bridge.simplefin.org", "example.com", "172.32.0.1"]) {
    assert.equal(isSafeHost(h), true, h);
  }
});

test("parseAccessUrl splits credentials and keeps the base URL", () => {
  const parsed = parseAccessUrl("https://user1:pass%402@bridge.simplefin.org/simplefin");
  assert.equal(parsed.baseUrl, "https://bridge.simplefin.org/simplefin");
  assert.equal(parsed.username, "user1");
  assert.equal(parsed.password, "pass@2");
  assert.throws(() => parseAccessUrl("https://bridge.simplefin.org/simplefin"), /no credentials/);
  assert.throws(() => parseAccessUrl("http://localhost/simplefin"), /Only HTTPS/);
});

test("clampRange defaults to 30 days and caps at 90", () => {
  const today = Date.UTC(2026, 11, 8) / 1000;
  const r = clampRange(undefined, undefined, today);
  assert.equal((r.end - r.start) / 86400, 29);
  const wide = clampRange("2026-01-01", "2026-12-08", today);
  assert.ok((wide.end - wide.start) / 86400 <= 90);
  const future = clampRange("2026-12-01", "2027-01-01", today);
  assert.ok(future.end <= today + 86399);
});

test("epochToDate converts posted stamps in UTC", () => {
  assert.equal(epochToDate(1796688000), "2026-12-08");
});

test("mapAccountSet flattens accounts and keeps pending flags", () => {
  const rows = mapAccountSet({
    accounts: [
      {
        id: "a1",
        name: "Business checking",
        currency: "USD",
        balance: 100,
        transactions: [
          { id: "t1", posted: 1796688000, amount: -42.5, description: "Office Depot\npaper" },
          { id: "t2", posted: 1796774400, amount: 2500, description: "Payment from Initech", pending: true },
        ],
      },
    ],
  });
  assert.equal(rows.length, 2);
  assert.equal(rows[0].sourceId, "sf:t1");
  assert.equal(rows[0].date, "2026-12-08");
  assert.equal(rows[0].payee, "Office Depot");
  assert.equal(rows[0].amount, -42.5);
  assert.equal(rows[1].pending, true);
  assert.equal(rows[1].accountName, "Business checking");
});

test("fetchWithRedirects drops Authorization on a cross-origin hop", async () => {
  const seen = [];
  const fakeFetch = async (url, init) => {
    seen.push({ url, auth: new Headers(init.headers).get("authorization") });
    if (url === "https://bridge.simplefin.org/simplefin/accounts") {
      return new Response(null, { status: 302, headers: { location: "https://other.example.com/accounts" } });
    }
    return new Response(JSON.stringify({ accounts: [] }), { status: 200 });
  };
  const res = await fetchWithRedirects("https://bridge.simplefin.org/simplefin/accounts", { headers: { Authorization: "Basic abc" } }, fakeFetch);
  assert.equal(res.status, 200);
  assert.equal(seen[0].auth, "Basic abc");
  assert.equal(seen[1].auth, null);
});

test("fetchWithRedirects refuses a redirect to localhost", async () => {
  const fakeFetch = async () => new Response(null, { status: 302, headers: { location: "http://localhost:3000/evil" } });
  await assert.rejects(
    () => fetchWithRedirects("https://bridge.simplefin.org/simplefin/accounts", {}, fakeFetch),
    /Only HTTPS|not allowed/
  );
});
