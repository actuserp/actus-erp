// Deployment mode (Dec 10, 2026, Usage tab).
//
// Actus ships as one codebase with two editions: the open-source
// self-hosted install (the default) and Actus hosted, where Brendan
// runs the deploy for the customer. The Usage tab shows a different
// panel per edition, so the app needs to know which one it is.
//
// The mode is a server environment variable, ACTUS_HOSTED. A hosted
// deploy sets ACTUS_HOSTED=1 (or "true"); everything else, including
// an unset variable, is self-hosted. There is no Settings toggle for
// this: the mode is a property of the deploy, not a preference, and
// a customer must not be able to flip their own install into hosted
// mode from the UI.
//
// Accepted hosted values are exactly "1" and "true" (case-insensitive,
// surrounding whitespace ignored). Anything else, including "yes" or
// "on", is self-hosted: a typo must fail closed to the open-source
// default, never to hosted.
export const HOSTED_ENV_VAR = "ACTUS_HOSTED";

export function isHostedDeployment(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env[HOSTED_ENV_VAR];
  if (!raw) return false;
  const value = String(raw).trim().toLowerCase();
  return value === "1" || value === "true";
}
