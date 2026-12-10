// Facebook OAuth callback: exchange the code for a short-lived user token,
// swap it for a long-lived user token (about 60 days), then list the Pages
// the user manages. The user token is stored encrypted; each Page gets its
// own row with its Page access token. When there is exactly one Page it is
// selected automatically; otherwise the UI picks one via select-page.

import { getDb } from "@/lib/db";
import { encryptToken } from "@/lib/social-crypto";
import {
  clearStateCookie,
  ephemeralKeyRefusal,
  facebookRedirectUri,
  htmlPage,
  isoInSeconds,
  newConnectionId,
  readState,
  redirectToErp,
} from "../../../_shared";

export const dynamic = "force-dynamic";

const GRAPH = "https://graph.facebook.com/v21.0";

async function graphGet(path: string, params: Record<string, string>): Promise<unknown> {
  const url = new URL(GRAPH + path);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  const res = await fetch(url);
  const body = (await res.json()) as { error?: { message?: string } };
  if (!res.ok || body.error) {
    throw new Error(body.error?.message ?? `Facebook ${res.status}`);
  }
  return body;
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const author = readState(request, state);
  const done = redirectToErp();
  done.headers.append("Set-Cookie", clearStateCookie());
  if (author === null) {
    return htmlPage(
      "Facebook sign-in did not match",
      `<p>The sign-in request could not be verified. It may have expired; please try connecting again.</p>` +
        `<p><a href="/erp">Back to Actus</a></p>`
    );
  }
  if (!code) {
    const error = url.searchParams.get("error_description") ?? url.searchParams.get("error") ?? "Facebook did not return a code.";
    return htmlPage("Facebook sign-in was not completed", `<p>${error}</p><p><a href="/erp">Back to Actus</a></p>`);
  }
  const keyRefusal = ephemeralKeyRefusal();
  if (keyRefusal) return keyRefusal;
  try {
    const appId = process.env.FACEBOOK_APP_ID as string;
    const appSecret = process.env.FACEBOOK_APP_SECRET as string;
    // Short-lived user token.
    const shortToken = (await graphGet("/oauth/access_token", {
      client_id: appId,
      redirect_uri: facebookRedirectUri(),
      client_secret: appSecret,
      code,
    })) as { access_token?: string };
    if (!shortToken.access_token) throw new Error("Facebook did not return an access token.");
    // Long-lived user token (about 60 days).
    const longToken = (await graphGet("/oauth/access_token", {
      grant_type: "fb_exchange_token",
      client_id: appId,
      client_secret: appSecret,
      fb_exchange_token: shortToken.access_token,
    })) as { access_token?: string; expires_in?: number };
    if (!longToken.access_token) throw new Error("Facebook did not return a long-lived token.");
    const userToken = longToken.access_token;
    const userExpiresAt = longToken.expires_in ? isoInSeconds(longToken.expires_in) : null;

    const me = (await graphGet("/me", { access_token: userToken, fields: "name" })) as { name?: string };
    const accounts = (await graphGet("/me/accounts", { access_token: userToken })) as {
      data?: { id: string; name: string; access_token: string }[];
    };
    const pages = accounts.data ?? [];
    if (pages.length === 0) {
      return htmlPage(
        "No Facebook Page found",
        `<p>This Facebook account does not manage a Page. Actus posts to business Pages, not personal profiles.</p>` +
          `<p>Create a Page for the business, then connect again.</p>` +
          `<p><a href="/erp">Back to Actus</a></p>`
      );
    }

    const db = getDb();
    const createdAt = new Date().toISOString();
    const insert = db.prepare(
      "INSERT INTO social_connections (id, network, label, author_type, author_urn, page_id, encrypted_token, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
    );
    // The user token row: kept so the Page can be re-picked later via
    // select-page. It has no page_id, so the connections list hides it.
    const userRowId = newConnectionId("facebook");
    await insert.run(
      userRowId,
      "facebook",
      me.name ? `Facebook · ${me.name}` : "Facebook account",
      "user",
      null,
      null,
      encryptToken(userToken),
      userExpiresAt,
      createdAt
    );
    // One row per Page, each holding that Page's own access token.
    for (const page of pages) {
      await insert.run(
        newConnectionId("facebook"),
        "facebook",
        page.name,
        "page",
        null,
        page.id,
        encryptToken(page.access_token),
        userExpiresAt,
        createdAt
      );
    }
    return done;
  } catch (e) {
    const message = e instanceof Error ? e.message : "Facebook sign-in failed.";
    return htmlPage("Facebook connection failed", `<p>${message}</p><p><a href="/erp">Back to Actus</a></p>`);
  }
}
