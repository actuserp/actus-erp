// Public rendering of Puck page data (builder B).
// Renders the nine V1 block types from src/lib/website/puck-data.ts
// (Hero, Features, Pricing, Testimonials, Faq, Gallery, ContactForm,
// Footer, JobsList). Block prop shapes are the ones this file reads; the
// Puck editor (builder A) should define its block fields to match them:
//
//   Hero:         { heading, subheading?, ctaText?, ctaHref?, image? }
//   Features:     { heading?, items: [{ title, text? }] }
//   Pricing:      { heading?, plans: [{ name, price?, features?: string[] }] }
//   Testimonials: { heading?, items: [{ quote, name?, role? }] }
//   Faq:          { heading?, items: [{ question, answer }] }
//   Gallery:      { heading?, images: [{ src, alt? }] }
//   ContactForm:  { heading?, text? }
//   Footer:       { text?, links?: [{ label, href }] }
//   JobsList:     { heading? } (rows come from hr:job-postings, Open only)
//
// Content is rendered as text only (React escapes it); page bodies never
// inject raw HTML. An unknown block type renders a muted placeholder
// instead of breaking the page (validatePuckData normally drops unknowns
// before they reach here). Zones render after the main content, in zone
// order. V1 gap: there is no Text/Paragraph block yet, so seeded post
// bodies are composed from Hero + Features sections + Gallery +
// Testimonials until the block library adds one.

import type { PuckComponentData, PuckData } from "./puck-data";
import { listOpenJobs, postCategory, postTagLabels, type WebsitePage, type WebsitePost } from "./data";
import { ContactFormBlock } from "./contact-form";

type Props = Record<string, unknown>;

function str(props: Props, key: string): string {
  const v = props[key];
  return typeof v === "string" ? v : "";
}

function items<T>(props: Props, key: string): T[] {
  const v = props[key];
  return Array.isArray(v) ? (v as T[]) : [];
}

function HeroBlock({ props }: { props: Props }) {
  return (
    <section className="wb-hero">
      {str(props, "image") ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img className="wb-hero-img" src={str(props, "image")} alt="" />
      ) : null}
      <h1>{str(props, "heading")}</h1>
      {str(props, "subheading") ? <p className="wb-lede">{str(props, "subheading")}</p> : null}
      {str(props, "ctaText") ? (
        <p>
          <a className="wb-btn" href={str(props, "ctaHref") || "/site"}>
            {str(props, "ctaText")}
          </a>
        </p>
      ) : null}
    </section>
  );
}

function FeaturesBlock({ props }: { props: Props }) {
  const list = items<{ title?: unknown; text?: unknown }>(props, "items");
  return (
    <section className="wb-section">
      {str(props, "heading") ? <h2>{str(props, "heading")}</h2> : null}
      <div className="wb-grid">
        {list.map((it, i) => (
          <div key={i} className="wb-card">
            <h3>{typeof it.title === "string" ? it.title : ""}</h3>
            {typeof it.text === "string" && it.text ? <p>{it.text}</p> : null}
          </div>
        ))}
      </div>
    </section>
  );
}

function PricingBlock({ props }: { props: Props }) {
  const plans = items<{ name?: unknown; price?: unknown; features?: unknown }>(props, "plans");
  return (
    <section className="wb-section">
      {str(props, "heading") ? <h2>{str(props, "heading")}</h2> : null}
      <div className="wb-grid">
        {plans.map((p, i) => (
          <div key={i} className="wb-card">
            <h3>{typeof p.name === "string" ? p.name : ""}</h3>
            {typeof p.price === "string" && p.price ? <p className="wb-price">{p.price}</p> : null}
            {Array.isArray(p.features) ? (
              <ul>
                {p.features.map((f, j) => (
                  <li key={j}>{typeof f === "string" ? f : ""}</li>
                ))}
              </ul>
            ) : null}
          </div>
        ))}
      </div>
    </section>
  );
}

function TestimonialsBlock({ props }: { props: Props }) {
  const list = items<{ quote?: unknown; name?: unknown; role?: unknown }>(props, "items");
  return (
    <section className="wb-section">
      {str(props, "heading") ? <h2>{str(props, "heading")}</h2> : null}
      {list.map((t, i) => (
        <blockquote key={i} className="wb-quote">
          <p>{typeof t.quote === "string" ? t.quote : ""}</p>
          {typeof t.name === "string" && t.name ? (
            <footer>
              {t.name}
              {typeof t.role === "string" && t.role ? `, ${t.role}` : ""}
            </footer>
          ) : null}
        </blockquote>
      ))}
    </section>
  );
}

function FaqBlock({ props }: { props: Props }) {
  const list = items<{ question?: unknown; answer?: unknown }>(props, "items");
  return (
    <section className="wb-section">
      {str(props, "heading") ? <h2>{str(props, "heading")}</h2> : null}
      {list.map((f, i) => (
        <div key={i} className="wb-faq">
          <h3>{typeof f.question === "string" ? f.question : ""}</h3>
          <p>{typeof f.answer === "string" ? f.answer : ""}</p>
        </div>
      ))}
    </section>
  );
}

function GalleryBlock({ props }: { props: Props }) {
  const images = items<{ src?: unknown; alt?: unknown }>(props, "images");
  return (
    <section className="wb-section">
      {str(props, "heading") ? <h2>{str(props, "heading")}</h2> : null}
      <div className="wb-gallery">
        {images.map((im, i) => (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            key={i}
            src={typeof im.src === "string" ? im.src : ""}
            alt={typeof im.alt === "string" ? im.alt : ""}
          />
        ))}
      </div>
    </section>
  );
}

function FooterBlock({ props }: { props: Props }) {
  const links = items<{ label?: unknown; href?: unknown }>(props, "links");
  return (
    <footer className="wb-block-footer">
      {str(props, "text") ? <p>{str(props, "text")}</p> : null}
      {links.length ? (
        <nav>
          {links.map((l, i) => (
            <a key={i} href={typeof l.href === "string" ? l.href : "#"}>
              {typeof l.label === "string" ? l.label : ""}
            </a>
          ))}
        </nav>
      ) : null}
    </footer>
  );
}

async function JobsListBlock({ props }: { props: Props }) {
  const jobs = await listOpenJobs();
  return (
    <section className="wb-section">
      {str(props, "heading") ? <h2>{str(props, "heading")}</h2> : <h2>Open roles</h2>}
      {jobs.length === 0 ? (
        <p>No open roles right now.</p>
      ) : (
        <ul className="wb-jobs">
          {jobs.map((j) => (
            <li key={j.id}>
              <strong>{j.title}</strong>
              <span>
                {j.department} · {j.location} · Posted {j.posted}
              </span>
              {j.description ? <p>{j.description}</p> : null}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function UnknownBlock({ type }: { type: string }) {
  return (
    <section className="wb-section wb-unknown">
      <p>Block type “{type}” is not installed yet, so this section is hidden.</p>
    </section>
  );
}

export function PuckBlock({ block }: { block: PuckComponentData }) {
  const props = (block.props ?? {}) as Props;
  switch (block.type) {
    case "Hero":
      return <HeroBlock props={props} />;
    case "Features":
      return <FeaturesBlock props={props} />;
    case "Pricing":
      return <PricingBlock props={props} />;
    case "Testimonials":
      return <TestimonialsBlock props={props} />;
    case "Faq":
      return <FaqBlock props={props} />;
    case "Gallery":
      return <GalleryBlock props={props} />;
    case "ContactForm":
      return <ContactFormBlock heading={str(props, "heading")} text={str(props, "text")} />;
    case "Footer":
      return <FooterBlock props={props} />;
    case "JobsList":
      return <JobsListBlock props={props} />;
    default:
      return <UnknownBlock type={block.type} />;
  }
}

/** Render a validated page body: main content, then each zone in order. */
export function PuckBlocks({ data }: { data: PuckData }) {
  const zones = data.zones ?? {};
  return (
    <>
      {data.content.map((b) => (
        <PuckBlock key={b.props.id} block={b} />
      ))}
      {Object.entries(zones).map(([name, blocks]) => (
        <div key={name} className="wb-zone" data-zone={name}>
          {blocks.map((b) => (
            <PuckBlock key={b.props.id} block={b} />
          ))}
        </div>
      ))}
    </>
  );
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
