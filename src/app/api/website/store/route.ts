// Website builder API: store (feature 51) — product list, Stripe status,
// and Checkout Session creation. TEST mode only in practice: when Stripe
// is not configured the route answers 503 and never creates a session.
// No charge is ever created here; Checkout is a hosted payment page.
import { NextResponse } from "next/server";
import { createStoreCheckout, listProducts, stripeStatus } from "@/lib/website/commerce";
import { getDb } from "@/lib/db";
import { publicSiteForRequest } from "@/lib/website/access";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const site = await publicSiteForRequest(getDb(), request);
  if (!site) return NextResponse.json({ ok: true, products: [], stripe: await stripeStatus() });
  return NextResponse.json({ ok: true, products: await listProducts(site.name, site.entity), stripe: await stripeStatus() });
}

export async function POST(request: Request) {
  const body = (await request.json()) as { productId?: string };
  if (!body.productId) return NextResponse.json({ ok: false, error: "productId required" }, { status: 400 });
  const site = await publicSiteForRequest(getDb(), request);
  if (!site) return NextResponse.json({ ok: false, error: "site not found" }, { status: 404 });
  const origin = new URL(request.url).origin;
  const res = await createStoreCheckout(body.productId, origin, site.entity);
  if (!res.ok) {
    const status = res.error?.includes("not configured") ? 503 : 400;
    return NextResponse.json({ ok: false, error: res.error }, { status });
  }
  return NextResponse.json({ ok: true, url: res.url, sessionId: res.sessionId, mode: res.mode });
}
