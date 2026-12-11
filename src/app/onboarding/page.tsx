import { getDb, getMapsDb } from "@/lib/db";
import {
  ONBOARDING_USER,
  STARTER_TEMPLATES,
  WORKING_ENTITY,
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
  const db = getDb();
  const mapsDb = getMapsDb();
  const initial: WizardInitial = {
    status,
    verticals: await listOnboardingVerticals(db),
    entities: await listEntities(db),
    roles: await listRoles(db),
    modules: await listOnboardingModules(),
    modulesOff: await modulesOffForEntity(db, ONBOARDING_USER, WORKING_ENTITY),
    team: await listTeam(db),
    branding: await getBranding(db),
    integrations: await getIntegrationsStatus(db),
    maps: await listFirstProcessOptions(db, mapsDb),
    templates: STARTER_TEMPLATES.map((t) => ({ id: t.id, title: t.title, steps: t.steps.map((s) => s.title) })),
    user: ONBOARDING_USER,
    workingEntity: WORKING_ENTITY,
  };
  return (
    <StandaloneShell active="onboarding">
      <Wizard initial={initial} />
    </StandaloneShell>
  );
}
