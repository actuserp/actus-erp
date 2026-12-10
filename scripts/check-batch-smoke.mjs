// Live smoke checks for the Dec 8, 2026 batch (SimpleFIN, e-signatures,
// wire transfers) against a scratch server, so the repo's real data/ is
// never touched. Follows the same scratch-dir pattern as run-tests.mjs:
// a tmp dir symlinking every repo-root entry except data/ and .git,
// plus a real empty data/ that auto-seeds on first access.
//
// Usage: node scripts/check-batch-smoke.mjs [port]
// The server must already be built (npm run build). The scratch dir is
// deleted on success and kept (path printed) on failure.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const PORT = Number(process.argv[2] ?? 3102);
const BASE = `http://localhost:${PORT}`;

let failures = [];
function check(name, cond, extra = "") {
  console.log((cond ? "  ok  " : "  FAIL") + " " + name + (extra ? " — " + extra : ""));
  if (!cond) failures.push(name);
}

function buildScratchDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "actus-batch-smoke-"));
  for (const entry of fs.readdirSync(root)) {
    if (entry === "data" || entry === ".git") continue;
    const src = path.join(root, entry);
    const dest = path.join(dir, entry);
    if (fs.statSync(src).isDirectory()) {
      try {
        fs.symlinkSync(src, dest, "junction");
      } catch {
        fs.cpSync(src, dest, { recursive: true });
      }
    } else {
      fs.copyFileSync(src, dest);
    }
  }
  fs.mkdirSync(path.join(dir, "data"), { recursive: true });
  return dir;
}

async function waitForServer(timeoutMs = 90000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(BASE + "/api/saved-searches", { signal: AbortSignal.timeout(2000) });
      if (res) return true;
    } catch {
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
  return false;
}

async function main() {
  try {
    await fetch(BASE + "/api/saved-searches", { signal: AbortSignal.timeout(2000) });
    console.error("Port " + PORT + " is already in use. Kill the stale server first.");
    process.exit(1);
  } catch {
    // Port is free, as expected.
  }
  const scratch = buildScratchDir();
  console.log("scratch dir: " + scratch);
  const logPath = path.join(scratch, "server.log");
  const logFd = fs.openSync(logPath, "w");
  const child = spawn(path.join(root, "node_modules", ".bin", "next"), ["start", "-p", String(PORT)], {
    cwd: scratch,
    stdio: ["ignore", logFd, logFd],
    env: { ...process.env, STRIPE_SECRET_KEY: "sk_test_4eC39HqLyjWDarjtT1zdp7dc" },
  });
  let serverUp = false;
  try {
    serverUp = await waitForServer();
    check("scratch server starts", serverUp);
    if (!serverUp) return;

    // ---- SimpleFIN: no token, no connection; routes fail cleanly ----
    let res = await fetch(BASE + "/api/simplefin/status");
    let json = await res.json();
    check("simplefin status: not connected", json.ok && json.connected === false, JSON.stringify(json));
    res = await fetch(BASE + "/api/simplefin/connect", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({}) });
    check("simplefin connect without token is a 400", res.status === 400, "got " + res.status);
    res = await fetch(BASE + "/api/simplefin/sync", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({}) });
    check("simplefin sync without a connection is a 400", res.status === 400, "got " + res.status);
    res = await fetch(BASE + "/api/simplefin/connect", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token: "not-valid-base64!!!" }) });
    check("simplefin connect with a bad token is a 400", res.status === 400, "got " + res.status);

    // ---- E-signatures: full flow on a generated one-page PDF ----
    const pdf = await PDFDocument.create();
    const page = pdf.addPage([612, 792]);
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    page.drawText("Service Agreement", { x: 72, y: 720, size: 18, font, color: rgb(0, 0, 0) });
    page.drawText("Please sign below.", { x: 72, y: 690, size: 12, font });
    const pdfBytes = await pdf.save();
    const form = new FormData();
    form.append("file", new Blob([pdfBytes], { type: "application/pdf" }), "agreement.pdf");
    res = await fetch(BASE + "/api/uploads", { method: "POST", body: form });
    json = await res.json();
    check("upload test PDF", res.ok && json.ok && json.url, JSON.stringify(json).slice(0, 120));
    const fileName = String(json.url).replace(/^\/api\/uploads\//, "");
    res = await fetch(BASE + "/api/esign/create", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "Smoke Test Agreement", signerName: "Test Signer", signerEmail: "test@example.com", fileName }),
    });
    json = await res.json();
    check("esign create returns a token and signing URL", res.ok && json.ok && json.token && json.signingUrl, JSON.stringify(json).slice(0, 160));
    const token = json.token;
    const envelopeId = json.envelopeId;
    res = await fetch(BASE + "/sign/" + token);
    check("signing page renders", res.status === 200, "got " + res.status);
    res = await fetch(BASE + "/api/esign/view", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token }) });
    json = await res.json();
    check("esign view marks Sent as Viewed", res.ok && json.ok && json.envelope.status === "Viewed", JSON.stringify(json.envelope || json).slice(0, 120));
    check("esign view returns default fields", Array.isArray(json.fields) && json.fields.length >= 2, "fields: " + (json.fields || []).length);
    const fieldValues = {};
    for (const f of json.fields) fieldValues[f.id] = f.type === "date" ? "2026-12-08" : "Test Signer";
    res = await fetch(BASE + "/api/esign/sign", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token, signerName: "Test Signer", signatureType: "typed", signatureText: "Test Signer", fieldValues }),
    });
    json = await res.json();
    check("esign sign completes", res.ok && json.ok && json.status === "Signed" && json.signedFileName, JSON.stringify(json).slice(0, 160));
    const signedFileName = json.signedFileName;
    res = await fetch(BASE + "/api/esign/envelope?id=" + encodeURIComponent(envelopeId));
    json = await res.json();
    check("envelope is Signed with a hash", json.ok && json.envelope.status === "Signed" && json.envelope.contentHash, json.envelope?.status);
    check("envelope view never returns the token", json.ok && !("token" in json.envelope));
    res = await fetch(BASE + "/api/esign/audit?id=" + encodeURIComponent(envelopeId));
    json = await res.json();
    const events = (json.audit || []).map((a) => a.event);
    check("audit trail covers created, viewed, signed", ["created", "viewed", "signed"].every((e) => events.includes(e)), events.join(","));
    res = await fetch(BASE + "/api/uploads/" + encodeURIComponent(signedFileName));
    check("signed PDF downloads", res.status === 200, "got " + res.status);
    res = await fetch(BASE + "/api/esign/view", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token }) });
    json = await res.json();
    check("viewing an already-signed envelope reports Signed", res.ok && json.ok && json.envelope.status === "Signed");

    // ---- Wire transfers on seeded invoice in3 (unpaid, $12,840 owed) ----
    res = await fetch(BASE + "/api/stripe/wire?invoiceId=in3");
    json = await res.json();
    check("wire GET shows the fee table", json.ok && Array.isArray(json.fees) && json.fees.length === 4, JSON.stringify(json.fees || json).slice(0, 120));
    check("wire GET: amount owed is 12840", json.amountOwed === 12840, "got " + json.amountOwed);
    check("wire settings start empty", json.wireSettingsComplete === false);
    res = await fetch(BASE + "/api/stripe/wire", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ invoiceId: "in3", action: "sent", method: "manual-wire" }) });
    json = await res.json();
    check("wire sent sets Awaiting confirmation", res.ok && json.ok && json.wireStatus === "Awaiting confirmation", JSON.stringify(json).slice(0, 120));
    res = await fetch(BASE + "/api/stripe/wire?invoiceId=in3");
    json = await res.json();
    check("wire sent does NOT mark the invoice paid", json.invoiceStatus !== "Paid" && json.amountOwed === 12840, json.invoiceStatus + " owed " + json.amountOwed);
    res = await fetch(BASE + "/api/stripe/wire", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ invoiceId: "in3", action: "confirm", method: "manual-wire" }) });
    json = await res.json();
    check("wire confirm marks the invoice paid", res.ok && json.ok && json.invoiceStatus === "Paid" && json.amountPaid === 12840, JSON.stringify(json).slice(0, 160));
    res = await fetch(BASE + "/api/stripe/wire", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ invoiceId: "in3", action: "confirm", method: "manual-wire" }) });
    check("second wire confirm is refused (already paid)", res.status === 400, "got " + res.status);
    res = await fetch(BASE + "/api/stripe/checkout", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ invoiceId: "in5", method: "bank_transfer" }) });
    json = await res.json();
    check("bank_transfer checkout without a customer is a clear 400", res.status === 400 && /customer/i.test(json.error || ""), "got " + res.status + " " + JSON.stringify(json).slice(0, 120));
    res = await fetch(BASE + "/api/stripe/checkout", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ invoiceId: "in5" }) });
    check("plain checkout with a fake key is refused by Stripe (502)", res.status === 502, "got " + res.status);
  } finally {
    child.kill("SIGTERM");
    await new Promise((r) => setTimeout(r, 1500));
    fs.closeSync(logFd);
    if (failures.length === 0) {
      fs.rmSync(scratch, { recursive: true, force: true });
      console.log("\nAll smoke checks passed. Scratch dir removed.");
    } else {
      console.log("\nFAILED checks: " + failures.join("; "));
      console.log("Scratch dir kept: " + scratch);
      console.log("Server log: " + logPath);
    }
  }
  process.exit(failures.length ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
