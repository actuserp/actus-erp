import { redirect } from "next/navigation";
import { getDb, getMapsDb } from "@/lib/db";
import { getOnboardingStatus } from "@/lib/company-onboarding";
import { getSessionUserFromHeaders } from "@/lib/auth";
import { loadMaps, loadState } from "@/lib/state";
import { ensureProcessCategoryColumns } from "@/lib/process-categories";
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
  // Per-column access (Dec 11, 2026): when a Supabase session exists,
  // the boot payload is filtered for that user, so values in columns
  // they may not see never reach the browser. Without a session (a
  // local install with no Supabase configured) the full payload loads
  // and the client hides those columns itself; the write routes still
  // enforce per column for any identified caller.
  const session = await getSessionUserFromHeaders().catch(() => null);
  const caller = session ? { name: session.name, role: session.role, userId: session.userId } : undefined;
  // Restore the process list databases and Category columns on older
  // installs before the boot payload loads. Idempotent, and a value a
  // user set stays as set.
  await ensureProcessCategoryColumns(getDb());
  const data = { ...await loadState(getDb(), caller), maps: await loadMaps(getMapsDb()), version: versionInfo };
  return <CrmApp initialData={data} />;
}
