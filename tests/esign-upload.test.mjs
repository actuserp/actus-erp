// E-signature PDF upload path (Dec 13, 2026).
//
// The live upload was untested: the panel posts the PDF to
// /api/uploads, then sends the stored file name to the draft or
// create route, which reads the bytes back from Supabase Storage,
// checks the PDF header, hashes the content, and makes the signing
// link. This file walks that whole path with a fixture PDF, a fake
// Storage backend behind fetch, and a fake database, so it runs with
// no Postgres and no Supabase project. It proves the upload, link
// creation, Sent status on the envelope and the document list row,
// and reminder rotation. It does not prove a live upload against a
// real Supabase bucket, and it never signs or emails anything.
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { register } from "node:module";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
register("./ts-resolve-hooks.mjs", import.meta.url);
register("./ts-alias-hooks.mjs", import.meta.url);

// Storage config must exist before src/lib/uploads.ts builds its
// client. The host is fake: every request lands in the fetch stub.
process.env.SUPABASE_URL = "https://storage.example.test";
process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-key";

const objects = new Map();
let failNextUpload = false;
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, opts = {}) => {
  const u = new URL(String(url));
  assert.equal(u.hostname, "storage.example.test", "test fetch escaped to " + u.hostname);
  assert.match(u.pathname, /^\/storage\/v1\/object\/actus-uploads\//);
  const name = decodeURIComponent(u.pathname.split("/").pop());
  const method = opts.method || "GET";
  if (method === "POST" || method === "PUT") {
    if (failNextUpload) {
      failNextUpload = false;
      return new Response(JSON.stringify({ message: "bucket is unavailable" }), {
        status: 503,
        headers: { "content-type": "application/json" },
      });
    }
    objects.set(name, Buffer.from(opts.body));
    return new Response(JSON.stringify({ Key: "actus-uploads/" + name }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }
  const bytes = objects.get(name);
  if (!bytes) {
    return new Response(JSON.stringify({ error: "not found" }), {
      status: 404,
      headers: { "content-type": "application/json" },
    });
  }
  return new Response(bytes, { status: 200, headers: { "content-type": "application/pdf" } });
};
test.after(() => {
  globalThis.fetch = realFetch;
});

// --- Fake database -----------------------------------------------------------

function fakeDb() {
  const envelopes = [];
  const fields = [];
  const audit = [];
  const seedRows = [
    {
      db_key: "sales:e-signatures-and-contracts",
      id: "es1",
      cells: ["es1", "Fictional services agreement", "", "Draft", "", "Entity 1"],
      position: 0,
    },
    {
      db_key: "sales:e-signatures-and-contracts",
      id: "es2",
      cells: ["es2", "Fictional vendor agreement", "", "", "", "Entity 1"],
      position: 1,
    },
  ];
  const meta = [];
  function insertRow(table, sql, params) {
    const cols = sql
      .slice(sql.indexOf("(") + 1, sql.indexOf(")"))
      .split(",")
      .map((c) => c.trim());
    const row = {};
    let p = 0;
    const valuesPart = sql.slice(sql.toUpperCase().indexOf("VALUES"));
    // Walk the VALUES list so literal NULLs keep their column.
    const tokens = valuesPart
      .slice(valuesPart.indexOf("(") + 1, valuesPart.lastIndexOf(")"))
      .split(",")
      .map((t) => t.trim());
    cols.forEach((col, i) => {
      row[col] = tokens[i] === "?" ? params[p++] : null;
    });
    table.push(row);
    return row;
  }
  function prepare(sql) {
    return {
      get: async (...params) => {
        if (sql.startsWith("SELECT cells FROM seed_rows")) {
          const row = seedRows.find((r) => r.db_key === params[0] && r.id === params[1]);
          return row ? { cells: JSON.stringify(row.cells) } : undefined;
        }
        if (sql.includes("MAX(position)")) {
          const rows = seedRows.filter((r) => r.db_key === params[0]);
          return { m: rows.length ? Math.max(...rows.map((r) => r.position)) : -1 };
        }
        if (sql.startsWith("SELECT * FROM esign_envelopes WHERE id = ?")) {
          return envelopes.find((e) => e.id === params[0]);
        }
        if (sql.includes("FROM esign_envelopes WHERE token_hash = ?")) {
          return envelopes.find((e) => e.token_hash === params[0] || e.token === params[1]);
        }
        if (sql.includes("FROM esign_envelopes WHERE seed_row_id = ?")) {
          return envelopes.filter((e) => e.seed_row_id === params[0]).at(-1);
        }
        if (sql.includes("FROM esign_envelopes WHERE quote_id = ?")) {
          return envelopes.filter((e) => e.quote_id === params[0]).at(-1);
        }
        if (sql.startsWith("SELECT COUNT(*) AS c FROM esign_audit")) {
          return { c: audit.filter((a) => a.envelope_id === params[0]).length };
        }
        throw new Error("unexpected SQL get in fake db: " + sql);
      },
      all: async (...params) => {
        if (sql.startsWith("SELECT id FROM esign_envelopes")) {
          return envelopes.map((e) => ({ id: e.id }));
        }
        if (sql.startsWith("SELECT id FROM seed_rows")) {
          return seedRows.filter((r) => r.db_key === params[0]).map((r) => ({ id: r.id }));
        }
        if (sql.startsWith("SELECT * FROM esign_envelopes WHERE entity = ?")) {
          return envelopes.filter((e) => e.entity === params[0]);
        }
        if (sql.startsWith("SELECT * FROM esign_fields")) {
          return fields.filter((f) => f.envelope_id === params[0]);
        }
        if (sql.startsWith("SELECT * FROM esign_audit")) {
          return audit.filter((a) => a.envelope_id === params[0]);
        }
        throw new Error("unexpected SQL all in fake db: " + sql);
      },
      run: async (...params) => {
        if (sql.startsWith("INSERT INTO esign_envelopes")) return { changes: insertRow(envelopes, sql, params) ? 1 : 0 };
        if (sql.startsWith("INSERT INTO esign_fields")) return { changes: insertRow(fields, sql, params) ? 1 : 0 };
        if (sql.startsWith("INSERT INTO esign_audit")) return { changes: insertRow(audit, sql, params) ? 1 : 0 };
        if (sql.startsWith("INSERT INTO record_meta")) return { changes: insertRow(meta, sql, params) ? 1 : 0 };
        if (sql.startsWith("INSERT INTO seed_rows")) {
          const row = insertRow([], sql, params);
          seedRows.push({ ...row, cells: JSON.parse(row.cells) });
          return { changes: 1 };
        }
        if (sql.startsWith("UPDATE seed_rows SET cells = ?")) {
          const row = seedRows.find((r) => r.db_key === params[1] && r.id === params[2]);
          if (row) row.cells = JSON.parse(params[0]);
          return { changes: row ? 1 : 0 };
        }
        if (sql.includes("UPDATE esign_envelopes SET status = 'Sent'")) {
          const e = envelopes.find((x) => x.id === params[3]);
          Object.assign(e, { status: "Sent", token: null, token_hash: params[0], expires_at: params[1], sent_at: params[2], viewed_at: null });
          return { changes: 1 };
        }
        if (sql.includes("reminder_count = reminder_count + 1")) {
          const e = envelopes.find((x) => x.id === params[4]);
          Object.assign(e, {
            status: params[0],
            token: null,
            token_hash: params[1],
            expires_at: params[2],
            last_reminded_at: params[3],
            reminder_count: (e.reminder_count || 0) + 1,
          });
          return { changes: 1 };
        }
        if (sql.startsWith("UPDATE esign_envelopes SET token_hash = ?, token = NULL")) {
          const e = envelopes.find((x) => x.id === params[1]);
          Object.assign(e, { token_hash: params[0], token: null });
          return { changes: 1 };
        }
        throw new Error("unexpected SQL run in fake db: " + sql);
      },
    };
  }
  return {
    prepare,
    exec: async () => {},
    _envelopes: envelopes,
    _seedRows: seedRows,
    _audit: audit,
  };
}

async function fixturePdf() {
  const { PDFDocument, StandardFonts } = await import("pdf-lib");
  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  page.drawText("Fictional services agreement", { x: 72, y: 720, size: 14, font });
  page.drawText("Sample terms for the upload test.", { x: 72, y: 696, size: 11, font });
  return Buffer.from(await doc.save());
}

async function upload(fileName, bytes, type = "application/pdf") {
  // Audit Batch 1: the upload route needs a signed-in profile, so the
  // fixture stores through the same storage layer the route uses,
  // under the private name shape the route mints.
  const { uploadToStorage } = await import("../src/lib/uploads.ts");
  const safe = fileName.replace(/[^a-zA-Z0-9._-]+/g, "_");
  const name = "private-" + crypto.randomUUID() + "-" + safe;
  try {
    await uploadToStorage(name, bytes, type);
    return { status: 200, json: { ok: true, url: "/api/uploads/" + name } };
  } catch (err) {
    return { status: 500, json: { error: err.message } };
  }
}

test("upload then send: fixture PDF stores, link is created, status reads Sent", async () => {
  const pdf = await fixturePdf();
  assert.equal(pdf.subarray(0, 5).toString("latin1"), "%PDF-");
  const up = await upload("Fictional Agreement.pdf", pdf);
  assert.equal(up.status, 200, JSON.stringify(up.json));
  assert.equal(up.json.ok, true);
  const fileName = String(up.json.url).replace(/^\/api\/uploads\//, "");
  assert.match(fileName, /-Fictional_Agreement\.pdf$/);
  assert.ok(objects.get(fileName).equals(pdf), "stored bytes match the fixture");

  const db = fakeDb();
  const { createDocumentDraft } = await import("../src/lib/esign-draft.ts");
  const store = await import("../src/lib/esign-store.ts");
  const created = await createDocumentDraft(db, {
    entity: "Entity 1",
    actor: "Demo Admin",
    seedRowId: "es1",
    title: "Fictional services agreement",
    fileName,
    signerName: "Jordan Ellis",
    signerEmail: "jordan@example.com",
    sendNow: true,
    expiryDays: 14,
  });
  assert.equal(created.envelope.status, "Sent");
  assert.equal(created.envelope.fileName, fileName);
  assert.equal(
    created.envelope.contentHash,
    crypto.createHash("sha256").update(pdf).digest("hex"),
    "content hash covers the uploaded bytes"
  );
  assert.match(created.signingUrl, /^\/sign\/[0-9a-f]{64}$/);
  assert.ok(created.expiresAt > new Date().toISOString(), "expiry sits in the future");
  const token = created.signingUrl.replace("/sign/", "");
  assert.equal((await store.getEnvelopeByToken(token, db))?.id, created.envelope.id);
  const raw = db._envelopes[0];
  assert.equal(raw.token, null, "plain token is never stored");
  assert.ok(raw.token_hash && raw.token_hash !== token, "only the hash is stored");
  // The document list row is the status the sender watches.
  const row = db._seedRows.find((r) => r.id === "es1");
  assert.equal(row.cells[3], "Sent", "list row status follows the envelope");
  assert.match(String(row.cells[4]), /^\d{4}-\d{2}-\d{2}$/, "list row sent date is set");

  // Reminder rotation: a fresh link replaces the earlier one.
  const reminded = await store.remindEnvelope(created.envelope.id, { actor: "Demo Admin" }, db);
  assert.equal(reminded.envelope.status, "Sent");
  assert.equal(reminded.envelope.reminderCount, 1);
  assert.ok(reminded.envelope.lastRemindedAt, "reminder date is recorded");
  assert.notEqual(reminded.token, token);
  assert.equal(await store.getEnvelopeByToken(token, db), null, "earlier link stops working");
  assert.equal((await store.getEnvelopeByToken(reminded.token, db))?.id, created.envelope.id);
  const reminders = await store.listReminders("Entity 1", db);
  assert.ok(reminders.some((r) => r.envelope.id === created.envelope.id), "envelope waits on the reminders list");
  for (const entry of db._audit) {
    assert.ok(!String(entry.detail).includes(token), "audit detail carries a token value");
    assert.ok(!String(entry.detail).includes(reminded.token), "audit detail carries a token value");
  }
});

test("upload then draft: no link until send, list row follows both steps", async () => {
  const pdf = await fixturePdf();
  const up = await upload("vendor-agreement.pdf", pdf);
  assert.equal(up.status, 200, JSON.stringify(up.json));
  const fileName = String(up.json.url).replace(/^\/api\/uploads\//, "");

  const db = fakeDb();
  const { createDocumentDraft } = await import("../src/lib/esign-draft.ts");
  const store = await import("../src/lib/esign-store.ts");
  const draft = await createDocumentDraft(db, {
    entity: "Entity 1",
    actor: "Demo Admin",
    seedRowId: "es2",
    title: "Fictional vendor agreement",
    fileName,
    signerName: "Jordan Ellis",
    signerEmail: "jordan@example.com",
  });
  assert.equal(draft.envelope.status, "Draft");
  assert.equal(draft.token, null, "a draft holds no link");
  assert.equal(draft.signingUrl, null);
  assert.equal(db._seedRows.find((r) => r.id === "es2").cells[3], "Draft");

  const sent = await store.sendEnvelope(draft.envelope.id, { actor: "Demo Admin" }, db);
  assert.equal(sent.envelope.status, "Sent");
  assert.match(sent.signingUrl, /^\/sign\/[0-9a-f]{64}$/);
  const row = db._seedRows.find((r) => r.id === "es2");
  assert.equal(row.cells[3], "Sent");
  assert.match(String(row.cells[4]), /^\d{4}-\d{2}-\d{2}$/);
});

test("a non-PDF upload is refused at draft creation and makes no envelope", async () => {
  const up = await upload("notes.txt", Buffer.from("plain text, not a pdf"), "text/plain");
  assert.equal(up.status, 200, "generic uploads still accept other files");
  const fileName = String(up.json.url).replace(/^\/api\/uploads\//, "");
  const db = fakeDb();
  const { createDocumentDraft } = await import("../src/lib/esign-draft.ts");
  await assert.rejects(
    () =>
      createDocumentDraft(db, {
        entity: "Entity 1",
        actor: "Demo Admin",
        seedRowId: "es1",
        fileName,
        signerName: "Jordan Ellis",
        signerEmail: "jordan@example.com",
        sendNow: true,
      }),
    /not a PDF/
  );
  assert.equal(db._envelopes.length, 0);
});

test("a missing upload and a storage failure both surface a clear error", async () => {
  const db = fakeDb();
  const { createDocumentDraft } = await import("../src/lib/esign-draft.ts");
  await assert.rejects(
    () =>
      createDocumentDraft(db, {
        entity: "Entity 1",
        actor: "Demo Admin",
        seedRowId: "es1",
        fileName: "never-uploaded.pdf",
        signerName: "Jordan Ellis",
        signerEmail: "jordan@example.com",
      }),
    /could not be found/
  );
  failNextUpload = true;
  const up = await upload("agreement.pdf", await fixturePdf());
  assert.equal(up.status, 500);
  assert.match(up.json.error, /bucket is unavailable/);
  // And the route itself refuses a signed-out upload outright.
  const route = await import("../src/app/api/uploads/route.ts");
  const fd = new FormData();
  fd.append("file", new File([await fixturePdf()], "agreement.pdf", { type: "application/pdf" }));
  const res = await route.POST(new Request("http://localhost/api/uploads", { method: "POST", body: fd }));
  assert.equal(res.status, 401);
  // The panel shows that server reason instead of a generic toast.
  const crm = fs.readFileSync(path.join(root, "src/app/erp/crm-app.js"), "utf8");
  assert.match(crm, /toast\(\(up && up\.error\) \|\| "Could not upload that PDF\."\)/);
});
