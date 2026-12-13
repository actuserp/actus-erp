import { getDb, getMapsDb } from "@/lib/db";
import {
  STARTER_TEMPLATES,
  getOnboardingUser,
  resolveWorkingEntity,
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
} from "@/lib/company-onboarding";
import { getSessionUserFromHeaders, supabaseAuthUsersExist } from "@/lib/auth";
import { decideOnboardingAccess } from "@/lib/onboarding-access";
import Wizard, { type WizardInitial } from "./Wizard";
import StandaloneShell from "@/components/StandaloneShell";
import "./onboarding.css";

export const dynamic = "force-dynamic";

// First-run setup lives outside the ERP shell: a fresh install redirects
// here from /erp, and Settings > Company setup links back here to resume.
// The standalone sidebar still shows (Batch 3: every page has one); its
// /erp links send a fresh install back here until setup completes.
export default async function OnboardingPage() {
  const status = await getOnboardingStatus();
  // Access gate, matching /api/onboarding: open with no sign-in
  // only during the fresh-install window. After that, a signed-in
  // Admin resumes setup here and everyone else gets a plain prompt
  // with the sidebar still showing.
  const session = await getSessionUserFromHeaders().catch(() => null);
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
  if (access !== "allow") {
    return (
      <StandaloneShell active="onboarding">
        <main className="ob-wrap">
          <div className="ob-card">
            <p className="ob-eyebrow">Company setup</p>
            <h1>{access === "forbidden" ? "Admins only" : "Sign in to open company setup"}</h1>
            <p className="ob-sub">
              {access === "forbidden"
                ? `You are signed in as ${session?.name}. Company setup changes the whole business, so it stays with admins. Ask an admin on your team to open it.`
                : status.completed
                  ? "Setup is complete. Sign in as an admin to review it, or open the app to keep working."
                  : "Setup is saved where you left it. Sign in as an admin and open Company setup again to pick up at the same step."}
            </p>
            <div className="ob-actions">
              <a className="ob-primary" href="/erp">
                {access === "forbidden" ? "Back to the app" : "Sign in"}
              </a>
              <a className="ob-btn" href="/">
                Back to the public page
              </a>
            </div>
          </div>
        </main>
      </StandaloneShell>
    );
  }
  const db = getDb();
  const user = await getOnboardingUser(db);
  const workingEntity = await resolveWorkingEntity(db, user);
  const mapsDb = getMapsDb();
  const initial: WizardInitial = {
    status,
    verticals: await listOnboardingVerticals(db),
    entities: await listEntities(db),
    roles: await listRoles(db),
    modules: await listOnboardingModules(),
    modulesOff: await modulesOffForEntity(db, user, workingEntity),
    team: await listTeam(db),
    branding: await getBranding(db),
    integrations: await getIntegrationsStatus(db),
    maps: await listFirstProcessOptions(db, mapsDb),
    templates: STARTER_TEMPLATES.map((t) => ({ id: t.id, title: t.title, steps: t.steps.map((s) => s.title) })),
    user,
    workingEntity,
  };
  return (
    <StandaloneShell active="onboarding">
      <Wizard initial={initial} />
    </StandaloneShell>
  );
}
