// GET /api/ai/widget-config - what the floating chatbot widget
// needs to render, for any signed-in user who may see AI. The
// admin-only settings and keys routes stay admin-only; this route
// returns only the widget switch, whether AI is on, the chatbot
// key id, and picker-safe key facts (id, provider, label, model,
// and whether an endpoint is set, so Flo can be labeled as having
// no endpoint yet). No endpoint values, no key tails, no budgets,
// never a secret.
import { getDb } from "@/lib/db";
import { authJson, getSessionUser } from "@/lib/auth";
import { isItemVisible } from "@/lib/visibility";
import { aiTableError, getSettings, listApiKeys, resolveEntity } from "@/lib/ai";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: Request) {
  const session = await getSessionUser(request);
  if (!session) return authJson({ error: "Not signed in" }, 401);
  const entity = resolveEntity(session, new URL(request.url).searchParams.get("entity"));
  const db = getDb();
  if (!(await isItemVisible(db, entity, "ai", session.role, session.userId))) {
    return authJson({ enabled: false, aiEnabled: false, entity, chatbotApiKeyId: "", keys: [] });
  }
  try {
    const [settings, keys] = await Promise.all([getSettings(db, entity), listApiKeys(db, entity)]);
    return authJson({
      enabled: settings.chatWidgetEnabled,
      aiEnabled: settings.aiEnabled,
      entity,
      chatbotApiKeyId: settings.chatbotApiKeyId,
      keys: keys.map((key) => ({
        id: key.id,
        provider: key.provider,
        providerLabel: key.providerLabel,
        label: key.label,
        model: key.model,
        hasEndpoint: Boolean(key.endpoint),
      })),
    });
  } catch (err) {
    return authJson({ error: aiTableError(err) }, 500);
  }
}
