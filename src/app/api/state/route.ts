import { getDb } from "@/lib/db";
import { loadState } from "@/lib/state";
import { jsonResponse } from "@/lib/crm-server";

export const dynamic = "force-dynamic";

export async function GET() {
  return jsonResponse(await loadState(getDb()));
}
