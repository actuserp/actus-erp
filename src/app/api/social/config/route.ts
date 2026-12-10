// Which networks are configured on the server. Booleans only: never
// return secrets, ids, or tokens.

import { jsonResponse } from "@/lib/crm-server";
import { getSocialKeyStatus } from "@/lib/social-crypto";
import { facebookConfigured, linkedinConfigured } from "../_shared";

export const dynamic = "force-dynamic";

export async function GET(_request: Request) {
  const keyStatus = getSocialKeyStatus();
  return jsonResponse({
    linkedinConfigured: linkedinConfigured(),
    facebookConfigured: facebookConfigured(),
    socialKeyConfigured: keyStatus.configured,
    socialKeyEphemeral: keyStatus.ephemeral,
  });
}
