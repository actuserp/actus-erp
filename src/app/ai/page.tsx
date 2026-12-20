// AI tab (Dec 10, 2026, AI section batch 1). A plain page, like
// /health, /backup, /audit, and /usage: a client component that talks
// to the /api/ai/* routes. Four sub-tabs:
//
//   Skills - the skills the business writes, one per workflow task,
//     plus which skill and which API each task uses.
//   MCP    - the connection details for Actus's MCP server, so the
//     AI subscriptions the user connects can read the ERP, plus the
//     on/off switch.
//   APIs   - the connected AI providers (ChatGPT, Claude, Groq, Flo),
//     their keys, and the company settings (default API for tasks,
//     the AI that powers the chatbot, approvals).
//   Chat   - the chatbot. It answers only from business information
//     in the ERP and nothing else, and says it does not know when the
//     ERP data does not cover the question.
//
// Skills and the chat are open to any signed-in Active user. API keys
// and company settings are admin-only; a non-admin sees a plain note
// instead of the forms.
"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import StandaloneShell from "@/components/StandaloneShell";
import { useConfirm } from "@/components/ConfirmModal";
import { guardedFetch } from "@/lib/preview-guard"; // A01: preview never writes

type Skill = {
  id: string;
  name: string;
  instructions: string;
  examples: string;
  contextNotes: string;
  memoryNotes: string;
  tools: string;
};

type ApiKeyPublic = {
  id: string;
  provider: string;
  providerLabel: string;
  label: string;
  model: string;
  endpoint: string;
  keyLast4: string;
};

type Provider = { id: string; label: string; blurb: string; defaultModel: string };

type Settings = {
  approvalMode: "ask" | "act";
  defaultApiKeyId: string;
  chatbotApiKeyId: string;
  mcpEnabled: boolean;
  aiEnabled?: boolean;
  chatWidgetEnabled: boolean;
};

type TaskLink = {
  taskId: string;
  taskTitle: string;
  skillId: string;
  skillName: string;
  apiKeyId: string;
  apiKeyLabel: string;
};

type WorkflowTask = { id: string; title: string };

type ChatMessage = { role: "user" | "assistant"; content: string; provider?: string };

const TABS = [
  { id: "skills", label: "Skills" },
  { id: "mcp", label: "MCP" },
  { id: "apis", label: "APIs" },
  { id: "chat", label: "Chat" },
] as const;

type TabId = (typeof TABS)[number]["id"];

const MCP_READ_TOOLS = [
  ["list_databases", "List every Actus database with its row count."],
  ["get_record", "Get one record by its id."],
  ["list_records", "List rows of a database."],
  ["search_records", "Search every database for text."],
  ["run_saved_search", "Run a saved search. Running it does not stamp its Last run date."],
  ["list_pages", "List every website page."],
  ["get_page", "Get one website page by id."],
  ["list_posts", "List every website post."],
  ["list_templates", "List the starter templates for a new page."],
  ["list_media", "List the website media library."],
  ["get_seo", "Get the SEO fields for a page or post."],
  ["list_social_connections", "List the connected LinkedIn and Facebook accounts."],
  ["list_social_posts", "List the drafted and scheduled social posts."],
];

const MCP_WRITE_TOOLS = [
  ["create_page", "Create a website page as a draft."],
  ["update_page", "Update a website page."],
  ["publish_page", "Publish a website page."],
  ["create_post", "Create a website post as a draft."],
  ["update_post", "Update a website post."],
  ["upload_media", "Upload a file to the website media library."],
  ["update_seo", "Set the SEO fields for a page or post."],
  ["draft_social_post", "Draft a social post for LinkedIn, Facebook, or both."],
  ["schedule_social_post", "Schedule a social post for a date, or set the date on an existing draft."],
];

const emptySkillForm = {
  name: "",
  instructions: "",
  examples: "",
  contextNotes: "",
  memoryNotes: "",
  tools: "",
};

function errorText(body: unknown, fallback: string): string {
  if (body && typeof body === "object" && typeof (body as { error?: unknown }).error === "string") {
    return (body as { error: string }).error;
  }
  return fallback;
}

export default function AiPage() {
  const { confirm, confirmModal } = useConfirm();
  const [tab, setTab] = useState<TabId>("skills");
  const [skills, setSkills] = useState<Skill[]>([]);
  const [keys, setKeys] = useState<ApiKeyPublic[]>([]);
  const [providers, setProviders] = useState<Provider[]>([]);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [tasks, setTasks] = useState<WorkflowTask[]>([]);
  const [links, setLinks] = useState<TaskLink[]>([]);
  const [admin, setAdmin] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [notice, setNotice] = useState("");

  // Skill form state (create and edit share the form).
  const [editingSkillId, setEditingSkillId] = useState("");
  const [skillForm, setSkillForm] = useState(emptySkillForm);
  const [skillBusy, setSkillBusy] = useState(false);

  // Task linking state: one pending skill/API choice per task.
  const [linkDrafts, setLinkDrafts] = useState<Record<string, { skillId: string; apiKeyId: string }>>({});

  // New key form state.
  const [keyProvider, setKeyProvider] = useState("chatgpt");
  const [keyLabel, setKeyLabel] = useState("");
  const [keyModel, setKeyModel] = useState("");
  const [keyEndpoint, setKeyEndpoint] = useState("");
  const [keySecret, setKeySecret] = useState("");
  const [keyBusy, setKeyBusy] = useState(false);
  const [testResults, setTestResults] = useState<Record<string, string>>({});

  // Chat state.
  const [chatKeyId, setChatKeyId] = useState("");
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const [chatInput, setChatInput] = useState("");
  const [chatBusy, setChatBusy] = useState(false);

  const loadAll = useCallback(async () => {
    setLoadError("");
    try {
      const skillsRes = await guardedFetch("/api/ai/skills");
      const skillsBody = (await skillsRes.json().catch(() => null)) as { skills?: Skill[] } | null;
      if (!skillsRes.ok) throw new Error(errorText(skillsBody, "Could not load skills."));
      setSkills(skillsBody?.skills ?? []);

      const tasksRes = await guardedFetch("/api/ai/tasks");
      const tasksBody = (await tasksRes.json().catch(() => null)) as
        | { tasks?: WorkflowTask[]; links?: TaskLink[] }
        | null;
      if (!tasksRes.ok) throw new Error(errorText(tasksBody, "Could not load tasks."));
      setTasks(tasksBody?.tasks ?? []);
      setLinks(tasksBody?.links ?? []);

      const keysRes = await guardedFetch("/api/ai/keys");
      if (keysRes.status === 403) {
        setAdmin(false);
        setKeys([]);
        setProviders([]);
      } else {
        const keysBody = (await keysRes.json().catch(() => null)) as {
          keys?: ApiKeyPublic[];
          providers?: Provider[];
        } | null;
        if (!keysRes.ok) throw new Error(errorText(keysBody, "Could not load API keys."));
        setAdmin(true);
        setKeys(keysBody?.keys ?? []);
        setProviders(keysBody?.providers ?? []);
      }

      const settingsRes = await guardedFetch("/api/ai/settings");
      if (settingsRes.status === 403) {
        setSettings(null);
      } else {
        const settingsBody = (await settingsRes.json().catch(() => null)) as { settings?: Settings } | null;
        if (!settingsRes.ok) throw new Error(errorText(settingsBody, "Could not load AI settings."));
        setSettings(settingsBody?.settings ?? null);
      }
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "Could not load the AI section.");
    }
  }, []);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  // Default the chat picker to the chatbot setting once settings load.
  useEffect(() => {
    if (settings?.chatbotApiKeyId && !chatKeyId) setChatKeyId(settings.chatbotApiKeyId);
  }, [settings, chatKeyId]);

  async function saveSkill(e: FormEvent) {
    e.preventDefault();
    setSkillBusy(true);
    setNotice("");
    try {
      const url = editingSkillId ? `/api/ai/skills/${editingSkillId}` : "/api/ai/skills";
      const res = await guardedFetch(url, {
        method: editingSkillId ? "PUT" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(skillForm),
      });
      const body = (await res.json().catch(() => null)) as { error?: string };
      if (!res.ok) throw new Error(errorText(body, "Could not save the skill."));
      setSkillForm(emptySkillForm);
      setEditingSkillId("");
      setNotice(editingSkillId ? "Skill updated." : "Skill created.");
      await loadAll();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Could not save the skill.");
    } finally {
      setSkillBusy(false);
    }
  }

  async function deleteSkill(id: string, name: string) {
    if (!(await confirm({ title: `Delete the skill "${name}"?`, body: "Tasks linked to it will lose the link.", confirmLabel: "Delete skill", danger: true }))) return;
    const res = await guardedFetch(`/api/ai/skills/${id}`, { method: "DELETE" });
    const body = (await res.json().catch(() => null)) as { error?: string };
    if (!res.ok) {
      setNotice(errorText(body, "Could not delete the skill."));
      return;
    }
    setNotice("Skill deleted.");
    await loadAll();
  }

  function startEditSkill(skill: Skill) {
    setEditingSkillId(skill.id);
    setSkillForm({
      name: skill.name,
      instructions: skill.instructions,
      examples: skill.examples,
      contextNotes: skill.contextNotes,
      memoryNotes: skill.memoryNotes,
      tools: skill.tools,
    });
    window.scrollTo({ top: 0 });
  }

  async function saveTaskLink(taskId: string) {
    const draft = linkDrafts[taskId] ?? { skillId: "", apiKeyId: "" };
    const res = await guardedFetch("/api/ai/tasks", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ taskId, skillId: draft.skillId, apiKeyId: draft.apiKeyId }),
    });
    const body = (await res.json().catch(() => null)) as { error?: string };
    if (!res.ok) {
      setNotice(errorText(body, "Could not save the task link."));
      return;
    }
    setNotice("Task link saved.");
    await loadAll();
  }

  async function removeTaskLink(taskId: string) {
    const res = await guardedFetch(`/api/ai/tasks?taskId=${encodeURIComponent(taskId)}`, { method: "DELETE" });
    const body = (await res.json().catch(() => null)) as { error?: string };
    if (!res.ok) {
      setNotice(errorText(body, "Could not remove the task link."));
      return;
    }
    setNotice("Task link removed.");
    await loadAll();
  }

  async function addKey(e: FormEvent) {
    e.preventDefault();
    setKeyBusy(true);
    setNotice("");
    try {
      const res = await guardedFetch("/api/ai/keys", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider: keyProvider,
          label: keyLabel,
          model: keyModel,
          endpoint: keyEndpoint,
          key: keySecret,
        }),
      });
      const body = (await res.json().catch(() => null)) as { error?: string };
      if (!res.ok) throw new Error(errorText(body, "Could not save the key."));
      setKeyLabel("");
      setKeyModel("");
      setKeyEndpoint("");
      setKeySecret("");
      setNotice("API key saved. It is stored encrypted and never shown again.");
      await loadAll();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Could not save the key.");
    } finally {
      setKeyBusy(false);
    }
  }

  async function testKey(id: string) {
    setTestResults((prev) => ({ ...prev, [id]: "Testing…" }));
    const res = await guardedFetch(`/api/ai/keys/${id}/test`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    const body = (await res.json().catch(() => null)) as { ok?: boolean; detail?: string; error?: string };
    setTestResults((prev) => ({
      ...prev,
      [id]: res.ok ? (body.detail ?? "The key works.") : errorText(body, "The test failed."),
    }));
  }

  async function deleteKey(id: string, label: string) {
    if (!(await confirm({ title: `Remove the API key "${label}"?`, body: "Tasks and settings that used it will fall back to empty.", confirmLabel: "Remove key", danger: true }))) return;
    const res = await guardedFetch(`/api/ai/keys/${id}`, { method: "DELETE" });
    const body = (await res.json().catch(() => null)) as { error?: string };
    if (!res.ok) {
      setNotice(errorText(body, "Could not remove the key."));
      return;
    }
    setNotice("API key removed.");
    await loadAll();
  }

  async function saveSettingsPatch(patch: Partial<Settings>) {
    if (!settings) return;
    const next = { ...settings, ...patch };
    const res = await guardedFetch("/api/ai/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(next),
    });
    const body = (await res.json().catch(() => null)) as { settings?: Settings; error?: string };
    if (!res.ok) {
      setNotice(errorText(body, "Could not save the settings."));
      return;
    }
    setSettings(body.settings ?? next);
    setNotice("AI settings saved.");
  }

  async function sendChat(e: FormEvent) {
    e.preventDefault();
    const message = chatInput.trim();
    if (!message || chatBusy) return;
    setChatBusy(true);
    setChatInput("");
    const history = chatMessages.map((m) => ({ role: m.role, content: m.content }));
    setChatMessages((prev) => [...prev, { role: "user", content: message }]);
    try {
      const res = await guardedFetch("/api/ai/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message, history, apiKeyId: chatKeyId || undefined }),
      });
      const body = (await res.json().catch(() => null)) as { reply?: string; provider?: string; error?: string };
      if (!res.ok) throw new Error(errorText(body, "The chat failed."));
      setChatMessages((prev) => [...prev, { role: "assistant", content: body.reply ?? "", provider: body.provider }]);
    } catch (err) {
      setChatMessages((prev) => [
        ...prev,
        { role: "assistant", content: err instanceof Error ? err.message : "The chat failed." },
      ]);
    } finally {
      setChatBusy(false);
    }
  }

  const selectedProvider = providers.find((p) => p.id === keyProvider);
  const mcpOrigin = typeof window !== "undefined" ? window.location.origin : "";
  const linkByTask = new Map(links.map((l) => [l.taskId, l]));

  return (
    <StandaloneShell active="ai">
    {confirmModal}
    <main style={{ fontFamily: "system-ui", maxWidth: 960, margin: "2rem auto", padding: "0 1rem" }}>
      <h1>AI</h1>
      <p>
        Connect the AI the business uses, write the skills that tell it how each workflow task is done, and chat
        with it about the business. The AI answers only from the information in this ERP.
      </p>
      {loadError ? (
        <p style={{ background: "#fef2f2", border: "1px solid #fecaca", padding: "0.75rem", borderRadius: 8 }}>
          {loadError}
        </p>
      ) : null}
      {notice ? (
        <p style={{ background: "#f0fdf4", border: "1px solid #bbf7d0", padding: "0.75rem", borderRadius: 8 }}>
          {notice}
        </p>
      ) : null}

      <div style={{ display: "flex", gap: "0.5rem", marginBottom: "1.5rem", flexWrap: "wrap" }}>
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            style={{
              padding: "0.5rem 1rem",
              borderRadius: 8,
              border: "1px solid #d1d5db",
              background: tab === t.id ? "#111827" : "#fff",
              color: tab === t.id ? "#fff" : "#111827",
              cursor: "pointer",
              fontWeight: tab === t.id ? 600 : 400,
            }}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === "skills" ? (
        <section>
          <h2>Skills</h2>
          <p>
            A skill is the written recipe for one workflow task: how it is done, what good looks like, what context
            it needs from the ERP, and what it should remember. The business writes each skill, and a skill can be
            used by many tasks. The AI does not run tasks yet; skills are the preparation for that.
          </p>

          <h3>{editingSkillId ? "Edit skill" : "New skill"}</h3>
          <form onSubmit={saveSkill}>
            <p>
              <label>
                Name
                <br />
                <input
                  value={skillForm.name}
                  onChange={(e) => setSkillForm({ ...skillForm, name: e.target.value })}
                  required
                  style={{ width: "100%", maxWidth: 480, padding: "0.5rem", marginTop: "0.25rem" }}
                />
              </label>
            </p>
            <p>
              <label>
                Instructions: how the task is done, step by step
                <br />
                <textarea
                  value={skillForm.instructions}
                  onChange={(e) => setSkillForm({ ...skillForm, instructions: e.target.value })}
                  rows={5}
                  style={{ width: "100%", padding: "0.5rem", marginTop: "0.25rem" }}
                />
              </label>
            </p>
            <p>
              <label>
                Examples: what good work looks like
                <br />
                <textarea
                  value={skillForm.examples}
                  onChange={(e) => setSkillForm({ ...skillForm, examples: e.target.value })}
                  rows={3}
                  style={{ width: "100%", padding: "0.5rem", marginTop: "0.25rem" }}
                />
              </label>
            </p>
            <p>
              <label>
                Context: what it needs from the ERP to do the task
                <br />
                <textarea
                  value={skillForm.contextNotes}
                  onChange={(e) => setSkillForm({ ...skillForm, contextNotes: e.target.value })}
                  rows={3}
                  style={{ width: "100%", padding: "0.5rem", marginTop: "0.25rem" }}
                />
              </label>
            </p>
            <p>
              <label>
                Memory: what it should remember from past work
                <br />
                <textarea
                  value={skillForm.memoryNotes}
                  onChange={(e) => setSkillForm({ ...skillForm, memoryNotes: e.target.value })}
                  rows={3}
                  style={{ width: "100%", padding: "0.5rem", marginTop: "0.25rem" }}
                />
              </label>
            </p>
            <p>
              <label>
                Tools and APIs it may use
                <br />
                <input
                  value={skillForm.tools}
                  onChange={(e) => setSkillForm({ ...skillForm, tools: e.target.value })}
                  style={{ width: "100%", maxWidth: 480, padding: "0.5rem", marginTop: "0.25rem" }}
                />
              </label>
            </p>
            <p>
              <button type="submit" disabled={skillBusy}>
                {skillBusy ? "Saving…" : editingSkillId ? "Save changes" : "Create skill"}
              </button>{" "}
              {editingSkillId ? (
                <button
                  type="button"
                  onClick={() => {
                    setEditingSkillId("");
                    setSkillForm(emptySkillForm);
                  }}
                >
                  Cancel
                </button>
              ) : null}
            </p>
          </form>

          <h3>Your skills ({skills.length})</h3>
          {skills.length === 0 ? (
            <p>No skills yet. Write the first one above.</p>
          ) : (
            <ul>
              {skills.map((s) => (
                <li key={s.id} style={{ marginBottom: "1rem" }}>
                  <strong>{s.name}</strong>
                  {s.instructions ? <p style={{ margin: "0.25rem 0" }}>{s.instructions}</p> : null}
                  <p style={{ margin: "0.25rem 0" }}>
                    <button type="button" onClick={() => startEditSkill(s)}>
                      Edit
                    </button>{" "}
                    <button type="button" onClick={() => deleteSkill(s.id, s.name)}>
                      Delete
                    </button>
                  </p>
                </li>
              ))}
            </ul>
          )}

          <h3>Which skill and which AI each task uses</h3>
          <p>
            Pick a task, the skill that tells the AI how to do it, and the AI that should do it. A company can have
            several APIs connected and pick a different one per task.
          </p>
          {tasks.length === 0 ? (
            <p>No workflow tasks yet.</p>
          ) : (
            <table style={{ width: "100%", borderCollapse: "collapse" }}>
              <thead>
                <tr>
                  <th style={{ textAlign: "left", borderBottom: "1px solid #e5e7eb", padding: "0.5rem" }}>Task</th>
                  <th style={{ textAlign: "left", borderBottom: "1px solid #e5e7eb", padding: "0.5rem" }}>Skill</th>
                  <th style={{ textAlign: "left", borderBottom: "1px solid #e5e7eb", padding: "0.5rem" }}>AI</th>
                  <th style={{ textAlign: "left", borderBottom: "1px solid #e5e7eb", padding: "0.5rem" }}></th>
                </tr>
              </thead>
              <tbody>
                {tasks.map((t) => {
                  const link = linkByTask.get(t.id);
                  const draft = linkDrafts[t.id] ?? {
                    skillId: link?.skillId ?? "",
                    apiKeyId: link?.apiKeyId ?? "",
                  };
                  return (
                    <tr key={t.id}>
                      <td style={{ borderBottom: "1px solid #e5e7eb", padding: "0.5rem" }}>{t.title}</td>
                      <td style={{ borderBottom: "1px solid #e5e7eb", padding: "0.5rem" }}>
                        <select
                          value={draft.skillId}
                          onChange={(e) =>
                            setLinkDrafts({ ...linkDrafts, [t.id]: { ...draft, skillId: e.target.value } })
                          }
                          aria-label={`Skill for ${t.title}`}
                        >
                          <option value="">No skill</option>
                          {skills.map((s) => (
                            <option key={s.id} value={s.id}>
                              {s.name}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td style={{ borderBottom: "1px solid #e5e7eb", padding: "0.5rem" }}>
                        <select
                          value={draft.apiKeyId}
                          onChange={(e) =>
                            setLinkDrafts({ ...linkDrafts, [t.id]: { ...draft, apiKeyId: e.target.value } })
                          }
                          aria-label={`AI for ${t.title}`}
                        >
                          <option value="">Default</option>
                          {keys.map((k) => (
                            <option key={k.id} value={k.id}>
                              {k.providerLabel} ({k.label})
                            </option>
                          ))}
                        </select>
                      </td>
                      <td style={{ borderBottom: "1px solid #e5e7eb", padding: "0.5rem", whiteSpace: "nowrap" }}>
                        <button type="button" onClick={() => saveTaskLink(t.id)}>
                          Save
                        </button>{" "}
                        {link ? <button type="button" onClick={() => removeTaskLink(t.id)}>Remove</button> : null}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </section>
      ) : null}

      {tab === "mcp" ? (
        <section>
          <h2>MCP</h2>
          <p>
            MCP is the connection that lets an AI subscription read the data in this ERP and, with a per-connection
            token, draft and schedule social posts and edit the website. Connect it in the AI app you use, and that
            AI can read Actus data and answer questions about the business from it. Without a token, an AI connected
            this way can only read.
          </p>
          <h3>Connection</h3>
          <p>
            Endpoint: <code>{mcpOrigin ? mcpOrigin + "/api/mcp" : "/api/mcp"}</code>
          </p>
          <p>
            In Claude, add it under Settings, Connectors, as a remote MCP server with that URL. In ChatGPT, add it
            as an MCP server in developer mode with the same URL. A company with several entities can add{" "}
            <code>?entity=Name</code> to the URL to read that company&apos;s data.
          </p>
          <h3>On or off</h3>
          {settings ? (
            <p>
              <label>
                <input
                  type="checkbox"
                  checked={settings.mcpEnabled}
                  onChange={(e) => saveSettingsPatch({ mcpEnabled: e.target.checked })}
                />{" "}
                MCP server answers requests
              </label>
            </p>
          ) : (
            <p>{admin ? "Loading settings…" : "MCP settings are admin-only."}</p>
          )}
          <h3>What an AI can read</h3>
          <ul>
            {MCP_READ_TOOLS.map(([name, detail]) => (
              <li key={name}>
                <code>{name}</code>. {detail}
              </li>
            ))}
          </ul>
          <h3>What an AI can change, with a token</h3>
          <p>
            The tools below need a per-connection token with the right scope. Mint one in Settings, MCP tokens.
            Website drafts only: a new page or post is always a draft, and only a token with publish permission can
            publish it. Social posts are drafts until they are scheduled, and the scheduler publishes a scheduled
            post when its date arrives.
          </p>
          <ul>
            {MCP_WRITE_TOOLS.map(([name, detail]) => (
              <li key={name}>
                <code>{name}</code>. {detail}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {tab === "apis" ? (
        <section>
          <h2>APIs</h2>
          <p>
            Connect whichever AI the business uses. Pick the provider, paste the key, and Actus talks to it in the
            right format. Keys are stored encrypted, never shown again, and never put in a backup: after a restore,
            re-enter each key here.
          </p>
          {!admin ? (
            <p>API keys and company settings are admin-only. Ask an admin to connect an AI.</p>
          ) : (
            <>
              <h3>Connect an AI</h3>
              <form onSubmit={addKey}>
                <p>
                  <label>
                    Provider
                    <br />
                    <select
                      value={keyProvider}
                      onChange={(e) => {
                        setKeyProvider(e.target.value);
                        setKeyModel("");
                        setKeyEndpoint("");
                      }}
                      style={{ padding: "0.5rem", marginTop: "0.25rem" }}
                    >
                      {providers.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.label}
                        </option>
                      ))}
                    </select>
                  </label>
                </p>
                {selectedProvider ? <p>{selectedProvider.blurb}</p> : null}
                <p>
                  <label>
                    Label (so you can tell two keys for the same provider apart)
                    <br />
                    <input
                      value={keyLabel}
                      onChange={(e) => setKeyLabel(e.target.value)}
                      placeholder={selectedProvider?.label ?? ""}
                      style={{ width: "100%", maxWidth: 480, padding: "0.5rem", marginTop: "0.25rem" }}
                    />
                  </label>
                </p>
                <p>
                  <label>
                    Model (leave blank for the default: {selectedProvider?.defaultModel || "none yet"})
                    <br />
                    <input
                      value={keyModel}
                      onChange={(e) => setKeyModel(e.target.value)}
                      style={{ width: "100%", maxWidth: 480, padding: "0.5rem", marginTop: "0.25rem" }}
                    />
                  </label>
                </p>
                {keyProvider === "flo" ? (
                  <p>
                    <label>
                      Flo API endpoint (Actus has none yet: add it here when one is available)
                      <br />
                      <input
                        value={keyEndpoint}
                        onChange={(e) => setKeyEndpoint(e.target.value)}
                        placeholder="https://…/chat/completions"
                        style={{ width: "100%", maxWidth: 480, padding: "0.5rem", marginTop: "0.25rem" }}
                      />
                    </label>
                  </p>
                ) : null}
                <p>
                  <label>
                    API key
                    <br />
                    <input
                      type="password"
                      value={keySecret}
                      onChange={(e) => setKeySecret(e.target.value)}
                      required
                      autoComplete="off"
                      style={{ width: "100%", maxWidth: 480, padding: "0.5rem", marginTop: "0.25rem" }}
                    />
                  </label>
                </p>
                <p>
                  <button type="submit" disabled={keyBusy}>
                    {keyBusy ? "Saving…" : "Save API key"}
                  </button>
                </p>
              </form>

              <h3>Connected ({keys.length})</h3>
              {keys.length === 0 ? (
                <p>No AI connected yet.</p>
              ) : (
                <ul>
                  {keys.map((k) => (
                    <li key={k.id} style={{ marginBottom: "1rem" }}>
                      <strong>
                        {k.providerLabel} ({k.label})
                      </strong>{" "}
                      · model {k.model || "default"} · key ending …{k.keyLast4}
                      {k.endpoint ? (
                        <>
                          {" "}· endpoint <code>{k.endpoint}</code>
                        </>
                      ) : null}
                      <p style={{ margin: "0.25rem 0" }}>
                        <button type="button" onClick={() => testKey(k.id)}>
                          Test connection
                        </button>{" "}
                        <button type="button" onClick={() => deleteKey(k.id, k.label)}>
                          Remove
                        </button>{" "}
                        {testResults[k.id] ? <span>{testResults[k.id]}</span> : null}
                      </p>
                    </li>
                  ))}
                </ul>
              )}

              <h3>Company settings</h3>
              {settings ? (
                <>
                  <p>
                    <label>
                      Default AI for tasks
                      <br />
                      <select
                        value={settings.defaultApiKeyId}
                        onChange={(e) => saveSettingsPatch({ defaultApiKeyId: e.target.value })}
                        style={{ padding: "0.5rem", marginTop: "0.25rem" }}
                      >
                        <option value="">None</option>
                        {keys.map((k) => (
                          <option key={k.id} value={k.id}>
                            {k.providerLabel} ({k.label})
                          </option>
                        ))}
                      </select>
                    </label>
                  </p>
                  <p>
                    <label>
                      AI that powers the chatbot
                      <br />
                      <select
                        value={settings.chatbotApiKeyId}
                        onChange={(e) => saveSettingsPatch({ chatbotApiKeyId: e.target.value })}
                        style={{ padding: "0.5rem", marginTop: "0.25rem" }}
                      >
                        <option value="">None</option>
                        {keys.map((k) => (
                          <option key={k.id} value={k.id}>
                            {k.providerLabel} ({k.label})
                          </option>
                        ))}
                      </select>
                    </label>
                  </p>
                  <p>
                    <label>
                      <input
                        type="checkbox"
                        checked={settings.chatWidgetEnabled !== false}
                        onChange={(e) => saveSettingsPatch({ chatWidgetEnabled: e.target.checked })}
                      />{" "}
                      Show the chat button in the bottom right of the ERP
                    </label>
                    <br />
                    <span>
                      The floating chat button appears on every ERP screen while this is on, even before an AI is
                      connected: its panel then explains where to connect one. People can pick which connected AI
                      and model answers, right inside the chat. Turn this off to hide the button for the whole
                      business. The Chat tab here keeps working either way. The same switch and chatbot AI picker
                      are also on the Chat tab.
                    </span>
                  </p>
                  <p>
                    Approvals: what the AI may do on its own
                    <br />
                    <label>
                      <input
                        type="radio"
                        name="approvalMode"
                        checked={settings.approvalMode === "ask"}
                        onChange={() => saveSettingsPatch({ approvalMode: "ask" })}
                      />{" "}
                      Ask first
                    </label>{" "}
                    <label>
                      <input
                        type="radio"
                        name="approvalMode"
                        checked={settings.approvalMode === "act"}
                        onChange={() => saveSettingsPatch({ approvalMode: "act" })}
                      />{" "}
                      Act and log it
                    </label>
                  </p>
                  <p>
                    This setting is the shape for later. The AI is read-only right now, so it changes nothing yet:
                    nothing is acted on, only read and answered.
                  </p>
                </>
              ) : (
                <p>Loading settings…</p>
              )}
            </>
          )}
        </section>
      ) : null}

      {tab === "chat" ? (
        <section>
          <h2>Chat</h2>
          <p>
            Ask about the business. The chatbot answers only from the information in this ERP, and when the ERP data
            does not cover the question it says it does not know. It never guesses.
          </p>
          <h3>Floating chat button</h3>
          {settings ? (
            <>
              <p>
                <label>
                  <input
                    type="checkbox"
                    checked={settings.chatWidgetEnabled !== false}
                    onChange={(e) => saveSettingsPatch({ chatWidgetEnabled: e.target.checked })}
                  />{" "}
                  Show the chat button in the bottom right of the ERP
                </label>
                <br />
                <span>
                  The button shows on every ERP screen while this is on, even with no AI connected or AI turned
                  off. Its panel then explains where to connect an AI. This is the same switch as Company
                  settings on the APIs tab.
                </span>
              </p>
              <p>
                <label>
                  AI that powers the chatbot
                  <br />
                  <select
                    value={settings.chatbotApiKeyId}
                    onChange={(e) => saveSettingsPatch({ chatbotApiKeyId: e.target.value })}
                    style={{ padding: "0.5rem", marginTop: "0.25rem" }}
                    disabled={keys.length === 0}
                  >
                    <option value="">{keys.length === 0 ? "No AI connected" : "None"}</option>
                    {keys.map((k) => (
                      <option key={k.id} value={k.id}>
                        {k.providerLabel} ({k.label}){k.model ? " · " + k.model : ""}
                        {k.provider === "flo" && !k.endpoint ? " · no endpoint yet" : ""}
                      </option>
                    ))}
                  </select>
                </label>
                <br />
                <span>
                  This is the chatbot AI picker, the same setting as Company settings on the APIs tab. Flo has
                  no endpoint yet, so a Flo key alone cannot answer until its endpoint is added on the APIs tab.
                </span>
              </p>
              {settings.aiEnabled === false ? (
                <p>AI is turned off for this business. The chat button still shows, and its panel says AI is off. An admin can turn AI on in Company settings on the APIs tab.</p>
              ) : null}
            </>
          ) : (
            <p>
              {admin
                ? "Loading the floating chat button switch and chatbot AI picker…"
                : "The floating chat button switch and the AI that powers the chatbot are admin settings, on the APIs tab under Company settings."}
            </p>
          )}
          {keys.length === 0 ? (
            <p>No AI connected yet. Add an API key in the APIs tab first. The floating chat button still shows in the ERP and explains this.</p>
          ) : (
            <>
              <p>
                <label>
                  Ask with
                  <br />
                  <select
                    value={chatKeyId}
                    onChange={(e) => setChatKeyId(e.target.value)}
                    style={{ padding: "0.5rem", marginTop: "0.25rem" }}
                  >
                    <option value="">Use the chatbot setting</option>
                    {keys.map((k) => (
                      <option key={k.id} value={k.id}>
                        {k.providerLabel} ({k.label}){k.model ? " · " + k.model : ""}
                        {k.provider === "flo" && !k.endpoint ? " · no endpoint yet" : ""}
                      </option>
                    ))}
                  </select>
                </label>
              </p>
              <div
                style={{
                  border: "1px solid #e5e7eb",
                  borderRadius: 8,
                  padding: "1rem",
                  minHeight: 200,
                  marginBottom: "1rem",
                }}
              >
                {chatMessages.length === 0 ? (
                  <p style={{ color: "#6b7280" }}>
                    No messages yet. Try asking how many open deals there are, or what a customer owes.
                  </p>
                ) : (
                  chatMessages.map((m, i) => (
                    <p key={i} style={{ margin: "0.75rem 0" }}>
                      <strong>{m.role === "user" ? "You" : "Assistant" + (m.provider ? ` (${m.provider})` : "")}:</strong>{" "}
                      {m.content}
                    </p>
                  ))
                )}
                {chatBusy ? <p style={{ color: "#6b7280" }}>Thinking…</p> : null}
              </div>
              <form onSubmit={sendChat}>
                <p style={{ display: "flex", gap: "0.5rem" }}>
                  <input
                    value={chatInput}
                    onChange={(e) => setChatInput(e.target.value)}
                    placeholder="Ask about the business…"
                    aria-label="Chat message"
                    style={{ flex: 1, padding: "0.5rem" }}
                  />
                  <button type="submit" disabled={chatBusy || !chatInput.trim()}>
                    Send
                  </button>
                </p>
              </form>
            </>
          )}
        </section>
      ) : null}
    </main>
    </StandaloneShell>
  );
}
