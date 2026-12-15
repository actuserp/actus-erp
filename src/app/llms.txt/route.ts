import { actusLlmsTxt } from "@/lib/website/actus-site";
export const dynamic = "force-dynamic";
export async function GET(req: Request) {
  const base = new URL(req.url).origin;
  return new Response(actusLlmsTxt(base), { headers: { "Content-Type": "text/plain" } });
}
