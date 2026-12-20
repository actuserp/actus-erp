// Templates page (Batch D, Dec 14, 2026, IDs 3 and 10). Install the
// included service business template, export this business's setup
// as a portable template file, or import a template file. Setup
// only: no customer records and no credentials ever travel in a
// template, and installing the same template twice creates no
// duplicates. The API enforces sign-in, Admin or Manager, and
// business access; this page only renders what it answers.
"use client";

import { useCallback, useEffect, useState } from "react";
import StandaloneShell from "@/components/StandaloneShell";
import { useConfirm } from "@/components/ConfirmModal";
import { guardedFetch } from "@/lib/preview-guard"; // A01: preview never writes

type Business = { entity: string; name: string };
type TemplateCard = {
  id: string; name: string; description: string; industry: string;
  summary: Record<string, number>;
};
type Installed = { templateId: string; templateName: string; lastInstalledAt: string };

const card: React.CSSProperties = {
  border: "1px solid var(--border, #ddd)", borderRadius: 12, padding: "1rem", marginBottom: "1rem",
};

function summaryLine(summary: Record<string, number>): string {
  return Object.entries(summary)
    .filter(([, n]) => n > 0)
    .map(([k, n]) => `${n} ${k}`)
    .join(", ");
}

export default function TemplatesPage() {
  const { confirm, confirmModal } = useConfirm();
  const [businesses, setBusinesses] = useState<Business[]>([]);
  const [entity, setEntity] = useState("");
  const [entityName, setEntityName] = useState("");
  const [templates, setTemplates] = useState<TemplateCard[]>([]);
  const [installed, setInstalled] = useState<Installed[]>([]);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async (wantEntity: string) => {
    const res = await guardedFetch("/api/templates" + (wantEntity ? `?entity=${encodeURIComponent(wantEntity)}` : ""));
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      setMessage(json.error || "Sign in as an Admin or Manager to use templates.");
      return;
    }
    setBusinesses(json.businesses ?? []);
    setEntity(json.entity ?? "");
    setEntityName(json.entityName ?? "");
    setTemplates(json.templates ?? []);
    setInstalled(json.installed ?? []);
  }, []);

  useEffect(() => {
    void load("");
  }, [load]);

  async function post(body: Record<string, unknown>) {
    setBusy(true);
    setMessage("");
    try {
      const res = await guardedFetch("/api/templates", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ entity, ...body }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setMessage(json.error || "That did not work.");
        return null;
      }
      return json;
    } finally {
      setBusy(false);
    }
  }

  async function installBuiltin(id: string) {
    const json = await post({ action: "install-builtin", templateId: id });
    if (!json) return;
    const created = Object.values(json.created ?? {}).reduce((a: number, n) => a + Number(n), 0);
    setMessage(
      created > 0
        ? `Installed "${json.templateName}" into ${json.entityName || entityName}. Setup only; no records were added.`
        : `"${json.templateName}" is already installed in ${json.entityName || entityName}. Nothing was duplicated.`
    );
    await load(entity);
  }

  async function importFile(file: File) {
    let template: unknown;
    try {
      template = JSON.parse(await file.text());
    } catch {
      setMessage("That file is not a template JSON file.");
      return;
    }
    const preview = await post({ action: "preview", template });
    if (!preview) return;
    const t = preview.template;
    if (!(await confirm({ title: `Install "${t.name}" into ${entityName || "this business"}?`, body: `It carries ${summaryLine(t.summary)}. Setup only, no records.`, confirmLabel: "Install template" }))) {
      return;
    }
    const json = await post({ action: "import", template });
    if (!json) return;
    setMessage(`Installed "${json.templateName}" into ${json.entityName || entityName}.`);
    await load(entity);
  }

  return (
    <StandaloneShell active="templates">
    {confirmModal}
    <main style={{ maxWidth: 860, margin: "0 auto", padding: "2rem 1rem" }}>
      <h1>Templates</h1>
      <p>
        A template is a business setup with none of its records: sidebar, databases and
        fields, views, process maps and SOPs, automations and AI skills, roles and
        permissions, dashboards, and constraint mappings. No customer rows and no
        credentials ever travel in one. Installing the same template twice creates no
        duplicates.
      </p>
      {businesses.length > 1 && (
        <label style={{ display: "block", marginBottom: "1rem" }}>
          Business{" "}
          <select
            value={entity}
            onChange={(e) => void load(e.target.value)}
          >
            {businesses.map((b) => (
              <option key={b.entity} value={b.entity}>{b.name}</option>
            ))}
          </select>
        </label>
      )}
      {entityName && <p>Working in <strong>{entityName}</strong>.</p>}
      {message && <p role="status" style={card}>{message}</p>}

      <h2>Included templates</h2>
      {templates.map((t) => (
        <section key={t.id} style={card}>
          <h3 style={{ marginTop: 0 }}>{t.name}</h3>
          <p>{t.description}</p>
          <p>{summaryLine(t.summary)}</p>
          <button disabled={busy} onClick={() => void installBuiltin(t.id)}>
            Install into {entityName || "this business"}
          </button>
        </section>
      ))}

      <h2>Export this setup</h2>
      <section style={card}>
        <p>
          Download {entityName || "this business"}&rsquo;s setup as a template file to
          install into another business or a fresh Actus. Records, people, and keys stay behind.
        </p>
        <a href={`/api/templates?export=1&entity=${encodeURIComponent(entity)}`}>
          Download template file
        </a>
      </section>

      <h2>Import a template</h2>
      <section style={card}>
        <p>Pick a template file. You see what it carries before anything is installed.</p>
        <input
          type="file"
          accept="application/json,.json"
          disabled={busy}
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) void importFile(file);
            e.target.value = "";
          }}
        />
      </section>

      {installed.length > 0 && (
        <>
          <h2>Already installed here</h2>
          <ul>
            {installed.map((i) => (
              <li key={i.templateId}>{i.templateName}</li>
            ))}
          </ul>
        </>
      )}
    </main>
    </StandaloneShell>
  );
}
