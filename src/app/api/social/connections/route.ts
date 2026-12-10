// List social connections WITHOUT tokens. The Facebook user-token row
// (author_type 'user', no page_id) is hidden: only Pages are connections
// the user picks from. Status is derived from the stored expiry.

import { getDb } from "@/lib/db";
import { jsonResponse } from "@/lib/crm-server";
import { listSocialConnections } from "@/lib/social";

export const dynamic = "force-dynamic";

export async function GET(_request: Request) {
  getDb();
  const rows = (await listSocialConnections()).filter((c) => !(c.network === "facebook" && c.author_type === "user"));
  const connections = rows.map((c) => {
    const expired = Boolean(c.expires_at && new Date(c.expires_at).getTime() < Date.now());
    return {
      id: c.id,
      network: c.network,
      label: c.label,
      authorType: c.author_type,
      pageName: c.network === "facebook" ? c.label : null,
      expiresAt: c.expires_at,
      status: expired ? "expired" : "connected",
    };
  });
  return jsonResponse({ connections });
}
