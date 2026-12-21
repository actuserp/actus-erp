// Constraints page (Dec 10, 2026; Batch B Dec 14, 2026, IDs 21 to
// 30). The dashboard answers six questions at the top: what is
// limiting growth, what is the evidence, which process, how much
// profit is unlocked, who owns it, and what did the intervention
// do. Below that sit the competing scores, capacity in hours, stage
// meanings with unmapped stages flagged for mapping, the funnel,
// experiments with owner, target, review date and baseline, the
// owner-confirmed cause form, and the AI chat seam.
// No em dashes anywhere in the copy on this page.
"use client";

import { useCallback, useEffect, useState } from "react";
import StandaloneShell from "@/components/StandaloneShell";
import { useConfirm } from "@/components/ConfirmModal";
import { guardedFetch } from "@/lib/preview-guard"; // A01: preview never writes

type Signal = { id: string; label: string; side: string; detail: string; weight: number; score: number; count: number; amount: number };
type FunnelStage = { stage: string; label: string; measured: string; detail: string; health: string };
type Prescription = { title: string; detail: string; side: string };
type CategorizedProcess = {
  id: string; title: string; kind: string; category: string; pain: number; painLabel: string; href: string;
  queuedHours?: number; overdueCount?: number;
};
const CATEGORY_DOT: Record<string, string> = { Demand: "#0072b2", Supply: "#d55e00", Operations: "#009e73" };

type Experiment = {
  id: string; title: string; side: string; bottleneckStage: string; owner: string;
  targetMetric: string; targetValue: number; baselineValue: number; status: string;
  reviewDate: string; intervention: string; resultValue: number | null; resultNote: string;
};

type Analysis = {
  verdict: "supply" | "demand" | "mixed" | "insufficient";
  confirmedVerdict: string;
  verdictReason: string;
  confidence: string;
  confidenceReasons: string[];
  measuredAt: string;
  scores: { supply: number; demand: number };
  signals: Signal[];
  funnel: FunnelStage[];
  bottleneck: { stage: string; label: string; detail: string } | null;
  prescriptions: Prescription[];
  constrainedProcesses: CategorizedProcess[];
  operationsProcesses: CategorizedProcess[];
  categoryCounts: { Demand: number; Supply: number; Operations: number; uncategorized: number; total: number };
  coverage: { deals: number; quotes: number; orders: number; invoices: number; tickets: number; tasks: number };
  evidence: {
    sampleSize: number; materialAmount: number; freshnessDays: number | null; unmappedCount: number; notes: string[];
    confidenceCap?: string;
    sourceFreshness?: { source: string; label: string; state: string; count: number; lastUpdated: string; ageDays: number | null; capsConfidence: boolean; detail: string; fix: string }[];
  };
  stageMeanings: { source: string; stage: string; meaning: string | null; origin: string; count: number }[];
  unmappedStages: { source: string; stage: string; count: number }[];
  capacity: {
    bookedHours: number; availableHours: number; spareHours: number; utilization: number | null;
    overloaded?: boolean; outstandingBookedHours?: number;
    committedOrders: number; committedValue: number; committedHours: number | null;
    people: { person: string; team: string; bookedHours: number; availableHours: number; utilization: number | null; overloaded?: boolean; outstandingBookedHours?: number }[];
    status: string; detail: string;
  };
  conversion: { detail: string; byService: { service: string; decided: number; accepted: number; rate: number | null }[] };
  profitUnlocked: {
    amount: number | null; detail: string; assumptions: string[];
    scenarios?: { id: string; label: string; amount: number | null; detail: string; assumptions: string[] }[];
  };
  limitingStep: { title: string; href: string; queuedHours: number; overdueCount: number; detail: string } | null;
  constraintRanking?: {
    winner: { id: string; title: string } | null; winnerReason: string; queueRevision?: string;
    candidates: {
      id: string; title: string; category: string; href: string;
      waitingVisits: number; blockedVisits: number; unlinkedVisits: number;
      overdueJobsAffected: number; oldestOverdueMinutes: number; oldestWaitMinutes: number;
      eligibleLaborMinutes: number; staffedCount: number; uncovered: boolean;
      availableMinutes?: number | null; loadRatio: number | null; rootCauseEligible: boolean; ineligibleReason: string;
      historyCompletedRuns: number;
      evidence: {
        linkedJobs: { dbKey: string; recordId: string; title: string; href: string }[];
        role: string; action: string; defer: string; confidence: string;
        counterevidence: string[];
        experiment: { baseline: number; baselineLabel: string; metric: string; owner: string; reviewDate: string; outcome: string | null };
      };
    }[];
  };
  workQueue?: { revision: string; generatedAt: string; summary: Record<string, unknown> } | null;
  owner: string;
  experiments: Experiment[];
  override: { verdict: string; cause: string; evidence: string; reviewDate: string; owner: string } | null;
  sourceStatus: { source: string; status: string; count: number; lastUpdated: string; detail: string }[];
  dashboard: {
    limitingGrowth: string; evidence: string; process: string;
    profitUnlocked: string; owner: string; interventionResult: string;
  };
  entity?: string;
  entityName?: string;
};

type ChatMessage = { role: "user" | "assistant"; content: string };

function verdictTitle(verdict: Analysis["verdict"]): string {
  if (verdict === "supply") return "Supply constrained";
  if (verdict === "demand") return "Demand constrained";
  if (verdict === "mixed") return "Mixed evidence";
  return "Insufficient evidence";
}

function pickedEntity(): string {
  try {
    return window.localStorage.getItem("actus-entity-choice") || "";
  } catch {
    return "";
  }
}

const inputStyle = { padding: "0.5rem", border: "1px solid #d1d5db", borderRadius: "0.375rem" } as const;
const cardStyle = { border: "1px solid #e5e7eb", borderRadius: "0.5rem", padding: "1rem" } as const;

export default function ConstraintsPage() {
  const { confirm, confirmModal } = useConfirm();
  const [analysis, setAnalysis] = useState<Analysis | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  // Dec 19, 2026 audit item 4: the shell boots asynchronously
  // (session, then state, then crm-app init) and this page's
  // content is portaled into it only after that. Until both the
  // shell nav and the analysis are ready, a status card outside
  // the portal keeps the route from reading as a blank page.
  const [shellReady, setShellReady] = useState(false);
  const [saving, setSaving] = useState("");
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [chatNote, setChatNote] = useState("");
  const [windowDays, setWindowDays] = useState("90");
  const [targetWins, setTargetWins] = useState("3");
  const [extraHours, setExtraHours] = useState("");
  const [changeCost, setChangeCost] = useState("");
  const [expForm, setExpForm] = useState({ title: "", owner: "", targetMetric: "supply score", targetValue: "", reviewDate: "", intervention: "" });
  const [ovrForm, setOvrForm] = useState({ verdict: "supply", cause: "", evidence: "", reviewDate: "", owner: "" });
  const [resultForms, setResultForms] = useState<Record<string, { value: string; note: string }>>({});
  const [expQuery, setExpQuery] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const picked = pickedEntity();
      const params = new URLSearchParams();
      if (picked) params.set("entity", picked);
      if (windowDays) params.set("windowDays", windowDays);
      if (targetWins) params.set("targetWins", targetWins);
      if (extraHours) params.set("extraCapacityHours", extraHours);
      if (changeCost) params.set("changeCost", changeCost);
      const res = await guardedFetch("/api/constraints?" + params.toString());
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
  }, [windowDays, targetWins, extraHours, changeCost]);

  useEffect(() => {
    load();
    // First load only; Recheck applies window and target changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (shellReady) return;
    const check = () => {
      const nav = document.getElementById("moduleNav");
      const host = document.getElementById("pageInner");
      // Signed out or shell failed, StandaloneShell renders the
      // content directly with no ERP shell (#app) to wait for.
      if (!document.getElementById("app")) {
        setShellReady(true);
      } else if (nav && nav.childElementCount > 0 && host && host.childElementCount > 0) {
        setShellReady(true);
      }
    };
    check();
    const timer = window.setInterval(check, 100);
    return () => window.clearInterval(timer);
  }, [shellReady]);

  // Direct load with a hash (for example /constraints#experiments
  // from search) lands on that section once the analysis renders;
  // the browser's own anchor jump runs before the section exists.
  useEffect(() => {
    if (!analysis) return;
    const id = window.location.hash.replace(/^#/, "");
    if (!id) return;
    document.getElementById(id)?.scrollIntoView();
  }, [analysis]);

  const post = useCallback(async (payload: Record<string, unknown>, label: string) => {
    setSaving(label);
    setError("");
    try {
      const res = await guardedFetch("/api/constraints", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...payload, entity: pickedEntity() }),
      });
      const body = (await res.json()) as Analysis & { error?: string };
      if (!res.ok) {
        setError(body.error ?? `Could not save (HTTP ${res.status}).`);
        return false;
      }
      setAnalysis(body);
      return true;
    } catch {
      setError("Could not reach the constraint analysis. Is the app running?");
      return false;
    } finally {
      setSaving("");
    }
  }, []);

  const sendChat = useCallback(async () => {
    const question = draft.trim();
    if (!question || sending || !analysis) return;
    setDraft("");
    setChatNote("");
    const next = [...messages, { role: "user" as const, content: question }];
    setMessages(next);
    setSending(true);
    try {
      const summary = [
        `Current constraint analysis (measured ${analysis.measuredAt}):`,
        `- Verdict: ${verdictTitle(analysis.verdict)}. ${analysis.verdictReason}`,
        `- Scores: supply ${analysis.scores.supply}, demand ${analysis.scores.demand}. Confidence ${analysis.confidence}.`,
        `- Capacity: ${analysis.capacity.detail}`,
        `- Profit scenario: ${analysis.profitUnlocked.detail}`,
        ...(analysis.evidence.sourceFreshness ?? [])
          .filter((f) => f.capsConfidence)
          .map((f) => `- Source problem: ${f.detail} Fix: ${f.fix}`),
        ...analysis.signals.map((s) => `- ${s.label}: ${s.detail}`),
      ].join("\n");
      const res = await guardedFetch("/api/ai/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: `${summary}\n\nThe user asks: ${question}`, history: next.slice(-10) }),
      });
      const body = (await res.json()) as { reply?: string; error?: string };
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

  function goBack() {
    if (window.history.length > 1) window.history.back();
    else window.location.href = "/erp";
  }

  const sixQuestions = analysis
    ? [
        ["What is limiting growth?", analysis.dashboard.limitingGrowth],
        ["What is the evidence?", analysis.dashboard.evidence],
        ["Which process?", analysis.dashboard.process],
        ["How much profit is unlocked?", analysis.dashboard.profitUnlocked],
        ["Who owns it?", analysis.dashboard.owner],
        ["What did the intervention do?", analysis.dashboard.interventionResult],
      ]
    : [];

  const showLoadingCard = !shellReady || (loading && !analysis && error === "");
  return (
    <>
      {showLoadingCard ? (
        <div
          role="status"
          aria-live="polite"
          style={{
            position: "fixed",
            left: "50%",
            bottom: 24,
            transform: "translateX(-50%)",
            zIndex: 55,
            display: "flex",
            gap: "0.75rem",
            alignItems: "center",
            maxWidth: "min(560px, calc(100vw - 32px))",
            padding: "0.75rem 1rem",
            border: "1px solid #d1d5db",
            borderRadius: 10,
            background: "#fff",
            color: "#111827",
            boxShadow: "0 12px 32px rgba(30, 28, 20, 0.16)",
            fontFamily: "system-ui",
            pointerEvents: "none",
          }}
        >
          <button type="button" onClick={goBack} style={{ pointerEvents: "auto", whiteSpace: "nowrap" }}>
            ← Back
          </button>
          <span>
            <strong>Constraints.</strong> Checking the business data…
          </span>
        </div>
      ) : null}
      <StandaloneShell active="constraints">
        {confirmModal}
        <main style={{ fontFamily: "system-ui", maxWidth: 960, margin: "2rem auto", padding: "0 1rem" }}>
          <p>
            <button type="button" onClick={goBack}>
              ← Back
            </button>
          </p>
          <h1>Constraints</h1>
        <p>
          The one constraint holding the business back, named from live data. Supply and demand
          evidence compete openly: tied evidence reads mixed, thin evidence reads insufficient,
          and neither is dressed up as a verdict. <a href="#experiments">Jump to experiments</a> to
          search, complete, or delete one.
        </p>
        <p style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap", alignItems: "center" }}>
          <button onClick={load} disabled={loading}>
            {loading ? "Checking…" : "Recheck"}
          </button>
          <label>
            Window days{" "}
            <input style={{ ...inputStyle, width: 70 }} value={windowDays} onChange={(e) => setWindowDays(e.target.value)} inputMode="numeric" />
          </label>
          <label>
            Target wins{" "}
            <input style={{ ...inputStyle, width: 60 }} value={targetWins} onChange={(e) => setTargetWins(e.target.value)} inputMode="numeric" />
          </label>
          <label>
            Added or freed hours (supply scenario){" "}
            <input style={{ ...inputStyle, width: 70 }} value={extraHours} onChange={(e) => setExtraHours(e.target.value)} inputMode="numeric" placeholder="Enter hours" />
          </label>
          <label>
            Change cost{" "}
            <input style={{ ...inputStyle, width: 80 }} value={changeCost} onChange={(e) => setChangeCost(e.target.value)} inputMode="numeric" placeholder="0" />
          </label>
        </p>
        {loading && !analysis && (
          <p role="status" aria-live="polite">
            Checking the business data… The sidebar and Back stay live while this loads.
          </p>
        )}
        {error !== "" && (
          <p>
            <strong>{error}</strong>
          </p>
        )}
        {analysis && (
          <>
            <h2>
              {verdictTitle(analysis.verdict)}
              {analysis.confirmedVerdict ? ` (owner confirmed: ${analysis.confirmedVerdict})` : ""}
            </h2>
            <p>
              {analysis.verdictReason} Confidence: {analysis.confidence}. Measured {analysis.measuredAt}
              {analysis.entityName ? ` in ${analysis.entityName}` : ""} from {analysis.coverage.deals} deals,{" "}
              {analysis.coverage.quotes} quotes, {analysis.coverage.orders} orders, {analysis.coverage.invoices}{" "}
              invoices, {analysis.coverage.tickets} support tickets, and {analysis.coverage.tasks} tasks.
            </p>
            <p>
              <strong>
                Supply score {analysis.scores.supply} against demand score {analysis.scores.demand}.
              </strong>{" "}
              {analysis.confidenceReasons.join(" ")}
            </p>
            {analysis.bottleneck && (
              <p>
                <strong>Bottleneck: {analysis.bottleneck.label}.</strong> {analysis.bottleneck.detail}
              </p>
            )}

            <h2>The six questions</h2>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))", gap: "1rem" }}>
              {sixQuestions.map(([q, a]) => (
                <section key={q} style={cardStyle}>
                  <h3 style={{ marginTop: 0 }}>{q}</h3>
                  <p style={{ marginBottom: 0 }}>{a}</p>
                </section>
              ))}
            </div>

            <h2>Capacity in hours</h2>
            <p>{analysis.capacity.detail}</p>
            {analysis.capacity.people.length > 0 && (
              <table style={{ width: "100%", borderCollapse: "collapse" }}>
                <thead>
                  <tr>
                    {["Person", "Booked hours", "Available hours", "Booked"].map((h) => (
                      <th key={h} style={{ textAlign: "left", borderBottom: "1px solid #e5e7eb", padding: "0.5rem" }}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {analysis.capacity.people.map((p) => (
                    <tr key={p.person + p.team}>
                      <td style={{ borderBottom: "1px solid #e5e7eb", padding: "0.5rem" }}>{p.person}{p.team ? ` (${p.team})` : ""}</td>
                      <td style={{ borderBottom: "1px solid #e5e7eb", padding: "0.5rem" }}>{p.bookedHours}</td>
                      <td style={{ borderBottom: "1px solid #e5e7eb", padding: "0.5rem" }}>{p.availableHours}</td>
                      <td style={{ borderBottom: "1px solid #e5e7eb", padding: "0.5rem" }}>
                        {p.overloaded
                          ? `over capacity (${p.outstandingBookedHours ?? p.bookedHours} booked hours, no net capacity)`
                          : p.utilization === null
                            ? "unknown"
                            : `${Math.round(p.utilization * 100)}%`}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}

            <h2>What the data shows</h2>
            {analysis.signals.length === 0 ? (
              <p>No strong signals either way yet.</p>
            ) : (
              <ul>
                {analysis.signals.map((s) => (
                  <li key={s.id}>
                    <strong>
                      {s.label} ({s.side}, score {s.score}).
                    </strong>{" "}
                    {s.detail}
                  </li>
                ))}
              </ul>
            )}
            {analysis.evidence.notes.length > 0 && (
              <ul>
                {analysis.evidence.notes.map((n) => (
                  <li key={n}>{n}</li>
                ))}
              </ul>
            )}
            <p>
              <strong>Conversion:</strong> {analysis.conversion.detail}
              {analysis.conversion.byService.length > 1
                ? " By service: " +
                  analysis.conversion.byService
                    .map((g) => `${g.service} ${g.accepted} of ${g.decided}${g.rate === null ? "" : ` (${Math.round(g.rate * 100)}%)`}`)
                    .join(", ") +
                  "."
                : ""}
            </p>
            <div>
              <p>
                <strong>{analysis.verdict === "insufficient" ? "Profit scenario:" : "Profit unlocked (modeled scenario):"}</strong>{" "}
                {analysis.profitUnlocked.detail}
                {analysis.profitUnlocked.assumptions.length > 0 ? " " + analysis.profitUnlocked.assumptions.join(" ") : ""}
              </p>
              {analysis.verdict === "mixed" && (analysis.profitUnlocked.scenarios ?? []).length > 0 && (
                <ul>
                  {(analysis.profitUnlocked.scenarios ?? []).map((sc) => (
                    <li key={sc.id}>
                      <strong>{sc.label}.</strong> {sc.detail}
                      {sc.assumptions.length > 0 ? " " + sc.assumptions.join(" ") : ""}
                    </li>
                  ))}
                </ul>
              )}
            </div>
            {analysis.limitingStep && (
              <p>
                <strong>Limiting step:</strong> <a href={analysis.limitingStep.href}>{analysis.limitingStep.title}</a>.{" "}
                {analysis.limitingStep.detail}
              </p>
            )}

            <h2>Constraint drilldown</h2>
            <p>
              Ranked from the live work queue: blocked and waiting visits only, one count per job
              and per visit. Order is overdue jobs affected, then oldest overdue, then eligible
              labor, then a stable step id. Completed history is context beside the queue and
              never outranks waiting work. Load ratio sits beside the ranking and never changes it.
            </p>
            {!analysis.constraintRanking || analysis.constraintRanking.candidates.length === 0 ? (
              <p>{analysis.constraintRanking?.winnerReason || "No blocked or waiting work is ranked right now."}</p>
            ) : (
              <>
                {analysis.constraintRanking.winner ? (
                  <p><strong>Current winner:</strong> {analysis.constraintRanking.winner.title}. {analysis.constraintRanking.winnerReason}</p>
                ) : (
                  <p><strong>No winner:</strong> {analysis.constraintRanking.winnerReason}</p>
                )}
                <ol>
                  {analysis.constraintRanking.candidates.map((c) => (
                    <li key={c.id} style={{ marginBottom: "1rem" }}>
                      <a href={c.href}>{c.title}</a> ({c.category || "Uncategorized"})
                      {analysis.constraintRanking?.winner?.id === c.id ? " (winner)" : ""}
                      <br />
                      {c.overdueJobsAffected} overdue job{c.overdueJobsAffected === 1 ? "" : "s"} affected,
                      oldest overdue {c.oldestOverdueMinutes} minutes, {c.blockedVisits} blocked and{" "}
                      {c.waitingVisits} waiting visit{c.waitingVisits === 1 ? "" : "s"},
                      oldest wait {c.oldestWaitMinutes} minutes, {c.eligibleLaborMinutes} eligible labor minutes.
                      <br />
                      Role: {c.evidence.role || "Unassigned"}. Staffed eligible people: {c.staffedCount}
                      {c.uncovered ? " (uncovered)" : ""}. Waiting work as a share of weekly capacity (split equally across waiting steps):{" "}
                      {c.loadRatio === null
                        ? c.uncovered ? "no staff assigned" : c.availableMinutes ? "missing step duration" : "missing or ambiguous weekly capacity"
                        : Math.round(c.loadRatio * 100) + "% of " + Math.round(c.availableMinutes ?? 0) + " minutes"}.
                      History context: {c.historyCompletedRuns} completed runs passed this step before. History does not rank.
                      {!c.rootCauseEligible && c.ineligibleReason ? <><br />{c.ineligibleReason}</> : null}
                      <br />
                      Linked jobs:{" "}
                      {c.evidence.linkedJobs.length === 0
                        ? "none linked yet"
                        : c.evidence.linkedJobs.map((j, i) => (
                            <span key={j.dbKey + j.recordId}>
                              {i > 0 ? ", " : ""}<a href={j.href}>{j.title}</a>
                            </span>
                          ))}
                      <br />
                      Action: {c.evidence.action} Defer: {c.evidence.defer} Confidence: {c.evidence.confidence}.
                      {c.evidence.counterevidence.length > 0 && (
                        <><br />Counterevidence: {c.evidence.counterevidence.join(" ")}</>
                      )}
                      <br />
                      Experiment: baseline {c.evidence.experiment.baseline} ({c.evidence.experiment.baselineLabel}),
                      metric {c.evidence.experiment.metric}, owner {c.evidence.experiment.owner},
                      review {c.evidence.experiment.reviewDate}, outcome{" "}
                      {c.evidence.experiment.outcome ?? "not recorded yet"}.
                    </li>
                  ))}
                </ol>
              </>
            )}

            <h2>Stage meanings</h2>
            <p>
              Every stage means open, committed, completed, or cancelled. Built-in names map on
              their own, so Qualified and Discovery read the same. Map anything unmapped once and
              the mapping follows the stage if it is renamed later. Cancelled work never counts
              as load.
            </p>
            {analysis.unmappedStages.length > 0 && (
              <div style={{ ...cardStyle, borderColor: "#f59e0b", marginBottom: "1rem" }}>
                <strong>Unmapped stages do not count yet:</strong>
                <ul>
                  {analysis.unmappedStages.map((u) => (
                    <li key={u.source + u.stage} style={{ marginBottom: "0.5rem" }}>
                      {u.source}: {u.stage} ({u.count} record{u.count === 1 ? "" : "s"}){" "}
                      <select
                        aria-label={`Meaning for ${u.stage}`}
                        defaultValue=""
                        disabled={saving !== ""}
                        onChange={(e) => {
                          if (e.target.value) post({ action: "map-stage", source: u.source, stage: u.stage, meaning: e.target.value }, "map");
                        }}
                      >
                        <option value="">Map to…</option>
                        <option value="open">Open</option>
                        <option value="committed">Committed</option>
                        <option value="completed">Completed</option>
                        <option value="cancelled">Cancelled</option>
                      </select>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <details>
              <summary>All stage meanings in use ({analysis.stageMeanings.length})</summary>
              <ul>
                {analysis.stageMeanings.map((s) => (
                  <li key={s.source + s.stage}>
                    {s.source}: {s.stage} means {s.meaning ?? "unmapped"} ({s.origin}, {s.count} record{s.count === 1 ? "" : "s"})
                  </li>
                ))}
              </ul>
            </details>

            <h2>Source status and freshness</h2>
            <p>
              Each input is judged on its own date. A fresh feed cannot make an old one look
              current. Missing, failed, blank-dated, future-dated, and outdated inputs cap
              confidence below high until fixed. A feed that read fine with no rows is confirmed
              empty, which is different from missing.
            </p>
            <ul>
              {(analysis.evidence.sourceFreshness ?? []).map((f) => (
                <li key={f.source}>
                  <strong>{f.label}: {f.state}</strong>, {f.count} rows
                  {f.lastUpdated ? `, last updated ${f.lastUpdated}` : ", no usable update date"}. {f.detail}
                  {f.capsConfidence && f.fix ? <> <strong>Fix:</strong> {f.fix}</> : null}
                </li>
              ))}
              {(analysis.evidence.sourceFreshness ?? []).length === 0 &&
                analysis.sourceStatus.map((s) => (
                  <li key={s.source}>
                    <strong>{s.source}: {s.status}</strong>, {s.count} rows
                    {s.lastUpdated ? `, last updated ${s.lastUpdated}` : ""}. {s.detail}
                  </li>
                ))}
            </ul>

            <h2>The funnel, stage by stage</h2>
            <table style={{ width: "100%", borderCollapse: "collapse" }}>
              <thead>
                <tr>
                  {["Stage", "Measured", "Health"].map((h) => (
                    <th key={h} style={{ textAlign: "left", borderBottom: "1px solid #e5e7eb", padding: "0.5rem" }}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {analysis.funnel.map((f) => (
                  <tr key={f.stage}>
                    <td style={{ borderBottom: "1px solid #e5e7eb", padding: "0.5rem", fontWeight: 600 }}>{f.label}</td>
                    <td style={{ borderBottom: "1px solid #e5e7eb", padding: "0.5rem" }}>{f.measured}. {f.detail}</td>
                    <td style={{ borderBottom: "1px solid #e5e7eb", padding: "0.5rem" }}>{f.health}</td>
                  </tr>
                ))}
              </tbody>
            </table>

            <h2>Processes on the constrained side</h2>
            {analysis.categoryCounts.Demand + analysis.categoryCounts.Supply + analysis.categoryCounts.Operations === 0 ? (
              <p>
                No processes are categorized yet. Open a workflow on the process tree and set its Category to Demand,
                Supply, or Operations, and this section will name the processes sitting on the constrained side.
              </p>
            ) : analysis.verdict === "mixed" || analysis.verdict === "insufficient" ? (
              <p>
                No side is named yet, so no processes are blamed. Categorized so far: {analysis.categoryCounts.Demand}{" "}
                demand, {analysis.categoryCounts.Supply} supply, {analysis.categoryCounts.Operations} operations
                {analysis.categoryCounts.uncategorized > 0 ? `, and ${analysis.categoryCounts.uncategorized} still uncategorized` : ""}.
              </p>
            ) : analysis.constrainedProcesses.length === 0 ? (
              <p>
                No {analysis.verdict} processes are categorized yet. Tag the {analysis.verdict} side of the process
                tree and the processes to fix first will list here, ranked by the constraint drilldown above.
              </p>
            ) : (
              <ol>
                {analysis.constrainedProcesses.map((proc) => (
                  <li key={proc.kind + proc.id}>
                    <span
                      aria-hidden="true"
                      style={{
                        display: "inline-block", width: 10, height: 10, borderRadius: "50%",
                        background: CATEGORY_DOT[proc.category] ?? "#999", marginRight: 8,
                      }}
                    />
                    <a href={proc.href}>{proc.title}</a> ({proc.kind}, {proc.painLabel}
                    {(proc.queuedHours ?? 0) > 0 ? `, ${proc.queuedHours} queued hours` : ""}
                    {(proc.overdueCount ?? 0) > 0 ? `, ${proc.overdueCount} missed due dates` : ""})
                  </li>
                ))}
              </ol>
            )}
            {analysis.operationsProcesses.length > 0 && (
              <p>
                Operations processes support both sides, so they are signals to watch rather than the constraint
                itself:{" "}
                {analysis.operationsProcesses.map((proc, i) => (
                  <span key={proc.kind + proc.id}>
                    {i > 0 ? ", " : ""}
                    <a href={proc.href}>{proc.title}</a>
                  </span>
                ))}
                .
              </p>
            )}

            <h2>What to fix first</h2>
            <ol>
              {analysis.prescriptions.map((p) => (
                <li key={p.title}>
                  <strong>{p.title}.</strong> {p.detail}
                </li>
              ))}
            </ol>

            <h2 id="experiments">Experiments</h2>
            <p style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap", alignItems: "center" }}>
              <label>
                Search experiments{" "}
                <input
                  style={{ ...inputStyle, minWidth: 260 }}
                  type="search"
                  placeholder="Search by title, owner, or status"
                  aria-label="Search experiments"
                  value={expQuery}
                  onChange={(e) => setExpQuery(e.target.value)}
                />
              </label>
              <span>
                {analysis.experiments.filter((e) => !expQuery.trim() || `${e.title} ${e.owner} ${e.status} ${e.targetMetric}`.toLowerCase().includes(expQuery.trim().toLowerCase())).length} of {analysis.experiments.length} experiments
              </span>
            </p>
            {analysis.experiments.length === 0 ? (
              <p>No experiments yet. Start one from the top prescription and its baseline is kept from today.</p>
            ) : analysis.experiments.filter((e) => !expQuery.trim() || `${e.title} ${e.owner} ${e.status} ${e.targetMetric}`.toLowerCase().includes(expQuery.trim().toLowerCase())).length === 0 ? (
              <p>No experiments match that search in this business.</p>
            ) : (
              <ul>
                {analysis.experiments.filter((e) => !expQuery.trim() || `${e.title} ${e.owner} ${e.status} ${e.targetMetric}`.toLowerCase().includes(expQuery.trim().toLowerCase())).map((e) => (
                  <li key={e.id} style={{ marginBottom: "1rem" }}>
                    <strong>{e.title}</strong> ({e.status}). Owner {e.owner || "not named"}, review {e.reviewDate || "not set"}.
                    Target: {e.targetMetric} to {e.targetValue} from a baseline of {e.baselineValue}.
                    {e.intervention ? ` Intervention: ${e.intervention}` : ""}
                    <button
                      disabled={saving !== ""}
                      aria-label={`Delete experiment ${e.title}`}
                      style={{ marginLeft: "0.5rem" }}
                      onClick={async () => {
                        if (await confirm({ title: `Delete experiment "${e.title}"?`, body: "This removes it from this business.", confirmLabel: "Delete experiment", danger: true })) {
                          void post({ action: "delete-experiment", id: e.id }, "delete");
                        }
                      }}
                    >
                      Delete experiment
                    </button>
                    {e.status === "completed"
                      ? ` Result: ${e.resultValue ?? "not recorded"}. ${e.resultNote}`
                      : (
                        <span style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap", marginTop: "0.5rem" }}>
                          <input
                            style={inputStyle} placeholder="Result value" inputMode="decimal"
                            value={resultForms[e.id]?.value ?? ""}
                            onChange={(ev) => setResultForms({ ...resultForms, [e.id]: { value: ev.target.value, note: resultForms[e.id]?.note ?? "" } })}
                          />
                          <input
                            style={{ ...inputStyle, flex: 1 }} placeholder="What happened?"
                            value={resultForms[e.id]?.note ?? ""}
                            onChange={(ev) => setResultForms({ ...resultForms, [e.id]: { value: resultForms[e.id]?.value ?? "", note: ev.target.value } })}
                          />
                          <button
                            disabled={saving !== ""}
                            onClick={() => post({ action: "complete-experiment", id: e.id, resultValue: resultForms[e.id]?.value ?? "", resultNote: resultForms[e.id]?.note ?? "" }, "complete")}
                          >
                            Complete and recheck
                          </button>
                        </span>
                      )}
                  </li>
                ))}
              </ul>
            )}
            <div style={cardStyle}>
              <h3 style={{ marginTop: 0 }}>Start an experiment</h3>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: "0.5rem" }}>
                <input style={inputStyle} placeholder="Title" value={expForm.title} onChange={(e) => setExpForm({ ...expForm, title: e.target.value })} />
                <input style={inputStyle} placeholder="Owner (named person)" value={expForm.owner} onChange={(e) => setExpForm({ ...expForm, owner: e.target.value })} />
                <select style={inputStyle} value={expForm.targetMetric} onChange={(e) => setExpForm({ ...expForm, targetMetric: e.target.value })}>
                  <option value="supply score">Supply score</option>
                  <option value="demand score">Demand score</option>
                  <option value="booked hours percent">Booked hours percent</option>
                  <option value="open deals">Open deals</option>
                </select>
                <input style={inputStyle} placeholder="Target value" inputMode="decimal" value={expForm.targetValue} onChange={(e) => setExpForm({ ...expForm, targetValue: e.target.value })} />
                <input style={inputStyle} type="date" aria-label="Review date" value={expForm.reviewDate} onChange={(e) => setExpForm({ ...expForm, reviewDate: e.target.value })} />
                <input style={inputStyle} placeholder="Intervention" value={expForm.intervention} onChange={(e) => setExpForm({ ...expForm, intervention: e.target.value })} />
              </div>
              <p>
                <button
                  disabled={saving !== ""}
                  onClick={async () => {
                    const ok = await post({ action: "create-experiment", ...expForm }, "experiment");
                    if (ok) setExpForm({ title: "", owner: "", targetMetric: "supply score", targetValue: "", reviewDate: "", intervention: "" });
                  }}
                >
                  Start experiment with today as baseline
                </button>
              </p>
            </div>

            <h2>Owner-confirmed cause</h2>
            {analysis.override ? (
              <p>
                Confirmed {analysis.override.verdict} by {analysis.override.owner}: {analysis.override.cause} Evidence:{" "}
                {analysis.override.evidence} Review by {analysis.override.reviewDate}.{" "}
                <button disabled={saving !== ""} onClick={() => post({ action: "clear-override" }, "clear")}>
                  Clear confirmation
                </button>
              </p>
            ) : (
              <p>No confirmed cause recorded. The computed verdict above stands on its own until the owner records one.</p>
            )}
            <div style={cardStyle}>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: "0.5rem" }}>
                <select style={inputStyle} value={ovrForm.verdict} onChange={(e) => setOvrForm({ ...ovrForm, verdict: e.target.value })}>
                  <option value="supply">Supply</option>
                  <option value="demand">Demand</option>
                  <option value="mixed">Mixed</option>
                </select>
                <input style={inputStyle} placeholder="Confirmed cause" value={ovrForm.cause} onChange={(e) => setOvrForm({ ...ovrForm, cause: e.target.value })} />
                <input style={inputStyle} placeholder="Evidence" value={ovrForm.evidence} onChange={(e) => setOvrForm({ ...ovrForm, evidence: e.target.value })} />
                <input style={inputStyle} placeholder="Owner" value={ovrForm.owner} onChange={(e) => setOvrForm({ ...ovrForm, owner: e.target.value })} />
                <input style={inputStyle} type="date" aria-label="Review date" value={ovrForm.reviewDate} onChange={(e) => setOvrForm({ ...ovrForm, reviewDate: e.target.value })} />
              </div>
              <p>
                <button disabled={saving !== ""} onClick={() => post({ action: "override", ...ovrForm }, "override")}>
                  Record confirmed cause
                </button>
              </p>
            </div>

            <h2>Ask about the fix</h2>
            <p>
              The chatbot answers only from the business information in the ERP. If the data does not
              cover your question, it says it does not know.
            </p>
            <div style={{ ...cardStyle, marginBottom: "1rem" }}>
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
    </>
  );
}
