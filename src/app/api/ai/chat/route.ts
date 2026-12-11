// POST /api/ai/chat - ask the Actus chatbot a question.
// Any signed-in Active user. The chatbot answers only from business
// information in the ERP and nothing else: its context is built from
// the ERP's own data (see buildChatContext in src/lib/ai.ts), and
// when the ERP data does not cover the question it says it does not
// know. It never guesses. The key is decrypted in memory for the
// provider call and never appears in the response.
import { getDb } from "@/lib/db";
import { authJson, getSessionUser } from "@/lib/auth";
import { isItemVisible } from "@/lib/visibility";
import {
  aiProvider,
  aiTableError,
  buildChatContext,
  chatbotSystemPrompt,
  chatWithProvider,
  getDecryptedApiKey,
  getSettings,
  resolveEntity,
  type AiChatMessage,
} from "@/lib/ai";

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
  if (!(await isItemVisible(db, session.defaultEntity, "ai", session.role, session.userId))) {
    return authJson({ error: "AI is not visible for your role." }, 403);
  }
  try {
    const settings = await getSettings(db, entity);
    const keyId =
      (typeof body.apiKeyId === "string" && body.apiKeyId) ||
      settings.chatbotApiKeyId ||
      settings.defaultApiKeyId;
    if (!keyId) {
      return authJson({ error: "No AI is connected yet. Add an API key in the APIs tab first." }, 400);
    }
    const found = await getDecryptedApiKey(db, entity, keyId);
    if (!found) return authJson({ error: "That API key is gone. Pick another one in the APIs tab." }, 400);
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
    const context = await buildChatContext(db, message);
    const messages: AiChatMessage[] = [
      { role: "system", content: chatbotSystemPrompt(context) },
      ...history,
      { role: "user", content: message },
    ];
    const reply = await chatWithProvider(provider, found.key, found.secret, messages);
    return authJson({ reply, provider: provider.label, keyLabel: found.key.label });
  } catch (err) {
    return authJson({ error: aiTableError(err) }, 502);
  }
}
