// Website builder API: backup (feature 70) and activity (71) /
// notifications (72).
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { siteBackup } from "@/lib/website/backup";
import { requireWebsiteAdminAuth, websiteErrorResponse, WebsiteHttpError } from "@/lib/website";
import { authorizeSite } from "@/lib/website/access";

export const dynamic = "force-dynamic";

// GET ?site=<site name> — downloads the full-site zip.
export async function GET(request: Request) {
  // A full-site zip (pages, posts, drafts included) is an admin export:
  // a valid MCP token, or a same-origin request from the admin UI (the
  // backup link on /website-admin is a plain <a href>, so the browser
  // sends a matching Referer and no Authorization header).
  let site;
  try {
    const { editor } = await requireWebsiteAdminAuth(getDb(), request, "any");
    const ref = new URL(request.url).searchParams.get("site") ?? "";
    if (!ref) throw new WebsiteHttpError(400, "site required");
    site = await authorizeSite(getDb(), editor, { siteId: ref, siteName: ref });
  } catch (err) {
    return websiteErrorResponse(err);
  }
  const backup = await siteBackup(site);
  return new NextResponse(new Uint8Array(backup.zip), {
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="${backup.filename}"`,
      "X-Backup-Files": backup.files.join(","),
    },
  });
}
