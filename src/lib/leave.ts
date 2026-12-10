// Shared time-off helpers. Lives here (not in the /api/leave route) so
// the route file only exports GET/POST, which Next.js requires.

export const LEAVE_TYPES = ["Vacation", "Sick", "Personal"];

/** Weekdays (Mon-Fri) from start to end inclusive; 0 when the range is invalid. */
export function businessDays(start: string, end: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(start);
  const n = /^(\d{4})-(\d{2})-(\d{2})$/.exec(end);
  if (!m || !n) return 0;
  const s = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const e = Date.UTC(Number(n[1]), Number(n[2]) - 1, Number(n[3]));
  if (e < s) return 0;
  let days = 0;
  for (let t = s; t <= e; t += 86400000) {
    const dow = new Date(t).getUTCDay();
    if (dow >= 1 && dow <= 5) days++;
  }
  return days;
}
