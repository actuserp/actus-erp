// Release gate decisions (A priority 02, Dec 20, 2026).
//
// CI green is not a release decision: the fe129e1 review found a P2
// after CI passed, the type check ran with library checks skipped,
// and nothing bound the archive, the generated version, the fixture
// baseline, and the final review-thread state to one exact SHA.
// scripts/release-gate.mjs gathers the evidence; the decisions here
// are pure so fixture tests prove every refusal without a checkout,
// a database, or a provider account. The workflow file is not
// edited from here; CI can call the script as one required step.

export const FIXTURE_ANCHORS = {
  projects: 6,
  tasks: 50,
  trialBalanceCents: 24113850, // $241,138.50 debits = credits
  decemberNetCents: 7319900, // $73,199.00
  balanceSheetCents: 13348900, // $133,489.00
} as const;

export type GateCheck = { id: string; ok: boolean; detail: string };
export type GateReport = { ok: boolean; checks: GateCheck[] };

function report(checks: GateCheck[]): GateReport {
  return { ok: checks.every((c) => c.ok), checks };
}

/** Archive/source inventory: zero private seed paths, no secrets, no build output. */
export function evaluateArchiveInventory(paths: string[]): GateReport {
  const normalized = paths.map((p) => p.replace(/\\/g, "/").replace(/^\.\//, ""));
  const privateSeed = normalized.filter(
    (p) => p === "seed-data-private" || p.startsWith("seed-data-private/") || p.includes("/seed-data-private/")
  );
  const secrets = normalized.filter((p) =>
    /(^|\/)(\.env(\..*)?|.*\.(pem|key)|id_rsa.*)$/i.test(p) && !p.endsWith(".env.example")
  );
  const buildOutput = normalized.filter((p) => p.startsWith(".next/") || p.startsWith("node_modules/"));
  const directoryEntries = normalized.filter((p) => p.endsWith("/"));
  return report([
    {
      id: "seed-private-zero",
      ok: privateSeed.length === 0,
      detail: privateSeed.length
        ? `${privateSeed.length} seed-data-private path(s) would ship: ${privateSeed.slice(0, 5).join(", ")}`
        : "0 seed-data-private paths",
    },
    {
      id: "no-secret-files",
      ok: secrets.length === 0,
      detail: secrets.length ? `secret file(s) in inventory: ${secrets.join(", ")}` : "no secret files",
    },
    {
      id: "flat-archive",
      ok: buildOutput.length === 0 && directoryEntries.length === 0,
      detail:
        buildOutput.length || directoryEntries.length
          ? `${buildOutput.length} build-output path(s), ${directoryEntries.length} directory entr(ies)`
          : "flat file inventory, no build output",
    },
  ]);
}

/** The generated version.json must name the exact SHA being released. */
export function evaluateVersionBinding(input: {
  expectedSha?: string | null;
  versionCommit?: string | null;
}): GateReport {
  const expected = String(input.expectedSha || "").trim().toLowerCase();
  const actual = String(input.versionCommit || "").trim().toLowerCase();
  if (!expected) {
    return report([
      { id: "version-binding", ok: false, detail: "no expected SHA supplied; the gate cannot bind the release" },
    ]);
  }
  const ok = /^[0-9a-f]{40}$/.test(expected) && /^[0-9a-f]{7,40}$/.test(actual) && expected.startsWith(actual);
  return report([
    {
      id: "version-binding",
      ok,
      detail: ok
        ? `version.json commit ${actual} matches release SHA ${expected}`
        : `version.json commit ${actual || "(missing)"} does not match release SHA ${expected}`,
    },
  ]);
}

export type FixtureSnapshot = {
  projectIds: string[];
  taskIds: string[];
  customColumnKeys: string[];
  customValueDigest: string;
  viewKeys: string[];
  draftBlockDigest: string;
  anchors: {
    trialDebitCents: number;
    trialCreditCents: number;
    decemberNetCents: number;
    balanceSheetCents: number;
  };
};

/**
 * Read-only fixture gate: the unchanged 6-project / 50-task baseline
 * with stable IDs, custom columns and values, views, draft blocks,
 * and the three financial anchors, identical across two runs. Any
 * drift, duplicate ID, or anchor movement refuses the release.
 */
export function evaluateFixtureGate(first: FixtureSnapshot, second: FixtureSnapshot): GateReport {
  const checks: GateCheck[] = [];
  const valid = (x: FixtureSnapshot) => {
    const keys = (v: unknown) => Array.isArray(v) && v.length > 0 &&
      v.every(k => typeof k === "string" && k.trim() !== "") && new Set(v).size === v.length;
    const digest = (v: unknown) => typeof v === "string" && /^[0-9a-f]{64}$/i.test(v);
    return x && keys(x.projectIds) && keys(x.taskIds) && keys(x.customColumnKeys) &&
      keys(x.viewKeys) && digest(x.customValueDigest) && digest(x.draftBlockDigest) && x.anchors;
  };
  if (!valid(first) || !valid(second)) {
    return report([{ id: "fixture-shape", ok: false, detail: "Incomplete fixture IDs, columns, views, SHA-256 digests or anchors" }]);
  }
  const unique = (ids: string[]) => new Set(ids).size === ids.length;
  checks.push({
    id: "fixture-6-50",
    ok:
      first.projectIds.length === FIXTURE_ANCHORS.projects &&
      first.taskIds.length === FIXTURE_ANCHORS.tasks &&
      unique(first.projectIds) &&
      unique(first.taskIds),
    detail: `${first.projectIds.length} projects, ${first.taskIds.length} tasks (expected 6/50, unique IDs)`,
  });
  const stable =
    JSON.stringify([...first.projectIds].sort()) === JSON.stringify([...second.projectIds].sort()) &&
    JSON.stringify([...first.taskIds].sort()) === JSON.stringify([...second.taskIds].sort()) &&
    JSON.stringify([...first.customColumnKeys].sort()) === JSON.stringify([...second.customColumnKeys].sort()) &&
    first.customValueDigest === second.customValueDigest &&
    JSON.stringify([...first.viewKeys].sort()) === JSON.stringify([...second.viewKeys].sort()) &&
    first.draftBlockDigest === second.draftBlockDigest;
  checks.push({
    id: "fixture-stable-twice",
    ok: stable,
    detail: stable
      ? "project/task IDs, custom columns, custom values, views, and draft blocks identical across two runs"
      : "fixture snapshot drifted between runs",
  });
  const a = first.anchors;
  const anchorsOk =
    a.trialDebitCents === FIXTURE_ANCHORS.trialBalanceCents &&
    a.trialCreditCents === FIXTURE_ANCHORS.trialBalanceCents &&
    a.decemberNetCents === FIXTURE_ANCHORS.decemberNetCents &&
    a.balanceSheetCents === FIXTURE_ANCHORS.balanceSheetCents &&
    JSON.stringify(second.anchors) === JSON.stringify(a);
  checks.push({
    id: "fixture-anchors",
    ok: anchorsOk,
    detail: anchorsOk
      ? "trial balance $241,138.50 = $241,138.50, December net $73,199.00, balance sheet $133,489.00"
      : `anchors moved: trial ${a.trialDebitCents}/${a.trialCreditCents}, December net ${a.decemberNetCents}, balance sheet ${a.balanceSheetCents} (cents)`,
  });
  return report(checks);
}

/**
 * Final review state for the exact head: a completed review with
 * unresolved findings, or no terminal review at all, blocks the
 * release even when CI is green. The caller supplies the state from
 * the forge at merge time and again after merge.
 */
export function evaluateReviewState(input: {
  headSha?: string | null;
  reviewedSha?: string | null;
  terminal?: boolean;
  unresolvedFindings?: number;
}): GateReport {
  const head = String(input.headSha || "").trim().toLowerCase();
  const reviewed = String(input.reviewedSha || "").trim().toLowerCase();
  const sameHead = /^[0-9a-f]{40}$/.test(head) && head === reviewed;
  const unresolved = input.unresolvedFindings;
  const ok = sameHead && input.terminal === true && unresolved === 0;
  return report([
    {
      id: "review-terminal-clean",
      ok,
      detail: ok
        ? `terminal review on ${reviewed} with 0 unresolved findings`
        : `review not clean for head ${head || "(missing)"}: reviewed ${reviewed || "(none)"}, terminal ${input.terminal === true}, unresolved ${Number.isFinite(unresolved) ? unresolved : "(unknown)"}`,
    },
  ]);
}

export function combineGateReports(reports: GateReport[]): GateReport {
  return report(reports.flatMap((r) => r.checks));
}
