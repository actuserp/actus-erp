// Performance reviews (module 37, rank 37).
//
// One review cycle has a period and a due date per review. The manager
// completes the review on the record: a rating and comment per criterion
// from the review form (hr:review-criteria), an overall rating, and a
// summary. Completing writes the per-criterion rows to
// hr:review-ratings (linked to the review by @sb marker, like quote
// lines link to their quote) and flips the review to Complete with its
// overall rating and summary, so the employee record can show the
// review history. No approval chain, no journal entries: a review
// never touches the books.

import { getDb } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { decidePermission } from "@/lib/permission-matrix";
import { normalizeEntityTag } from "@/lib/company-access";
import { jsonResponse } from "@/lib/crm-server";
import {
  colIndex,
  insertSeedRow,
  nextSeedId,
  readSeedTable,
  updateSeedCell,
} from "@/lib/automation/store";

export const dynamic = "force-dynamic";

const REVIEWS_KEY = "hr:performance-reviews";
const CRITERIA_KEY = "hr:review-criteria";
const RATINGS_KEY = "hr:review-ratings";

const RATING_OPTIONS = [
  "Exceeds expectations",
  "Meets expectations",
  "Needs improvement",
  "Unsatisfactory",
];

export type ReviewRatingInput = { criterion?: string; rating?: string; comments?: string };

async function ratingsFor(db: ReturnType<typeof getDb>, reviewId: string) {
  const table = await readSeedTable(db, RATINGS_KEY);
  if (!table) return [];
  const iReview = await colIndex(table.cols, "Review");
  const needle = "@sb:" + REVIEWS_KEY + ":" + reviewId;
  return table.rows.filter((r) => String(r.cells[iReview + 1] ?? "") === needle);
}

export async function POST(request: Request) {
  const session = await getSessionUser(request);
  if (!session) return jsonResponse({ error: "Not signed in" }, 401);
  const body = (await request.json()) as {
    action?: string;
    reviewId?: string;
    ratings?: ReviewRatingInput[];
    overallRating?: string;
    summary?: string;
  };
  if (body.action !== "complete") return jsonResponse({ error: "unknown action (complete)" }, 400);
  // A03 matrix: completing a performance review is a manager act.
  if (
    !["Admin", "Owner", "Manager"].includes(session.role) ||
    !decidePermission({ role: session.role, action: "update", resource: "records", entityAllowed: true }).allowed
  ) {
    return jsonResponse({ error: "Only a Manager or Admin can complete a review." }, 403);
  }
  if (typeof body.reviewId !== "string" || !body.reviewId) {
    return jsonResponse({ error: "reviewId required" }, 400);
  }
  const db = getDb();
  const revTable = await readSeedTable(db, REVIEWS_KEY);
  const revRow = revTable?.rows.find((r) => r.id === body.reviewId);
  if (revRow && revTable) {
    const iEntity = await colIndex(revTable.cols, "Entity");
    const entity = normalizeEntityTag(iEntity >= 0 ? revRow.cells[iEntity + 1] : "");
    if (!session.entities.includes(entity)) {
      return jsonResponse({ error: "You do not have access to that business." }, 403);
    }
  }
  if (!revRow) return jsonResponse({ error: "review not found" }, 404);
  const iStatus = await colIndex(revTable!.cols, "Status");
  const status = String(revRow.cells[iStatus + 1] ?? "");
  if (status === "Complete") {
    return jsonResponse({ error: "review is already Complete" }, 400);
  }
  const critTable = await readSeedTable(db, CRITERIA_KEY);
  const criteria = (critTable?.rows ?? []).map((r) => String(r.cells[1] ?? ""));
  if (!criteria.length) return jsonResponse({ error: "no review criteria defined" }, 400);
  if (RATING_OPTIONS.indexOf(body.overallRating ?? "") === -1) {
    return jsonResponse({ error: "overall rating must be one of: " + RATING_OPTIONS.join(", ") }, 400);
  }
  const byCriterion = new Map<string, ReviewRatingInput>();
  for (const r of body.ratings ?? []) {
    if (typeof r.criterion === "string") byCriterion.set(r.criterion, r);
  }
  for (const c of criteria) {
    const r = byCriterion.get(c);
    if (!r) return jsonResponse({ error: "missing a rating for criterion: " + c }, 400);
    if (RATING_OPTIONS.indexOf(r.rating ?? "") === -1) {
      return jsonResponse({ error: "rating for " + c + " must be one of: " + RATING_OPTIONS.join(", ") }, 400);
    }
  }
  // Replace any ratings already saved for this review, so completing
  // twice (after a reopen) never leaves stale criterion rows behind.
  for (const old of await ratingsFor(db, body.reviewId)) {
    await db.prepare("DELETE FROM seed_rows WHERE db_key = ? AND id = ?").run(RATINGS_KEY, old.id);
  }
  const marker = "@sb:" + REVIEWS_KEY + ":" + body.reviewId;
  for (const c of criteria) {
    const r = byCriterion.get(c)!;
    const id = await nextSeedId(db, RATINGS_KEY, "rr");
    await insertSeedRow(db, RATINGS_KEY, id, [id, marker, c, r.rating ?? "", r.comments ?? ""]);
  }
  await updateSeedCell(db, REVIEWS_KEY, body.reviewId, "Status", "Complete");
  await updateSeedCell(db, REVIEWS_KEY, body.reviewId, "Overall rating", body.overallRating ?? "");
  await updateSeedCell(db, REVIEWS_KEY, body.reviewId, "Summary", body.summary ?? "");
  const employee = String(revRow.cells[await colIndex(revTable!.cols, "Employee") + 1] ?? "");
  return jsonResponse({
    ok: true,
    reviewId: body.reviewId,
    status: "Complete",
    criteria: criteria.length,
    message: "Review completed for " + employee + " (" + (body.overallRating ?? "") + ").",
  });
}

// Read one review with its criterion ratings and the form criteria, or
// the whole review list, for the smoke checks and the record panel.
export async function GET(request: Request) {
  const url = new URL(request.url);
  const reviewId = url.searchParams.get("reviewId");
  const db = getDb();
  const critTable = await readSeedTable(db, CRITERIA_KEY);
  const criteria = (critTable?.rows ?? []).map((r) => r.cells);
  if (reviewId) {
    const revTable = await readSeedTable(db, REVIEWS_KEY);
    const row = revTable?.rows.find((r) => r.id === reviewId);
    if (!row) return jsonResponse({ error: "review not found" }, 404);
    return jsonResponse({
      ok: true,
      review: row.cells,
      criteria,
      ratings: (await ratingsFor(db, reviewId)).map((r) => r.cells),
    });
  }
  const revTable = await readSeedTable(db, REVIEWS_KEY);
  return jsonResponse({
    ok: true,
    reviews: (revTable?.rows ?? []).map((r) => r.cells),
    criteria,
  });
}
