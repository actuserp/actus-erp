// LinkedIn OAuth callback: exchange the code for an access token, fetch
// the member id, and store the connection encrypted. For author=organization
// the first organization the user administers is stored; if the user
// administers none, the page explains the company-page review is needed.

import { getDb } from "@/lib/db";
import { encryptToken } from "@/lib/social-crypto";
import {
  clearStateCookie,
  ephemeralKeyRefusal,
  htmlPage,
  isoInSeconds,
  linkedinRedirectUri,
  newConnectionId,
  readState,
  redirectToErp,
} from "../../../_shared";

export const dynamic = "force-dynamic";

type TokenResponse = { access_token?: string; expires_in?: number; error?: string; error_description?: string };

async function exchangeCode(code: string): Promise<TokenResponse> {
  const res = await fetch("https://www.linkedin.com/oauth/v2/accessToken", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: linkedinRedirectUri(),
      client_id: process.env.LINKEDIN_CLIENT_ID as string,
      client_secret: process.env.LINKEDIN_CLIENT_SECRET as string,
    }),
  });
  return (await res.json()) as TokenResponse;
}

async function linkedinGet(accessToken: string, path: string): Promise<unknown> {
  const res = await fetch(`https://api.linkedin.com${path}`, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "LinkedIn-Version": "202611",
      "X-Restli-Protocol-Version": "2.0.0",
    },
  });
  if (!res.ok) throw new Error(`LinkedIn ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return (await res.json()) as unknown;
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
      "LinkedIn sign-in did not match",
      `<p>The sign-in request could not be verified. It may have expired; please try connecting again.</p>` +
        `<p><a href="/erp">Back to Actus</a></p>`
    );
  }
  if (!code) {
    const error = url.searchParams.get("error_description") ?? url.searchParams.get("error") ?? "LinkedIn did not return a code.";
    return htmlPage("LinkedIn sign-in was not completed", `<p>${error}</p><p><a href="/erp">Back to Actus</a></p>`);
  }
  const keyRefusal = ephemeralKeyRefusal();
  if (keyRefusal) return keyRefusal;
  try {
    const token = await exchangeCode(code);
    if (!token.access_token) {
      throw new Error(token.error_description ?? token.error ?? "LinkedIn did not return an access token.");
    }
    const accessToken = token.access_token;
    const userinfo = (await linkedinGet(accessToken, "/v2/userinfo")) as {
      sub?: string;
      given_name?: string;
      family_name?: string;
      name?: string;
    };
    const memberId = userinfo.sub;
    if (!memberId) throw new Error("LinkedIn did not return a member id.");
    const personName = [userinfo.given_name, userinfo.family_name].filter(Boolean).join(" ") || userinfo.name || "LinkedIn account";

    const db = getDb();
    const insert = db.prepare(
      "INSERT INTO social_connections (id, network, label, author_type, author_urn, page_id, encrypted_token, expires_at, created_at) VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?)"
    );
    const createdAt = new Date().toISOString();
    const expiresAt = token.expires_in ? isoInSeconds(token.expires_in) : null;

    if (author === "organization") {
      const acls = (await linkedinGet(accessToken, "/rest/organizationAcls?q=roleAssignee")) as {
        elements?: { organization?: string; role?: string }[];
      };
      const orgs = (acls.elements ?? []).filter((e) => e.role === "ADMINISTRATOR" && e.organization);
      if (orgs.length === 0) {
        return htmlPage(
          "No company page found",
          `<p>Your LinkedIn account does not administer a company page, or the company-page permission has not been approved yet.</p>` +
            `<p>Company-page posting needs the LinkedIn Community Management API review. Until that review passes, connect your personal profile instead: it posts right away with no review.</p>` +
            `<p><a href="/erp">Back to Actus</a></p>`
        );
      }
      const orgUrn = orgs[0].organization as string;
      const orgId = orgUrn.split(":").pop() ?? orgUrn;
      let label = `LinkedIn company page ${orgId}`;
      try {
        const org = (await linkedinGet(accessToken, `/rest/organizations/${orgId}`)) as { localizedName?: string };
        if (org.localizedName) label = org.localizedName;
      } catch {
        // Keep the fallback label; the connection still works.
      }
      await insert.run(newConnectionId("linkedin"), "linkedin", label, "organization", orgUrn, encryptToken(accessToken), expiresAt, createdAt);
    } else {
      await insert.run(
        newConnectionId("linkedin"),
        "linkedin",
        personName,
        "personal",
        `urn:li:person:${memberId}`,
        encryptToken(accessToken),
        expiresAt,
        createdAt
      );
    }
    return done;
  } catch (e) {
    const message = e instanceof Error ? e.message : "LinkedIn sign-in failed.";
    return htmlPage("LinkedIn connection failed", `<p>${message}</p><p><a href="/erp">Back to Actus</a></p>`);
  }
}
