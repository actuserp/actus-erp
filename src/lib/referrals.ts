// Referral program foundation (Dec 16, 2026): headline rate is
// 20 percent of a referred hosted customer's monthly plan, every
// month they stay. Full terms (payout threshold, attribution
// window, cash versus credit) are deliberately NOT locked here;
// they get reviewed about a month before hosted launch, after
// the 100-day build. Tracking and ledger only, no payout rail.
export const REFERRAL_CONFIG = {
  rate: 0.2,
  payoutThresholdCents: null as number | null,
  attributionWindowDays: null as number | null,
  payoutMethod: null as "cash" | "credit" | null,
};
export const REFERRAL_RATE = REFERRAL_CONFIG.rate;
export const HOSTED_PLANS = {
  "small-business": { label: "Small Business", monthlyCents: 50000 },
  medium: { label: "Medium", monthlyCents: 149900 },
  enterprise: { label: "Enterprise", monthlyCents: 599900 },
} as const;
export type HostedPlan = keyof typeof HOSTED_PLANS;

export function commissionCentsForPlan(plan: HostedPlan, monthlyCents?: number, rate?: number): number {
  const base = monthlyCents ?? HOSTED_PLANS[plan].monthlyCents;
  return Math.round(base * (rate ?? REFERRAL_CONFIG.rate));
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
