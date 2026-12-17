// /api/brand-kit (Dec 16, 2026).
//
// GET returns one business's Brand Kit and POST saves it. The
// business comes from the request, the permission from the
// session: a caller asking for a business outside their assignment
// gets a 403, never another business's kit and never a silent
// fallback. Admin and Owner callers may open every business, the
// same rule the accounting reports use. A business with no saved
// kit yet reads as a blank starter; the first save creates it.
import { getDb } from "@/lib/db";
import { authJson, getSessionUser } from "@/lib/auth";
import { normalizeEntityTag } from "@/lib/company-access";
import { isReportAdmin } from "@/lib/accounting-reports";
import { getBrandKit, saveBrandKit } from "@/lib/brand-kit";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function permitted(session: { role: string; entities: string[] }, entity: string): boolean {
  return isReportAdmin(session.role) || session.entities.includes(entity);
}

// Edit follows the role matrix defaults for Marketing/advertising:
// Admin, Owner, Finance, Manager, and Field lead edit; every other
// role reads. The client hides Edit the same way.
const EDIT_ROLES = new Set(["Admin", "Owner", "Finance", "Manager", "Field lead"]);

export async function GET(request: Request) {
  try {
    const session = await getSessionUser(request);
    if (!session) return authJson({ error: "Not signed in" }, 401);
    const entity = normalizeEntityTag(
      new URL(request.url).searchParams.get("entity") || session.defaultEntity
    );
    if (!permitted(session, entity)) {
      return authJson({ error: "You do not have access to that business." }, 403);
    }
    const stored = await getBrandKit(getDb(), entity);
    return authJson({ ok: true, ...stored });
  } catch (err) {
    console.error("Brand Kit read failed", err);
    return authJson({ error: "Could not load Brand Kit. Check the database connection and migrations." }, 500);
  }
}

export async function POST(request: Request) {
  const session = await getSessionUser(request);
  if (!session) return authJson({ error: "Not signed in" }, 401);
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return authJson({ error: "Invalid JSON body" }, 400);
  }
  const entity = normalizeEntityTag(
    typeof body.entity === "string" && body.entity.trim() ? body.entity : session.defaultEntity
  );
  if (!permitted(session, entity)) {
    return authJson({ error: "You do not have access to that business." }, 403);
  }
  if (!EDIT_ROLES.has(session.role)) {
    return authJson({ error: "Your role can view the Brand Kit but not edit it." }, 403);
  }
  try {
    const stored = await saveBrandKit(getDb(), {
      entity,
      kit: body.kit,
      updatedBy: session.name,
    });
    return authJson({ ok: true, ...stored });
  } catch (err) {
    return authJson(
      { error: err instanceof Error ? err.message : "Could not save the Brand Kit." },
      400
    );
  }
}
