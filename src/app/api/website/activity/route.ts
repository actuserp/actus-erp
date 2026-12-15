// Website builder API: activity log (71) and the notification feed (72).
import { NextResponse } from "next/server";
import { DB, listRows } from "@/lib/website/store";
import { getDb } from "@/lib/db";
import { requireWebsiteAdminAuth, websiteErrorResponse } from "@/lib/website";
import { entityTag } from "@/lib/website/access";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const { editor } = await requireWebsiteAdminAuth(getDb(), request, "any");
    const own = (rows: Record<string, unknown>[]) =>
      rows.filter((r) => !r.Entity || entityTag(r.Entity) === editor.entity);
    return NextResponse.json({
      ok: true,
      activity: own(await listRows(DB.activity)).slice(-200),
      notifications: own(await listRows("users:notification-feed")).slice(-200),
    });
  } catch (err) {
    return websiteErrorResponse(err);
  }
}
