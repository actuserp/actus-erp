// Public site layout (/site/*). No login required. The waitlist at /
// is untouched; this layout only wraps the /site tree.
import "./site.css";
import { getSite, listPages } from "@/lib/website/data";
import { SiteFooter, SiteHeader } from "@/lib/website/render-components";

export const dynamic = "force-dynamic";

export default async function SiteLayout({ children }: { children: React.ReactNode }) {
  const site = await getSite();
  const pages = (await listPages()).filter((p) => p.status === "Published" && p.slug !== "home");
  return (
    <div className="wb-site">
      <SiteHeader siteName={site?.name ?? "Main site"} pages={pages} />
      <main className="wb-main">{children}</main>
      <SiteFooter siteName={site?.name ?? "Main site"} />
    </div>
  );
}
