// /api/widgets: the Widget Library (Dec 15, 2026).
//
// GET lists every release the business may see (catalog and review
// queue are separate views over it), the businesses the caller may
// use, and what the selected business has installed, each install
// pinned to its exact release. POST actions: install (exact
// release), enable, disable, update (explicit, exact target),
// uninstall (keep or delete data), ai-draft (prompt to a
// pending-review release), submit (uploaded package to
// pending-review), review (maintainer only, exact release),
// revalidate-signatures (maintainer only, after a key rotation),
// and the widget bridge: data-get, data-set, record-counts, and
// calculate, each authorized against the exact installed release.
//
// Every request is session gated. The business is resolved from
// the session, never trusted from widget input, so a widget in one
// business cannot reach another business's data. Bridge calls name
// the install id and release id of the open frame; the server
// resolves scope, owner, version, tier, and permissions from the
// install row and its signed release, so a disabled, stale, or
// unrelated frame changes nothing (audit F21). Business-scope
// changes need Admin or Manager; a user-scope install only touches
// that user's own tab and data.
import { getDb } from "@/lib/db";
import { authJson, getSessionUser } from "@/lib/auth";
import { resolveConstraintEntity } from "@/lib/constraints";
import { canViewColumn, listColumnAccess } from "@/lib/column-access";
import {
  authorizeWidgetBridge,
  backfillWidgetTabStamps,
  compareVersions,
  draftWidgetFromPrompt,
  evaluateFormula,
  fetchGithubWidgetManifest,
  getWidgetData,
  installPrivateWidgetFromGithub,
  installWidget,
  latestWidgetRelease,
  listWidgetInstalls,
  listWidgetLibrary,
  manifestChecksum,
  reviewWidgetPackage,
  revalidateWidgetSignatures,
  setWidgetData,
  setWidgetEnabled,
  submitWidgetPackage,
  uninstallWidget,
  updateWidget,
  widgetRecordCounts,
  WidgetSigningKeyError,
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

function errorJson(err: unknown) {
  if (err instanceof WidgetSigningKeyError) {
    return authJson({ error: err.message, signingKeyMissing: true }, 503);
  }
  return authJson({ error: err instanceof Error ? err.message : "Widget action failed." }, 400);
}

export async function GET(request: Request) {
  const session = await getSessionUser(request);
  if (!session) return authJson({ error: "Not signed in" }, 401);
  const db = getDb();
  const params = new URL(request.url).searchParams;
  const entity = resolveConstraintEntity(session, params.get("entity"));
  try {
    const names = await businessNames(db);
    await backfillWidgetTabStamps(db, entity);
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
        releaseId: p.releaseId,
        ownerEntity: p.ownerEntity,
        sourceUrl: p.sourceUrl,
        reviewNote: p.reviewNote,
        checks: p.checks,
        screenshots: p.screenshots,
        createdBy: p.createdBy,
        checksum: manifestChecksum(p.manifest),
        signed: true,
      })),
      installs: installs.map((i) => {
        const latest = latestWidgetRelease(library, i.slug, i.ownerEntity);
        return {
          ...i,
          updateAvailable: latest ? compareVersions(latest.manifest.version, i.version) > 0 : false,
          latestVersion: latest?.manifest.version ?? i.version,
          latestReleaseId: latest?.releaseId ?? i.releaseId,
        };
      }),
    });
  } catch (err) {
    return errorJson(err);
  }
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
  const installId = String(body.installId ?? "");
  const releaseId = String(body.releaseId ?? "");
  const ownerEmail = session.email || session.name;
  const manage = session.role === "Admin" || session.role === "Manager";
  const needsManage =
    (["install", "enable", "disable", "update", "uninstall", "install-github"].includes(action) &&
      scope === "business") ||
    action === "review" ||
    action === "revalidate-signatures";
  if (needsManage && !manage) {
    return authJson(
      {
        error:
          action === "review" || action === "revalidate-signatures"
            ? "Admin or Manager only: widget review and signature revalidation are maintainer actions."
            : "Admin or Manager only for business-wide widgets. You can still add a widget just for yourself.",
      },
      403
    );
  }
  try {
    switch (action) {
      case "install": {
        const result = await installWidget(db, {
          entity, slug, scope, ownerEmail, actor: session.name,
          releaseId: releaseId || undefined,
        });
        return authJson({ ok: true, install: result.install, name: result.manifest.name });
      }
      case "enable":
      case "disable": {
        const install = await setWidgetEnabled(
          db, entity, slug, scope, ownerEmail, action === "enable", session.name, installId
        );
        return authJson({ ok: true, install });
      }
      case "update": {
        const install = await updateWidget(db, entity, slug, scope, ownerEmail, session.name, {
          installId: installId || undefined,
          releaseId: releaseId || undefined,
        });
        return authJson({ ok: true, install });
      }
      case "uninstall": {
        const result = await uninstallWidget(
          db, entity, slug, scope, ownerEmail,
          { deleteData: body.deleteData === true, installId: installId || undefined },
          session.name
        );
        return authJson({ ok: true, ...result });
      }
      case "ai-draft": {
        const prompt = String(body.prompt ?? "").trim();
        if (!prompt) return authJson({ error: "Describe the widget first." }, 400);
        const manifest = draftWidgetFromPrompt(prompt, session.name);
        // Releases are immutable, so a repeat draft of the same name
        // takes the next patch version instead of overwriting.
        let pkg;
        for (let patch = 0; patch < 20 && !pkg; patch++) {
          try {
            pkg = await submitWidgetPackage(
              db, { ...manifest, version: `1.0.${patch}` }, session.name
            );
          } catch (err) {
            if (!(err instanceof Error) || !/immutable|already exists|someone else/.test(err.message)) throw err;
          }
        }
        if (!pkg) throw new Error("That widget name has too many draft versions. Give it a new name.");
        return authJson({
          ok: true,
          package: {
            manifest: pkg.manifest, status: pkg.status,
            releaseId: pkg.releaseId, checksum: manifestChecksum(pkg.manifest),
          },
        });
      }
      case "submit": {
        const pkg = await submitWidgetPackage(db, body.manifest, session.name, {
          sourceUrl: String(body.sourceUrl ?? ""),
          screenshots: Array.isArray(body.screenshots) ? body.screenshots.map(String) : [],
        });
        return authJson({
          ok: true,
          package: {
            manifest: pkg.manifest, status: pkg.status, tier: pkg.tier,
            releaseId: pkg.releaseId, checks: pkg.checks,
            checksum: manifestChecksum(pkg.manifest),
          },
        });
      }
      case "submit-github": {
        // Anyone can offer a widget: paste a GitHub repo, PR, or
        // widget.json URL. It enters the review queue as a
        // community release; Brendan approves it for the core
        // library, approves it as community, requests changes, or
        // rejects it.
        const url = String(body.url ?? "").trim();
        const manifestInput = await fetchGithubWidgetManifest(url);
        const pkg = await submitWidgetPackage(db, manifestInput, session.name, {
          sourceUrl: url,
          screenshots: Array.isArray(body.screenshots) ? body.screenshots.map(String) : [],
        });
        return authJson({
          ok: true,
          package: {
            manifest: pkg.manifest, status: pkg.status, tier: pkg.tier,
            releaseId: pkg.releaseId, checks: pkg.checks,
            checksum: manifestChecksum(pkg.manifest),
          },
        });
      }
      case "install-github": {
        // Private widget, straight from GitHub, no library approval.
        const result = await installPrivateWidgetFromGithub(db, {
          entity, url: String(body.url ?? "").trim(), scope, ownerEmail, actor: session.name,
        });
        return authJson({ ok: true, install: result.install, name: result.manifest.name, tier: "private" });
      }
      case "review": {
        const result = await reviewWidgetPackage(
          db, slug, String(body.version ?? ""), body.approve === true, session.name,
          {
            core: body.core === true,
            requestChanges: body.requestChanges === true,
            note: String(body.note ?? ""),
            releaseId: releaseId || undefined,
            maintainer: manage,
          }
        );
        return authJson({ ok: true, ...result });
      }
      case "revalidate-signatures": {
        const result = await revalidateWidgetSignatures(db, session.name, { maintainer: manage });
        return authJson({ ok: true, ...result });
      }
      case "calculate":
      case "data-get":
      case "data-set":
      case "record-counts": {
        // The bridge: authorized against the exact installed
        // release. Scope, owner, and permissions come from the
        // install row and its signed manifest, never the frame.
        const permission =
          action === "data-get" ? "data:read-own" as const
          : action === "data-set" ? "data:write-own" as const
          : action === "record-counts" ? "records:read-counts" as const
          : undefined;
        const { install, pkg } = await authorizeWidgetBridge(db, {
          entity, ownerEmail,
          installId: installId || undefined,
          slug: slug || undefined,
          scope,
          releaseId: releaseId || undefined,
          permission,
        });
        if (action === "calculate") {
          const formula = String(body.formula ?? "");
          const declared = pkg.manifest.blocks.some(
            (b) => b.type === "calculator" && b.formula === formula
          );
          if (!declared) {
            return authJson({ error: "That formula is not declared in this widget's signed manifest." }, 403);
          }
          const inputs = (body.inputs ?? {}) as Record<string, unknown>;
          const clean: Record<string, number> = {};
          for (const [k, v] of Object.entries(inputs)) {
            clean[k.replace(/[^a-zA-Z0-9_]/g, "")] = Number(v) || 0;
          }
          return authJson({ ok: true, value: evaluateFormula(formula, clean) });
        }
        if (action === "data-get") {
          return authJson({
            ok: true,
            data: await getWidgetData(db, entity, install.slug, install.scope, install.ownerEmail),
          });
        }
        if (action === "data-set") {
          await setWidgetData(
            db, entity, install.slug, install.scope, install.ownerEmail,
            String(body.key ?? ""), body.value
          );
          return authJson({ ok: true });
        }
        // Counts only, through the authorized adapter for the
        // declared source, and only when the caller may see the
        // adapter's owner and stage columns.
        const source = String(body.source ?? "");
        const rules = (await listColumnAccess(db))[source] || {};
        const caller = { name: session.name, role: session.role, email: session.email };
        if (!canViewColumn(rules["entity"], caller) || !canViewColumn(rules["stage"], caller)) {
          return authJson({ error: "You do not have access to the pipeline columns this widget counts." }, 403);
        }
        const counts = await widgetRecordCounts(db, { entity, source, manifest: pkg.manifest });
        return authJson({ ok: true, total: counts.total, series: counts.series });
      }
      default:
        return authJson({ error: "Unknown widget action." }, 400);
    }
  } catch (err) {
    return errorJson(err);
  }
}
