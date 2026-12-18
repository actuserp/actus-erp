"use client";
// Floating chatbot widget (Dec 18, 2026 collect item 3). A chat
// button in the bottom right of the whole ERP, mounted by ErpShell
// so it rides every ERP screen and every standalone page inside
// the shell, and never appears on public, portal, sign, or invite
// pages. An admin toggles it in AI settings (Company settings);
// it only shows when a chatbot AI is connected. The model picker
// inside chooses among the connected AI keys and their models.
// Answers come from the existing /api/ai/chat route: ERP data
// only, read-only, and it says it does not know when the ERP data
// does not cover the question.
import { useCallback, useEffect, useRef, useState } from "react";

type WidgetKey = {
  id: string;
  provider: string;
  providerLabel: string;
  label: string;
  model: string;
};

type WidgetConfig = {
  enabled: boolean;
  aiEnabled: boolean;
  entity: string;
  chatbotApiKeyId: string;
  keys: WidgetKey[];
};

type ChatLine = { role: "user" | "assistant"; content: string };

function currentEntity(): string {
  try {
    const fromUrl = new URLSearchParams(window.location.search).get("entity");
    if (fromUrl) return fromUrl;
    return window.localStorage.getItem("actus-entity-choice") || "";
  } catch {
    return "";
  }
}

export default function ChatWidget() {
  const [config, setConfig] = useState<WidgetConfig | null>(null);
  const [open, setOpen] = useState(false);
  const [lines, setLines] = useState<ChatLine[]>([]);
  const [draft, setDraft] = useState("");
  const [keyId, setKeyId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const scrollRef = useRef<HTMLDivElement>(null);

  const loadConfig = useCallback(async () => {
    try {
      const entity = currentEntity();
      const res = await fetch("/api/ai/widget-config" + (entity ? "?entity=" + encodeURIComponent(entity) : ""));
      if (!res.ok) return;
      const body = (await res.json().catch(() => null)) as WidgetConfig | null;
      if (!body) return;
      setConfig(body);
      setKeyId((current) =>
        current && body.keys.some((k) => k.id === current) ? current : body.chatbotApiKeyId || body.keys[0]?.id || ""
      );
    } catch {
      // No widget when the config cannot load. The ERP itself is
      // never blocked by the chat button.
    }
  }, []);

  useEffect(() => {
    void loadConfig();
  }, [loadConfig]);

  useEffect(() => {
    const host = scrollRef.current;
    if (host) host.scrollTop = host.scrollHeight;
  }, [lines, busy, open]);

  if (!config || !config.enabled || !config.aiEnabled || config.keys.length === 0) return null;

  const selectedKey = config.keys.find((k) => k.id === keyId);

  async function toggle() {
    if (!open) await loadConfig();
    setOpen((value) => !value);
  }

  async function send() {
    const message = draft.trim();
    if (!message || busy) return;
    setDraft("");
    setError("");
    setBusy(true);
    const history = lines.slice(-10);
    setLines((current) => [...current, { role: "user", content: message }]);
    try {
      const res = await fetch("/api/ai/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message,
          history,
          apiKeyId: keyId || undefined,
          entity: currentEntity() || config?.entity || undefined,
          source: "widget",
        }),
      });
      const body = (await res.json().catch(() => null)) as { reply?: string; error?: string } | null;
      if (!res.ok || !body?.reply) {
        setError(body?.error || "The chatbot could not answer. Try again in a moment.");
        return;
      }
      setLines((current) => [...current, { role: "assistant", content: body.reply as string }]);
    } catch {
      setError("The chatbot could not answer. Check the connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="chat-widget">
      {open ? (
        <section className="chat-widget-panel" aria-label="Actus chat">
          <header className="chat-widget-head">
            <div>
              <strong>Ask Actus</strong>
              <span>Answers only from the information in this ERP.</span>
            </div>
            <button type="button" className="chat-widget-close" aria-label="Close chat" onClick={() => setOpen(false)}>
              ×
            </button>
          </header>
          <label className="chat-widget-model">
            Model
            <select value={keyId} onChange={(e) => setKeyId(e.target.value)} aria-label="AI model for this chat">
              {config.keys.map((key) => (
                <option key={key.id} value={key.id}>
                  {key.providerLabel} ({key.label}){key.model ? " · " + key.model : ""}
                </option>
              ))}
            </select>
          </label>
          {selectedKey?.provider === "flo" ? (
            <p className="chat-widget-note">Flo needs its API endpoint and key on the Flo key in the AI page APIs tab before it can answer.</p>
          ) : null}
          <div className="chat-widget-lines" ref={scrollRef}>
            {lines.length === 0 ? (
              <p className="chat-widget-empty">
                Ask about clients, projects, tasks, invoices, or anything else in this ERP. When the ERP data does
                not cover the question, it says it does not know.
              </p>
            ) : (
              lines.map((line, index) => (
                <div key={index} className={"chat-widget-line " + line.role}>
                  {line.content}
                </div>
              ))
            )}
            {busy ? <div className="chat-widget-line assistant">Thinking…</div> : null}
          </div>
          {error ? <p className="chat-widget-error">{error}</p> : null}
          <div className="chat-widget-compose">
            <textarea
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  void send();
                }
              }}
              rows={2}
              placeholder="Ask about this business…"
              aria-label="Chat message"
            />
            <button type="button" onClick={() => void send()} disabled={busy || !draft.trim()}>
              Send
            </button>
          </div>
        </section>
      ) : null}
      <button
        type="button"
        className="chat-widget-launcher"
        aria-label={open ? "Close Actus chat" : "Open Actus chat"}
        aria-expanded={open}
        onClick={() => void toggle()}
      >
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
        </svg>
        <span>Ask Actus</span>
      </button>
    </div>
  );
}
