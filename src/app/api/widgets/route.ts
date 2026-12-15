// /api/widgets: the Widget Library (Dec 15, 2026).
//
// GET lists the library (included plus approved and pending
// packages), the businesses the caller may use, and what the
// selected business has installed. POST actions: install, enable,
// disable, update, uninstall (keep or delete data), ai-draft
// (prompt to a pending-review package), submit (uploaded package
// to pending-review), review (approve or reject, Admin or
// Manager), data-get and data-set (the widget bridge, permission
// gated), and record-counts (counts only, permission gated).
//
// Every request is session gated. The business is resolved from
// the session, never trusted from widget input, so a widget in one
// business cannot reach another business's data. Installs that
// change the business sidebar need Admin or Manager; a user-scope
// install only touches that user's own tab list record and data.
import { getDb } from "@/lib/db";
import { authJson, getSessionUser } from "@/lib/auth";
import { resolveConstraintEntity } from "@/lib/constraints";
import {
  draftWidgetFromPrompt,
  evaluateFormula,
  fetchGithubWidgetManifest,
  installPrivateWidgetFromGithub,
  getWidgetData,
  installWidget,
  listWidgetInstalls,
  listWidgetLibrary,
  manifestChecksum,
  reviewWidgetPackage,
  setWidgetData,
  setWidgetEnabled,
  submitWidgetPackage,
  uninstallWidget,
  updateWidget,
  widgetMay,
  compareVersions,
} from "@/lib/widgets";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

async function businessNames(db: ReturnType<typeof getDb>): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  try {
    const rows = (await db.prepare("SELECT cells FROM seed_rows WHERE db_key = 'users:entities'").all()) as { cells: string }[];
    for (const r of rows) {
      const cells = JSON.parse(r.cells) as unknown[];
      if (cells[1]) names.set(String(cells[1]), String(cells[2] ?? ""));
    }
  } catch {
    // Names are display only.
  }
  return names;
}

export async function GET(request: Request) {
  const session = await getSessionUser(request);
  if (!session) return authJson({ error: "Not signed in" }, 401);
  const db = getDb();
  const params = new URL(request.url).searchParams;
  const entity = resolveConstraintEntity(session, params.get("entity"));
  const names = await businessNames(db);
  const library = await listWidgetLibrary(db, entity);
  const installs = await listWidgetInstalls(db, entity, session.email || session.name);
  return authJson({
    entity,
    entityName: names.get(entity) ?? "",
    businesses: session.entities.map((tag) => ({ entity: tag, name: names.get(tag) ?? tag })),
    canManage: session.role === "Admin" || session.role === "Manager",
    library: library.map((p) => ({
      manifest: p.manifest,
      status: p.status,
      tier: p.tier,
      sourceUrl: p.sourceUrl,
      reviewNote: p.reviewNote,
      checks: p.checks,
      screenshots: p.screenshots,
      createdBy: p.createdBy,
      checksum: manifestChecksum(p.manifest),
      signed: true,
    })),
    installs: installs.map((i) => {
      const pkg = library.find((p) => p.manifest.slug === i.slug && (p.status === "approved" || p.status === "private"));
      return {
        ...i,
        updateAvailable: pkg ? compareVersions(pkg.manifest.version, i.version) > 0 : false,
        latestVersion: pkg?.manifest.version ?? i.version,
      };
    }),
  });
}

export async function POST(request: Request) {
  const session = await getSessionUser(request);
  if (!session) return authJson({ error: "Not signed in" }, 401);
  const db = getDb();
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return authJson({ error: "Send a JSON body with an action." }, 400);
  }
  const entity = resolveConstraintEntity(session, typeof body.entity === "string" ? body.entity : null);
  const action = String(body.action ?? "");
  const slug = String(body.slug ?? "");
  const scope = body.scope === "user" ? "user" : "business";
  const ownerEmail = session.email || session.name;
  const manage = session.role === "Admin" || session.role === "Manager";
  const needsManage = ["install", "enable", "disable", "update", "uninstall", "review", "install-github"].includes(action) && scope === "business";
  if ((needsManage || action === "review") && !manage) {
    return authJson({ error: "Admin or Manager only for business-wide widgets. You can still add a widget just for yourself." }, 403);
  }
  try {
    switch (action) {
      case "install": {
        const result = await installWidget(db, { entity, slug, scope, ownerEmail, actor: session.name });
        return authJson({ ok: true, install: result.install, name: result.manifest.name });
      }
      case "enable":
      case "disable": {
        const install = await setWidgetEnabled(db, entity, slug, scope, ownerEmail, action === "enable", session.name);
        return authJson({ ok: true, install });
      }
      case "update": {
        const install = await updateWidget(db, entity, slug, scope, ownerEmail, session.name);
        return authJson({ ok: true, install });
      }
      case "uninstall": {
        const result = await uninstallWidget(db, entity, slug, scope, ownerEmail, { deleteData: body.deleteData === true }, session.name);
        return authJson({ ok: true, ...result });
      }
      case "ai-draft": {
        const prompt = String(body.prompt ?? "").trim();
        if (!prompt) return authJson({ error: "Describe the widget first." }, 400);
        const manifest = draftWidgetFromPrompt(prompt, session.name);
        const pkg = await submitWidgetPackage(db, manifest, session.name);
        return authJson({ ok: true, package: { manifest: pkg.manifest, status: pkg.status, checksum: manifestChecksum(pkg.manifest) } });
      }
      case "submit": {
        const pkg = await submitWidgetPackage(db, body.manifest, session.name, {
          sourceUrl: String(body.sourceUrl ?? ""),
          screenshots: Array.isArray(body.screenshots) ? body.screenshots.map(String) : [],
        });
        return authJson({ ok: true, package: { manifest: pkg.manifest, status: pkg.status, tier: pkg.tier, checks: pkg.checks, checksum: manifestChecksum(pkg.manifest) } });
      }
      case "submit-github": {
        // Anyone can offer a widget: paste a GitHub repo, PR, or
        // widget.json URL. It enters the review queue as a
        // community package; Brendan approves it for the core
        // library, approves it as community, requests changes, or
        // rejects it.
        const url = String(body.url ?? "").trim();
        const manifestInput = await fetchGithubWidgetManifest(url);
        const pkg = await submitWidgetPackage(db, manifestInput, session.name, {
          sourceUrl: url,
          screenshots: Array.isArray(body.screenshots) ? body.screenshots.map(String) : [],
        });
        return authJson({ ok: true, package: { manifest: pkg.manifest, status: pkg.status, tier: pkg.tier, checks: pkg.checks, checksum: manifestChecksum(pkg.manifest) } });
      }
      case "install-github": {
        // Private widget, straight from GitHub, no library approval.
        const result = await installPrivateWidgetFromGithub(db, {
          entity, url: String(body.url ?? "").trim(), scope, ownerEmail, actor: session.name,
        });
        return authJson({ ok: true, install: result.install, name: result.manifest.name, tier: "private" });
      }
      case "review": {
        const result = await reviewWidgetPackage(db, slug, String(body.version ?? ""), body.approve === true, session.name, {
          core: body.core === true,
          requestChanges: body.requestChanges === true,
          note: String(body.note ?? ""),
        });
        return authJson({ ok: true, ...result });
      }
      case "calculate": {
        // Safe server-side arithmetic for calculator blocks.
        const inputs = (body.inputs ?? {}) as Record<string, unknown>;
        const clean: Record<string, number> = {};
        for (const [k, v] of Object.entries(inputs)) clean[k.replace(/[^a-zA-Z0-9_]/g, "")] = Number(v) || 0;
        return authJson({ ok: true, value: evaluateFormula(String(body.formula ?? ""), clean) });
      }
      case "data-get":
      case "data-set":
      case "record-counts": {
        const library = await listWidgetLibrary(db, entity);
        const pkg = library.find((p) => p.manifest.slug === slug && p.status === "private") || library.find((p) => p.manifest.slug === slug && p.status === "approved");
        if (!pkg) return authJson({ error: "That widget is not in the library." }, 404);
        const installs = await listWidgetInstalls(db, entity, ownerEmail);
        const install = installs.find((i) => i.slug === slug && i.scope === scope);
        if (!install || !install.enabled) return authJson({ error: "That widget is not installed and enabled here." }, 403);
        if (action === "data-get") {
          if (!widgetMay(pkg.manifest, "data:read-own")) return authJson({ error: "This widget did not declare data:read-own." }, 403);
          return authJson({ ok: true, data: await getWidgetData(db, entity, slug, scope, ownerEmail) });
        }
        if (action === "data-set") {
          if (!widgetMay(pkg.manifest, "data:write-own")) return authJson({ error: "This widget did not declare data:write-own." }, 403);
          await setWidgetData(db, entity, slug, scope, ownerEmail, String(body.key ?? ""), body.value);
          return authJson({ ok: true });
        }
        if (!widgetMay(pkg.manifest, "records:read-counts")) {
          return authJson({ error: "This widget did not declare records:read-counts." }, 403);
        }
        const source = String(body.source ?? "");
        if (!/^[a-z0-9-]+:[a-z0-9-]+$/.test(source)) return authJson({ error: "Pick a database to count." }, 400);
        // Counts only, scoped to this business. The Entity cell is
        // matched when present; no record details ever leave here.
        const rows = (await db.prepare("SELECT cells FROM seed_rows WHERE db_key = ?").all(source)) as { cells: string }[];
        const byStage: Record<string, number> = {};
        let total = 0;
        for (const r of rows) {
          let cells: unknown[] = [];
          try { cells = JSON.parse(r.cells) as unknown[]; } catch { continue; }
          const flat = cells.map((c) => String(c ?? ""));
          if (flat.some((c) => c === entity)) {
            total += 1;
            const stage = flat.find((c) => /^(new|qualified|proposal|negotiation|won|lost|open|closed)$/i.test(c)) || "Open";
            byStage[stage] = (byStage[stage] || 0) + 1;
          }
        }
        return authJson({ ok: true, total, series: Object.entries(byStage).map(([label, value]) => ({ label, value })) });
      }
      default:
        return authJson({ error: "Unknown widget action." }, 400);
    }
  } catch (err) {
    return authJson({ error: err instanceof Error ? err.message : "Widget action failed." }, 400);
  }
}
