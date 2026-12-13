// First-run company onboarding wizard (Stream 4).
//   GET  -> the wizard's whole read model: status (completed / firstRun /
//           deferred / step / draft), the 100 verticals with their demo
//           slug, entities, roles, modules, team, branding, integration
//           state, and the process maps that can seed the first process.
//   POST -> one action per step. Draft saves and deferral are always
//           allowed. apply-start (clean / demo) is first-run only: it
//           refuses with 409 once the profile is done or the start step
//           already applied, so re-running the wizard can never wipe data.
//           Secrets are accepted here and stored in the settings rows;
//           they are never returned. The finish action marks the profile
//           done in the database onboarding marker, removes any demo entities still
//           there (so only the customer's own data stays), and returns
//           the /erp link to the customer's process map.
import { getDb, getMapsDb } from "@/lib/db";
import { jsonResponse } from "@/lib/crm-server";
import { getSessionUser, supabaseAuthUsersExist } from "@/lib/auth";
import {
  clampOnboardingStep,
  decideOnboardingAccess,
  sanitizeDraftPatch,
} from "@/lib/onboarding-access";
import { ensureStarterWorkspace } from "@/lib/workspace-tabs";
import { loadVerticalDemo, preflightVerticalDemo } from "@/lib/demo-loader";
import {
  getOnboardingUser,
  STARTER_TEMPLATES,
  WORKING_ENTITY,
  addTeamMember,
  applyBranding,
  clearEntitySample,
  createEntity,
  createFirstMap,
  defaultDraft,
  getBranding,
  getIntegrationsStatus,
  getOnboardingStatus,
  listEntities,
  listFirstProcessOptions,
  listOnboardingModules,
  listOnboardingVerticals,
  listRoles,
  listTeam,
  modulesOffForEntity,
  removeDemoEntities,
  renameWorkingEntity,
  resolveWorkingEntity,
  saveIntegrations,
  setDefaultEntity,
  setModulesOff,
  verticalDemoSlug,
  verticalPresetModules,
  writeOnboardingState,
  type OnboardingState,
} from "@/lib/company-onboarding";

export const dynamic = "force-dynamic";

async function currentState(): Promise<OnboardingState & { firstRun: boolean }> {
  return getOnboardingStatus();
}

async function loadState(): Promise<OnboardingState> {
  const { firstRun: _firstRun, ...state } = await getOnboardingStatus();
  return state;
}

async function saveState(patch: {
  step?: number;
  completed?: boolean;
  deferred?: boolean;
  completedAt?: string | null;
  draft?: Partial<OnboardingState["draft"]>;
}): Promise<OnboardingState> {
  const state = await loadState();
  const next: OnboardingState = {
    ...state,
    ...patch,
    draft: { ...state.draft, ...(patch.draft || {}) },
  };
  await writeOnboardingState(next);
  return next;
}

// Access gate (Dec 13, 2026). Setup is open with no sign-in only
// during the fresh-install window: unfinished, and no sign-in
// account exists yet. After that a signed-in Admin runs setup, and
// signed-out callers get 401. See src/lib/onboarding-access.ts.
async function checkAccess(request: Request | null): Promise<Response | null> {
  const status = await getOnboardingStatus();
  const session = request ? await getSessionUser(request).catch(() => null) : null;
  let authUsersExist: boolean | null = null;
  if (!session) {
    try {
      authUsersExist = await supabaseAuthUsersExist();
    } catch {
      authUsersExist = null;
    }
  }
  const access = decideOnboardingAccess({
    completed: status.completed,
    sessionRole: session ? session.role : null,
    authUsersExist,
  });
  if (access === "allow") return null;
  if (access === "forbidden") {
    return jsonResponse({ error: "Only an admin can run company setup." }, 403);
  }
  return jsonResponse(
    { error: "Sign in as an admin to open company setup.", signInRequired: true },
    401
  );
}

export async function GET(request: Request) {
  const denied = await checkAccess(request);
  if (denied) return denied;
  const db = getDb();
  const mapsDb = getMapsDb();
  // The admin is resolved from users:users (Brendan Steele on a private
  // install, Demo Admin publicly); the constant is only the fallback.
  const user = await getOnboardingUser(db);
  let status = await currentState();
  // The recap's working entity is the resolved one (Batch 5): Entity 1
  // when it exists, else the user's default entity, else the first
  // entity in the switcher. On first run this is Entity 1, so the
  // preset heal below behaves exactly as before.
  const workingEntity = await resolveWorkingEntity(db, user);
  let modulesOff = await modulesOffForEntity(db, user, workingEntity);
  // Heal for installs that chose a vertical in step 1 and skipped step 2
  // before the preset was applied on choosing: if this user/entity has no
  // module rows at all yet, apply the chosen vertical's preset now. The
  // empty-rows guard means rows the user (or step 5, or Account >
  // Customization) already set are never overwritten.
  if (status.draft.verticalId && !status.draft.presetApplied && modulesOff.length === 0) {
    const preset = await verticalPresetModules(db, status.draft.verticalId);
    if (preset.length) {
      await setModulesOff(db, user, workingEntity, preset);
      modulesOff = preset;
      const healed = await saveState({ draft: { presetApplied: true, modulesOff: preset } });
      status = { ...healed, firstRun: status.firstRun };
    }
  }
  return jsonResponse({
    status: { ...status, draft: status.draft },
    verticals: await listOnboardingVerticals(db),
    entities: await listEntities(db),
    roles: await listRoles(db),
    modules: listOnboardingModules(),
    modulesOff,
    team: await listTeam(db),
    branding: await getBranding(db),
    integrations: await getIntegrationsStatus(db),
    maps: await listFirstProcessOptions(db, mapsDb),
    templates: STARTER_TEMPLATES.map((t) => ({ id: t.id, title: t.title, steps: t.steps.map((s) => s.title) })),
    user,
    workingEntity,
  });
}

export async function POST(request: Request) {
  const body = (await request.json()) as Record<string, unknown>;
  const action = typeof body.action === "string" ? body.action : "";
  // Removing demo companies and adding an entity are Settings
  // actions for a signed-in admin. They never run in the
  // fresh-install window, where the start step owns demo removal.
  if (action === "remove-demos" || action === "create-entity") {
    const session = await getSessionUser(request).catch(() => null);
    if (!session) return jsonResponse({ error: "Not signed in" }, 401);
    if (session.role !== "Admin") {
      return jsonResponse(
        {
          error:
            action === "create-entity"
              ? "Only an admin can add an entity."
              : "Only an admin can remove demo companies.",
        },
        403
      );
    }
  } else {
    const denied = await checkAccess(request);
    if (denied) return denied;
  }
  const db = getDb();
  const mapsDb = getMapsDb();
  const user = await getOnboardingUser(db);
  try {
    switch (action) {
      case "save-draft": {
        const state = await loadState();
        const draft = sanitizeDraftPatch(state.draft, body.draft);
        const step = clampOnboardingStep(body.step, state.step);
        const next = await saveState({ step, draft });
        return jsonResponse({ ok: true, status: next });
      }
      case "defer": {
        // "Finish later": the draft and step are saved, /erp stops
        // redirecting, and Settings > Company setup reopens the wizard.
        // Typed fields ride along in the draft patch, so resuming
        // shows the step as it was left.
        const state = await loadState();
        if (state.completed) {
          return jsonResponse({ ok: true, status: state });
        }
        const step = clampOnboardingStep(body.step, state.step);
        const draft = sanitizeDraftPatch(state.draft, body.draft);
        const next = await saveState({ step, deferred: true, draft });
        return jsonResponse({ ok: true, status: next });
      }
      case "apply-business": {
        const name = typeof body.businessName === "string" ? body.businessName.trim() : "";
        if (!name) return jsonResponse({ error: "A business name is required." }, 400);
        const renamed = await renameWorkingEntity(db, name);
        const verticalId = typeof body.verticalId === "string" ? body.verticalId : "";
        const vertical = (await listOnboardingVerticals(db)).find((v) => v.id === verticalId);
        const prior = await loadState();
        // The vertical is chosen here, in step 1, so its module preset is
        // applied here too: step 2 is skippable, and skipping it used to
        // lose the preset entirely (Purchasing / HR basics stayed on).
        // The preset applies once, or when the vertical changes.
        // Re-running setup in review keeps the module choices the
        // user already made in step 5.
        const applyPreset =
          !!vertical && (!prior.draft.presetApplied || prior.draft.verticalId !== verticalId);
        const modulesOff = applyPreset
          ? await verticalPresetModules(db, verticalId)
          : await modulesOffForEntity(db, user, WORKING_ENTITY);
        if (applyPreset) await setModulesOff(db, user, WORKING_ENTITY, modulesOff);
        const next = await saveState({
          step: 2,
          draft: {
            businessName: name,
            businessApplied: true,
            verticalId,
            verticalName: vertical ? vertical.name : "",
            demoSlug: vertical ? vertical.demoSlug : null,
            presetApplied: prior.draft.presetApplied || !!vertical,
            modulesOff,
            location: typeof body.location === "string" ? body.location : "",
            logo: typeof body.logo === "string" ? body.logo : "",
          },
        });
        return jsonResponse({ ok: true, status: next, renamed, modulesOff });
      }
      case "apply-vertical": {
        const verticalId = typeof body.verticalId === "string" ? body.verticalId : "";
        const vertical = (await listOnboardingVerticals(db)).find((v) => v.id === verticalId);
        if (!vertical) return jsonResponse({ error: "Pick a vertical from the list." }, 400);
        // The vertical profile: module preset for the working entity.
        // A vertical with a demo file carries modulesOff; a list-only
        // vertical has no preset, so nothing is switched off.
        const prior = await loadState();
        const applyPreset = !prior.draft.presetApplied || prior.draft.verticalId !== verticalId;
        const modulesOff = applyPreset
          ? await verticalPresetModules(db, verticalId)
          : await modulesOffForEntity(db, user, WORKING_ENTITY);
        if (applyPreset) await setModulesOff(db, user, WORKING_ENTITY, modulesOff);
        const next = await saveState({
          step: 3,
          draft: {
            verticalId,
            verticalName: vertical.name,
            demoSlug: vertical.demoSlug,
            presetApplied: true,
            modulesOff,
          },
        });
        return jsonResponse({ ok: true, status: next, modulesOff });
      }
      case "apply-start": {
        // First-run only. Re-running the wizard (or resuming after this
        // step applied) must never wipe data.
        const state = await loadState();
        if (state.completed || state.draft.startApplied) {
          return jsonResponse({ error: "The clean / demo start was already applied. It runs once, at first-run time." }, 409);
        }
        const choice = body.choice === "demo" ? "demo" : "clean";
        const removeDemos = body.removeDemos === true;
        // C1: resolve and preflight the demo load BEFORE clearing Entity 1
        // sample data. A bad slug (or an already-loaded demo) throws here,
        // while the sample rows are still intact.
        const slug =
          choice === "demo" ? state.draft.demoSlug || (await verticalDemoSlug(db, state.draft.verticalId)) : null;
        if (choice === "demo") {
          if (!slug) return jsonResponse({ error: "This vertical has no demo data yet. Pick a vertical with a demo, or start clean." }, 400);
          await preflightVerticalDemo(db, mapsDb, slug);
        }
        // C2: remove the pre-loaded demo companies BEFORE loading the new
        // demo, so the removal can never sweep up the entity just created.
        let removed: { entities: string[]; names: string[]; crm: number; seedRows: number; maps: number; books: number; orphans: string[]; orphanRows: number } | null = null;
        if (removeDemos) removed = await removeDemoEntities(db, mapsDb);
        const cleared = await clearEntitySample(db, mapsDb, WORKING_ENTITY);
        let demo: { entityTag: string; entityId: string; legalName: string } | null = null;
        if (choice === "demo" && slug) {
          const result = await loadVerticalDemo(db, mapsDb, slug, { user });
          demo = { entityTag: result.entityTag, entityId: result.entityId, legalName: result.legalName };
          // Bug 1a: make the demo entity the user's default entity, so the
          // app points at the demo data instead of the empty Entity 1.
          // (The active entity itself is /erp page memory and boots as
          // Entity 1; the wizard also writes the "actus-active-entity"
          // localStorage key for a future crm-app.js read, and the step 9
          // recap offers the switch explicitly.)
          await setDefaultEntity(db, user, result.entityTag);
        }
        const next = await saveState({
          step: 4,
          draft: {
            startChoice: choice,
            removeDemos,
            startApplied: true,
            demoEntityTag: demo ? demo.entityTag : "",
            demoEntityId: demo ? demo.entityId : "",
          },
        });
        return jsonResponse({ ok: true, status: next, cleared, demo, removed });
      }
      case "remove-demos": {
        // Settings > Company setup "Remove demo companies": delete every
        // Demo-status entity (rows, maps, chart copies, access lists) and
        // report what went. Standalone: no demo is loaded in this flow, so
        // nothing just-loaded can be swept up. Safe to call when no demo
        // entities exist (returns empty lists).
        const removed = await removeDemoEntities(db, mapsDb);
        const state = await loadState();
        if (removed.entities.includes(state.draft.demoEntityTag)) {
          await saveState({ draft: { demoEntityTag: "", demoEntityId: "" } });
        }
        return jsonResponse({ ok: true, removed });
      }
      case "create-entity": {
        // Settings "Add entity": add one business (or a fresh Demo
        // account) without reseeding. Admin only: a new entity carries a
        // chart of accounts and appears in the switcher. The onboarding
        // route is otherwise first-run only, so this standalone action
        // takes the same admin gate the other admin routes use.
        const session = await getSessionUser(request);
        if (!session) return jsonResponse({ error: "Not signed in" }, 401);
        if (session.role !== "Admin") return jsonResponse({ error: "Only an admin can add an entity." }, 403);
        const legalName = typeof body.legalName === "string" ? body.legalName.trim() : "";
        const status = body.status === "Demo" ? "Demo" : "Active";
        if (!legalName) return jsonResponse({ error: "An entity name is required." }, 400);
        const entity = await createEntity(db, user, legalName, status);
        return jsonResponse({ ok: true, entity });
      }
      case "set-default-entity": {
        // Make an entity the onboarding user's default entity (and add it
        // to their Allowed list if needed), so the entity switcher offers
        // it and the Account page shows it as default. Used by the step 9
        // recap "Switch to the demo entity" button.
        const tag = typeof body.entityTag === "string" ? body.entityTag : "";
        if (!tag) return jsonResponse({ error: "Pick an entity to switch to." }, 400);
        const set = await setDefaultEntity(db, user, tag);
        return jsonResponse({ ok: true, entityTag: set.tag, legalName: set.legalName });
      }
      case "add-team": {
        const name = typeof body.name === "string" ? body.name.trim() : "";
        const email = typeof body.email === "string" ? body.email.trim() : "";
        const role = typeof body.role === "string" ? body.role : "";
        if (!name || !role) return jsonResponse({ error: "A name and a role are required." }, 400);
        if (!(await listRoles(db)).includes(role)) return jsonResponse({ error: `Unknown role "${role}".` }, 400);
        const added = await addTeamMember(db, {
          name,
          email,
          role,
          title: typeof body.title === "string" ? body.title : "",
          department: typeof body.department === "string" ? body.department : "",
        });
        const state = await loadState();
        const next = await saveState({ draft: { teamAdded: [...state.draft.teamAdded, name] } });
        return jsonResponse({ ok: true, status: next, added });
      }
      case "set-modules": {
        const modulesOff = Array.isArray(body.modulesOff)
          ? (body.modulesOff as unknown[]).filter((m): m is string => typeof m === "string")
          : [];
        const known = new Set(listOnboardingModules().map((m) => m.id));
        if (modulesOff.some((m) => !known.has(m))) return jsonResponse({ error: "Unknown module in the off list." }, 400);
        await setModulesOff(db, user, WORKING_ENTITY, modulesOff);
        const next = await saveState({ step: 6, draft: { modulesOff } });
        return jsonResponse({ ok: true, status: next, modulesOff });
      }
      case "apply-branding": {
        const logo = typeof body.logo === "string" ? body.logo.trim() : "";
        const primary = typeof body.primaryColor === "string" ? body.primaryColor : "";
        const accent = typeof body.accentColor === "string" ? body.accentColor : "";
        const colors = [primary, accent].filter(Boolean).join(" · ");
        const rows = await applyBranding(db, logo, colors ? `Primary ${primary}${accent ? " · Accent " + accent : ""}` : "");
        const next = await saveState({ step: 7, draft: { logo, primaryColor: primary, accentColor: accent } });
        return jsonResponse({ ok: true, status: next, rows });
      }
      case "save-integrations": {
        const saved = await saveIntegrations(db, {
          stripePublishable: typeof body.stripePublishable === "string" ? body.stripePublishable : undefined,
          stripeSecret: typeof body.stripeSecret === "string" ? body.stripeSecret : undefined,
          stripeWebhook: typeof body.stripeWebhook === "string" ? body.stripeWebhook : undefined,
          groqKey: typeof body.groqKey === "string" ? body.groqKey : undefined,
        });
        const state = await loadState();
        const next = await saveState({
          step: 8,
          draft: {
            stripeSaved: state.draft.stripeSaved || saved.stripeSaved,
            groqSaved: state.draft.groqSaved || saved.groqSaved,
          },
        });
        return jsonResponse({ ok: true, status: next, saved });
      }
      case "create-map": {
        const templateId = typeof body.templateId === "string" ? body.templateId : undefined;
        const copyMapId = typeof body.copyMapId === "string" ? body.copyMapId : undefined;
        if (!templateId && !copyMapId) return jsonResponse({ error: "Pick a starter template or a demo map to copy." }, 400);
        const created = await createFirstMap(db, mapsDb, { templateId, copyMapId });
        const next = await saveState({ step: 9, draft: { mapId: created.mapId, mapTitle: created.title } });
        return jsonResponse({ ok: true, status: next, created });
      }
      case "finish": {
        const state = await loadState();
        // Finishing twice changes nothing. A re-run in review never
        // removes demo companies or recreates the first process
        // tree, so existing data stays as it is.
        if (state.completed) {
          return jsonResponse({
            ok: true,
            status: state,
            redirect: state.draft.mapId
              ? `/erp#/workflows/process-maps/${state.draft.mapId}`
              : "/erp",
            removed: null,
          });
        }
        // Safety net: a business name given but never applied (step 1
        // skipped after typing, or a resumed draft) is applied now.
        if (state.draft.businessName && !state.draft.businessApplied) {
          await renameWorkingEntity(db, state.draft.businessName);
        }
        let mapId = state.draft.mapId;
        let mapTitle = state.draft.mapTitle;
        if (!mapId) {
          const business = state.draft.businessName || "Your business";
          const created = await createFirstMap(db, mapsDb, { title: `${business}: first process tree` });
          mapId = created.mapId;
          mapTitle = created.title;
        }
        // Finishing removes demo data only when the start step ran
        // and loaded a demo to explore. Skipping the start step, or
        // starting clean with the demo companies kept, leaves them
        // in place. The working entity is never touched.
        const removed =
          state.draft.startApplied && state.draft.startChoice === "demo"
            ? await removeDemoEntities(db, mapsDb)
            : null;
        const demoGone = !!removed && removed.entities.includes(state.draft.demoEntityTag);
        // Starter workspace after onboarding, even when step 1 was
        // skipped and the business was never renamed. The insert
        // keeps any workspace choice already made.
        await ensureStarterWorkspace(db, WORKING_ENTITY);
        const next = await saveState({
          completed: true,
          deferred: false,
          completedAt: new Date().toISOString().slice(0, 10),
          step: 9,
          draft: {
            businessApplied: true,
            mapId,
            mapTitle,
            demoEntityTag: demoGone ? "" : state.draft.demoEntityTag,
            demoEntityId: demoGone ? "" : state.draft.demoEntityId,
          },
        });
        return jsonResponse({
          ok: true,
          status: next,
          redirect: `/erp#/workflows/process-maps/${mapId}`,
          removed,
        });
      }
      default:
        return jsonResponse({ error: `Unknown onboarding action "${action}".` }, 400);
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const status = /already has data|already exists|already loaded/.test(message) ? 409 : 400;
    return jsonResponse({ error: message }, status);
  }
}
