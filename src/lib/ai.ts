// AI section data layer (Dec 10, 2026, AI section batch 1).
//
// The AI tab (Skills, MCP, APIs, plus the chatbot) keeps its data in
// four tables from migration 0006_ai_section.sql, not in seed
// databases, so the seed baselines never move and API keys never
// appear in the generic database UI or in a seed file:
//
//   ai_skills     - skills the business writes: the recipe for one
//                   workflow task (instructions, examples, context,
//                   memory, tools).
//   ai_api_keys   - connected AI subscriptions and APIs, one row per
//                   provider. The key is stored encrypted (see
//                   src/lib/ai-crypto.ts); only the last four characters
//                   are stored in plain text for display. A key value
//                   is never returned by any function in this file that
//                   lists keys, never logged, and never written to an
//                   audit entry.
//   ai_settings   - one row per company (entity): approval mode, the
//                   default API for tasks, the AI that powers the
//                   chatbot, and whether the MCP server answers.
//   ai_task_links - which skill and which API a workflow task uses.
//                   One row per task per company.
//
// Providers: the company connects whichever AI they use, and picks
// which one powers each task and the chatbot. Actus must know the
// provider because each provider's API speaks a different format:
// ChatGPT and Groq take OpenAI-style chat completions, Claude takes
// its own messages format, and Flo has no Actus-known endpoint yet
// (see FLO below). The provider picker is what lets Actus talk to
// each one correctly; the user just picks from the list and pastes
// the key.
//
// The chatbot answers only from business information in the ERP and
// nothing else. Its context is built from the same read functions the
// MCP server uses (src/lib/mcp-tools.ts): a catalog of the ERP's
// databases plus the records that match the question's keywords. When
// the ERP data does not cover the question, the chatbot says it does
// not know based on the data in the ERP. It never guesses.
//
// This batch is read-only for the AI: the chatbot reads and answers,
// and the MCP server stays read-only. There is no execution engine
// here (AI running workflow steps) and no MCP write tools; those are
// later builds, tied to the per-company approval setting recorded
// here (approval_mode: "ask" means ask first, "act" means act and
// log). The setting changes no behavior yet.

import crypto from "node:crypto";
import { decryptApiKey, encryptApiKey } from "./ai-crypto";
import type { ActusDb } from "./db";
import { listDatabases, loadCatalog, searchRecords, type ReadScope } from "./mcp-tools";
import { getDbRows } from "./saved-search";
import { logAuditEvent } from "./audit";

// ---------------------------------------------------------------------------
// Providers
// ---------------------------------------------------------------------------

export type AiProviderId = "chatgpt" | "claude" | "groq" | "flo";

export type AiProvider = {
  id: AiProviderId;
  label: string;
  // What the provider is, in one plain line for the APIs tab.
  blurb: string;
  // Chat completions URL, or null when Actus has no endpoint for it.
  chatUrl: string | null;
  // URL a connection test calls, or null when there is nothing to test.
  modelsUrl: string | null;
  defaultModel: string;
};

export const AI_PROVIDERS: AiProvider[] = [
  {
    id: "chatgpt",
    label: "ChatGPT",
    blurb: "OpenAI. Uses your OpenAI API key.",
    chatUrl: "https://api.openai.com/v1/chat/completions",
    modelsUrl: "https://api.openai.com/v1/models",
    defaultModel: "gpt-4o-mini",
  },
  {
    id: "claude",
    label: "Claude",
    blurb: "Anthropic. Uses your Anthropic API key.",
    chatUrl: "https://api.anthropic.com/v1/messages",
    modelsUrl: "https://api.anthropic.com/v1/models",
    defaultModel: "claude-sonnet-4-5",
  },
  {
    id: "groq",
    label: "Groq",
    blurb: "Groq. Fast inference, OpenAI-style API. Uses your Groq API key.",
    chatUrl: "https://api.groq.com/openai/v1/chat/completions",
    modelsUrl: "https://api.groq.com/openai/v1/models",
    defaultModel: "llama-3.3-70b-versatile",
  },
  {
    id: "flo",
    label: "Flo",
    blurb:
      "Flo, the BPI diagnostic AI. Actus has no Flo API endpoint yet, so a Flo key alone cannot answer chats. Add an endpoint below when one is available and Actus will call it like an OpenAI-style chat API.",
    chatUrl: null,
    modelsUrl: null,
    defaultModel: "",
  },
];

export function aiProvider(id: string): AiProvider | undefined {
  return AI_PROVIDERS.find((p) => p.id === id);
}

export function isAiProviderId(id: string): id is AiProviderId {
  return AI_PROVIDERS.some((p) => p.id === id);
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type AiSkill = {
  id: string;
  entityId: string;
  name: string;
  instructions: string;
  examples: string;
  contextNotes: string;
  memoryNotes: string;
  tools: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
};

export type AiSkillInput = {
  name: string;
  instructions?: string;
  examples?: string;
  contextNotes?: string;
  memoryNotes?: string;
  tools?: string;
};

// The public view of an API key: everything except the key itself.
// The key value never leaves the server except in memory, on the way
// to the provider.
export type AiApiKeyPublic = {
  id: string;
  entityId: string;
  provider: AiProviderId;
  providerLabel: string;
  label: string;
  model: string;
  endpoint: string;
  keyLast4: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
};

export type AiApiKeyInput = {
  provider: AiProviderId;
  label?: string;
  model?: string;
  endpoint?: string;
  key: string;
};

export type ApprovalMode = "ask" | "act";

export type AiSettings = {
  entityId: string;
  approvalMode: ApprovalMode;
  defaultApiKeyId: string;
  chatbotApiKeyId: string;
  mcpEnabled: boolean;
  // A01: AI and MCP writes switch off independently (recovery), the
  // business may allowlist models, and cap daily AI requests.
  aiEnabled: boolean;
  mcpWritesEnabled: boolean;
  allowedModels: string;
  dailyRequestBudget: number;
  // Dec 18, 2026 collect item 3: the floating chatbot widget
  // switch. Default on. When on, the button renders even with no
  // AI key connected or AI turned off, and its panel explains
  // where to connect one (Dec 19, 2026 audit item 5). An admin
  // can turn it off company-wide.
  chatWidgetEnabled: boolean;
  updatedAt: string;
};

export type AiTaskLink = {
  id: string;
  entityId: string;
  taskId: string;
  taskTitle: string;
  skillId: string;
  skillName: string;
  apiKeyId: string;
  apiKeyLabel: string;
  updatedAt: string;
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function newId(prefix: string): string {
  return prefix + "-" + crypto.randomBytes(8).toString("hex");
}

function text(value: unknown): string {
  return value == null ? "" : String(value);
}

function isMissingTableError(err: unknown): boolean {
  const e = err as { code?: string; message?: string };
  if (e?.code === "42P01") return true;
  return /relation .* does not exist|no such table/i.test(e?.message ?? "");
}

/** The company for a request: the requested entity when the signed-in user has access to it, else their default. */
export function resolveEntity(
  session: { entities: string[]; defaultEntity: string },
  requested: string | null | undefined
): string {
  if (requested && session.entities.includes(requested)) return requested;
  return session.defaultEntity;
}

// The AI tables arrive with migration 0006. An install that has not
// run it yet gets a plain instruction instead of a database error.
export function aiTableError(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  if (/relation .* does not exist|no such table/i.test(message) || (err as { code?: string })?.code === "42P01") {
    return "The AI tables are not set up yet. Run `npm run db:migrate`, then try again.";
  }
  return message;
}

/** Audit trail entry for an AI settings change. Keys and key values never appear here. */
export async function logAiEvent(
  db: ActusDb,
  actor: string,
  detail: string,
  entity: string
): Promise<void> {
  await logAuditEvent(db, {
    detail,
    dbKey: "reporting:ai-assistant",
    dbLabel: "AI assistant",
    actor,
    entity,
  });
}

function skillFromRow(row: Record<string, unknown>): AiSkill {
  return {
    id: text(row.id),
    entityId: text(row.entity_id),
    name: text(row.name),
    instructions: text(row.instructions),
    examples: text(row.examples),
    contextNotes: text(row.context_notes),
    memoryNotes: text(row.memory_notes),
    tools: text(row.tools),
    createdBy: text(row.created_by),
    createdAt: text(row.created_at),
    updatedAt: text(row.updated_at),
  };
}

function keyPublicFromRow(row: Record<string, unknown>): AiApiKeyPublic {
  const provider = aiProvider(text(row.provider));
  return {
    id: text(row.id),
    entityId: text(row.entity_id),
    provider: (provider?.id ?? "chatgpt") as AiProviderId,
    providerLabel: provider?.label ?? text(row.provider),
    label: text(row.label),
    model: text(row.model),
    endpoint: text(row.endpoint),
    keyLast4: text(row.key_last4),
    createdBy: text(row.created_by),
    createdAt: text(row.created_at),
    updatedAt: text(row.updated_at),
  };
}

// ---------------------------------------------------------------------------
// Skills
// ---------------------------------------------------------------------------

export async function listSkills(db: ActusDb, entityId: string): Promise<AiSkill[]> {
  let rows: Record<string, unknown>[];
  try {
    rows = (await db
      .prepare("SELECT * FROM ai_skills WHERE entity_id = ? ORDER BY name")
      .all(entityId)) as Record<string, unknown>[];
  } catch (err) {
    if (isMissingTableError(err)) return [];
    throw err;
  }
  return rows.map(skillFromRow);
}

export async function getSkill(db: ActusDb, entityId: string, id: string): Promise<AiSkill | null> {
  const row = (await db
    .prepare("SELECT * FROM ai_skills WHERE entity_id = ? AND id = ?")
    .get(entityId, id)) as Record<string, unknown> | undefined;
  return row ? skillFromRow(row) : null;
}

export async function createSkill(
  db: ActusDb,
  entityId: string,
  input: AiSkillInput,
  createdBy: string
): Promise<AiSkill> {
  const name = (input.name ?? "").trim();
  if (!name) throw new Error("A skill needs a name.");
  const skill: AiSkill = {
    id: newId("sk"),
    entityId,
    name,
    instructions: input.instructions ?? "",
    examples: input.examples ?? "",
    contextNotes: input.contextNotes ?? "",
    memoryNotes: input.memoryNotes ?? "",
    tools: input.tools ?? "",
    createdBy,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  await db
    .prepare(
      "INSERT INTO ai_skills (id, entity_id, name, instructions, examples, context_notes, memory_notes, tools, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
    )
    .run(
      skill.id,
      entityId,
      skill.name,
      skill.instructions,
      skill.examples,
      skill.contextNotes,
      skill.memoryNotes,
      skill.tools,
      skill.createdBy,
      skill.createdAt,
      skill.updatedAt
    );
  return skill;
}

export async function updateSkill(
  db: ActusDb,
  entityId: string,
  id: string,
  input: AiSkillInput
): Promise<AiSkill | null> {
  const existing = await getSkill(db, entityId, id);
  if (!existing) return null;
  const name = (input.name ?? existing.name).trim();
  if (!name) throw new Error("A skill needs a name.");
  const updated: AiSkill = {
    ...existing,
    name,
    instructions: input.instructions ?? existing.instructions,
    examples: input.examples ?? existing.examples,
    contextNotes: input.contextNotes ?? existing.contextNotes,
    memoryNotes: input.memoryNotes ?? existing.memoryNotes,
    tools: input.tools ?? existing.tools,
    updatedAt: new Date().toISOString(),
  };
  await db
    .prepare(
      "UPDATE ai_skills SET name = ?, instructions = ?, examples = ?, context_notes = ?, memory_notes = ?, tools = ?, updated_at = ? WHERE entity_id = ? AND id = ?"
    )
    .run(
      updated.name,
      updated.instructions,
      updated.examples,
      updated.contextNotes,
      updated.memoryNotes,
      updated.tools,
      updated.updatedAt,
      entityId,
      id
    );
  return updated;
}

export async function deleteSkill(db: ActusDb, entityId: string, id: string): Promise<boolean> {
  const result = await db
    .prepare("DELETE FROM ai_skills WHERE entity_id = ? AND id = ?")
    .run(entityId, id);
  // A task linked to a deleted skill keeps its API choice if it has one;
  // a link left pointing at nothing is removed, so no task points at a
  // missing skill and no empty link row lingers.
  await db.prepare("UPDATE ai_task_links SET skill_id = '' WHERE entity_id = ? AND skill_id = ?").run(entityId, id);
  await db.prepare("DELETE FROM ai_task_links WHERE entity_id = ? AND skill_id = '' AND api_key_id = ''").run(entityId);
  return result.changes > 0;
}

// ---------------------------------------------------------------------------
// API keys
// ---------------------------------------------------------------------------

export async function listApiKeys(db: ActusDb, entityId: string): Promise<AiApiKeyPublic[]> {
  let rows: Record<string, unknown>[];
  try {
    rows = (await db
      .prepare("SELECT * FROM ai_api_keys WHERE entity_id = ? ORDER BY provider, label")
      .all(entityId)) as Record<string, unknown>[];
  } catch (err) {
    if (isMissingTableError(err)) return [];
    throw err;
  }
  return rows.map(keyPublicFromRow);
}

export async function getApiKeyPublic(
  db: ActusDb,
  entityId: string,
  id: string
): Promise<AiApiKeyPublic | null> {
  const row = (await db
    .prepare("SELECT * FROM ai_api_keys WHERE entity_id = ? AND id = ?")
    .get(entityId, id)) as Record<string, unknown> | undefined;
  return row ? keyPublicFromRow(row) : null;
}

/** The decrypted key for a stored API key, for calling the provider. Server-side only; never returned to the browser. */
export async function getDecryptedApiKey(
  db: ActusDb,
  entityId: string,
  id: string
): Promise<{ key: AiApiKeyPublic; secret: string } | null> {
  const row = (await db
    .prepare("SELECT * FROM ai_api_keys WHERE entity_id = ? AND id = ?")
    .get(entityId, id)) as Record<string, unknown> | undefined;
  if (!row) return null;
  return { key: keyPublicFromRow(row), secret: decryptApiKey(text(row.encrypted_key)) };
}

export async function createApiKey(
  db: ActusDb,
  entityId: string,
  input: AiApiKeyInput,
  createdBy: string
): Promise<AiApiKeyPublic> {
  const provider = aiProvider(input.provider);
  if (!provider) throw new Error("Unknown AI provider: " + input.provider);
  const key = (input.key ?? "").trim();
  if (!key) throw new Error("Paste the API key for " + provider.label + ".");
  const model = (input.model ?? "").trim() || provider.defaultModel;
  const endpoint = (input.endpoint ?? "").trim();
  const now = new Date().toISOString();
  const row = {
    id: newId("aikey"),
    entityId,
    provider: provider.id,
    label: (input.label ?? "").trim() || provider.label,
    model,
    endpoint,
    encrypted_key: encryptApiKey(key),
    key_last4: key.slice(-4),
    created_by: createdBy,
    created_at: now,
    updated_at: now,
  };
  await db
    .prepare(
      "INSERT INTO ai_api_keys (id, entity_id, provider, label, model, endpoint, encrypted_key, key_last4, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
    )
    .run(
      row.id,
      row.entityId,
      row.provider,
      row.label,
      row.model,
      row.endpoint,
      row.encrypted_key,
      row.key_last4,
      row.created_by,
      row.created_at,
      row.updated_at
    );
  return keyPublicFromRow(row as unknown as Record<string, unknown>);
}

export async function updateApiKey(
  db: ActusDb,
  entityId: string,
  id: string,
  input: { label?: string; model?: string; endpoint?: string; key?: string }
): Promise<AiApiKeyPublic | null> {
  const existing = await getApiKeyPublic(db, entityId, id);
  if (!existing) return null;
  const label = (input.label ?? existing.label).trim() || existing.label;
  const model = (input.model ?? existing.model).trim() || existing.model;
  const endpoint = (input.endpoint ?? existing.endpoint).trim();
  const now = new Date().toISOString();
  if (input.key !== undefined && input.key.trim() !== "") {
    const secret = input.key.trim();
    await db
      .prepare(
        "UPDATE ai_api_keys SET label = ?, model = ?, endpoint = ?, encrypted_key = ?, key_last4 = ?, updated_at = ? WHERE entity_id = ? AND id = ?"
      )
      .run(label, model, endpoint, encryptApiKey(secret), secret.slice(-4), now, entityId, id);
  } else {
    await db
      .prepare("UPDATE ai_api_keys SET label = ?, model = ?, endpoint = ?, updated_at = ? WHERE entity_id = ? AND id = ?")
      .run(label, model, endpoint, now, entityId, id);
  }
  return getApiKeyPublic(db, entityId, id);
}

export async function deleteApiKey(db: ActusDb, entityId: string, id: string): Promise<boolean> {
  const result = await db.prepare("DELETE FROM ai_api_keys WHERE entity_id = ? AND id = ?").run(entityId, id);
  // Tasks and settings that pointed at the deleted key fall back to
  // empty, so nothing keeps referencing a key that is gone. A task link
  // left pointing at nothing is removed.
  await db.prepare("UPDATE ai_task_links SET api_key_id = '' WHERE entity_id = ? AND api_key_id = ?").run(entityId, id);
  await db.prepare("DELETE FROM ai_task_links WHERE entity_id = ? AND skill_id = '' AND api_key_id = ''").run(entityId);
  await db.prepare("UPDATE ai_settings SET default_api_key_id = '' WHERE entity_id = ? AND default_api_key_id = ?").run(entityId, id);
  await db.prepare("UPDATE ai_settings SET chatbot_api_key_id = '' WHERE entity_id = ? AND chatbot_api_key_id = ?").run(entityId, id);
  return result.changes > 0;
}

// ---------------------------------------------------------------------------
// Settings (per company)
// ---------------------------------------------------------------------------

export function defaultSettings(entityId: string): AiSettings {
  return {
    entityId,
    approvalMode: "ask",
    defaultApiKeyId: "",
    chatbotApiKeyId: "",
    mcpEnabled: false,
    aiEnabled: true,
    mcpWritesEnabled: true,
    allowedModels: "",
    dailyRequestBudget: 0,
    chatWidgetEnabled: true,
    updatedAt: "",
  };
}

export async function getSettings(db: ActusDb, entityId: string): Promise<AiSettings> {
  let row: Record<string, unknown> | undefined;
  try {
    row = (await db.prepare("SELECT * FROM ai_settings WHERE entity_id = ?").get(entityId)) as
      | Record<string, unknown>
      | undefined;
  } catch (err) {
    if (isMissingTableError(err)) return defaultSettings(entityId);
    throw err;
  }
  if (!row) return defaultSettings(entityId);
  return {
    entityId: text(row.entity_id),
    approvalMode: text(row.approval_mode) === "act" ? "act" : "ask",
    defaultApiKeyId: text(row.default_api_key_id),
    chatbotApiKeyId: text(row.chatbot_api_key_id),
    mcpEnabled: row.mcp_enabled !== false && row.mcp_enabled !== 0 && text(row.mcp_enabled) !== "false",
    // Pre-0039 rows have no columns: AI on, MCP writes on, no caps,
    // which preserves the behavior those installs already had.
    aiEnabled: row.ai_enabled === undefined ? true : row.ai_enabled !== false && row.ai_enabled !== 0 && text(row.ai_enabled) !== "false",
    mcpWritesEnabled: row.mcp_writes_enabled === undefined ? true : row.mcp_writes_enabled !== false && row.mcp_writes_enabled !== 0 && text(row.mcp_writes_enabled) !== "false",
    allowedModels: text(row.allowed_models),
    dailyRequestBudget: Math.max(0, Number(row.daily_request_budget) || 0),
    // Pre-0043 rows have no column: widget on, matching the
    // migration default once it applies.
    chatWidgetEnabled: row.chat_widget_enabled === undefined ? true : row.chat_widget_enabled !== false && row.chat_widget_enabled !== 0 && text(row.chat_widget_enabled) !== "false",
    updatedAt: text(row.updated_at),
  };
}

export async function saveSettings(
  db: ActusDb,
  entityId: string,
  input: {
    approvalMode?: string;
    defaultApiKeyId?: string;
    chatbotApiKeyId?: string;
    mcpEnabled?: boolean;
    aiEnabled?: boolean;
    mcpWritesEnabled?: boolean;
    allowedModels?: string;
    dailyRequestBudget?: number;
    chatWidgetEnabled?: boolean;
  }
): Promise<AiSettings> {
  const current = await getSettings(db, entityId);
  const next: AiSettings = {
    entityId,
    approvalMode: input.approvalMode === "act" ? "act" : input.approvalMode === "ask" ? "ask" : current.approvalMode,
    defaultApiKeyId: input.defaultApiKeyId ?? current.defaultApiKeyId,
    chatbotApiKeyId: input.chatbotApiKeyId ?? current.chatbotApiKeyId,
    mcpEnabled: input.mcpEnabled ?? current.mcpEnabled,
    aiEnabled: input.aiEnabled ?? current.aiEnabled,
    mcpWritesEnabled: input.mcpWritesEnabled ?? current.mcpWritesEnabled,
    allowedModels: input.allowedModels ?? current.allowedModels,
    dailyRequestBudget: input.dailyRequestBudget === undefined ? current.dailyRequestBudget : Math.max(0, Math.floor(input.dailyRequestBudget) || 0),
    chatWidgetEnabled: input.chatWidgetEnabled ?? current.chatWidgetEnabled,
    updatedAt: new Date().toISOString(),
  };
  try {
    await db
      .prepare(
        "INSERT INTO ai_settings (entity_id, approval_mode, default_api_key_id, chatbot_api_key_id, mcp_enabled, ai_enabled, mcp_writes_enabled, allowed_models, daily_request_budget, chat_widget_enabled, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) " +
          "ON CONFLICT(entity_id) DO UPDATE SET approval_mode = excluded.approval_mode, default_api_key_id = excluded.default_api_key_id, chatbot_api_key_id = excluded.chatbot_api_key_id, mcp_enabled = excluded.mcp_enabled, ai_enabled = excluded.ai_enabled, mcp_writes_enabled = excluded.mcp_writes_enabled, allowed_models = excluded.allowed_models, daily_request_budget = excluded.daily_request_budget, chat_widget_enabled = excluded.chat_widget_enabled, updated_at = excluded.updated_at"
      )
      .run(next.entityId, next.approvalMode, next.defaultApiKeyId, next.chatbotApiKeyId, next.mcpEnabled ? 1 : 0, next.aiEnabled ? 1 : 0, next.mcpWritesEnabled ? 1 : 0, next.allowedModels, next.dailyRequestBudget, next.chatWidgetEnabled ? 1 : 0, next.updatedAt);
  } catch (err) {
    // Pre-0039 install: save the columns that exist; the A01 fields
    // take effect once the migration is applied.
    if (!/ai_enabled|mcp_writes_enabled|allowed_models|daily_request_budget|chat_widget_enabled|column .* does not exist/i.test(err instanceof Error ? err.message : String(err))) throw err;
    try {
      // Pre-0043 install: keep the A01 fields, drop only the
      // widget switch until the migration applies.
      await db
        .prepare(
          "INSERT INTO ai_settings (entity_id, approval_mode, default_api_key_id, chatbot_api_key_id, mcp_enabled, ai_enabled, mcp_writes_enabled, allowed_models, daily_request_budget, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) " +
            "ON CONFLICT(entity_id) DO UPDATE SET approval_mode = excluded.approval_mode, default_api_key_id = excluded.default_api_key_id, chatbot_api_key_id = excluded.chatbot_api_key_id, mcp_enabled = excluded.mcp_enabled, ai_enabled = excluded.ai_enabled, mcp_writes_enabled = excluded.mcp_writes_enabled, allowed_models = excluded.allowed_models, daily_request_budget = excluded.daily_request_budget, updated_at = excluded.updated_at"
        )
        .run(next.entityId, next.approvalMode, next.defaultApiKeyId, next.chatbotApiKeyId, next.mcpEnabled ? 1 : 0, next.aiEnabled ? 1 : 0, next.mcpWritesEnabled ? 1 : 0, next.allowedModels, next.dailyRequestBudget, next.updatedAt);
    } catch (fallbackErr) {
      if (!/ai_enabled|mcp_writes_enabled|allowed_models|daily_request_budget|column .* does not exist/i.test(fallbackErr instanceof Error ? fallbackErr.message : String(fallbackErr))) throw fallbackErr;
      await db
        .prepare(
          "INSERT INTO ai_settings (entity_id, approval_mode, default_api_key_id, chatbot_api_key_id, mcp_enabled, updated_at) VALUES (?, ?, ?, ?, ?, ?) " +
            "ON CONFLICT(entity_id) DO UPDATE SET approval_mode = excluded.approval_mode, default_api_key_id = excluded.default_api_key_id, chatbot_api_key_id = excluded.chatbot_api_key_id, mcp_enabled = excluded.mcp_enabled, updated_at = excluded.updated_at"
        )
        .run(next.entityId, next.approvalMode, next.defaultApiKeyId, next.chatbotApiKeyId, next.mcpEnabled ? 1 : 0, next.updatedAt);
    }
  }
  return next;
}

/** Whether the MCP server answers for a company. Disabled by default (Batch A P0): no settings row means off; an admin turns it on per business. */
export async function isMcpEnabled(db: ActusDb, entityId: string): Promise<boolean> {
  const settings = await getSettings(db, entityId);
  return settings.mcpEnabled;
}

/** A01 recovery switch: MCP writes off leaves MCP reads and the
 *  workflow itself available. */
export async function isMcpWritesEnabled(db: ActusDb, entityId: string): Promise<boolean> {
  const settings = await getSettings(db, entityId);
  return settings.mcpWritesEnabled;
}

/** Record one AI request in the budget ledger (migration 0042).
 *  Chat calls land here; workflow step runs already land in
 *  ai_step_proposals, so they are not recorded twice. Only the
 *  business, kind, provider, provider key id (a reference, never
 *  a key value), model, actor, and time are stored: no prompt, no
 *  reply, no secret. A pre-0042 install reads as not recorded and
 *  chat keeps working until the Doctor applies the migration;
 *  any other failure throws so the budget cannot be bypassed by
 *  a silently failing ledger. */
export async function recordAiRequest(
  db: ActusDb,
  input: {
    entity: string; kind: string; provider?: string;
    providerKeyId?: string; model?: string; actor?: string; at?: Date;
  }
): Promise<boolean> {
  try {
    await db.prepare(
      "INSERT INTO ai_request_log (id, entity, kind, provider, provider_key_id, model, actor, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
    ).run(
      newId("air"), input.entity, input.kind || "chat",
      input.provider ?? "", input.providerKeyId ?? "",
      input.model ?? "", input.actor ?? "",
      (input.at ?? new Date()).toISOString()
    );
    return true;
  } catch (err) {
    if (isMissingTableError(err)) return false;
    throw err;
  }
}

/** AI requests recorded today for one business: workflow step
 *  proposals plus recorded chat requests, so the daily budget
 *  covers both. Each ledger is counted on its own, so a missing
 *  table on a pre-migration install counts as zero for that
 *  ledger instead of hiding the other. */
export async function aiRequestsToday(db: ActusDb, entityId: string, at = new Date()): Promise<number> {
  const day = at.toISOString().slice(0, 10) + "%";
  let total = 0;
  for (const table of ["ai_step_proposals", "ai_request_log"]) {
    try {
      const row = (await db.prepare(
        `SELECT COUNT(*) AS n FROM ${table} WHERE entity = ? AND created_at LIKE ?`
      ).get(entityId, day)) as { n: number } | undefined;
      total += Number(row?.n) || 0;
    } catch { /* pre-migration ledger counts as zero */ }
  }
  return total;
}

// ---------------------------------------------------------------------------
// Task links (which skill and which API a workflow task uses)
// ---------------------------------------------------------------------------

export type WorkflowTaskSummary = { id: string; title: string };

export async function listWorkflowTasks(db: ActusDb): Promise<WorkflowTaskSummary[]> {
  const data = await getDbRows(db, "projects:tasks");
  if (!data) return [];
  const titleCol = data.cols[0];
  return data.rows.map((r) => ({
    id: r.id,
    title: String(r.values[titleCol?.id ?? ""] ?? r.id),
  }));
}

export async function listTaskLinks(db: ActusDb, entityId: string): Promise<AiTaskLink[]> {
  let rows: Record<string, unknown>[];
  try {
    rows = (await db
      .prepare("SELECT * FROM ai_task_links WHERE entity_id = ? ORDER BY task_id")
      .all(entityId)) as Record<string, unknown>[];
  } catch (err) {
    if (isMissingTableError(err)) return [];
    throw err;
  }
  const tasks = await listWorkflowTasks(db);
  const titles = new Map(tasks.map((t) => [t.id, t.title]));
  const skills = new Map((await listSkills(db, entityId)).map((s) => [s.id, s.name]));
  const keys = new Map((await listApiKeys(db, entityId)).map((k) => [k.id, k.label]));
  return rows.map((r) => ({
    id: text(r.id),
    entityId: text(r.entity_id),
    taskId: text(r.task_id),
    taskTitle: titles.get(text(r.task_id)) ?? text(r.task_id),
    skillId: text(r.skill_id),
    skillName: skills.get(text(r.skill_id)) ?? "",
    apiKeyId: text(r.api_key_id),
    apiKeyLabel: keys.get(text(r.api_key_id)) ?? "",
    updatedAt: text(r.updated_at),
  }));
}

export async function setTaskLink(
  db: ActusDb,
  entityId: string,
  taskId: string,
  skillId: string,
  apiKeyId: string
): Promise<AiTaskLink | null> {
  const tasks = await listWorkflowTasks(db);
  if (!tasks.some((t) => t.id === taskId)) throw new Error("Unknown workflow task: " + taskId);
  if (skillId !== "") {
    const skill = await getSkill(db, entityId, skillId);
    if (!skill) throw new Error("Unknown skill: " + skillId);
  }
  if (apiKeyId !== "") {
    const key = await getApiKeyPublic(db, entityId, apiKeyId);
    if (!key) throw new Error("Unknown API key: " + apiKeyId);
  }
  const now = new Date().toISOString();
  const existing = (await db
    .prepare("SELECT id FROM ai_task_links WHERE entity_id = ? AND task_id = ?")
    .get(entityId, taskId)) as { id: string } | undefined;
  const id = existing?.id ?? newId("atl");
  await db
    .prepare(
      "INSERT INTO ai_task_links (id, entity_id, task_id, skill_id, api_key_id, updated_at) VALUES (?, ?, ?, ?, ?, ?) " +
        "ON CONFLICT(entity_id, task_id) DO UPDATE SET skill_id = excluded.skill_id, api_key_id = excluded.api_key_id, updated_at = excluded.updated_at"
    )
    .run(id, entityId, taskId, skillId, apiKeyId, now);
  const links = await listTaskLinks(db, entityId);
  return links.find((l) => l.taskId === taskId) ?? null;
}

export async function removeTaskLink(db: ActusDb, entityId: string, taskId: string): Promise<boolean> {
  const result = await db
    .prepare("DELETE FROM ai_task_links WHERE entity_id = ? AND task_id = ?")
    .run(entityId, taskId);
  return result.changes > 0;
}

// ---------------------------------------------------------------------------
// Provider calls (chat + connection test)
// ---------------------------------------------------------------------------

export type AiChatMessage = { role: "system" | "user" | "assistant"; content: string };

async function callOpenAiCompatible(
  url: string,
  key: string,
  model: string,
  messages: AiChatMessage[]
): Promise<string> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + key },
    body: JSON.stringify({ model, messages }),
    signal: AbortSignal.timeout(60000),
  });
  const body = (await res.json().catch(() => null)) as {
    choices?: { message?: { content?: string } }[];
    error?: { message?: string };
  } | null;
  if (!res.ok) throw new Error(body?.error?.message ?? `Provider refused the request (HTTP ${res.status}).`);
  const textOut = body?.choices?.[0]?.message?.content ?? "";
  if (!textOut) throw new Error("The provider answered with no text.");
  return textOut;
}

async function callClaude(key: string, model: string, messages: AiChatMessage[]): Promise<string> {
  const system = messages.filter((m) => m.role === "system").map((m) => m.content).join("\n\n");
  const rest = messages.filter((m) => m.role !== "system");
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": key,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({ model, max_tokens: 2048, system: system || undefined, messages: rest }),
    signal: AbortSignal.timeout(60000),
  });
  const body = (await res.json().catch(() => null)) as {
    content?: { type?: string; text?: string }[];
    error?: { message?: string };
  } | null;
  if (!res.ok) throw new Error(body?.error?.message ?? `Claude refused the request (HTTP ${res.status}).`);
  const textOut = (body?.content ?? []).filter((c) => c.type === "text").map((c) => c.text ?? "").join("");
  if (!textOut) throw new Error("Claude answered with no text.");
  return textOut;
}

/**
 * Ask a connected provider. Flo has no Actus-known endpoint: when the
 * stored endpoint is empty the caller gets a plain explanation of
 * what is still needed instead of a failed network call. Nothing
 * here invents an endpoint.
 */
export async function chatWithProvider(
  provider: AiProvider,
  keyRecord: AiApiKeyPublic,
  secret: string,
  messages: AiChatMessage[]
): Promise<string> {
  if (provider.id === "flo") {
    const endpoint = (keyRecord.endpoint || "").trim();
    if (!endpoint) {
      return (
        "Flo is not connected yet. Actus needs the Flo API endpoint and key before it can answer chats. " +
        "Add the endpoint on the Flo key in the APIs tab, then try again."
      );
    }
    const model = (keyRecord.model || "").trim();
    if (!model) throw new Error("Add a model name to the Flo key in the APIs tab, then try again.");
    return callOpenAiCompatible(endpoint, secret, model, messages);
  }
  if (provider.id === "claude") {
    return callClaude(secret, keyRecord.model || provider.defaultModel, messages);
  }
  const url = provider.chatUrl;
  if (!url) throw new Error(provider.label + " has no chat endpoint configured.");
  return callOpenAiCompatible(url, secret, keyRecord.model || provider.defaultModel, messages);
}

/** Test that a stored key reaches its provider. Flo without an endpoint reports what it still needs. */
export async function testProviderConnection(
  provider: AiProvider,
  keyRecord: AiApiKeyPublic,
  secret: string
): Promise<{ ok: boolean; detail: string }> {
  if (provider.id === "flo") {
    if (!(keyRecord.endpoint || "").trim()) {
      return { ok: false, detail: "Flo needs an API endpoint before it can be tested. Add one to the Flo key." };
    }
    return { ok: true, detail: "Flo has an endpoint set. The first chat will prove the connection." };
  }
  const url = provider.modelsUrl;
  if (!url) return { ok: false, detail: provider.label + " has nothing to test against." };
  const headers: Record<string, string> =
    provider.id === "claude"
      ? { "x-api-key": secret, "anthropic-version": "2023-06-01" }
      : { Authorization: "Bearer " + secret };
  try {
    const res = await fetch(url, { headers, signal: AbortSignal.timeout(15000) });
    if (res.ok) return { ok: true, detail: provider.label + " answered. The key works." };
    const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
    return { ok: false, detail: body?.error?.message ?? `${provider.label} refused the key (HTTP ${res.status}).` };
  } catch (err) {
    return { ok: false, detail: "Could not reach " + provider.label + ": " + (err as Error).message };
  }
}

// ---------------------------------------------------------------------------
// Chatbot grounding: the context IS the ERP
// ---------------------------------------------------------------------------

export const CHATBOT_UNKNOWN =
  "I don't know based on the data in the ERP.";

const CHAT_STOPWORDS = new Set(
  "what which when where who whom whose why how much many does did done have has had with from about into over under your their this that these those there here then than also just only even".split(" ")
);

function chatKeywords(message: string): string[] {
  const words = message
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 4 && !CHAT_STOPWORDS.has(w));
  return [...new Set(words)].slice(0, 3);
}

/**
 * Build the ERP context for one chat question: a catalog of the ERP's
 * databases plus the records whose text matches the question's
 * keywords, using the same read functions the MCP server uses. The
 * chatbot never sees anything outside this context.
 */
export type ChatSource = { dbKey: string; recordId: string; title: string };
export type ChatContext = { context: string; sources: ChatSource[]; asOf: string; missingEvidence: string[] };

/** A01: the same scoped context, plus linked source records and an
 *  as-of time so an answer can show what it rests on. No matches
 *  names the missing evidence instead of guessing. */
export async function buildChatContextWithSources(db: ActusDb, message: string, scope: ReadScope): Promise<ChatContext> {
  // Batch A P0: retrieval is scoped to the asking user, their
  // business, and the fields their role may see. Nothing outside
  // that scope enters the provider payload.
  const lines: string[] = [];
  // One catalog for the counts and every keyword search (audit F37).
  const catalog = await loadCatalog(db);
  const dbs = await listDatabases(db, scope, catalog);
  lines.push("Databases in this ERP:");
  for (const d of dbs) lines.push(`- ${d.label} (${d.key}): ${d.rowCount} rows`);
  const keywords = chatKeywords(message);
  const matches: string[] = [];
  const sources: ChatSource[] = [];
  for (const kw of keywords) {
    const found = await searchRecords(db, kw, undefined, scope, catalog);
    for (const m of found.matches.slice(0, 10)) {
      const values = Object.entries(m.values)
        .map(([k, v]) => `${k}: ${v}`)
        .join("; ");
      matches.push(`- ${m.dbKey} / ${m.id}: ${values}`);
      if (!sources.some((x) => x.dbKey === m.dbKey && x.recordId === m.id)) {
        const first = Object.values(m.values)[0];
        sources.push({ dbKey: m.dbKey, recordId: m.id, title: first ? String(first) : m.id });
      }
    }
    if (matches.length >= 10) break;
  }
  if (matches.length > 0) {
    lines.push("", "Records matching the question:");
    lines.push(...matches.slice(0, 10));
  } else {
    lines.push("", "No ERP records matched the question's keywords.");
  }
  return {
    context: lines.join("\n"),
    sources: sources.slice(0, 10),
    asOf: new Date().toISOString(),
    missingEvidence: sources.length ? [] : ["No ERP records matched this question, so there is no evidence to cite."],
  };
}

export async function buildChatContext(db: ActusDb, message: string, scope: ReadScope): Promise<string> {
  return (await buildChatContextWithSources(db, message, scope)).context;
}

export function chatbotSystemPrompt(context: string): string {
  return (
    "You are the Actus assistant, answering for a small business from the information in their Actus ERP. " +
    "Answer ONLY from the ERP data below. If the ERP data does not cover the question, say exactly: " +
    CHATBOT_UNKNOWN +
    " Do not guess, do not use general knowledge about the business, and do not invent numbers, names, or dates. " +
    "Keep the answer short and plain.\n\n" +
    context
  );
}

/** The exact provider payload for one chat turn, scoped as above. */
export async function buildChatMessages(
  db: ActusDb,
  message: string,
  scope: ReadScope,
  history: AiChatMessage[] = []
): Promise<AiChatMessage[]> {
  const context = await buildChatContext(db, message, scope);
  return [
    { role: "system", content: chatbotSystemPrompt(context) },
    ...history,
    { role: "user", content: message },
  ];
}

// The MCP tools the read-only server exposes, for the MCP sub-tab.
// Every tool needs a company-bound token: reads need the read scope; writes need a
// per-connection token with the right scope (Settings, MCP tokens).
export const MCP_READ_TOOLS: { name: string; detail: string }[] = [
  { name: "list_databases", detail: "List every Actus database with its row count." },
  { name: "get_record", detail: "Get one record by its id, with all columns and display values." },
  { name: "list_records", detail: "List rows of a database, with columns and display values." },
  { name: "search_records", detail: "Search every database for text, and return the matching records." },
  { name: "run_saved_search", detail: "Run a saved search and return its rows. Running it does not stamp its Last run date." },
  { name: "list_pages", detail: "List every website page." },
  { name: "get_page", detail: "Get one website page by id." },
  { name: "list_posts", detail: "List every website post." },
  { name: "list_templates", detail: "List the starter templates a new page can be created from." },
  { name: "list_media", detail: "List the website media library." },
  { name: "get_seo", detail: "Get the SEO fields for a page or post." },
];

export const MCP_WRITE_TOOLS: { name: string; detail: string }[] = [
  { name: "create_page", detail: "Create a website page as a draft. Needs a token with the pages scope." },
  { name: "update_page", detail: "Update a website page. Needs a token with the pages scope." },
  { name: "publish_page", detail: "Publish a website page. Needs a token with publish permission." },
  { name: "create_post", detail: "Create a website post as a draft. Needs a token with the posts scope." },
  { name: "update_post", detail: "Update a website post. Needs a token with the posts scope." },
  { name: "upload_media", detail: "Upload a file to the website media library. Needs a token with the media scope." },
  { name: "update_seo", detail: "Set the SEO fields for a page or post. Needs a token with the seo scope." },
];
