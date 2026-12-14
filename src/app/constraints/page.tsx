// Constraints page (Dec 10, 2026, constraint feature). The Hormozi
// supply/demand finder: one page that names the one constraint
// holding the business back and helps prescribe the fix.
//
// The verdict comes from GET /api/constraints, which runs the rules
// engine over the ERP's own data (leads, quotes, orders, invoices,
// support tickets, and time per step). When the data cannot support
// a call the verdict is "unknown" and the page says what is missing
// instead of inventing a constraint.
//
// The chat panel is a thin client over the AI section's chatbot,
// POST /api/ai/chat (merged to main Dec 10, 2026 as f751a17): it
// sends the current analysis as context with the user's question,
// and the chatbot answers only from ERP data, saying it does not
// know when the data does not cover it. The panel does not duplicate
// the chatbot; the 404 branch is a defensive fallback if the route
// is ever missing.
// No em dashes anywhere in the copy on this page.
"use client";

import { useCallback, useEffect, useState } from "react";
import StandaloneShell from "@/components/StandaloneShell";

type Signal = { id: string; label: string; side: "supply" | "demand"; detail: string; weight: number; count: number };
type FunnelStage = { stage: string; label: string; measured: string; detail: string; health: "good" | "weak" | "unknown" };
type Prescription = { title: string; detail: string; side: "supply" | "demand" };
type CategorizedProcess = {
  id: string;
  title: string;
  kind: "workflow" | "process tree";
  category: "Demand" | "Supply" | "Operations" | "";
  pain: number;
  painLabel: string;
  href: string;
};
const CATEGORY_DOT: Record<string, string> = { Demand: "#0072b2", Supply: "#d55e00", Operations: "#009e73" };

type Analysis = {
  verdict: "supply" | "demand" | "unknown";
  verdictReason: string;
  confidence: "high" | "medium" | "low";
  measuredAt: string;
  signals: Signal[];
  funnel: FunnelStage[];
  bottleneck: { stage: string; label: string; detail: string } | null;
  prescriptions: Prescription[];
  constrainedProcesses: CategorizedProcess[];
  operationsProcesses: CategorizedProcess[];
  categoryCounts: { Demand: number; Supply: number; Operations: number; uncategorized: number; total: number };
  coverage: { deals: number; quotes: number; orders: number; invoices: number; tickets: number; tasks: number };
  entity?: string;
  entityName?: string;
};

type ChatMessage = { role: "user" | "assistant"; content: string };

function verdictTitle(verdict: Analysis["verdict"]): string {
  if (verdict === "supply") return "Supply constrained";
  if (verdict === "demand") return "Demand constrained";
  return "Not enough data to call it yet";
}

function analysisSummary(a: Analysis): string {
  const lines = [
    `Current constraint analysis for this business (measured ${a.measuredAt}):`,
    `- Verdict: ${verdictTitle(a.verdict)}. ${a.verdictReason}`,
  ];
  if (a.bottleneck) lines.push(`- Bottleneck stage: ${a.bottleneck.label}. ${a.bottleneck.detail}`);
  for (const s of a.signals) lines.push(`- ${s.label}: ${s.detail}`);
  if (a.prescriptions.length > 0) {
    lines.push(`- Prescriptions so far: ${a.prescriptions.map((p) => p.title).join("; ")}.`);
  }
  return lines.join("\n");
}

export default function ConstraintsPage() {
  const [analysis, setAnalysis] = useState<Analysis | null>(null);
  const [error, setError] = useState("");
  // Loading starts true: the first check runs on mount, and the page
  // must say so instead of showing a blank area under the header until
  // the verdict arrives.
  const [loading, setLoading] = useState(true);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [chatNote, setChatNote] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      // Read the entity the ERP switcher last picked, so the verdict
      // matches the books on screen. The server validates the pick
      // against the entities this user may access.
      let picked = "";
      try {
        picked = window.localStorage.getItem("actus-entity-choice") || "";
      } catch {
        picked = "";
      }
      const res = await fetch("/api/constraints" + (picked ? "?entity=" + encodeURIComponent(picked) : ""));
      const body = (await res.json()) as Analysis & { error?: string };
      if (!res.ok) {
        setAnalysis(null);
        setError(body.error ?? `Could not read the constraint analysis (HTTP ${res.status}).`);
        return;
      }
      setAnalysis(body);
    } catch {
      setAnalysis(null);
      setError("Could not reach the constraint analysis. Is the app running?");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const sendChat = useCallback(async () => {
    const question = draft.trim();
    if (!question || sending || !analysis) return;
    setDraft("");
    setChatNote("");
    const next = [...messages, { role: "user" as const, content: question }];
    setMessages(next);
    setSending(true);
    try {
      const res = await fetch("/api/ai/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: `${analysisSummary(analysis)}\n\nThe user asks: ${question}`,
          history: next.slice(-10),
        }),
      });
      const body = (await res.json()) as { reply?: string; provider?: string; error?: string };
      if (res.status === 404) {
        setChatNote("The AI chat route is missing. The AI section needs to be merged first.");
        return;
      }
      if (!res.ok || !body.reply) {
        setChatNote(body.error ?? `The chatbot could not answer (HTTP ${res.status}).`);
        return;
      }
      setMessages([...next, { role: "assistant", content: body.reply }]);
    } catch {
      setChatNote("Could not reach the chatbot. Is the app running?");
    } finally {
      setSending(false);
    }
  }, [draft, sending, analysis, messages]);

  return (
    <StandaloneShell active="constraints">
    <main style={{ fontFamily: "system-ui", maxWidth: 960, margin: "2rem auto", padding: "0 1rem" }}>
      <h1>Constraints</h1>
      <p>
        The one constraint holding the business back, named from live data. At its core the business
        is either supply constrained or demand constrained, never both at the same time.
      </p>
      <p>
        <button onClick={load} disabled={loading}>
          {loading ? "Checking…" : "Recheck"}
        </button>
      </p>
      {loading && !analysis && <p>Checking the business data…</p>}
      {error !== "" && (
        <p>
          <strong>{error}</strong>
        </p>
      )}
      {analysis && (
        <>
          <h2>{verdictTitle(analysis.verdict)}</h2>
          <p>
            {analysis.verdictReason} Confidence: {analysis.confidence}. Measured {analysis.measuredAt}
            {analysis.entityName ? ` in ${analysis.entityName}` : ""} from{" "}
            {analysis.coverage.deals} deals, {analysis.coverage.quotes} quotes, {analysis.coverage.orders} orders,{" "}
            {analysis.coverage.invoices} invoices, {analysis.coverage.tickets} support tickets, and{" "}
            {analysis.coverage.tasks} tasks.
          </p>
          {analysis.bottleneck && (
            <p>
              <strong>Bottleneck: {analysis.bottleneck.label}.</strong> {analysis.bottleneck.detail}
            </p>
          )}
          <h2>What the data shows</h2>
          {analysis.signals.length === 0 ? (
            <p>No strong signals either way yet.</p>
          ) : (
            <ul>
              {analysis.signals.map((s) => (
                <li key={s.id}>
                  <strong>
                    {s.label} ({s.side}).
                  </strong>{" "}
                  {s.detail}
                </li>
              ))}
            </ul>
          )}
          <h2>The funnel, stage by stage</h2>
          <table style={{ width: "100%", borderCollapse: "collapse" }}>
            <thead>
              <tr>
                <th style={{ textAlign: "left", borderBottom: "1px solid #e5e7eb", padding: "0.5rem" }}>Stage</th>
                <th style={{ textAlign: "left", borderBottom: "1px solid #e5e7eb", padding: "0.5rem" }}>Measured</th>
                <th style={{ textAlign: "left", borderBottom: "1px solid #e5e7eb", padding: "0.5rem" }}>Health</th>
              </tr>
            </thead>
            <tbody>
              {analysis.funnel.map((f) => (
                <tr key={f.stage}>
                  <td style={{ borderBottom: "1px solid #e5e7eb", padding: "0.5rem", fontWeight: 600 }}>{f.label}</td>
                  <td style={{ borderBottom: "1px solid #e5e7eb", padding: "0.5rem" }}>
                    {f.measured}. {f.detail}
                  </td>
                  <td style={{ borderBottom: "1px solid #e5e7eb", padding: "0.5rem" }}>{f.health}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <h2>Processes on the constrained side</h2>
          {analysis.categoryCounts.Demand + analysis.categoryCounts.Supply + analysis.categoryCounts.Operations === 0 ? (
            <p>
              No processes are categorized yet. Open a workflow or a process tree and set its Category to Demand,
              Supply, or Operations, and this section will name the processes sitting on the constrained side.
            </p>
          ) : analysis.verdict === "unknown" ? (
            <p>
              The verdict is not clear yet, so no side is named. Categorized so far: {analysis.categoryCounts.Demand}{" "}
              demand, {analysis.categoryCounts.Supply} supply, {analysis.categoryCounts.Operations} operations
              {analysis.categoryCounts.uncategorized > 0
                ? `, and ${analysis.categoryCounts.uncategorized} still uncategorized`
                : ""}
              .
            </p>
          ) : analysis.constrainedProcesses.length === 0 ? (
            <p>
              No {analysis.verdict} processes are categorized yet. Tag the {analysis.verdict} side of the process
              tree and the processes to fix first will list here, most painful first.
            </p>
          ) : (
            <>
              <p>
                These {analysis.verdict} processes sit on the constrained side, most painful first. Fixing them is
                where the constraint loosens.
              </p>
              <ol>
                {analysis.constrainedProcesses.map((proc) => (
                  <li key={proc.kind + proc.id}>
                    <span
                      aria-hidden="true"
                      style={{
                        display: "inline-block",
                        width: 10,
                        height: 10,
                        borderRadius: "50%",
                        background: CATEGORY_DOT[proc.category] ?? "#999",
                        marginRight: 8,
                      }}
                    />
                    <a href={proc.href}>{proc.title}</a> ({proc.kind}, {proc.painLabel})
                  </li>
                ))}
              </ol>
            </>
          )}
          {analysis.operationsProcesses.length > 0 && (
            <>
              <h3>Operations processes</h3>
              <p>
                These support both sides, so they are signals to watch rather than the constraint itself:{" "}
                {analysis.operationsProcesses.map((proc, i) => (
                  <span key={proc.kind + proc.id}>
                    {i > 0 ? ", " : ""}
                    <a href={proc.href}>{proc.title}</a>
                  </span>
                ))}
                .
              </p>
            </>
          )}
          <h2>What to fix first</h2>
          <ol>
            {analysis.prescriptions.map((p) => (
              <li key={p.title}>
                <strong>{p.title}.</strong> {p.detail}
              </li>
            ))}
          </ol>
          <h2>Ask about the fix</h2>
          <p>
            The chatbot answers only from the business information in the ERP. If the data does not
            cover your question, it says it does not know.
          </p>
          <div style={{ border: "1px solid #e5e7eb", borderRadius: "0.5rem", padding: "1rem", marginBottom: "1rem" }}>
            {messages.length === 0 && <p>No messages yet. Ask how to fix the constraint above.</p>}
            {messages.map((m, i) => (
              <p key={i}>
                <strong>{m.role === "user" ? "You" : "AI"}:</strong> {m.content}
              </p>
            ))}
            {chatNote !== "" && <p>{chatNote}</p>}
          </div>
          <div style={{ display: "flex", gap: "0.5rem" }}>
            <input
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") sendChat();
              }}
              placeholder="Ask how to de-constrain the business…"
              disabled={sending}
              style={{ flex: 1, padding: "0.5rem" }}
            />
            <button onClick={sendChat} disabled={sending || draft.trim() === ""}>
              {sending ? "Asking…" : "Ask"}
            </button>
          </div>
        </>
      )}
    </main>
    </StandaloneShell>
  );
}
