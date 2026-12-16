// Public site layout (/site/*). F13: the site resolves by host and
// stable ID, and this layout renders the one header, main, and footer
// from the design stored once for that site. Page bodies render with
// chrome={false} so a page can never add a second header or footer.
import "./site.css";
import { headers } from "next/headers";
import { getDb } from "@/lib/db";
import { getSite, listPages, isPublished } from "@/lib/website/data";
import { loadSiteDesign } from "@/lib/website/access";
import { WebsiteBlockView, WebsiteDataProvider } from "@/components/website/block-components";
import { resolveDesign } from "@/lib/website/builder";
import { ACTUS_FOOTER, ACTUS_HEADER_LINKS } from "@/lib/website/actus-footer";

export const dynamic = "force-dynamic";

export default async function SiteLayout({ children }: { children: React.ReactNode }) {
  const host = (await headers()).get("host");
  const site = await getSite(host);
  if (!site) {
    return (
      <div className="wb-site">
        <main className="wb-main">
          <h1>Site not found</h1>
          <p>No published site matches this address.</p>
        </main>
      </div>
    );
  }
  const siteDesign = await loadSiteDesign(getDb(), site);
  const pages = (await listPages(site)).filter(
    (p) => isPublished(p.status, p.publishAt, p.unpublishAt) && p.slug.replace(/^\//, "") !== "home"
  );
  const isActus = site.name === "Actus ERP";
  const design = resolveDesign(undefined, siteDesign, isActus
    ? {
        headerText: "Actus ERP",
        headerLinks: ACTUS_HEADER_LINKS,
        footerText: ACTUS_FOOTER.text,
        footerLinks: ACTUS_FOOTER.links,
        footerColumns: ACTUS_FOOTER.columns,
        copyright: ACTUS_FOOTER.copyright,
        socialLinks: ACTUS_FOOTER.socialLinks,
        footerNewsletter: ACTUS_FOOTER.newsletter,
        footerContact: ACTUS_FOOTER.contact,
        aiLink: true,
      }
    : { headerText: site.name, headerLinks: pages.map((p) => ({ label: p.title, href: "/site/" + p.slug.replace(/^\//, "") })) });
  return (
    <WebsiteDataProvider data={{ jobs: [], records: {}, publicBase: "/site" }}>
    <div className="wb-site">
      <WebsiteBlockView
        block={{
          type: "Header",
          props: {
            id: "global-header",
            logoText: design.headerText || site.name,
            logoImage: design.logoImage,
            links: design.headerLinks,
            sticky: design.stickyHeader !== false,
          },
        }}
        design={design}
      />
      <main className="wb-main">{children}</main>
      <WebsiteBlockView
        block={{
          type: "Footer",
          props: {
            id: "global-footer",
            businessName: design.headerText || site.name,
            text: design.footerText,
            links: design.footerLinks,
            columns: design.footerColumns,
            copyright: design.copyright,
            socialLinks: design.socialLinks,
            newsletter: design.footerNewsletter,
            contact: design.footerContact,
            aiLink: design.aiLink !== false,
          },
        }}
        design={design}
      />
    </div>
    </WebsiteDataProvider>
  );
}
