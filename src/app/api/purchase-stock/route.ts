import { authJson } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { requireBusinessSession, isResponse } from "@/lib/route-auth";
import { purchaseStock } from "@/lib/purchase-stock";
import { PurchasingError } from "@/lib/purchasing-ledger";

async function handle(request: Request) {
  const entity = new URL(request.url).searchParams.get("entity");
  if (!entity?.trim()) return authJson({error:"Choose a business."},400);
  const gate = await requireBusinessSession(request, entity, ["Admin"]);
  if (isResponse(gate)) return gate;
  const op = request.method === "POST" ? await request.json().catch(() => null) : undefined;
  if (request.method === "POST" && !op) return authJson({error:"Missing movement."},400);
  try {
    return authJson(await purchaseStock(getDb(), gate.entity, gate.session.userId, op));
  } catch (err) {
    if (err instanceof PurchasingError) return authJson({error:err.message},err.status);
    return authJson({error:"Stock ledger unavailable. Check the database migration and retry."},503);
  }
}

export async function GET(request: Request) { return handle(request); }
export async function POST(request: Request) { return handle(request); }
