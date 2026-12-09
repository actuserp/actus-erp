// Website builder: roles, editorial workflow, content calendar
// (features 64-66).
// - Roles (64): website roles (Editor/Author/Contributor) map to Actus
//   roles in users:roles-and-permissions via website:site-roles. The
//   permission table lives in types.ts (WEBSITE_ROLE_PERMS); this module
//   resolves who holds which website role.
// - Workflow (65): transitions live in types.ts (WORKFLOW_TRANSITIONS);
//   this module applies them to website:pages and website:posts and logs
//   the change in the activity log.
// - Calendar (66): posts (and scheduled pages) grouped by publish date.

import { DB, listPages, listPosts, listRows, logActivity, updateRow } from "./store";
import { WORKFLOW_TRANSITIONS, type EditorialStatus, type WebsiteRole } from "./types";

export async function roleMap(): Promise<{ websiteRole: WebsiteRole; actusRole: string; canPublish: boolean; members: string }[]> {
  return (await listRows(DB.roles)).map((r) => ({
    websiteRole: String(r["Website role"]) as WebsiteRole,
    actusRole: String(r["Actus role"] ?? ""),
    canPublish: String(r["Can publish"]) === "Yes",
    members: String(r.Members ?? ""),
  }));
}

export async function actusRoles(): Promise<string[]> {
  return (await listRows("users:roles-and-permissions")).map((r) => String(r.Role ?? "")).filter(Boolean);
}

export async function transitionContent(
  kind: "page" | "post",
  id: string,
  to: EditorialStatus,
  actor = "Ron Burgundy"
): Promise<{ ok: boolean; error?: string }> {
  const dbKey = kind === "page" ? DB.pages : DB.posts;
  const rows = kind === "page" ? await listPages() : await listPosts();
  const row = rows.find((r) => r.id === id);
  if (!row) return { ok: false, error: "Unknown " + kind };
  const from = row.status as EditorialStatus;
  const allowed = WORKFLOW_TRANSITIONS[from] ?? [];
  if (!allowed.includes(to)) {
    return { ok: false, error: `Cannot move from ${from} to ${to}. Allowed: ${allowed.join(", ") || "none"}.` };
  }
  await updateRow(dbKey, id, { Status: to });
  await logActivity(`Moved ${kind} to ${to}`, actor, row.title);
  return { ok: true };
}

export type CalendarDay = { date: string; items: { id: string; kind: "post" | "page"; title: string; status: string }[] };

export async function contentCalendar(month: string): Promise<CalendarDay[]> {
  // month is "YYYY-MM".
  const days = new Map<string, CalendarDay>();
  const add = (date: string, item: CalendarDay["items"][number]) => {
    if (!date.startsWith(month)) return;
    const day = days.get(date) ?? { date, items: [] };
    day.items.push(item);
    days.set(date, day);
  };
  for (const p of await listPosts()) add(p.publishDate ?? "", { id: p.id, kind: "post", title: p.title, status: p.status });
  for (const p of await listPages()) {
    if (p.status === "Scheduled") add(p.updated ?? "", { id: p.id, kind: "page", title: p.title, status: p.status });
  }
  return [...days.values()].sort((a, b) => a.date.localeCompare(b.date));
}
