// GET /api/drive/connections/callback?code=&state=
// OAuth return from Google Drive or Microsoft OneDrive. The state
// value matches a single-use, ten-minute attempt created by the
// signed-in user who started the connect; the attempt is consumed
// before the code exchange, so a replayed callback finds nothing.
// Tokens are saved encrypted and never appear in the redirect.
import { getDb } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import {
  DRIVE_PROVIDERS,
  consumeOAuthAttempt,
  exchangeOAuthCode,
  fetchAccountLabel,
  getDriveProviderPolicy,
  saveDriveConnection,
} from "@/lib/drive-providers";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function backToDrive(request: Request, params: Record<string, string>): Response {
  const url = new URL("/drive", new URL(request.url).origin);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  return new Response(null, { status: 302, headers: { Location: url.toString() } });
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  const providerError = url.searchParams.get("error");
  if (providerError) {
    return backToDrive(request, {
      driveError: "The provider sign-in was cancelled or refused. Nothing was connected.",
    });
  }
  const code = url.searchParams.get("code") || "";
  const state = url.searchParams.get("state") || "";
  if (!code || !state) {
    return backToDrive(request, { driveError: "That connect link is incomplete. Start the connection again from Drive." });
  }
  const session = await getSessionUser(request);
  if (!session) {
    return backToDrive(request, { driveError: "Sign in to Actus, then start the connection again from Drive." });
  }
  const db = getDb();
  const attempt = await consumeOAuthAttempt(db, state).catch(() => null);
  if (!attempt) {
    return backToDrive(request, {
      driveError: "That connect attempt expired or was already used. Start the connection again from Drive.",
    });
  }
  if (attempt.userId !== session.userId || !session.entities.includes(attempt.entityId)) {
    return backToDrive(request, {
      driveError: "That connect attempt belongs to another sign-in. Start the connection again from Drive.",
    });
  }
  if (attempt.scope === "business" && session.role !== "Admin") {
    return backToDrive(request, { driveError: "Only an Admin can connect a business-wide drive." });
  }
  const policy = await getDriveProviderPolicy(db, attempt.entityId);
  const allowed = attempt.provider === "google" ? policy.googleEnabled : policy.microsoftEnabled;
  if (!allowed) {
    return backToDrive(request, {
      entity: attempt.entityId,
      driveError: "An Admin has switched that provider off for this business.",
    });
  }
  try {
    const tokens = await exchangeOAuthCode(attempt.provider, {
      code,
      redirectUri: attempt.redirectUri,
      codeVerifier: attempt.codeVerifier,
    });
    if (
      attempt.provider === "google" &&
      tokens.scope &&
      !tokens.scope.includes("https://www.googleapis.com/auth/drive.file")
    ) {
      return backToDrive(request, {
        entity: attempt.entityId,
        driveError: "Google Drive access was not granted for Actus files. Nothing was connected.",
      });
    }
    const accountLabel = await fetchAccountLabel(attempt.provider, tokens.accessToken);
    await saveDriveConnection(db, {
      entityId: attempt.entityId,
      provider: attempt.provider,
      scope: attempt.scope,
      ownerUserId: session.userId,
      ownerName: session.name,
      accountLabel,
      tokens,
    });
    return backToDrive(request, {
      entity: attempt.entityId,
      provider: attempt.provider,
      connected: DRIVE_PROVIDERS[attempt.provider].label,
    });
  } catch (err) {
    return backToDrive(request, {
      entity: attempt.entityId,
      driveError: err instanceof Error ? err.message : "The connection did not complete. Try again from Drive.",
    });
  }
}
