// AI section tests (Dec 10, 2026, AI section batch 1).
//
// No-database tests (always run): the provider list, key encryption
// round-trip, chatbot grounding rules, source assertions on the AI
// page, the account menu entry, the smoke script, and the backup
// table shape (skills/settings/links backed up, keys not).
// Live tests (scratch Postgres when one is reachable, else skipped):
// skill and key CRUD, settings, task links, chat grounding, and a
// backup round-trip for the AI tables.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { register } from "node:module";

register("./ts-resolve-hooks.mjs", import.meta.url);
register("./ts-alias-hooks.mjs", import.meta.url);

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

const {
  AI_PROVIDERS,
  CHATBOT_UNKNOWN,
  MCP_READ_TOOLS,
  MCP_WRITE_TOOLS,
  aiProvider,
  chatbotSystemPrompt,
  chatWithProvider,
  testProviderConnection,
} = await import("../src/lib/ai.ts");
const { encryptApiKey, decryptApiKey, getAiKeyStatus } = await import("../src/lib/ai-crypto.ts");
const { BACKUP_TABLES, BACKUP_VERSION, validateBackup } = await import("../src/lib/backup.ts");

const aiPageSrc = fs.readFileSync(path.join(root, "src/app/ai/page.tsx"), "utf8");
const crmAppSrc = fs.readFileSync(path.join(root, "src/app/erp/crm-app.js"), "utf8");
const smokeSrc = fs.readFileSync(path.join(root, "scripts/check-smoke.mjs"), "utf8");
const envExampleSrc = fs.readFileSync(path.join(root, ".env.example"), "utf8");
const migrationSrc = fs.readFileSync(path.join(root, "supabase/migrations/0006_ai_section.sql"), "utf8");
const healthSrc = fs.readFileSync(path.join(root, "src/lib/health.ts"), "utf8");
const mcpRouteSrc = fs.readFileSync(path.join(root, "src/app/api/mcp/route.ts"), "utf8");

// --- Providers ---------------------------------------------------------------

test("four providers at launch: ChatGPT, Claude, Groq, Flo", () => {
  assert.deepEqual(
    AI_PROVIDERS.map((p) => p.id),
    ["chatgpt", "claude", "groq", "flo"]
  );
  for (const p of AI_PROVIDERS) {
    assert.ok(p.label, p.id + " needs a label");
    assert.ok(p.blurb, p.id + " needs a blurb");
  }
});

test("ChatGPT, Claude, and Groq have endpoints and defaults; Flo has none to invent", () => {
  for (const id of ["chatgpt", "claude", "groq"]) {
    const p = aiProvider(id);
    assert.ok(p?.chatUrl, id + " needs a chat URL");
    assert.ok(p?.modelsUrl, id + " needs a models URL for the connection test");
    assert.ok(p?.defaultModel, id + " needs a default model");
  }
  const flo = aiProvider("flo");
  assert.equal(flo?.chatUrl, null);
  assert.equal(flo?.modelsUrl, null);
  assert.equal(flo?.defaultModel, "");
});

test("aiProvider returns undefined for an unknown provider", () => {
  assert.equal(aiProvider("not-a-provider"), undefined);
});

// --- Key encryption ----------------------------------------------------------

test("API keys encrypt and decrypt, and the stored value never holds the plain key", () => {
  const plain = "sk-test-abcdefghijklmnop";
  const stored = encryptApiKey(plain);
  assert.notEqual(stored, plain);
  assert.ok(!stored.includes("abcdefghijklmnop"), "the ciphertext must not contain the key");
  assert.equal(decryptApiKey(stored), plain);
  // A random IV means the same key encrypts differently each time.
  assert.notEqual(encryptApiKey(plain), stored);
});

test("the AI key status reports the env key when it is configured", () => {
  const status = getAiKeyStatus();
  assert.equal(typeof status.configured, "boolean");
  assert.equal(typeof status.ephemeral, "boolean");
});

// --- Chatbot grounding -------------------------------------------------------

test("the chatbot system prompt grounds answers in the ERP and names the unknown line", () => {
  const prompt = chatbotSystemPrompt("Databases in this ERP:\n- Deals (crm:deals): 3 rows");
  assert.match(prompt, /only from the ERP data/i);
  assert.ok(prompt.includes(CHATBOT_UNKNOWN));
  assert.match(prompt, /do not guess/i);
  assert.ok(prompt.includes("Databases in this ERP:"));
});

test("the unknown line is plain and has no em dash", () => {
  assert.equal(CHATBOT_UNKNOWN, "I don't know based on the data in the ERP.");
  assert.ok(!CHATBOT_UNKNOWN.includes("—"));
});

// --- MCP tool lists ----------------------------------------------------------

test("the MCP sub-tab lists the read tools and the write tools separately", () => {
  const readNames = MCP_READ_TOOLS.map((t) => t.name);
  const writeNames = MCP_WRITE_TOOLS.map((t) => t.name);
  for (const name of ["list_databases", "get_record", "list_records", "search_records", "run_saved_search"]) {
    assert.ok(readNames.includes(name), "read tools must include " + name);
  }
  for (const name of ["create_page", "publish_page", "update_seo"]) {
    assert.ok(writeNames.includes(name), "write tools must include " + name);
  }
  assert.deepEqual(
    readNames.filter((n) => writeNames.includes(n)),
    [],
    "no tool is both read and write"
  );
});

// --- Source assertions -------------------------------------------------------

test("the AI page has the four sub-tabs and the four skill fields", () => {
  for (const tab of ["Skills", "MCP", "APIs", "Chat"]) {
    assert.ok(aiPageSrc.includes(tab), "the AI page must have a " + tab + " tab");
  }
  for (const field of ["Instructions", "Examples", "Context", "Memory", "Tools and APIs"]) {
    assert.ok(aiPageSrc.includes(field), "the skill form must have " + field);
  }
  assert.ok(aiPageSrc.includes("answers only from the information in this ERP"));
  assert.ok(aiPageSrc.includes("does not know"));
});

test("the AI page never uses an em dash in user-facing copy", () => {
  // The page is a template literal file; an em dash anywhere in it
  // would reach the user. The apostrophe in "What's new" style copy
  // is fine; the dash is not.
  assert.ok(!aiPageSrc.includes("—"), "the AI page must not use em dashes");
});

test("the account menu has an AI entry next to Usage", () => {
  assert.ok(crmAppSrc.includes('data-pop="acctAi"'), "the account menu needs the AI button");
  assert.ok(crmAppSrc.includes('window.location.href = "/ai"'), "the AI button must go to /ai");
});

test("the smoke script renders /ai and gates the AI routes", () => {
  assert.ok(smokeSrc.includes('"/ai"'), "the smoke script must render /ai");
  for (const api of ["/api/ai/skills", "/api/ai/keys", "/api/ai/settings", "/api/ai/tasks", "/api/ai/chat"]) {
    assert.ok(smokeSrc.includes(api), "the smoke script must gate " + api);
  }
});

test("migration 0006 creates the four AI tables", () => {
  for (const table of ["ai_skills", "ai_api_keys", "ai_settings", "ai_task_links"]) {
    assert.ok(migrationSrc.includes("CREATE TABLE IF NOT EXISTS " + table), "migration 0006 must create " + table);
  }
  assert.ok(migrationSrc.includes("UNIQUE (entity_id, task_id)"), "one AI link per task per company");
});

test("the health check lists ACTUS_AI_KEY and .env.example documents it", () => {
  assert.ok(healthSrc.includes('"ACTUS_AI_KEY"'), "the health check must list ACTUS_AI_KEY");
  assert.ok(envExampleSrc.includes("ACTUS_AI_KEY"), ".env.example must document ACTUS_AI_KEY");
});

test("the MCP route honors the AI tab on/off switch", () => {
  assert.ok(mcpRouteSrc.includes("isMcpEnabled"), "the MCP route must check the enable switch");
  assert.ok(mcpRouteSrc.includes("turned off for this company"), "a disabled MCP server must say so plainly");
});

// --- Backup shape ------------------------------------------------------------

test("backups include skills, settings, and task links, but never API keys", () => {
  for (const table of ["ai_skills", "ai_settings", "ai_task_links"]) {
    assert.ok(BACKUP_TABLES[table], "backups must include " + table);
  }
  assert.equal(BACKUP_TABLES.ai_api_keys, undefined, "backups must never carry API keys");
});

test("validateBackup refuses a backup from before the AI tables existed", () => {
  const tables = {};
  for (const name of Object.keys(BACKUP_TABLES)) tables[name] = [];
  const ok = validateBackup({ version: BACKUP_VERSION, kind: "actus-backup", exportedAt: "2026-12-10T00:00:00.000Z", tables });
  assert.equal(ok.ok, true);
  const stripped = structuredClone({ version: BACKUP_VERSION, kind: "actus-backup", exportedAt: "2026-12-10T00:00:00.000Z", tables });
  delete stripped.tables.ai_skills;
  const refused = validateBackup(stripped);
  assert.equal(refused.ok, false);
  assert.match(refused.errors.join("; "), /ai_skills/);
});

// --- Flo (no network) --------------------------------------------------------

test("Flo without an endpoint says plainly what it still needs, with no network call", async () => {
  const flo = aiProvider("flo");
  const keyRecord = {
    id: "aikey-flo",
    entityId: "Entity 1",
    provider: "flo",
    providerLabel: "Flo",
    label: "Flo",
    model: "",
    endpoint: "",
    keyLast4: "1234",
    createdBy: "",
    createdAt: "",
    updatedAt: "",
  };
  const reply = await chatWithProvider(flo, keyRecord, "not-a-real-key", [{ role: "user", content: "Hello" }]);
  assert.match(reply, /Flo is not connected yet/);
  assert.match(reply, /endpoint/i);
  const tested = await testProviderConnection(flo, keyRecord, "not-a-real-key");
  assert.equal(tested.ok, false);
  assert.match(tested.detail, /endpoint/i);
});

// --- Live Postgres setup -----------------------------------------------------

import { findLivePostgres, setupMigratedScratchDb } from "./test-db.mjs";

const found = await findLivePostgres();
const live = found !== null;
const admin = found?.admin ?? null;
const adminUrl = found?.url ?? null;
if (!live) {
  console.log(
    "ai-section: no live Postgres reachable at ACTUS_TEST_DATABASE_URL, DATABASE_URL, " +
      "localhost:54322, or localhost:5432; live AI tests skipped."
  );
}

let scratchDbName = null;
let targetDbName = null;
let dbMod = null;
let liveDb = null;
let closeDb = null;
let ai = null;
let backupLib = null;
let sourceUrl = null;
let targetUrl = null;

async function switchTo(url) {
  await closeDb();
  process.env.DATABASE_URL = url;
  return dbMod.getDb();
}

if (live) {
  const scratch = await setupMigratedScratchDb(admin, adminUrl, "actus_ai", (m) => console.log("ai-section: " + m));
  scratchDbName = scratch.dbName;
  const target = await setupMigratedScratchDb(admin, adminUrl, "actus_ai_target", (m) => console.log("ai-section: " + m));
  targetDbName = target.dbName;
  targetUrl = target.url;
  sourceUrl = scratch.url;
  process.env.DATABASE_URL = scratch.url;
  dbMod = await import("../src/lib/db.ts");
  liveDb = dbMod.getDb();
  closeDb = dbMod.closeDb;
  ai = await import("../src/lib/ai.ts");
  backupLib = await import("../src/lib/backup.ts");
  const { seedDatabase } = await import("../src/lib/seed.ts");
  await seedDatabase(liveDb);
}

test.after(async () => {
  if (!live) return;
  if (closeDb) await closeDb();
  for (const name of [scratchDbName, targetDbName]) {
    if (name) await admin.query(`DROP DATABASE IF EXISTS "${name}"`);
  }
  await admin.end();
});

const liveTest = live ? test : test.skip;
const ENTITY = "Entity 1";

// --- Live: skills ------------------------------------------------------------

liveTest("skill CRUD round-trips, and deleting a skill clears its task links", async () => {
  const created = await ai.createSkill(
    liveDb,
    ENTITY,
    {
      name: "Invoice follow-up",
      instructions: "Check the invoice, then send a reminder.",
      examples: "A reminder names the invoice number and the amount.",
      contextNotes: "Needs the invoice and the customer.",
      memoryNotes: "This customer prefers email.",
      tools: "invoices, email",
    },
    "Tester"
  );
  assert.ok(created.id.startsWith("sk-"));
  const listed = await ai.listSkills(liveDb, ENTITY);
  assert.ok(listed.some((s) => s.id === created.id && s.name === "Invoice follow-up"));

  const tasks = await ai.listWorkflowTasks(liveDb);
  assert.ok(tasks.length >= 12, "the seeded install has at least 12 workflow tasks, got " + tasks.length);
  const link = await ai.setTaskLink(liveDb, ENTITY, tasks[0].id, created.id, "");
  assert.equal(link?.skillId, created.id);

  const updated = await ai.updateSkill(liveDb, ENTITY, created.id, { name: "Invoice follow-up v2" });
  assert.equal(updated?.name, "Invoice follow-up v2");

  const removed = await ai.deleteSkill(liveDb, ENTITY, created.id);
  assert.equal(removed, true);
  assert.deepEqual(
    (await ai.listTaskLinks(liveDb, ENTITY)).filter((l) => l.taskId === tasks[0].id),
    [],
    "deleting the skill must clear its task links"
  );
});

liveTest("creating a skill without a name is refused", async () => {
  await assert.rejects(() => ai.createSkill(liveDb, ENTITY, { name: "  " }, "Tester"), /needs a name/);
});

// --- Live: API keys ----------------------------------------------------------

liveTest("API keys are stored encrypted and the list never exposes a key", async () => {
  const plain = "sk-test-ai-section-key-12345678";
  const created = await ai.createApiKey(
    liveDb,
    ENTITY,
    { provider: "groq", label: "Groq test", key: plain },
    "Tester"
  );
  assert.equal(created.provider, "groq");
  assert.equal(created.keyLast4, "5678");
  assert.equal("key" in created, false, "the public key view must not carry a key field");
  assert.equal(created.model, "llama-3.3-70b-versatile", "the provider default model fills in");

  const raw = await liveDb.prepare("SELECT encrypted_key FROM ai_api_keys WHERE id = ?").get(created.id);
  assert.ok(raw.encrypted_key && raw.encrypted_key !== plain, "the stored value must be the ciphertext");
  assert.ok(!raw.encrypted_key.includes("12345678"), "the ciphertext must not contain the key");

  const found = await ai.getDecryptedApiKey(liveDb, ENTITY, created.id);
  assert.equal(found?.secret, plain, "the key decrypts back to what was pasted");

  const renamed = await ai.updateApiKey(liveDb, ENTITY, created.id, { label: "Groq renamed" });
  assert.equal(renamed?.label, "Groq renamed");
  assert.equal((await ai.getDecryptedApiKey(liveDb, ENTITY, created.id))?.secret, plain, "a rename keeps the key");

  const removed = await ai.deleteApiKey(liveDb, ENTITY, created.id);
  assert.equal(removed, true);
  assert.deepEqual(await ai.listApiKeys(liveDb, ENTITY), []);
});

liveTest("creating a key for an unknown provider or without a key is refused", async () => {
  await assert.rejects(
    () => ai.createApiKey(liveDb, ENTITY, { provider: "not-a-provider", key: "x" }, "Tester"),
    /Unknown AI provider/
  );
  await assert.rejects(
    () => ai.createApiKey(liveDb, ENTITY, { provider: "chatgpt", key: "   " }, "Tester"),
    /Paste the API key/
  );
});

// --- Live: settings ----------------------------------------------------------

liveTest("settings default to ask-first with MCP off, and save round-trips", async () => {
  const defaults = await ai.getSettings(liveDb, ENTITY);
  assert.equal(defaults.approvalMode, "ask");
  assert.equal(defaults.mcpEnabled, false, "Batch A P0: MCP is disabled by default");
  assert.equal(defaults.defaultApiKeyId, "");
  assert.equal(await ai.isMcpEnabled(liveDb, ENTITY), false);

  const key = await ai.createApiKey(liveDb, ENTITY, { provider: "chatgpt", label: "Chat test", key: "sk-test-0000" }, "Tester");
  const saved = await ai.saveSettings(liveDb, ENTITY, {
    approvalMode: "act",
    defaultApiKeyId: key.id,
    chatbotApiKeyId: key.id,
    mcpEnabled: false,
  });
  assert.equal(saved.approvalMode, "act");
  assert.equal(saved.chatbotApiKeyId, key.id);
  assert.equal(await ai.isMcpEnabled(liveDb, ENTITY), false, "turning MCP off must stick");
  await ai.saveSettings(liveDb, ENTITY, { mcpEnabled: true });
  assert.equal(await ai.isMcpEnabled(liveDb, ENTITY), true);

  // Deleting the key clears the settings that pointed at it.
  await ai.deleteApiKey(liveDb, ENTITY, key.id);
  const after = await ai.getSettings(liveDb, ENTITY);
  assert.equal(after.defaultApiKeyId, "");
  assert.equal(after.chatbotApiKeyId, "");
});

// --- Live: task links --------------------------------------------------------

liveTest("a task links to a skill and an API, and the link lists with names", async () => {
  const skill = await ai.createSkill(liveDb, ENTITY, { name: "Link test skill", instructions: "Do it." }, "Tester");
  const key = await ai.createApiKey(liveDb, ENTITY, { provider: "claude", label: "Claude test", key: "sk-ant-test" }, "Tester");
  const tasks = await ai.listWorkflowTasks(liveDb);
  const task = tasks[0];
  const link = await ai.setTaskLink(liveDb, ENTITY, task.id, skill.id, key.id);
  assert.equal(link?.taskTitle, task.title);
  assert.equal(link?.skillName, "Link test skill");
  assert.equal(link?.apiKeyLabel, "Claude test");
  const removed = await ai.removeTaskLink(liveDb, ENTITY, task.id);
  assert.equal(removed, true);
  await ai.deleteSkill(liveDb, ENTITY, skill.id);
  await ai.deleteApiKey(liveDb, ENTITY, key.id);
});

liveTest("linking an unknown task, skill, or key is refused", async () => {
  const tasks = await ai.listWorkflowTasks(liveDb);
  await assert.rejects(() => ai.setTaskLink(liveDb, ENTITY, "no-such-task", "", ""), /Unknown workflow task/);
  await assert.rejects(() => ai.setTaskLink(liveDb, ENTITY, tasks[0].id, "no-such-skill", ""), /Unknown skill/);
  await assert.rejects(() => ai.setTaskLink(liveDb, ENTITY, tasks[0].id, "", "no-such-key"), /Unknown API key/);
});

// --- Live: chat grounding ----------------------------------------------------

liveTest("chat context lists the ERP catalog and the records that match the question", async () => {
  const context = await ai.buildChatContext(liveDb, "Demo admin user", { entity: ENTITY, caller: { name: "Tester", role: "Admin", entities: [ENTITY] } });
  assert.match(context, /Databases in this ERP:/);
  assert.match(context, /crm:deals/);
  assert.match(context, /Demo/i, "a seeded Demo record should match the question's keywords");
  const prompt = ai.chatbotSystemPrompt(context);
  assert.ok(prompt.includes(ai.CHATBOT_UNKNOWN));
});

liveTest("chat context says plainly when nothing matches", async () => {
  const context = await ai.buildChatContext(liveDb, "zqxwvutlpnm", { entity: ENTITY, caller: { name: "Tester", role: "Admin", entities: [ENTITY] } });
  assert.match(context, /No ERP records matched/);
});

// --- Live: backup round-trip -------------------------------------------------

liveTest("a backup round-trips skills and settings, and never carries API keys", async () => {
  const skill = await ai.createSkill(liveDb, ENTITY, { name: "Backup test skill", instructions: "Do it." }, "Tester");
  const key = await ai.createApiKey(liveDb, ENTITY, { provider: "groq", label: "Backup test key", key: "sk-backup-1234" }, "Tester");
  await ai.saveSettings(liveDb, ENTITY, { approvalMode: "act", defaultApiKeyId: key.id });

  const backup = await backupLib.exportBackup(liveDb);
  assert.ok(backup.tables.ai_skills.some((r) => r.id === skill.id), "the backup must carry the skill");
  assert.ok(
    backup.tables.ai_settings.some((r) => r.entity_id === ENTITY && r.approval_mode === "act"),
    "the backup must carry the settings"
  );
  assert.equal(backup.tables.ai_api_keys, undefined, "the backup must not carry API keys");

  // Restore into the second scratch database and prove the skill and settings arrive.
  const targetDb = await switchTo(targetUrl);
  try {
    await backupLib.restoreBackup(targetDb, backup);
    const restoredSkills = await ai.listSkills(targetDb, ENTITY);
    assert.ok(restoredSkills.some((s) => s.id === skill.id && s.name === "Backup test skill"));
    const restoredSettings = await ai.getSettings(targetDb, ENTITY);
    assert.equal(restoredSettings.approvalMode, "act");
    // The key itself did not travel: the settings row restores as
    // written (still naming the key id), but no key row exists, so
    // the owner re-enters the key after a restore.
    assert.equal(restoredSettings.defaultApiKeyId, key.id, "the settings row restores as written");
    assert.deepEqual(await ai.listApiKeys(targetDb, ENTITY), [], "no keys restore, by design");
  } finally {
    await switchTo(sourceUrl);
    liveDb = dbMod.getDb();
  }
  await ai.deleteSkill(liveDb, ENTITY, skill.id);
  await ai.deleteApiKey(liveDb, ENTITY, key.id);
  await ai.saveSettings(liveDb, ENTITY, { approvalMode: "ask", defaultApiKeyId: "", chatbotApiKeyId: "" });
});
