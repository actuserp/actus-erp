// Server-side meeting transcription (audit Batch 1, Dec 15, 2026).
// The Groq key lives in the encrypted integration-secret store and
// never reaches the browser: the client posts the audio here and
// Actus forwards it to Groq with the saved key.
import { getDb } from "@/lib/db";
import { jsonResponse } from "@/lib/crm-server";
import { requireBusinessSession, isResponse } from "@/lib/route-auth";
import { getIntegrationSecret, migrateLegacyIntegrationSecrets, redactSecretText } from "@/lib/integration-secrets";

export const dynamic = "force-dynamic";

async function groqKey(): Promise<string> {
  const db = getDb();
  await migrateLegacyIntegrationSecrets(db);
  return (process.env.GROQ_API_KEY || "").trim()
    || (await getIntegrationSecret(db, { entity: "Entity 1", provider: "groq", name: "api-key" }))
    || "";
}

export async function POST(request: Request) {
  const url = new URL(request.url);
  const auth = await requireBusinessSession(request, url.searchParams.get("entity"));
  if (isResponse(auth)) return auth;
  if (auth.session.role === "Viewer" || auth.session.role === "Contractor") {
    return jsonResponse({ error: "Your role cannot transcribe meetings." }, 403);
  }
  const key = await groqKey();
  if (!key) return jsonResponse({ error: "Add your Groq API key in Transcription settings first." }, 400);
  if (url.searchParams.get("test") === "1") {
    const res = await fetch("https://api.groq.com/openai/v1/models", {
      headers: { Authorization: "Bearer " + key },
    });
    if (!res.ok) return jsonResponse({ error: "Groq did not accept that key." }, 400);
    return jsonResponse({ ok: true });
  }
  const form = await request.formData().catch(() => null);
  const file = form?.get("file");
  if (!(file instanceof File)) return jsonResponse({ error: "No audio file was sent." }, 400);
  const fd = new FormData();
  fd.append("file", file, file.name || "meeting.webm");
  fd.append("model", "whisper-large-v3-turbo");
  fd.append("response_format", "json");
  const res = await fetch("https://api.groq.com/openai/v1/audio/transcriptions", {
    method: "POST",
    headers: { Authorization: "Bearer " + key },
    body: fd,
  });
  const json = (await res.json().catch(() => ({}))) as { text?: string; error?: { message?: string } };
  if (!res.ok) {
    return jsonResponse({ error: redactSecretText(json.error?.message || "Groq returned " + res.status + ".") }, 502);
  }
  if (!json.text) return jsonResponse({ error: "Groq returned no transcript text." }, 502);
  return jsonResponse({ ok: true, text: json.text });
}
