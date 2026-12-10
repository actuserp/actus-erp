// Auth client for the login preview (module 11 preview): thin fetch
// wrappers over the /api/auth/* endpoints the backend stream owns.
// Every call is same-origin, so the session cookie rides along
// automatically. Nothing here stores credentials: the cookie is the
// session, and signing out is a POST to /api/auth/logout.
export interface AuthSession {
  userId: string;
  name: string;
  role: string;
  entities: string[];
  defaultEntity: string;
  email?: string | null;
}

export type GateResult =
  | { kind: "checking" }
  | { kind: "setup" }
  | { kind: "login" }
  | { kind: "ready"; session: AuthSession }
  | { kind: "unreachable" };

type JsonBody = Record<string, unknown>;

async function readJson(res: Response): Promise<JsonBody> {
  try {
    const json = (await res.json()) as JsonBody;
    return json && typeof json === "object" ? json : {};
  } catch {
    return {};
  }
}

function asSession(json: JsonBody): AuthSession | null {
  if (typeof json.userId !== "string" || typeof json.name !== "string") return null;
  return {
    userId: json.userId,
    name: json.name,
    role: typeof json.role === "string" ? json.role : "",
    entities: Array.isArray(json.entities) ? (json.entities as string[]) : [],
    defaultEntity: typeof json.defaultEntity === "string" ? json.defaultEntity : "Entity 1",
    email: typeof json.email === "string" ? json.email : null,
  };
}

// GET /api/auth/session -> 200 { userId, name, role, entities,
// defaultEntity } when signed in, 401 otherwise. A 401 whose body
// carries setupRequired means no credentials exist yet at all.
export async function fetchSession(): Promise<{ session: AuthSession | null; setupRequired: boolean }> {
  const res = await fetch("/api/auth/session");
  const json = await readJson(res);
  if (res.ok) return { session: asSession(json), setupRequired: false };
  return { session: null, setupRequired: json.setupRequired === true };
}

// GET /api/auth/status -> { setupRequired: true/false }. This is the
// first-run signal the frontend codes against: when no credentials
// exist yet, the app shows the setup screen instead of the login
// screen. A 404/405 here is treated as "no signal", and the gate
// below falls back to the session check; the login screen then links
// to setup (see AuthScreen), which is how a fresh install reaches
// setup if the signal is ever unavailable.
export async function fetchAuthStatus(): Promise<{ setupRequired: boolean } | null> {
  const res = await fetch("/api/auth/status");
  if (!res.ok) return null;
  const json = await readJson(res);
  if (typeof json.setupRequired !== "boolean") return null;
  return { setupRequired: json.setupRequired };
}

// Resolve the gate before the app opens: setup first (no credentials
// yet), then a valid session straight into the app, otherwise the
// login screen. A server that cannot be reached at all reports
// "unreachable" so the screen can offer a retry instead of a login
// form that could never succeed.
export async function resolveAuthGate(): Promise<GateResult> {
  try {
    const status = await fetchAuthStatus();
    if (status && status.setupRequired) return { kind: "setup" };
  } catch {
    return { kind: "unreachable" };
  }
  try {
    const { session, setupRequired } = await fetchSession();
    if (session) return { kind: "ready", session };
    if (setupRequired) return { kind: "setup" };
    return { kind: "login" };
  } catch {
    return { kind: "unreachable" };
  }
}

// The one generic sign-in failure message, used for both login and
// setup failures: it never says whether the email exists.
export const GENERIC_AUTH_ERROR = "That email and password didn't match. Try again.";

async function postAuth(
  path: string,
  body: JsonBody
): Promise<{ ok: boolean; session: AuthSession | null; error: string | null }> {
  let res: Response;
  try {
    res = await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch {
    return { ok: false, session: null, error: "Could not reach the server. Check that Actus is running and try again." };
  }
  const json = await readJson(res);
  if (!res.ok) {
    const message = typeof json.error === "string" && json.error ? json.error : GENERIC_AUTH_ERROR;
    return { ok: false, session: null, error: message };
  }
  // Login and setup set the session cookie; re-read the session so
  // the caller gets the signed-in user (name, role, entities).
  try {
    const { session } = await fetchSession();
    return { ok: true, session, error: null };
  } catch {
    return { ok: true, session: null, error: null };
  }
}

// POST /api/auth/login { email, password } -> 200 on success (the
// session cookie is set), 401 with a generic error otherwise.
export async function login(email: string, password: string) {
  return postAuth("/api/auth/login", { email, password });
}

// POST /api/auth/setup { email, password, bootstrapSecret } -> first-run
// only. Sets the default Admin's credentials and creates the session.
// The bootstrap secret is the server's ACTUS_BOOTSTRAP_SECRET, required
// by the setup route.
export async function setupAccount(email: string, password: string, bootstrapSecret: string) {
  return postAuth("/api/auth/setup", { email, password, bootstrapSecret });
}
