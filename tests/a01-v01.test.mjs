// A01 + V01 (Dec 16, 2026): explainable permissioned AI actions and
// configuration across industries. Pure decision core plus template
// structure; no provider calls, no hosted arrangement, and the
// projects/tasks records are never touched (schema only).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { register } from "node:module";

register("./ts-resolve-hooks.mjs", import.meta.url);
register("./ts-alias-hooks.mjs", import.meta.url);
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const ai = await import("../src/lib/ai-actions.ts");
const tpl = await import("../src/lib/portable-templates.ts");
const svc = await import("../src/lib/service-business-template.ts");
const agency = await import("../src/lib/agency-template.ts");
const catalog = await import("../src/lib/capability-catalog.ts");
const proc = await import("../src/lib/process-execution.ts");

const settings = (over = {}) => ({
  entityId: "Entity 1", approvalMode: "ask", defaultApiKeyId: "k1", chatbotApiKeyId: "",
  aiEnabled: true, mcpWritesEnabled: true, allowedModels: "", dailyRequestBudget: 0, ...over,
});
const keys = [
  { id: "k1", entityId: "Entity 1", provider: "chatgpt", label: "Main", model: "gpt-4o-mini" },
  { id: "k2", entityId: "Entity 1", provider: "claude", label: "Second", model: "claude-sonnet-4-5" },
  { id: "k9", entityId: "Entity 2", provider: "groq", label: "Other business", model: "llama" },
];

test("A01: two mock providers resolve per step override, no silent fallback", () => {
  const a = ai.resolveAiSelection({ entity: "Entity 1", settings: settings(), keys, purpose: "step", stepKeyId: "k1" });
  const b = ai.resolveAiSelection({ entity: "Entity 1", settings: settings(), keys, purpose: "step", stepKeyId: "k2", stepModel: "claude-sonnet-4-5" });
  assert.equal(a.paused, false); assert.equal(a.key.provider, "chatgpt");
  assert.equal(b.paused, false); assert.equal(b.key.provider, "claude");
  // Configured key gone: pause, never keys[0] or another business.
  const gone = ai.resolveAiSelection({ entity: "Entity 1", settings: settings({ defaultApiKeyId: "gone" }), keys, purpose: "step" });
  assert.equal(gone.paused, true); assert.match(gone.reason, /No other key was substituted/);
  assert.ok(gone.manualAlternative);
  const cross = ai.resolveAiSelection({ entity: "Entity 1", settings: settings(), keys, purpose: "step", stepKeyId: "k9" });
  assert.equal(cross.paused, true, "another business key is invisible");
  const off = ai.resolveAiSelection({ entity: "Entity 1", settings: settings({ aiEnabled: false }), keys, purpose: "chat" });
  assert.equal(off.paused, true); assert.match(off.reason, /turned off/);
  const model = ai.resolveAiSelection({ entity: "Entity 1", settings: settings({ allowedModels: "gpt-4o-mini" }), keys, purpose: "step", stepKeyId: "k2" });
  assert.equal(model.paused, true); assert.match(model.reason, /allowed model/);
});

test("A01: explanation envelope carries evidence, as-of, diff, redaction", () => {
  const ex = ai.buildAiExplanation({
    provider: "chatgpt", providerKeyId: "k1", model: "gpt-4o-mini", promptVersion: "skill-v2",
    entity: "Entity 1", owner: "Ada", requestedAction: "Draft quote",
    evidence: [{ dbKey: "sales:sales-orders", recordId: "SO-42", title: "Order SO-42" }],
    asOf: "2027-01-12T16:00:00Z", before: "notes", after: "draft with sk-1234567890abcdefghij inside",
  });
  assert.equal(ex.grounded, true);
  assert.equal(ex.evidence[0].recordId, "SO-42");
  assert.ok(!ex.diff.after.includes("sk-1234567890"), "secret shaped text redacted");
  const ungrounded = ai.buildAiExplanation({
    provider: "manual", model: "manual", promptVersion: "manual", entity: "Entity 1",
    owner: "Ada", requestedAction: "Answer", evidence: [], asOf: "2027-01-12T16:00:00Z",
    before: "q", after: "I don't know based on the data in the ERP.",
  });
  assert.equal(ungrounded.grounded, false);
  assert.match(ungrounded.missingEvidence[0], /no evidence/i);
});

test("A01: budget and cost estimate state assumptions, never override constraint evidence", () => {
  assert.equal(ai.checkAiBudget({ requestsUsedToday: 5, dailyRequestBudget: 5 }).ok, false);
  assert.equal(ai.checkAiBudget({ requestsUsedToday: 4, dailyRequestBudget: 5 }).ok, true);
  const est = ai.estimateAiCost({ inputTokens: 6000, outputTokens: 1500, constraintEvidenceSufficient: false });
  assert.equal(est.costUsd, null);
  assert.equal(est.canOverrideConstraintEvidence, false);
  assert.equal(est.blockedByConstraintEvidence, true);
  assert.ok(est.assumptions.length >= 3);
});

test("A01: proposal decision rechecks revoked, replay, expiry, stale, edited", () => {
  const base = {
    proposal: { entity: "Entity 1", status: "pending", expiresAt: "2027-01-13T00:00:00Z", beforeText: "notes", sourceRevision: "7" },
    reviewerEntities: ["Entity 1"], now: "2027-01-12T16:00:00Z",
  };
  assert.equal(ai.checkProposalDecision(base).ok, true);
  assert.equal(ai.checkProposalDecision({ ...base, reviewerRevoked: true }).code, "revoked");
  assert.equal(ai.checkProposalDecision({ ...base, reviewerEntities: ["Entity 2"] }).code, "cross-business");
  assert.equal(ai.checkProposalDecision({ ...base, proposal: { ...base.proposal, status: "approved" } }).code, "replayed");
  assert.equal(ai.checkProposalDecision({ ...base, now: "2027-01-14T00:00:00Z" }).code, "expired");
  assert.equal(ai.checkProposalDecision({ ...base, currentRevision: "8" }).code, "stale");
  assert.equal(ai.checkProposalDecision({ ...base, editedAfterText: "changed", reviewedAfterText: "draft" }).code, "edited");
});

test("A01: changed draft after publication keeps frozen approved skill", () => {
  const versions = [
    { version_no: 2, approved: 0, snapshot: { instructions: "New unapproved draft" }, examples: [] },
    { version_no: 1, approved: 1, snapshot: { instructions: "Approved v1" }, examples: [] },
  ];
  const pinned = proc.frozenStepSkillPrompt({ id: "s1", title: "Step", skillId: "sk1", skillVersion: 1 }, versions);
  assert.match(pinned.system, /Approved v1/);
  const approvedOnly = proc.frozenStepSkillPrompt({ id: "s1", title: "Step", skillId: "sk1" }, versions);
  assert.equal(approvedOnly.versionNo, 1);
});

test("A01: routes pause visibly, ignore client model claims, gate MCP writes", () => {
  const run = fs.readFileSync(path.join(root, "src/app/api/process-runs/route.ts"), "utf8");
  assert.ok(!run.includes("?? keys[0]"), "no silent first-key fallback");
  assert.match(run, /no approved version yet, so the AI step is paused/);
  assert.match(run, /client\s*\n?\s*\/\/ model\/cost claims are ignored|model\/cost claims are ignored/);
  const mcp = fs.readFileSync(path.join(root, "src/app/api/mcp/route.ts"), "utf8");
  assert.match(mcp, /MCP writes are turned off/);
  const mig = fs.readFileSync(path.join(root, "supabase/migrations/0040_ai_explainable.sql"), "utf8");
  assert.match(mig, /evidence_json/);
  assert.ok(!/api_key\s+TEXT|secret/i.test(mig.replace(/--.*$/gm, "")), "no key values in migration");
});

test("V01: both reference configurations validate, structure only", () => {
  for (const t of [svc.SERVICE_BUSINESS_TEMPLATE, agency.AGENCY_TEMPLATE]) {
    const checked = tpl.validateTemplate(JSON.parse(JSON.stringify(t)));
    assert.equal(checked.ok, true, t.id + ": " + (checked.errors || []).join("; "));
    assert.equal(tpl.findCredentialKey(t), null, t.id);
    assert.equal(tpl.findSecretValue(t), null, t.id);
    const json = JSON.stringify(t);
    assert.ok(!json.includes("@co:") && !json.includes("@sb:"), t.id + " carries no record markers");
    for (const row of t.setupRows) assert.ok(tpl.SETUP_ROW_DBS.includes(row.dbKey), t.id + " setup rows allowlisted");
    assert.ok((t.websitePostTypes || []).length >= 1, t.id + " post type");
    assert.ok((t.widgetBindings || []).length >= 1, t.id + " widget binding");
    // Projects and tasks: schema may travel, records never do.
    assert.ok(t.schemas.databases.some((d) => d.key === "projects:tasks"), t.id + " tasks schema");
  }
  assert.deepEqual(svc.BUILTIN_TEMPLATES.map((t) => t.id), ["service-business", "agency"]);
  // Agency two-way relation pair.
  const cols = agency.AGENCY_TEMPLATE.schemas.customCols;
  const fwd = cols.find((c) => c.colId === "ag-project");
  const back = cols.find((c) => c.colId === "ag-deliverables");
  assert.equal(fwd.type, "relation"); assert.equal(back.type, "relation");
  assert.match(JSON.stringify(fwd.options), /twoWay/);
  assert.equal(fwd.target, "projects:projects");
  assert.equal(back.target, "custom:agency-deliverables");
  // Roles carry no occupants.
  for (const row of agency.AGENCY_TEMPLATE.setupRows.filter((r) => r.dbKey === "users:roles-and-permissions")) {
    assert.equal(row.cells[2], "0");
  }
});

test("V01: public post type and widget binding validation fails closed", () => {
  const bad = JSON.parse(JSON.stringify(agency.AGENCY_TEMPLATE));
  bad.websitePostTypes = [{ id: "x", label: "Employees", dbKey: "hr:employees", slugPattern: "/people/:slug", public: true }];
  assert.equal(tpl.validateTemplate(bad).ok, false);
  const bad2 = JSON.parse(JSON.stringify(agency.AGENCY_TEMPLATE));
  bad2.widgetBindings = [{ id: "x", label: "Pay", sourceDbKey: "custom:agency-retainers", allowedFields: ["Rate"], operations: ["issue-payment"] }];
  assert.equal(tpl.validateTemplate(bad2).ok, false);
});

test("V01: capability catalog separates loadable from future research", () => {
  const modules = JSON.parse(fs.readFileSync(path.join(root, "seed-data/modules.json"), "utf8"));
  assert.deepEqual(
    catalog.CAPABILITY_CATALOG.map((c) => c.moduleId).sort(),
    modules.map((m) => m.id).sort(),
    "every shipped module mapped"
  );
  for (const c of catalog.CAPABILITY_CATALOG) {
    assert.ok(c.owner && c.dataFootprint && c.uiProof && c.backupCoverage, c.moduleId);
    assert.ok(c.permissionTests.length >= 1, c.moduleId);
    for (const t of c.permissionTests) assert.ok(fs.existsSync(path.join(root, t)), t);
  }
  assert.deepEqual(catalog.LOADABLE_CONFIGURATIONS.map((c) => c.templateId), ["service-business", "agency"]);
  for (const name of catalog.FUTURE_INDUSTRY_RESEARCH) {
    assert.ok(!catalog.LOADABLE_CONFIGURATIONS.some((c) => c.industry === name), name + " is research only");
  }
});
