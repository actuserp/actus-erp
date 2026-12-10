// Start the Facebook OAuth flow. Posting is to business Pages, not personal
// profiles; the login asks for the Pages permissions, then the callback
// lists the Pages the user manages.

import { ephemeralKeyRefusal, facebookConfigured, facebookRedirectUri, htmlPage, newState } from "../../_shared";

export const dynamic = "force-dynamic";

export async function GET(_request: Request) {
  if (!facebookConfigured()) {
    return htmlPage(
      "Facebook is not connected yet",
      `<p>Actus cannot connect to Facebook until the Facebook app is set up.</p>` +
        `<p>Add <code>FACEBOOK_APP_ID</code> and <code>FACEBOOK_APP_SECRET</code> to the server environment, ` +
        `then restart the app. The redirect URI to register in the Facebook app is:</p>` +
        `<p><code>${facebookRedirectUri()}</code></p>` +
        `<p>See the social publishing setup guide for the full steps.</p>` +
        `<p><a href="/erp">Back to Actus</a></p>`
    );
  }
  const keyRefusal = ephemeralKeyRefusal();
  if (keyRefusal) return keyRefusal;
  const { state, cookie } = newState("facebook");
  const authUrl = new URL("https://www.facebook.com/v21.0/dialog/oauth");
  authUrl.searchParams.set("client_id", process.env.FACEBOOK_APP_ID as string);
  authUrl.searchParams.set("redirect_uri", facebookRedirectUri());
  authUrl.searchParams.set("scope", "pages_manage_posts,pages_read_engagement,pages_show_list");
  authUrl.searchParams.set("state", state);
  const res = new Response(null, { status: 302, headers: { Location: authUrl.toString() } });
  res.headers.append("Set-Cookie", cookie);
  return res;
}
