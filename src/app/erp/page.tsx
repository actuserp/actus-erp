import { redirect } from "next/navigation";
import { getDb, getMapsDb } from "@/lib/db";
import { getOnboardingStatus } from "@/lib/company-onboarding";
import { loadMaps, loadState } from "@/lib/state";
import versionInfo from "@/lib/version.json";
import CrmApp from "./CrmApp";

export const dynamic = "force-dynamic";

// Server component: load the full CRM state from the database
// and hand it to the client app, which renders the workspace exactly as the
// mockup did, with every mutation writing back through the API routes.
// The version (from src/lib/version.json, written by the prebuild script)
// rides along so in-app pages (Settings, What's new) can show it.
// First-run company setup (Stream 4): a fresh install with no completed
// business profile redirects to /onboarding instead. A deferred wizard
// (the user chose "Finish later") does not redirect; Settings > Company
// setup reopens it. An install that predates the wizard is grandfathered
// to completed by getOnboardingStatus and never redirects.
export default async function CrmPage() {
  const onboarding = await getOnboardingStatus();
  if (!onboarding.completed && !onboarding.deferred) {
    redirect("/onboarding");
  }
  const data = { ...await loadState(getDb()), maps: await loadMaps(getMapsDb()), version: versionInfo };
  return <CrmApp initialData={data} />;
}
