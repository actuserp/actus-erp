// Who may open and run company setup (Dec 13, 2026).
//
// Setup starts before any sign-in exists on a fresh install, so the
// wizard cannot require a session at first run. It also cannot stay
// open forever: before this gate, anyone who could reach the server
// could re-open setup after it finished, rename the business, add
// team members, overwrite integration keys, and remove the demo
// companies, all with no sign-in.
//
// The rule, in order:
//   - A signed-in Admin may always open and run setup. This is the
//     resume path from Settings, Company setup.
//   - A signed-in user with another role may not. Setup changes the
//     whole business, so it stays with admins.
//   - With no session, setup is open only while it is unfinished
//     and no sign-in account exists yet. That is the fresh-install
//     window, before the first admin sets up a sign-in.
//   - Once a sign-in account exists, or once setup is complete, a
//     signed-out visitor gets a sign-in prompt. Finishing setup
//     before creating a sign-in lands on that prompt too, and the
//     prompt points at the sign-in setup screen.
//
// authUsersExist is null when the check cannot run, for example
// when the service role key is not set yet on a local install. An
// unfinished setup stays open in that case, so a fresh local install
// is never locked out of its own first run. A completed setup still
// requires sign-in.
import type { OnboardingDraft } from "./company-onboarding";

export type OnboardingAccess = "allow" | "sign-in" | "forbidden";

export function decideOnboardingAccess(input: {
  completed: boolean;
  sessionRole: string | null;
  authUsersExist: boolean | null;
}): OnboardingAccess {
  if (input.sessionRole) {
    return input.sessionRole === "Admin" ? "allow" : "forbidden";
  }
  if (input.completed) return "sign-in";
  if (input.authUsersExist === true) return "sign-in";
  return "allow";
}

/** Wizard steps run 1 to 9. Anything else falls back to the saved step. */
export function clampOnboardingStep(value: unknown, fallback: number): number {
  const n = typeof value === "number" ? Math.floor(value) : NaN;
  if (Number.isFinite(n) && n >= 1 && n <= 9) return n;
  return fallback >= 1 && fallback <= 9 ? fallback : 1;
}

const STRING_FIELDS = [
  "businessName",
  "verticalId",
  "verticalName",
  "location",
  "logo",
  "primaryColor",
  "accentColor",
  "demoEntityTag",
  "demoEntityId",
  "mapId",
  "mapTitle",
  "mapPick",
  "pendingTeamName",
  "pendingTeamEmail",
  "pendingTeamRole",
  "pendingTeamTitle",
] as const;

const BOOLEAN_FIELDS = ["removeDemos"] as const;

// Flags that record a one-time action already ran. A draft save may
// never turn one back off: that is how a re-run would re-arm the
// clean start and wipe data. Server actions set them; the client
// draft patch cannot clear them.
const LATCHED_FIELDS = [
  "businessApplied",
  "presetApplied",
  "startApplied",
  "stripeSaved",
  "groqSaved",
] as const;

/**
 * Clean a client draft patch before it is saved. Only known fields
 * pass, strings are capped, and latched flags can only move from
 * false to true. Unknown keys are dropped.
 */
export function sanitizeDraftPatch(
  current: OnboardingDraft,
  patch: unknown
): Partial<OnboardingDraft> {
  const out: Partial<OnboardingDraft> = {};
  if (!patch || typeof patch !== "object") return out;
  const raw = patch as Record<string, unknown>;
  for (const field of STRING_FIELDS) {
    if (typeof raw[field] === "string") {
      out[field] = (raw[field] as string).slice(0, 500);
    }
  }
  for (const field of BOOLEAN_FIELDS) {
    if (typeof raw[field] === "boolean") out[field] = raw[field] as boolean;
  }
  for (const field of LATCHED_FIELDS) {
    if (raw[field] === true) out[field] = true;
    else if (current[field]) out[field] = true;
  }
  if (raw.startChoice === "clean" || raw.startChoice === "demo" || raw.startChoice === "") {
    // Once the start choice has applied, the recorded choice stands.
    if (!current.startApplied) out.startChoice = raw.startChoice;
  }
  if (typeof raw.demoSlug === "string" || raw.demoSlug === null) {
    out.demoSlug = raw.demoSlug as string | null;
  }
  if (Array.isArray(raw.modulesOff)) {
    out.modulesOff = raw.modulesOff
      .filter((m): m is string => typeof m === "string")
      .slice(0, 100);
  }
  if (Array.isArray(raw.teamAdded)) {
    out.teamAdded = raw.teamAdded
      .filter((m): m is string => typeof m === "string")
      .slice(0, 200);
  }
  return out;
}
