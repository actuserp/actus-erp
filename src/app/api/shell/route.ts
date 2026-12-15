// Shared shell payload (Dec 15, 2026). The standalone pages
// (/health, /backup, /constraints, /ai, /onboarding, /audit, and the
// rest) render the same sidebar as the ERP: business switcher,
// module rail, custom tabs, Library/Meetings/My Tasks, account.
// This route supplies the signed-in pieces. Signed out it answers
// 401 and no business data, so a signed-out page shows no names,
// tabs, or businesses.
import { getDb } from "@/lib/db";
import { authJson, getSessionUser } from "@/lib/auth";
import { jsonResponse } from "@/lib/crm-server";
import { listWorkspaceTabs } from "@/lib/workspace-tabs";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: Request) {
  const session = await getSessionUser(request);
  if (!session) return authJson({ error: "Not signed in" }, 401);
  const db = getDb();
  // Business names for the caller's assigned businesses only.
  const businesses: { tag: string; name: string }[] = [];
  try {
    const def = (await db.prepare("SELECT cols FROM seed_dbs WHERE key = 'users:entities'").get()) as
      | { cols: string }
      | undefined;
    const cols = def ? (JSON.parse(def.cols) as [string, string?][]).map((c) => c[0]) : [];
    const nameIdx = ["Legal name", "Name", "Business"].map((n) => cols.indexOf(n)).find((i) => i >= 0) ?? -1;
    const tagIdx = cols.indexOf("Entity");
    const rows = (await db
      .prepare("SELECT cells FROM seed_rows WHERE db_key = 'users:entities' ORDER BY position ASC")
      .all()) as { cells: string }[];
    for (const r of rows) {
      const cells = JSON.parse(r.cells) as unknown[];
      const tag = String(cells[(tagIdx >= 0 ? tagIdx : 1) + 1] ?? "");
      if (!session.entities.includes(tag)) continue;
      businesses.push({ tag, name: String(cells[(nameIdx >= 0 ? nameIdx : 0) + 1] ?? tag) || tag });
    }
  } catch {
    // No entities table yet: fall through to tags below.
  }
  for (const tag of session.entities) {
    if (!businesses.some((b) => b.tag === tag)) businesses.push({ tag, name: tag });
  }
  const tabs = (await listWorkspaceTabs(db).catch(() => []))
    .filter((t) => session.entities.includes(t.entity) && !t.parentKey && t.visible)
    .map((t) => ({ id: t.id, entity: t.entity, label: t.label, icon: t.icon, kind: t.kind }));
  return jsonResponse({
    ok: true,
    user: { name: session.name, role: session.role },
    businesses,
    defaultEntity: session.defaultEntity,
    tabs,
  });
}
