// The one public-visibility predicate (F13), in a pure module so
// server access checks and the pure conversion/directory helpers
// share exactly the same rule with no import cycle.

/**
 * Published or Scheduled inside its publish window. Draft, Trashed,
 * and every other status are private. Date-only bounds are local:
 * publish at start of day, unpublish at end of day, so a page set to
 * unpublish on a date stays live through that date.
 */
export function publicationSlug(value:string) {
  return value.replace(/^\/+/,"");
}
export const PUBLIC_SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*(?:\/[a-z0-9]+(?:-[a-z0-9]+)*)*$/;

export function isPublicContent(
  item: { status: string; publishAt?: string; unpublishAt?: string },
  now = new Date()
): boolean {
  if (item.status !== "Published" && item.status !== "Scheduled") return false;
  const publishAt = item.publishAt ?? "";
  const unpublishAt = item.unpublishAt ?? "";
  if (publishAt) {
    const from = new Date(publishAt + (publishAt.length === 10 ? "T00:00:00" : ""));
    if (!Number.isNaN(from.getTime()) && now < from) return false;
  }
  if (unpublishAt) {
    const to = new Date(unpublishAt + (unpublishAt.length === 10 ? "T23:59:59" : ""));
    if (!Number.isNaN(to.getTime()) && now >= to) return false;
  }
  return true;
}
