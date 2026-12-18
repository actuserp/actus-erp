// GET /api/ai/settings - the company's AI settings.
// PUT /api/ai/settings - save them.
// Admin only. The approval mode ("ask" means the AI asks a person
// first, "act" means it acts and logs) is the shape for later write
// actions; it changes no behavior yet, because this batch is
// read-only. The MCP toggle decides whether the MCP server answers
// at all.
import { getDb } from "@/lib/db";
import { authJson, getSessionUser } from "@/lib/auth";
import { isItemVisible } from "@/lib/visibility";
import {
  aiTableError,
  getApiKeyPublic,
  getSettings,
  logAiEvent,
  resolveEntity,
  saveSettings,
} from "@/lib/ai";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: Request) {
  const session = await getSessionUser(request);
  if (!session) return authJson({ error: "Not signed in" }, 401);
  if (session.role !== "Admin") return authJson({ error: "Admin only" }, 403);
  const entity = resolveEntity(session, new URL(request.url).searchParams.get("entity"));
  const db = getDb();
  if (!(await isItemVisible(db, session.defaultEntity, "ai", session.role, session.userId))) {
    return authJson({ error: "AI is not visible for your role." }, 403);
  }
  try {
    return authJson({ settings: await getSettings(db, entity), entity });
  } catch (err) {
    return authJson({ error: aiTableError(err) }, 500);
  }
}

export async function PUT(request: Request) {
  const session = await getSessionUser(request);
  if (!session) return authJson({ error: "Not signed in" }, 401);
  if (session.role !== "Admin") return authJson({ error: "Admin only" }, 403);
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return authJson({ error: "Invalid JSON body" }, 400);
  }
  const entity = resolveEntity(session, typeof body.entity === "string" ? body.entity : null);
  const db = getDb();
  if (!(await isItemVisible(db, session.defaultEntity, "ai", session.role, session.userId))) {
    return authJson({ error: "AI is not visible for your role." }, 403);
  }
  try {
    // A referenced key must exist and belong to this company.
    for (const field of ["defaultApiKeyId", "chatbotApiKeyId"] as const) {
      const value = typeof body[field] === "string" ? (body[field] as string) : "";
      if (value !== "" && !(await getApiKeyPublic(db, entity, value))) {
        return authJson({ error: "Unknown API key: " + value }, 400);
      }
    }
    const settings = await saveSettings(db, entity, {
      approvalMode: typeof body.approvalMode === "string" ? body.approvalMode : undefined,
      defaultApiKeyId: typeof body.defaultApiKeyId === "string" ? body.defaultApiKeyId : undefined,
      chatbotApiKeyId: typeof body.chatbotApiKeyId === "string" ? body.chatbotApiKeyId : undefined,
      mcpEnabled: typeof body.mcpEnabled === "boolean" ? body.mcpEnabled : undefined,
      aiEnabled: typeof body.aiEnabled === "boolean" ? body.aiEnabled : undefined,
      mcpWritesEnabled: typeof body.mcpWritesEnabled === "boolean" ? body.mcpWritesEnabled : undefined,
      allowedModels: typeof body.allowedModels === "string" ? body.allowedModels.slice(0, 500) : undefined,
      dailyRequestBudget: typeof body.dailyRequestBudget === "number" ? body.dailyRequestBudget : undefined,
      chatWidgetEnabled: typeof body.chatWidgetEnabled === "boolean" ? body.chatWidgetEnabled : undefined,
    });
    await logAiEvent(
      db,
      session.name,
      `Updated AI settings (approvals: ${settings.approvalMode === "act" ? "act and log" : "ask first"}, MCP ${settings.mcpEnabled ? "on" : "off"})`,
      entity
    );
    return authJson({ settings });
  } catch (err) {
    return authJson({ error: aiTableError(err) }, 400);
  }
}
