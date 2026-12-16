// V3 verification surface (not the public renderer, which is builder B).
// Renders every V3 piece end to end against the live seed data so it can
// be smoke-tested on the production server: menu block, relation lists,
// SEO meta + snippet preview + JSON-LD, sitemap counts, and visibility
// evaluation. The per-post SEO panel below talks to /api/website/seo.

import { getDb } from "@/lib/db";
import { getMenu } from "@/lib/website/menus";
import { resolveRelations } from "@/lib/website/relations";
import { getMetaFor, getSchemaFor, listSitemapUrls, readSeoSettings, siteUrl, SITEMAP_TYPES } from "@/lib/website/seo";
import { evaluateVisibility } from "@/lib/website/visibility";
import MenuNav from "@/components/website/MenuNav";
import RelationList from "@/components/website/RelationList";
import SeoSnippetPreview from "@/components/website/SeoSnippetPreview";
import PostSeoPanel from "@/components/website/PostSeoPanel";
import VisibilityDemo from "@/components/website/VisibilityDemo";
import StandaloneShell from "@/components/StandaloneShell";

export const dynamic = "force-dynamic";

const section: React.CSSProperties = { border: "1px solid #d8dde3", borderRadius: 8, padding: 16, marginBottom: 16 };

async function WebsitePreviewDiagnostics() {
  const db = getDb();
  const settings = await readSeoSettings(db);
  const base = siteUrl(settings, "http://localhost:3204");
  const headerMenu = await getMenu("header", db);
  const footerMenu = await getMenu("footer", db);
  const meta = await getMetaFor("wp1", db);
  const schema = getSchemaFor("pages", { title: "Home", description: meta?.metaDescription ?? "", url: base + "/" });
  const projectRelations = await resolveRelations("projects:projects", "pj1", db);
  const teamRelations = await resolveRelations("hr:employees", "e1", db);
  const sitemapCounts = await Promise.all(
    SITEMAP_TYPES.map(async (t) => ({ type: t, count: (await listSitemapUrls(base, t, db)).length }))
  );

  // Server-side visibility: the same call the public renderer makes.
  const memberBlock = evaluateVisibility({ kind: "logged-in" }, { loggedIn: false, categories: [], now: new Date(), device: "desktop", fields: {} });
  const mobileBlock = evaluateVisibility({ kind: "device", value: "mobile" }, { loggedIn: false, categories: [], now: new Date(), device: "mobile", fields: {} });

  return (
    <main style={{ maxWidth: 860, margin: "0 auto", padding: 24, fontFamily: "system-ui, sans-serif" }}>
      <h1>Website builder V3 preview</h1>
      <p>Verification surface for SEO, menus, redirects, visibility and relations. The public renderer (builder B) consumes the same lib functions.</p>

      <section style={section}>
        <h2>Menu block (header)</h2>
        {headerMenu ? <MenuNav menu={headerMenu} /> : <p>No header menu found.</p>}
        <h2 style={{ marginTop: 16 }}>Menu block (footer)</h2>
        {footerMenu ? <MenuNav menu={footerMenu} /> : <p>No footer menu found.</p>}
      </section>

      <section style={section}>
        <h2>Per-post SEO: Home (wp1)</h2>
        {meta ? (
          <>
            <p>
              Title: <strong>{meta.title}</strong>
              <br />
              Canonical: {meta.canonicalUrl}
              <br />
              Robots: {meta.robots} · Cornerstone: {meta.cornerstone ? "Yes" : "No"} · Breadcrumbs: {meta.breadcrumbs.length ? meta.breadcrumbs.join(" › ") : "Hidden"}
            </p>
            <SeoSnippetPreview title={meta.title} url={base.replace(/^https?:\/\//, "") + "/"} description={meta.metaDescription} siteName={settings["site-name"] ?? ""} />
            <h3>Schema (JSON-LD, pages type)</h3>
            <pre data-testid="schema-json" style={{ background: "#f6f8fa", padding: 12, overflow: "auto" }}>{JSON.stringify(schema, null, 2)}</pre>
          </>
        ) : (
          <p>No SEO meta found for wp1.</p>
        )}
        <PostSeoPanel targetId="wp1" bodyText={"Murphy bed plans for a small workshop.\n\nBuild a cabinet bed with cut lists and step-by-step videos. The plans cover every size, and the workshop answers questions by email."} headings={["Murphy bed plans", "What you get"]} images={[{ src: "/covers/plan.svg", alt: "Cabinet bed plan" }]} />
      </section>

      <section style={section}>
        <h2>Relationship rendering</h2>
        <h3>Project pj1 (Kitchen remodel project)</h3>
        <RelationList fields={projectRelations} />
        <h3>Team member e1 (Ron Burgundy)</h3>
        <RelationList fields={teamRelations} />
      </section>

      <section style={section}>
        <h2>Dynamic visibility</h2>
        <p>
          Server check, signed out on desktop: members-only block is <strong>{memberBlock ? "shown" : "hidden"}</strong>; on mobile the mobile-only block is{" "}
          <strong>{mobileBlock ? "shown" : "hidden"}</strong>.
        </p>
        <VisibilityDemo />
      </section>

      <section style={section}>
        <h2>Sitemap</h2>
        <p>
          Index: <a href="/sitemap.xml">/sitemap.xml</a> (base {base})
        </p>
        <ul>
          {sitemapCounts.map((s) => (
            <li key={s.type}>
              <a href={`/sitemap/${s.type}.xml`}>{s.type}</a>: {s.count} URL{s.count === 1 ? "" : "s"}
            </li>
          ))}
        </ul>
        <p>
          Redirect check: <a href="/old-plans">/old-plans</a> should 301 to /plans; <a href="/book-now">/book-now</a> should 301 to /book.
        </p>
      </section>
    </main>
  );
}

export default function WebsitePreviewPage() {
  // N1: bare diagnostics are a staff surface inside the exact ERP
  // shell. The rendered site under /website-preview/[site] stays
  // free of ERP controls.
  return (
    <StandaloneShell active="website-preview">
      <WebsitePreviewDiagnostics />
    </StandaloneShell>
  );
}
