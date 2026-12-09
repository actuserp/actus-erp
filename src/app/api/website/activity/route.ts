// Website builder API: activity log (71) and the notification feed (72).
import { NextResponse } from "next/server";
import { DB, listRows } from "@/lib/website/store";

export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json({
    ok: true,
    activity: await listRows(DB.activity),
    notifications: await listRows("users:notification-feed"),
  });
}
