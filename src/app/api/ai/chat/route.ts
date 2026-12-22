// POST /api/ai/chat - ask the Actus chatbot a question.
// Any signed-in Active user. The chatbot answers only from business
// information in the ERP and nothing else: its context is built from
// the ERP's own data (see buildChatContext in src/lib/ai.ts), and
// when the ERP data does not cover the question it says it does not
// know. It never guesses. The key is decrypted in memory for the
// provider call and never appears in the response.
import { designPrompt } from "@/lib/operations-widget";
import { getDb } from "@/lib/db";
import { authJson, getSessionUser } from "@/lib/auth";
import { isItemVisible } from "@/lib/visibility";
import { callerFromSession } from "@/lib/column-access";
import {
  aiProvider,
  aiRequestsToday,
  aiTableError,
  buildChatContextWithSources,
  chatbotSystemPrompt,
  chatWithProvider,
  getDecryptedApiKey,
  getSettings,
  listApiKeys,
  recordAiRequest,
  resolveEntity,
  type AiChatMessage,
} from "@/lib/ai";
import { buildAiExplanation, checkAiBudget, resolveAiSelection } from "@/lib/ai-actions";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(request: Request) {
  const session = await getSessionUser(request);
  if (!session) return authJson({ error: "Not signed in" }, 401);
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return authJson({ error: "Invalid JSON body" }, 400);
  }
  const entity = resolveEntity(session, typeof body.entity === "string" ? body.entity : null);
  const message = typeof body.message === "string" ? body.message.trim() : "";
  if (!message) return authJson({ error: "Ask something first." }, 400);
  const db = getDb();
  if (!(await isItemVisible(db, entity, "ai", session.role, session.userId))) {
    return authJson({ error: "AI is not visible for your role." }, 403);
  }
  try {
    const settings = await getSettings(db, entity);
    // Collect item 3: the floating widget honors the company
    // switch server-side too. The AI page Chat tab keeps working
    // when the widget is off; only widget-sourced chats refuse.
    if (body.source === "widget" && !settings.chatWidgetEnabled) {
      return authJson({ error: "The chat widget is turned off for this business. An admin can turn it on in AI settings." }, 403);
    }
    // A01: resolve from this business's settings (or an explicit
    // pick of this business's key). A gone configured key pauses
    // visibly; no other key or business is substituted.
    const selection = resolveAiSelection({
      entity, settings, keys: await listApiKeys(db, entity), purpose: "chat",
      explicitKeyId: typeof body.apiKeyId === "string" ? body.apiKeyId : undefined,
    });
    if (selection.paused) {
      return authJson({ error: selection.reason, paused: true, manualAlternative: selection.manualAlternative, authorizedAlternative: selection.authorizedAlternative }, 409);
    }
    const usedToday = await aiRequestsToday(db, entity);
    const budget = checkAiBudget({ requestsUsedToday: usedToday, dailyRequestBudget: settings.dailyRequestBudget });
    if (!budget.ok) {
      return authJson({ error: budget.reason, paused: true, manualAlternative: budget.manualAlternative }, 429);
    }
    const found = await getDecryptedApiKey(db, entity, selection.key.id);
    if (!found) return authJson({ error: "The configured AI key is unavailable, so chat is paused. No other key was substituted.", paused: true }, 409);
    const provider = aiProvider(found.key.provider);
    if (!provider) return authJson({ error: "Unknown AI provider." }, 400);
    const history: AiChatMessage[] = Array.isArray(body.history)
      ? (body.history as unknown[])
          .filter(
            (m): m is { role: string; content: string } =>
              typeof m === "object" && m !== null && typeof (m as { content?: unknown }).content === "string"
          )
          .filter((m) => m.role === "user" || m.role === "assistant")
          .slice(-10)
          .map((m) => ({ role: m.role as "user" | "assistant", content: m.content }))
      : [];
    if(body.source==="widget-design"){
      if(body.entity!==entity || !session.entities.includes(entity))return authJson({error:"Select an accessible business."},403);
      if(message.length>2400)return authJson({error:"Use at most 2400 characters."},400);
      if(!await recordAiRequest(db,{entity,kind:"chat",provider:provider.id,providerKeyId:found.key.id,model:selection.model,actor:session.name}))return authJson({error:"AI usage tracking unavailable."},503);
      try {
        const reply=await chatWithProvider(provider,{...found.key,model:selection.model},found.secret,[
          {role:"system",content:designPrompt},{role:"user",content:message}
        ]);
        return authJson({design:JSON.parse(reply)});
      } catch {return authJson({error:"No valid provider design received. Your draft is unchanged."},502);}
    }
    const grounded = await buildChatContextWithSources(db, message, { entity, caller: callerFromSession(session) });
    const messages: AiChatMessage[] = [
      { role: "system", content: chatbotSystemPrompt(grounded.context) },
      ...history,
      { role: "user", content: message },
    ];
    // Record the chat request in the budget ledger before the
    // provider call, so a failed call still counts and the daily
    // budget cannot be outrun (Codex PR #53). No prompt, reply,
    // or key value is stored.
    await recordAiRequest(db, {
      entity, kind: "chat", provider: provider.id,
      providerKeyId: found.key.id, model: selection.model,
      actor: session.name,
    });
    const started = Date.now();
    const reply = await chatWithProvider(provider, { ...found.key, model: selection.model }, found.secret, messages);
    const explanation = buildAiExplanation({
      provider: provider.id, providerKeyId: found.key.id, providerKeyLabel: found.key.label,
      model: selection.model, promptVersion: "chatbot-grounding-v1", entity,
      owner: session.name, requestedAction: "Answer from ERP records",
      evidence: grounded.sources, asOf: grounded.asOf, missingEvidence: grounded.missingEvidence,
      before: message, after: reply, requestsUsedToday: usedToday + 1,
      dailyRequestBudget: settings.dailyRequestBudget, latencyMs: Date.now() - started,
    });
    return authJson({
      reply, provider: provider.label, keyLabel: found.key.label, model: selection.model,
      sources: grounded.sources, asOf: grounded.asOf, missingEvidence: grounded.missingEvidence,
      grounded: explanation.grounded, explanation,
    });
  } catch (err) {
    return authJson({ error: aiTableError(err) }, 502);
  }
}
