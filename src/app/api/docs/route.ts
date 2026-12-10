// Serve one repo doc as markdown for the in-app doc viewer (Settings >
// MCP reads docs/mcp.md here). Allowlist only: the file name must match
// exactly, so no path traversal and no other file can be read. The doc
// lives in the repo (docs/), which ships in the delivery zip next to the
// app, so the route reads it from the working directory.
import fs from "node:fs";
import path from "node:path";
import { jsonResponse } from "@/lib/crm-server";

export const dynamic = "force-dynamic";

const ALLOWED_DOCS: Record<string, string> = {
  "mcp.md": "MCP connection note",
};

export async function GET(request: Request) {
  const file = new URL(request.url).searchParams.get("file") || "";
  const title = ALLOWED_DOCS[file];
  if (!title) return jsonResponse({ error: "unknown document" }, 404);
  const full = path.join(process.cwd(), "docs", file);
  let markdown: string;
  try {
    markdown = fs.readFileSync(full, "utf8");
  } catch {
    return jsonResponse({ error: "document not found" }, 404);
  }
  return jsonResponse({ ok: true, file, title, markdown });
}
