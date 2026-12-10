// GET /api/plaid/status - Plaid connection health for the bank
// feeds page. Never returns a key or a token: only whether keys are
// saved, whether a bank is connected, the bank name, the accounts
// with balances, when it last synced, the last error, and whether
// the bank needs reconnecting. A live item/get runs on every call so
// a broken login (ITEM_LOGIN_REQUIRED) shows up right away; when
// Plaid cannot be reached the stored state is returned instead.
import { getDb } from "@/lib/db";
import { authJson, getSessionUser } from "@/lib/auth";
import { resolveEntity } from "@/lib/ai";
import { createPlaidClient, fetchItemStatus, plaidTableError } from "@/lib/plaid";
import {
  getPlaidAccessToken,
  getPlaidConnection,
  getPlaidSettings,
  getPlaidSettingsStatus,
  listPlaidAccounts,
} from "@/lib/plaid-store";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: Request) {
  const session = await getSessionUser(request);
  if (!session) return authJson({ error: "Not signed in" }, 401);
  const entity = resolveEntity(session, new URL(request.url).searchParams.get("entity"));
  const db = getDb();
  try {
    const settings = await getPlaidSettingsStatus(entity, db);
    const conn = await getPlaidConnection(entity, db);
    if (!conn) {
      return authJson({
        ok: true,
        configured: settings.configured,
        connected: false,
        entity,
        institution: null,
        accounts: [],
        lastSyncAt: null,
        lastError: null,
        lastPullCount: 0,
        needsReconnect: false,
        itemError: null,
      });
    }
    const accounts = await listPlaidAccounts(entity, db);
    let itemError: string | null = null;
    const keys = await getPlaidSettings(entity, db);
    if (keys) {
      try {
        const accessToken = await getPlaidAccessToken(entity, db);
        if (accessToken) {
          const status = await fetchItemStatus(createPlaidClient(keys), accessToken);
          if (status.errorCode) {
            itemError = status.errorCode + (status.errorMessage ? ": " + status.errorMessage : "");
          }
        }
      } catch {
        // Plaid unreachable: report the stored state, not an error page.
        itemError = null;
      }
    }
    const lastError = itemError || conn.lastError;
    return authJson({
      ok: true,
      configured: settings.configured,
      connected: true,
      entity,
      institution: conn.institutionName,
      accounts,
      lastSyncAt: conn.lastSyncAt,
      lastError,
      lastPullCount: conn.lastPullCount,
      needsReconnect: /ITEM_LOGIN_REQUIRED/i.test(lastError || ""),
      itemError,
    });
  } catch (err) {
    return authJson({ error: plaidTableError(err) }, 500);
  }
}
