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
import { setSupplierWatch } from "@/lib/supplier-watch";
import { assertOpsAdmin, compileDesign, operationsSeries, reportKey } from "@/lib/operations-widget";
import { getDb } from "@/lib/db";
import { authJson, getSessionUser } from "@/lib/auth";
import { resolveConstraintEntity } from "@/lib/constraints";
import {
  callerFromSession,
  callerIdentityKeys,
  callerOwnsPersonal,
  canViewColumn,
  isDisplayNameUnique,
  listColumnAccess,
} from "@/lib/column-access";
import {
  adoptTeamWidget,
  authorizeWidgetBridge,
  backfillWidgetTabStamps,
  compareVersions,
  draftWidgetFromPromptResult,
  evaluateFormula,
  fetchGithubWidgetManifest,
  findWidgetInstallById,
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
  validateManifest,
  runWidgetSecurityChecks,
  widgetRecordCounts,
  WidgetSigningKeyError,
} from "@/lib/widgets";
import {
  createRetainerFollowUpTask, retainerTaskDenial, listFollowUps, confirmFollowUp,
  createWidgetRecord,
  decideWidgetApproval,
  listApprovalOrders,
  listInvoiceReview,
  listRetainerExceptions,
  listWidgetBindings,
  saveWidgetBinding,
  widgetAppKind,
  loadWidgetDraft,
  requestWidgetApproval,
  saveWidgetDraft,
  APPROVAL_DECIDE_ROLES,
  APPROVAL_REQUEST_ROLES,
} from "@/lib/widget-actions";
import { personalUserKey } from "@/lib/personal-layout";
import {
  groupMyLibrary,
  authorizeWidgetAction,
  planTeamAdoption,
  planWidgetRemoval,
  validateWidgetContract,
  validateWidgetPlacement,
  widgetCapabilityCatalog,
  widgetManifestJsonSchema,
  CUSTOM_CODE_PROPOSAL,
} from "@/lib/widget-contract";
import { proposeWidgetFromPrompt } from "@/lib/widget-apps";
import { sanitizeWidgetForCommunity } from "@/lib/widgets";
import { listBusinessRoles, listRoleAssignments } from "@/lib/business-roles";
import { BUILTIN_PARENTS } from "@/lib/workspace-tabs";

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

function ownerEmailForLibrary(session: { email: string; name: string }): string {
  return session.email || session.name;
}

async function actorBusinessRoles(
  db: ReturnType<typeof getDb>, entity: string,
  session: { userId: string; name: string; email: string }
): Promise<string[]> {
  try {
    const [roles, assignments] = await Promise.all([
      listBusinessRoles(db, entity, false), listRoleAssignments(db, entity),
    ]);
    const now = new Date().toISOString();
    const mine = new Set([session.userId, session.name, session.email].filter(Boolean));
    const roleIds = new Set(assignments
      .filter((a) => mine.has(a.userId) && (!a.effectiveTo || a.effectiveTo > now))
      .map((a) => a.businessRoleId));
    return roles.filter((r) => roleIds.has(r.id)).map((r) => r.name);
  } catch {
    return [];
  }
}

function errorJson(err: unknown) {
  if (err instanceof WidgetSigningKeyError) {
    return authJson({ error: err.message, signingKeyMissing: true }, 503);
  }
  const message = err instanceof Error ? err.message : "Widget action failed.";
  return authJson({ error: message }, message.startsWith("Operational dashboards") ? 403 : 400);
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
    const caller = callerFromSession(session);
    const nameUnique = await isDisplayNameUnique(db, caller.name);
    const library = await listWidgetLibrary(db, entity, callerIdentityKeys(caller, { nameUnique }));
    const installs = await listWidgetInstalls(db, entity, callerIdentityKeys(caller, { nameUnique }));
    const draft = await loadWidgetDraft(db, { entity, userKey: personalUserKey(session) }).catch(() => null);
    return authJson({
      placementParents:BUILTIN_PARENTS,
      watchRoles:session.role==="Admin"?(await listBusinessRoles(db,entity,false)).map(({id,name})=>({id,name})):null,
      myLibrary: groupMyLibrary({
        entity,
        userKey: ownerEmailForLibrary(session),
        packages: library.map((p) => ({
          slug: p.manifest.slug, status: p.status, tier: p.tier,
          ownerEntity: p.ownerEntity, createdBy: p.createdBy,
        })),
        installs: installs.map((i) => ({ slug: i.slug, scope: i.scope, ownerEmail: i.ownerEmail })),
        hasDraft: Boolean(draft),
      }),
      contract: { catalog: widgetCapabilityCatalog(), customCode: CUSTOM_CODE_PROPOSAL },
      entity,
      entityName: names.get(entity) ?? "",
      businesses: session.entities.map((tag) => ({ entity: tag, name: names.get(tag) ?? tag })),
      canManage: session.role === "Admin" || session.role === "Manager",
      library: library.map((p) => ({
        manifest: p.manifest,
        personal: p.personal === true,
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
        const latest = latestWidgetRelease(i.scope === 'business' ? library.filter(p => !p.personal) : library, i.slug, i.ownerEntity);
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
  if(body.entity && body.entity!==entity)return authJson({error:"Choose an accessible business."},403);
  const action = String(body.action ?? "");
  const slug = String(body.slug ?? "");
  const scope = body.scope === "user" ? "user" : "business";
  const installId = String(body.installId ?? "");
  const releaseId = String(body.releaseId ?? "");
  const ownerEmail = session.email || session.name;
  const manage = session.role === "Admin" || session.role === "Manager";
  // Management of an existing install authorizes against the
  // stored install scope, never the client-sent scope: scope
  // "user" plus a business-wide installId used to skip this check
  // and let any signed-in user disable, update, or uninstall a
  // business widget, data included (Codex PR #42). The lib
  // functions re-check the same rule, so a failed lookup here
  // still cannot widen access.
  let storedScope: string | null = null;
  // C01 legacy parity: a personal install owned by display name
  // (saved before the caller carried email) stays manageable and
  // openable by its owner, and only its owner. The name key is
  // offered only when that display name is unique, so a second
  // person with the same name gets nothing of the first person's.
  const caller = callerFromSession(session);
  let ownerKeysCache: string[] | null = null;
  const ownerKeys = async (): Promise<string[]> => {
    if (!ownerKeysCache) {
      ownerKeysCache = callerIdentityKeys(caller, {
        nameUnique: await isDisplayNameUnique(db, caller.name),
      });
    }
    return ownerKeysCache;
  };
  let effectiveOwnerEmail = ownerEmail;
  if (installId && ["enable", "disable", "update", "uninstall"].includes(action)) {
    const stored = await findWidgetInstallById(db, entity, installId).catch(() => null);
    storedScope = stored ? stored.scope : null;
    if (
      stored &&
      stored.scope === "user" &&
      callerOwnsPersonal(stored.ownerEmail, caller, {
        nameUnique: await isDisplayNameUnique(db, caller.name),
      })
    ) {
      effectiveOwnerEmail = stored.ownerEmail;
    }
  }
  const needsManage =
    (["install", "enable", "disable", "update", "uninstall", "install-github"].includes(action) &&
      (storedScope ?? scope) === "business") ||
    action === "review" ||
    action === "adopt-team" ||
    action === "binding-save" ||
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
        const parentKey = typeof body.parentKey === "string" ? body.parentKey : undefined;
        if (parentKey) {
          const tabs = await db.prepare(
            "SELECT id, parent_key, visible FROM workspace_tabs WHERE entity = ?"
          ).all(entity).catch(() => []) as { id: string; parent_key: string; visible: number }[];
          const placed = validateWidgetPlacement({
            entity, tabId: "", parentId: parentKey,
            nodes: tabs.map((t) => ({
              id: t.id, entity, parentId: t.parent_key || "",
              kind: "custom" as const, visible: t.visible !== 0,
            })),
            builtinParents: BUILTIN_PARENTS,
          });
          if (!placed.ok) return authJson({ error: placed.error }, 400);
        }
        const result = await installWidget(db, {
          entity, slug, scope, ownerEmail, actor: session.name,
          releaseId: releaseId || undefined, parentKey, actorRole: session.role,
        });
        return authJson({ ok: true, install: result.install, name: result.manifest.name });
      }
      case "enable":
      case "disable": {
        const install = await setWidgetEnabled(
          db, entity, slug, scope, effectiveOwnerEmail, action === "enable", session.name, installId,
          { canManageBusiness: manage }
        );
        return authJson({ ok: true, install });
      }
      case "update": {
        const install = await updateWidget(db, entity, slug, scope, effectiveOwnerEmail, session.name, {
          installId: installId || undefined,
          releaseId: releaseId || undefined,
          canManageBusiness: manage, actorRole: session.role,
        });
        return authJson({ ok: true, install });
      }
      case "uninstall": {
        const mode = typeof body.mode === "string"
          ? body.mode
          : body.deleteData === true ? "remove-delete-data" : "remove-keep-data";
        const removal = planWidgetRemoval(mode, body.deleteConfirmed === true || body.deleteData === true);
        if (!removal.ok) return authJson({ error: removal.error }, 400);
        if (!removal.remove) return authJson({ ok: true, cancelled: true });
        const result = await uninstallWidget(
          db, entity, slug, scope, effectiveOwnerEmail,
          {
            deleteData: removal.deleteData,
            installId: installId || undefined,
            canManageBusiness: manage,
          },
          session.name
        );
        return authJson({ ok: true, ...result });
      }
      case "supplier-watch":{
        if(session.role!=="Admin")return authJson({error:"Admin required."},403);
        if(typeof body.roleId!=="string")return authJson({error:"Select a role."},400);
        await setSupplierWatch(db,{entity,installId,releaseId},body.roleId,session);
        return authJson({ok:true});
      }
      case "design-widget": {
        const checked=validateManifest(compileDesign(body.design));
        if(!checked.ok)return authJson({error:checked.errors.join(" ")},400);
        try { assertOpsAdmin(checked.manifest, session.role); }
        catch (err) { return authJson({error:err instanceof Error?err.message:"Admin required."},403); }
        return authJson({ok:true,manifest:checked.manifest,checks:runWidgetSecurityChecks(checked.manifest)});
      }
      case "ai-draft": {
        // G3: the AI builder drafts a private manifest for the
        // draft editor. Nothing enters the review queue and
        // nothing installs until the user previews it and chooses
        // Save to My Library (personal) or Submit for review
        // (shared). Business-wide distribution stays separate
        // from personal trials.
        const prompt = String(body.prompt ?? "").trim();
        if (!prompt) return authJson({ error: "Describe the widget first." }, 400);
        // Unsupported honesty: a request the typed blocks cannot
        // build (invoice approval, dispatch board, profitability)
        // answers 422 naming the missing block. Nothing is drafted
        // or saved, so it can never silently become a sales order
        // queue or another wrong type.
        const drafted = draftWidgetFromPromptResult(prompt, session.name);
        if (!drafted.ok) {
          return authJson({
            ok: false, unsupported: true,
            requested: drafted.unsupported.requested,
            missingBlock: drafted.unsupported.missingBlock,
            error: drafted.unsupported.reason,
          }, 422);
        }
        const manifest = drafted.manifest;
        const checked = validateManifest(manifest);
        if (!checked.ok) return authJson({ error: checked.errors.join(" ") }, 400);
        await saveWidgetDraft(db, {
          entity, userKey: personalUserKey(session), manifest: checked.manifest,
        }).catch(() => { /* draft persistence is best-effort pre-migration */ });
        const proposal = proposeWidgetFromPrompt(prompt, session.name, {
          providerEnabled: body.providerEnabled === true,
        });
        return authJson({
          ok: true,
          draft: true,
          proposal: {
            mode: proposal.mode, appKind: proposal.appKind, data: proposal.data,
            roles: proposal.roles, actions: proposal.actions, costs: proposal.costs,
            unsupported: proposal.unsupported,
            requiresHumanInstallApproval: proposal.requiresHumanInstallApproval,
          },
          manifest: checked.manifest,
          checks: runWidgetSecurityChecks(checked.manifest),
          package: {
            manifest: checked.manifest, status: "private-draft",
            releaseId: "", checksum: manifestChecksum(checked.manifest),
          },
        });
      }
      case "draft-validate": {
        const checked = validateManifest(body.manifest);
        if (!checked.ok) {
          return authJson({
            ok: false, errors: checked.errors,
            detailedErrors: validateWidgetContract(body.manifest),
          }, 200);
        }
        return authJson({
          ok: true, manifest: checked.manifest,
          checks: runWidgetSecurityChecks(checked.manifest),
        });
      }
      case "draft-save": {
        const checked = validateManifest(body.manifest);
        if (!checked.ok) return authJson({ error: checked.errors.join(" ") }, 400);
        try { assertOpsAdmin(checked.manifest, session.role); }
        catch (err) { return authJson({error:err instanceof Error?err.message:"Admin required."},403); }
        await saveWidgetDraft(db, {
          entity, userKey: personalUserKey(session), manifest: checked.manifest,
        });
        return authJson({ ok: true, manifest: checked.manifest });
      }
      case "draft-load": {
        const draft = await loadWidgetDraft(db, { entity, userKey: personalUserKey(session) });
        return authJson({ ok: true, manifest: draft });
      }
      case "save-to-my-library": {
        if (!session.email?.trim()) return authJson({error:"A personal release requires a signed-in email."},403);
        // Private release + personal install, no review queue.
        // Placement chooses a main tab (rail) or a subtab under a
        // built-in module; the manifest carries that choice, so a
        // changed placement is a new immutable version.
        const placement = body.placement === "main" ? "main" : "subtab";
        const parentKey = placement === "main"
          ? ""
          : String(body.parentKey ?? "").trim() || "crm";
        if (parentKey && !(BUILTIN_PARENTS as readonly string[]).includes(parentKey)) {
          return authJson({ error: "Pick a main tab or a known module for the subtab." }, 400);
        }
        const raw = (body.manifest && typeof body.manifest === "object" ? body.manifest : {}) as Record<string, unknown>;
        const checked = validateManifest({ ...raw, parentKey });
        if (!checked.ok) return authJson({ error: checked.errors.join(" ") }, 400);
        let manifest = checked.manifest;
        let pkg;
        for (let attempt = 0; attempt < 20 && !pkg; attempt++) {
          try {
            pkg = await submitWidgetPackage(db, manifest, session.name, {
              tier: "private", ownerEntity: entity, status: "private", personalOwner: session.email, actorRole: session.role,
            });
          } catch (err) {
            if (!(err instanceof Error) || !/immutable|already exists|someone else/.test(err.message)) throw err;
            const parts = manifest.version.split(".").map(Number);
            parts[2] = (parts[2] || 0) + 1;
            manifest = { ...manifest, version: parts.join(".") };
          }
        }
        if (!pkg) throw new Error("That widget has too many versions. Give it a new name.");
        let install;
        try {
          install = (await installWidget(db, {
            entity, slug: pkg.manifest.slug, scope: "user",
            ownerEmail, actor: session.name, releaseId: pkg.releaseId, actorRole: session.role,
          })).install;
        } catch (err) {
          // Already installed at another version: moving to this
          // exact release preserves widget data and approval
          // history, which key on slug and owner, not version.
          if (!(err instanceof Error) || !/already installed/.test(err.message)) throw err;
          install = await updateWidget(db, entity, pkg.manifest.slug, "user", ownerEmail, session.name, {
            releaseId: pkg.releaseId,
            canManageBusiness: manage, actorRole: session.role,
          });
        }
        return authJson({
          ok: true, install, name: pkg.manifest.name,
          manifest: pkg.manifest, releaseId: pkg.releaseId, placement,
        });
      }
      case "submit": {
        // Community submission is a separate sanitized package:
        // no record data, IDs, tokens, keys, or private prompt.
        const pkg = await submitWidgetPackage(
          db, sanitizeWidgetForCommunity((body.manifest ?? {}) as Record<string, unknown>), session.name, {
          sourceUrl: String(body.sourceUrl ?? ""),
          screenshots: Array.isArray(body.screenshots) ? body.screenshots.map(String) : [],
          actorRole: session.role,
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
          actorRole: session.role,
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
          entity, url: String(body.url ?? "").trim(), scope, ownerEmail, actor: session.name, actorRole: session.role,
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
      case "contract": {
        return authJson({
          ok: true,
          schema: widgetManifestJsonSchema(),
          catalog: widgetCapabilityCatalog(),
          customCode: CUSTOM_CODE_PROPOSAL,
        });
      }
      case "proposal": {
        const prompt = String(body.prompt ?? "").trim();
        if (!prompt) return authJson({ error: "Describe the widget first." }, 400);
        const proposal = proposeWidgetFromPrompt(prompt, session.name, {
          providerEnabled: body.providerEnabled === true,
        });
        return authJson({ ok: true, proposal });
      }
      case "community-package": {
        return authJson({
          ok: true,
          manifest: sanitizeWidgetForCommunity((body.manifest ?? {}) as Record<string, unknown>),
        });
      }
      case "binding-list":
      case "binding-save": {
        const { install, pkg } = await authorizeWidgetBridge(db, {
          entity, ownerEmail, ownerKeys: await ownerKeys(),
          installId: installId || undefined, slug: slug || undefined, scope,
          releaseId: releaseId || undefined,
        });
        if (action === "binding-list") {
          return authJson({ ok: true, bindings: await listWidgetBindings(db, entity, install.id) });
        }
        const binding = await saveWidgetBinding(db, {
          entity, install, manifest: pkg.manifest, actor: session.name,
          bindingKey: String(body.bindingKey ?? ""),
          sourceDb: String(body.sourceDb ?? ""),
          config: (body.config ?? {}) as Record<string, unknown>,
          expectedRevision: typeof body.expectedRevision === "number" ? body.expectedRevision : undefined,
        });
        return authJson({ ok: true, binding });
      }
      case "adopt-team": {
        // W03: manager-authorized business placement, fresh team
        // store by default, personal records only via reviewed
        // migration. The personal install and its data stay put.
        const plan = planTeamAdoption({
          actorRole: session.role,
          managerAuthorized: body.managerAuthorized === true,
          migratePersonalData: body.migratePersonalData === true,
          migrationReviewed: body.migrationReviewed === true,
        });
        if (!plan.ok) return authJson({ error: plan.error }, 400);
        const result = await adoptTeamWidget(db, {
          entity, slug, ownerEmail, actor: session.name, actorRole: session.role,
          releaseId: releaseId || undefined,
          parentKey: typeof body.parentKey === "string" ? body.parentKey : undefined,
          managerAuthorized: body.managerAuthorized === true,
          migratePersonalData: body.migratePersonalData === true,
          migrationReviewed: body.migrationReviewed === true,
        });
        return authJson({
          ok: true, ...result,
          message: plan.freshStore
            ? "Team widget installed with a fresh store. Personal data was not shared."
            : `Team widget installed; ${result.migratedKeys} personal data key(s) copied by reviewed migration.`,
        });
      }
      case "calculate":
      case "data-get":
      case "data-set":
      case "record-counts":
      case "record-create":
      case "approval-list":
      case "approval-request":
      case "approval-decide":
      case "follow-up-task":
      case "retainer-task": {
        // The bridge: authorized against the exact installed
        // release. Scope, owner, and permissions come from the
        // install row and its signed manifest, never the frame.
        // Least privilege per action (Codex PR #53): the shared
        // list load is a read, so a read-only report widget
        // (Retainer Exceptions, records:read) loads without ever
        // declaring approvals:request, and an approval queue
        // loads on the permission it already declares. Requesting
        // and deciding each need their own permission.
        const permission =
          action === "data-get" ? "data:read-own" as const
          : action === "data-set" ? "data:write-own" as const
          : action === "record-counts" ? "records:read-counts" as const
          : action === "record-create" ? "records:create" as const
          : action === "retainer-task" || action === "follow-up-task" ? "tasks:create" as const
          : action === "approval-list" ? ["records:read", "approvals:request"] as const
          : action === "approval-request" ? "approvals:request" as const
          : action === "approval-decide" ? "approvals:decide" as const
          : undefined;
        const { install, pkg, verifiedActorKey } = await authorizeWidgetBridge(db, {
          entity, ownerEmail, ownerKeys: await ownerKeys(),
          installId: installId || undefined,
          slug: slug || undefined,
          scope,
          releaseId: releaseId || undefined,
          permission,
        });
        // Existing bridge validation pins the exact signed release. Typed
        // task actions must also satisfy the package's role declaration.
        if (action === "retainer-task" || action === "follow-up-task") {
          const task = pkg.manifest.actions?.find(a => a.kind === "task:create");
          if (task) {
            const permission = authorizeWidgetAction({
              manifest: pkg.manifest, actionId: task.id, role: session.role,
              ownerEmail: install.ownerEmail, actorEmail: verifiedActorKey,
              shared: install.scope === "business", killed: !install.enabled,
            });
            if (!permission.allowed) return authJson({error:permission.reason},403);
          }
        }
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
        if (action === "record-create") {
          const result = await createWidgetRecord(db, {
            entity, install, manifest: pkg.manifest,
            actor: session.name, role: session.role,
            values: (body.values ?? {}) as Record<string, unknown>,
            idempotencyKey: String(body.idempotencyKey ?? ""),
          });
          return authJson({ ok: true, ...result });
        }
        if (action === "follow-up-task" || (action === "approval-list" && widgetAppKind(pkg.manifest) === "follow-up-queue")) {
          if (!["Admin","Manager"].includes(session.role)) return authJson({error:"Manager access required."},403);
          const input = {entity, install, manifest:pkg.manifest, role:session.role};
          const receipt = action === "follow-up-task"
            ? await confirmFollowUp(db, {...input, actor:session.name, confirmed:body.confirmed === true, recordId:String(body.orderId ?? "")})
            : null;
          const data = await listFollowUps(db, input, Number(body.page ?? 1));
          return authJson({ok:true, receipt, data:{...data, canCreateTask:pkg.manifest.permissions.includes("tasks:create"),
            message:receipt ? receipt.replayed ? "Task already created." : "Task created for Returns." : ""}});
        }
        if (action.startsWith("approval-") || action === "retainer-task") {
          const actorRoles = await actorBusinessRoles(db, entity, session);
          const approvalData = async (message = "") => {
            const appKind = widgetAppKind(pkg.manifest);
            const canRequest = (APPROVAL_REQUEST_ROLES as readonly string[]).includes(session.role);
            const decideRoles = appKind === "invoice-review"
              ? ["Accounting Reviewer", "Finance", "Admin", "Manager"]
              : ["Dispatcher", "Operations Lead", "Admin", "Manager"];
            const canDecide = decideRoles.some((r) => r === session.role || actorRoles.includes(r)) &&
              pkg.manifest.permissions.includes("approvals:decide");
            if (appKind === "invoice-review") {
              const listed = await listInvoiceReview(db, { entity, install, manifest: pkg.manifest });
              return {
                orders: listed.invoices.map((inv) => ({
                  ...inv, total: null, eligible: !inv.approval || inv.approval.status === "rejected",
                })),
                processes: [], thresholdCents: listed.thresholdCents, currency: listed.currency,
                bindingRequired: listed.bindingRequired, canRequest, canDecide, message,
              };
            }
            if (appKind === "retainer-exceptions") {
              const listed = await listRetainerExceptions(db, { entity, install, manifest: pkg.manifest });
              return {
                orders: [], processes: [], exceptions: listed.exceptions,
                canCreateTask: !retainerTaskDenial(session.role) && pkg.manifest.permissions.includes("tasks:create"),
                currency: listed.currency, bindingRequired: listed.bindingRequired,
                canRequest, canDecide, message,
              };
            }
            const listed = await listApprovalOrders(db, { entity, install, manifest: pkg.manifest });
            return { ...listed, canRequest, canDecide, message };
          };
          if (action === "approval-list") {
            return authJson({ ok: true, data: await approvalData() });
          }
          if (action === "retainer-task") {
            if (widgetAppKind(pkg.manifest) !== "retainer-exceptions" || !pkg.manifest.permissions.includes("records:read")) {
              return authJson({error:"The widget cannot read retainer exceptions."},403);
            }
            const denial = retainerTaskDenial(session.role);
            if (denial) return authJson({ error: denial }, 403);
            const listed = await listRetainerExceptions(db, { entity, install, manifest: pkg.manifest });
            const key = (body.exception as { taskKey?: string } | undefined)?.taskKey;
            const exception = listed.exceptions.find(item => item.taskKey === key);
            if (!exception) return authJson({ error: "This exception is no longer available. Refresh the widget." }, 409);
            const receipt = await createRetainerFollowUpTask(db, {
              entity, install, manifest: pkg.manifest,
              actor: session.name, role: session.role,
              confirmed: body.confirmed === true,
              exception,
              idempotencyKey: exception.taskKey,
            });
            return authJson({
              ok: true, receipt,
              data: await approvalData(receipt.replayed
                ? "That follow-up task already exists; nothing was duplicated."
                : "Follow-up task created."),
            });
          }
          if (action === "approval-request") {
            const result = await requestWidgetApproval(db, {
              entity, install, manifest: pkg.manifest,
              actor: session.name, role: session.role,
              orderId: String(body.orderId ?? ""),
              processMapId: String(body.processMapId ?? ""),
              idempotencyKey: String(body.idempotencyKey ?? ""),
            });
            return authJson({
              ok: true, ...result,
              data: await approvalData("Approval requested. A manager decides next."),
            });
          }
          const result = await decideWidgetApproval(db, {
            entity, install, manifest: pkg.manifest,
            actor: session.name, role: session.role, actorRoles,
            approvalId: String(body.approvalId ?? ""),
            approve: body.approve === true,
            reason: String(body.reason ?? ""),
          });
          return authJson({
            ok: true, ...result,
            data: await approvalData(
              result.status === "approved"
                ? result.runId
                  ? `Approved. Process run ${result.runId} started.`
                  : "Approved and recorded. No payment was issued."
                : "Rejected with its reason. The requester was alerted."
            ),
          });
        }
        // Counts only, through the authorized adapter for the
        // declared source, and only when the caller may see the
        // adapter's owner and stage columns.
        const source = String(body.source ?? "");
        if(reportKey(source)){
          if(session.role!=="Admin" || !pkg.manifest.blocks.some(b=>b.type==="chart" && b.source===source))
            return authJson({error:"This report requires an admin and a declared source."},403);
          const series=await operationsSeries(db,entity,source,session.role);
          return authJson({ok:true,series});
        }
        const rules = (await listColumnAccess(db))[source] || {};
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
