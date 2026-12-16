// Public rendering of Puck page data.
// One shared component library renders every block in the editor,
// staging preview, and the public site, so a page cannot look one
// way while editing and another way once published.

import type { PuckData } from "./puck-data";
import { postCategory, postTagLabels, type WebsitePage, type WebsitePost } from "./data";
import {
  WebsiteBlockView,
  WebsiteDataProvider,
  WebsitePageBlocks,
  type WebsiteBlockData,
} from "@/components/website/block-components";
import { designFromRoot } from "./builder";

export function PuckBlock({ block }: { block: PuckData["content"][number] }) {
  return <WebsiteBlockView block={block} design={designFromRoot(undefined)} />;
}

/** Render a validated page body through the shared library. */
export function PuckBlocks({
  data,
  blockData,
  siteName,
  siteDesign,
  chrome,
}: {
  data: PuckData;
  blockData?: WebsiteBlockData;
  siteName?: string;
  siteDesign?: Record<string, unknown> | null;
  chrome?: boolean;
}) {
  const page = <WebsitePageBlocks data={data} siteName={siteName} siteDesign={siteDesign} chrome={chrome} />;
  return <WebsiteDataProvider data={{ jobs: [], records: {}, ...blockData, publicBase: blockData?.publicBase ?? "/site" }}>{page}</WebsiteDataProvider>;
}

/** Short excerpt for a post card: the hero subheading, else the first section text. */
export function excerptForPost(post: WebsitePost): string {
  try {
    const data = JSON.parse(post.body) as PuckData;
    for (const b of data.content ?? []) {
      if (b.type === "Hero" && typeof b.props.subheading === "string" && b.props.subheading) {
        return b.props.subheading;
      }
    }
    for (const b of data.content ?? []) {
      if (b.type === "Features" && Array.isArray(b.props.items) && b.props.items.length) {
        const first = b.props.items[0] as { text?: unknown };
        if (typeof first.text === "string") return first.text;
      }
    }
  } catch {
    return "";
  }
  return "";
}

export async function PostCard({ post }: { post: WebsitePost }) {
  const category = await postCategory(post);
  const tags = postTagLabels(post);
  return (
    <article className="wb-post-card">
      {post.featuredImage ? (
        <a href={`/site/${post.slug}`}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={post.featuredImage} alt="" />
        </a>
      ) : null}
      <h3>
        <a href={`/site/${post.slug}`}>{post.title}</a>
      </h3>
      <p className="wb-meta">
        {post.publishDate}
        {post.author ? ` · ${post.author}` : ""}
        {category ? (
          <>
            {" · "}
            <a href={`/site/category/${category.slug}`}>{category.name}</a>
          </>
        ) : null}
      </p>
      {excerptForPost(post) ? <p>{excerptForPost(post)}</p> : null}
      {tags.length ? (
        <p className="wb-tags">
          {tags.map((t) => (
            <a key={t} href={`/site/tag/${t.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "")}`}>
              {t}
            </a>
          ))}
        </p>
      ) : null}
    </article>
  );
}

export function SiteHeader({ siteName, pages }: { siteName: string; pages: WebsitePage[] }) {
  return (
    <header className="wb-site-header">
      <a className="wb-brand" href="/site">
        {siteName}
      </a>
      <nav>
        {pages.map((p) => (
          <a key={p.id} href={`/site/${p.slug}`}>
            {p.title}
          </a>
        ))}
      </nav>
    </header>
  );
}

export function SiteFooter({ siteName }: { siteName: string }) {
  return (
    <footer className="wb-site-footer">
      <p>
        {siteName} · Built with Actus · <a href="/erp">Manage this site in Actus</a>
      </p>
    </footer>
  );
}

export function DraftBanner() {
  return (
    <div className="wb-draft-banner">
      Draft preview — this page is not published. Only people with this link can see it.
    </div>
  );
}

/** Visible breadcrumb trail (V3, f96): Home plus the current page, from
 *  the SeoMeta breadcrumbs. The trail is empty (and nothing renders)
 *  when breadcrumbs are turned off for the page, and a single "Home"
 *  on the homepage. `homeHref` is the site root ("/site" for the public
 *  site); the current page is plain text, not a link. */
export function BreadcrumbNav({ trail, homeHref }: { trail: string[]; homeHref: string }) {
  if (trail.length < 2) return null;
  return (
    <nav aria-label="Breadcrumb" className="wb-breadcrumbs">
      <ol>
        <li>
          <a href={homeHref}>{trail[0]}</a>
        </li>
        {trail.slice(1, -1).map((label) => (
          <li key={label}>{label}</li>
        ))}
        <li aria-current="page">{trail[trail.length - 1]}</li>
      </ol>
    </nav>
  );
}
