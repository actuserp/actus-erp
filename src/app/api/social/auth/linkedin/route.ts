// Start the LinkedIn OAuth flow. ?author=personal posts as the user's own
// profile (day-one path, self-serve, no review needed); ?author=organization
// posts as a company page (works only once the LinkedIn Community
// Management API review has passed; the user applies Jan 1, 2027).

import { ephemeralKeyRefusal, htmlPage, linkedinConfigured, linkedinRedirectUri, newState } from "../../_shared";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  if (!linkedinConfigured()) {
    return htmlPage(
      "LinkedIn is not connected yet",
      `<p>Actus cannot connect to LinkedIn until the LinkedIn app is set up.</p>` +
        `<p>Add <code>LINKEDIN_CLIENT_ID</code> and <code>LINKEDIN_CLIENT_SECRET</code> to the server environment, ` +
        `then restart the app. The redirect URI to register in the LinkedIn app is:</p>` +
        `<p><code>${linkedinRedirectUri()}</code></p>` +
        `<p>See the social publishing setup guide for the full steps.</p>` +
        `<p><a href="/erp">Back to Actus</a></p>`
    );
  }
  const keyRefusal = ephemeralKeyRefusal();
  if (keyRefusal) return keyRefusal;
  const url = new URL(request.url);
  const author = url.searchParams.get("author") === "organization" ? "organization" : "personal";
  const scopes =
    author === "organization"
      ? "openid profile w_member_social w_organization_social r_organization_admin"
      : "openid profile w_member_social";
  const { state, cookie } = newState(author);
  const authUrl = new URL("https://www.linkedin.com/oauth/v2/authorization");
  authUrl.searchParams.set("response_type", "code");
  authUrl.searchParams.set("client_id", process.env.LINKEDIN_CLIENT_ID as string);
  authUrl.searchParams.set("redirect_uri", linkedinRedirectUri());
  authUrl.searchParams.set("scope", scopes);
  authUrl.searchParams.set("state", state);
  const res = new Response(null, { status: 302, headers: { Location: authUrl.toString() } });
  res.headers.append("Set-Cookie", cookie);
  return res;
}
