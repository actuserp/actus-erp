import { redirect } from "next/navigation";
import { getDb, getMapsDb } from "@/lib/db";
import { getOnboardingStatus } from "@/lib/company-onboarding";
import { getSessionUserFromHeaders, supabaseAuthUsersExist } from "@/lib/auth";
import { decideOnboardingAccess } from "@/lib/onboarding-access";
import { loadMaps, loadState } from "@/lib/state";
import { ensureProcessCategoryColumns } from "@/lib/process-categories";
import versionInfo from "@/lib/version.json";
import CrmApp from "./CrmApp";

export const dynamic = "force-dynamic";

// Server component. Batch A P0 (Dec 14, 2026): a signed-out request
// returns a data-free sign-in page. No business state, no maps, and
// no user names are loaded or serialized until a session exists.
// After sign-in the client fetches the boot payload from /api/state
// and /api/maps, which enforce the same session and company checks.
// A signed-in request loads only the businesses that user is
// assigned to (company isolation in loadState and loadMaps).
export default async function CrmPage() {
  const session = await getSessionUserFromHeaders().catch(() => null);
  if (!session) {
    const onboarding = await getOnboardingStatus().catch(() => ({ completed: true, deferred: false }));
    if (!onboarding.completed && !onboarding.deferred) {
      let authUsersExist: boolean | null = null;
      try {
        authUsersExist = await supabaseAuthUsersExist();
      } catch {
        authUsersExist = null;
      }
      const access = decideOnboardingAccess({
        completed: onboarding.completed,
        sessionRole: null,
        authUsersExist,
      });
      if (access === "allow") redirect("/onboarding");
    }
    return <CrmApp initialData={{ signedOut: true, version: versionInfo }} />;
  }
  const onboarding = await getOnboardingStatus();
  if (!onboarding.completed && !onboarding.deferred) {
    const access = decideOnboardingAccess({
      completed: onboarding.completed,
      sessionRole: session.role,
      authUsersExist: true,
    });
    if (access === "allow") redirect("/onboarding");
  }
  const caller = {
    name: session.name,
    role: session.role,
    userId: session.userId,
    entities: session.entities,
    defaultEntity: session.defaultEntity,
  };
  await ensureProcessCategoryColumns(getDb());
  const data = {
    ...(await loadState(getDb(), caller)),
    maps: await loadMaps(getMapsDb(), session.entities),
    version: versionInfo,
  };
  return <CrmApp initialData={data} />;
}
