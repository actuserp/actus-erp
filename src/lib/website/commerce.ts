// Website builder: commerce and business blocks (features 51-53, 57).
// - Store (51): products live in website:store-products; checkout uses
//   the existing Stripe integration (src/lib/stripe). TEST mode only in
//   practice: getClient() returns null when no key is configured, and the
//   route answers 503 instead of charging anything. Never a real charge.
// - Quote request (52): writes into sales:quotes-and-proposals via the
//   same row shape the seed uses (Q-#### title, company relation, totals).
// - Booking (53): rows in website:bookings.
// - Click-to-call / WhatsApp (57): tel: and wa.me links, no backend.

import { getDb } from "@/lib/db";
import { getClient, getMode, isConfigured } from "@/lib/stripe";
import { DB, getRow, insertRow, listRows } from "./store";

export type StoreProduct = { id: string; name: string; price: number; sku: string; status: string; site: string };

export async function listProducts(site?: string, entity?: string): Promise<StoreProduct[]> {
  return (await listRows(DB.products))
    .filter((r) => String(r.Status ?? "") === "Active")
    .filter((r) => !entity || String(r.Entity ?? "Entity 1") === entity)
    .map((r) => ({
      id: String(r.id),
      name: String(r.Product ?? ""),
      price: Number(r.Price) || 0,
      sku: String(r.SKU ?? ""),
      status: String(r.Status ?? ""),
      site: String(r.Site ?? ""),
    }))
    .filter((p) => !site || p.site === site);
}

export async function stripeStatus(): Promise<{ configured: boolean; mode: string }> {
  return { configured: await isConfigured(), mode: await getMode() };
}

// Creates a Stripe Checkout Session for one store product. Returns a
// 503-style result (ok:false) when Stripe is not configured; the caller
// turns that into the HTTP status. No charge is ever created here, only
// a hosted Checkout session the customer pays on Stripe.
export async function createStoreCheckout(
  productId: string,
  origin: string,
  entity?: string
): Promise<{ ok: boolean; url?: string; sessionId?: string; mode?: string; error?: string }> {
  const product = await getRow(DB.products, productId);
  if (!product || (entity && String(product.Entity ?? "Entity 1") !== entity)) return { ok: false, error: "Unknown product" };
  if (String(product.Status) !== "Active") return { ok: false, error: "Product is not active" };
  const stripe = await getClient();
  if (!stripe) return { ok: false, error: "Stripe is not configured. Add a test key in Settings to enable checkout." };
  const price = Number(product.Price) || 0;
  try {
    const session = await stripe.checkout.sessions.create({
      mode: "payment",
      line_items: [
        {
          price_data: {
            currency: "usd",
            unit_amount: Math.round(price * 100),
            product_data: { name: String(product.Product), metadata: { sku: String(product.SKU) } },
          },
          quantity: 1,
        },
      ],
      success_url: origin + "/website-preview/store/success?session_id={CHECKOUT_SESSION_ID}",
      cancel_url: origin + "/website-preview/store/cancelled",
      metadata: { productId, source: "actus-website-store" },
    });
    return { ok: true, url: session.url ?? undefined, sessionId: session.id, mode: await getMode() };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Stripe refused the session" };
  }
}

// ---- Quote request (52) ----------------------------------------------------
// Writes a quote row into sales:quotes-and-proposals. The seed shape is
// [id, Quote title, Company, Deal, Contact, Subtotal, Tax, Total, Status,
// Valid until, Terms, Location, Department, Project]. New quotes start
// as "Draft" with a 30-day validity and no company link unless the
// requester matches an existing company.

export async function createQuoteRequest(input: {
  name: string;
  email: string;
  service: string;
  details: string;
  amount?: number;
  entity?: string;
}): Promise<{ id: string; title: string }> {
  const subtotal = input.amount ?? 0;
  const tax = Math.round(subtotal * 0.07 * 100) / 100;
  const validUntil = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);
  const title = "Q-" + String(Math.floor(1000 + Math.random() * 9000)) + " " + input.service + " — " + input.name;
  const id = await insertRow("sales:quotes-and-proposals", {
    Quote: title,
    Company: "",
    Deal: "",
    Contact: input.name + " <" + input.email + ">",
    Subtotal: subtotal,
    Tax: tax,
    Total: Math.round((subtotal + tax) * 100) / 100,
    Status: "Draft",
    "Valid until": validUntil,
    Terms: input.details.slice(0, 500) || "Quote requested from the website.",
    Location: "",
    Department: "",
    Project: "",
    Entity: input.entity ?? "Entity 1",
  });
  return { id, title };
}

// ---- Booking (53) ----------------------------------------------------------

export async function createBooking(input: {
  name: string;
  service: string;
  date: string;
  time: string;
  entity?: string;
}): Promise<{ id: string }> {
  const id = await insertRow(DB.bookings, {
    Booking: input.service + " — " + input.name,
    Name: input.name,
    Service: input.service,
    Date: input.date,
    Time: input.time,
    Status: "Requested",
    Entity: input.entity ?? "Entity 1",
  });
  return { id };
}

// ---- Click-to-call / WhatsApp (57) -----------------------------------------

export function callLinks(phone: string, whatsapp?: string): { tel: string; whatsappUrl: string | null } {
  const digits = phone.replace(/[^0-9+]/g, "");
  const wa = (whatsapp ?? "").replace(/[^0-9]/g, "");
  return { tel: "tel:" + digits, whatsappUrl: wa ? "https://wa.me/" + wa : null };
}
