// Referral program: 20 percent of a referred hosted customer's
// monthly plan, every month they stay (Dec 16, 2026 decision).
// Tracking and commission ledger foundation only. No payout rail
// is wired; commissions accrue as ledger rows for review.
export const REFERRAL_RATE = 0.2;
export const HOSTED_PLANS = {
  "small-business": { label: "Small Business", monthlyCents: 50000 },
  medium: { label: "Medium", monthlyCents: 149900 },
  enterprise: { label: "Enterprise", monthlyCents: 599900 },
} as const;
export type HostedPlan = keyof typeof HOSTED_PLANS;

export function commissionCentsForPlan(plan: HostedPlan, monthlyCents?: number): number {
  const base = monthlyCents ?? HOSTED_PLANS[plan].monthlyCents;
  return Math.round(base * REFERRAL_RATE);
}

/** One accrued ledger row per referral per month while active. */
export function commissionPeriods(startedAt: string, throughPeriod: string, endedAt = ""): string[] {
  const start = startedAt.slice(0, 7);
  const end = endedAt ? endedAt.slice(0, 7) : throughPeriod;
  const last = end < throughPeriod ? end : throughPeriod;
  const out: string[] = [];
  let [y, m] = start.split("-").map(Number);
  while (true) {
    const period = `${y}-${String(m).padStart(2, "0")}`;
    if (period > last) break;
    out.push(period);
    m += 1; if (m > 12) { m = 1; y += 1; }
    if (out.length > 1200) break;
  }
  return out;
}
