// Website builder API: forms (features 52, 53, 67, 72).
// POST { kind: "quote" | "booking" | "comment", ... } — public submissions
// from the staging preview blocks. Quote requests create a quote in
// sales:quotes-and-proposals; bookings go to website:bookings; comments
// go to website:comments as Pending and need moderation. Every submission
// also writes a notification-feed entry (feature 72).
// POST { action: "moderate", id, status } — approve / spam / delete.
// GET ?view=comments — moderation queue.
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { requireWebsiteAdminAuth, websiteErrorResponse } from "@/lib/website";
import { createBooking, createQuoteRequest } from "@/lib/website/commerce";
import { DB, deleteRow, getRow, insertRow, listRows, logActivity, notifyFormSubmission, updateRow } from "@/lib/website/store";
import { entityTag, publicSiteForRequest } from "@/lib/website/access";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  // The moderation queue (comments/bookings awaiting review) is an admin
  // read: a valid MCP token or a same-origin request from the admin UI
  // (/website-admin loads it on mount with no token).
  let editor;
  try {
    editor = (await requireWebsiteAdminAuth(getDb(), request, "any")).editor;
  } catch (err) {
    return websiteErrorResponse(err);
  }
  const view = new URL(request.url).searchParams.get("view") ?? "comments";
  const own = (rows: Record<string, unknown>[]) => rows.filter((r) => entityTag(r.Entity) === editor.entity);
  if (view === "comments") return NextResponse.json({ ok: true, comments: own(await listRows(DB.comments)) });
  if (view === "bookings") return NextResponse.json({ ok: true, bookings: own(await listRows(DB.bookings)) });
  return NextResponse.json({ ok: false, error: "Unknown view" }, { status: 400 });
}

export async function POST(request: Request) {
  const body = (await request.json()) as Record<string, unknown>;
  // Moderation (approve/spam/delete a comment) is an admin write: a valid
  // MCP token or a same-origin request from the admin UI (/website-admin
  // calls this with no token). The public submission kinds below (quote,
  // booking, comment) intentionally stay open: they are how visitors
  // contact the business from the public site.
  let editor = null;
  if (body.action === "moderate" || body.action === "delete-comment") {
    try {
      editor = (await requireWebsiteAdminAuth(getDb(), request, "any")).editor;
    } catch (err) {
      return websiteErrorResponse(err);
    }
    const target = await getRow(DB.comments, String(body.id ?? ""));
    if (!target) return NextResponse.json({ ok: false, error: "Unknown comment" }, { status: 404 });
    if (entityTag(target.Entity) !== editor.entity) {
      return NextResponse.json({ ok: false, error: "You do not have access to that business." }, { status: 403 });
    }
  }
  // Public submissions derive ownership from the site resolved by
  // host, never from caller-supplied fields.
  const publicSite = editor ? null : await publicSiteForRequest(getDb(), request);
  if (!editor && !publicSite) return NextResponse.json({ ok: false, error: "site not found" }, { status: 404 });
  const entity = editor?.entity ?? publicSite!.entity;
  if (body.action === "moderate") {
    const id = String(body.id ?? "");
    const status = String(body.status ?? "");
    if (!id || !["Approved", "Spam", "Pending"].includes(status)) {
      return NextResponse.json({ ok: false, error: "id and a valid status required" }, { status: 400 });
    }
    const ok = await updateRow(DB.comments, id, { Status: status });
    if (!ok) return NextResponse.json({ ok: false, error: "Unknown comment" }, { status: 404 });
    await logActivity("Moderated comment to " + status, "Ron Burgundy", id);
    return NextResponse.json({ ok: true });
  }
  if (body.action === "delete-comment") {
    const id = String(body.id ?? "");
    if (!await deleteRow(DB.comments, id)) return NextResponse.json({ ok: false, error: "Unknown comment" }, { status: 404 });
    await logActivity("Deleted comment", "Ron Burgundy", id);
    return NextResponse.json({ ok: true });
  }
  const kind = String(body.kind ?? "");
  if (kind === "quote") {
    const name = String(body.name ?? "").trim();
    const email = String(body.email ?? "").trim();
    if (!name || !email) return NextResponse.json({ ok: false, error: "name and email required" }, { status: 400 });
    const quote = await createQuoteRequest({
      name,
      email,
      service: String(body.service ?? "General"),
      details: String(body.details ?? ""),
      amount: typeof body.amount === "number" ? body.amount : undefined,
      entity,
    });
    await notifyFormSubmission("Quote requested: " + quote.title, "@qt:" + quote.id);
    await logActivity("Quote requested from website", "Website visitor", quote.title);
    return NextResponse.json({ ok: true, quoteId: quote.id, title: quote.title });
  }
  if (kind === "booking") {
    const name = String(body.name ?? "").trim();
    const date = String(body.date ?? "");
    const time = String(body.time ?? "");
    if (!name || !date || !time) return NextResponse.json({ ok: false, error: "name, date and time required" }, { status: 400 });
    const booking = await createBooking({ name, service: String(body.service ?? "General"), date, time, entity });
    await notifyFormSubmission("Booking requested: " + String(body.service ?? "General") + " on " + date + " at " + time, "@bk:" + booking.id);
    await logActivity("Booking requested from website", "Website visitor", name);
    return NextResponse.json({ ok: true, bookingId: booking.id });
  }
  if (kind === "comment") {
    const author = String(body.author ?? "").trim();
    const text = String(body.text ?? "").trim();
    const page = String(body.page ?? "");
    if (!author || !text || !page) return NextResponse.json({ ok: false, error: "author, text and page required" }, { status: 400 });
    const id = await insertRow(DB.comments, {
      Comment: text,
      Page: page,
      Author: author,
      Status: "Pending",
      Date: new Date().toISOString().slice(0, 10),
      Entity: entity,
    });
    await notifyFormSubmission("New comment awaiting moderation on " + page, "@cm:" + id);
    return NextResponse.json({ ok: true, commentId: id, status: "Pending" });
  }
  return NextResponse.json({ ok: false, error: "Unknown kind or action" }, { status: 400 });
}
