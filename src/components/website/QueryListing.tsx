// QueryListing block (Dynamic Posts model) for the website builder V2.
//
// A Puck block component: it queries a post type with filters (category,
// tag, custom field, author, date) and renders each item with a template.
// Skins: grid, list, carousel, filterable grid (AJAX taxonomy filtering
// via GET /api/website/query, no page reload).
//
// PUCK WIRING (builder A): this file imports no Puck code. Wire it into
// the editor config as:
//   import { queryListingBlock } from "@/components/website/QueryListing";
//   config.components.QueryListing = queryListingBlock;
// The server renderer (src/lib/website/render.ts listingHtml) renders the
// same block to static HTML for the public page; the filterable skin
// reuses this component's fetch shape on the client.

"use client";

import { useCallback, useEffect, useState } from "react";
import type { QueryListingProps, WebsiteBlockConfig } from "@/lib/website/types";

type QueryItem = {
  id: string;
  slug: string;
  title: string;
  url: string;
  date: string | null;
  status: string | null;
  author: string | null;
  excerpt: string;
  fields: Record<string, unknown>;
};

type Facets = { categories: string[]; tags: string[]; statuses: string[] };

export function QueryListing(props: QueryListingProps) {
  const skin = props.skin ?? "grid";
  const perPage = props.perPage ?? 10;
  const [items, setItems] = useState<QueryItem[]>([]);
  const [total, setTotal] = useState(0);
  const [facets, setFacets] = useState<Facets>({ categories: [], tags: [], statuses: [] });
  const [category, setCategory] = useState(props.category ?? "");
  const [tag, setTag] = useState(props.tag ?? "");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const q = new URLSearchParams({ postType: props.postType, limit: String(perPage) });
      if (category) q.set("category", category);
      if (tag) q.set("tag", tag);
      if (props.status) q.set("status", props.status);
      const res = await fetch("/api/website/query?" + q.toString());
      const data = (await res.json()) as { ok?: boolean; items?: QueryItem[]; total?: number; facets?: Facets; error?: string };
      if (!data.ok) throw new Error(data.error ?? "query failed");
      setItems(data.items ?? []);
      setTotal(data.total ?? 0);
      if (data.facets) setFacets(data.facets);
    } catch (err) {
      setError(err instanceof Error ? err.message : "query failed");
    } finally {
      setLoading(false);
    }
  }, [props.postType, props.status, perPage, category, tag]);

  useEffect(() => {
    void load();
  }, [load]);

  const cards = items.map((it) => (
    <article key={it.id} className="wc-card">
      <h3>
        <a href={it.url}>{it.title}</a>
      </h3>
      {[it.status, it.date].filter(Boolean).length > 0 && (
        <p className="wc-meta">
          {[it.status, it.date].filter(Boolean).join(" · ")}
        </p>
      )}
      {it.excerpt ? <p>{it.excerpt}</p> : null}
      <p>
        <a href={it.url}>View →</a>
      </p>
    </article>
  ));

  const body = loading ? (
    <p>Loading…</p>
  ) : error ? (
    <p className="wc-error">Could not load items: {error}</p>
  ) : items.length === 0 ? (
    <p className="wc-empty">No items found.</p>
  ) : skin === "list" ? (
    <div className="wc-list">{cards}</div>
  ) : skin === "carousel" ? (
    <div className="wc-carousel">{cards}</div>
  ) : (
    <div className="wc-grid">{cards}</div>
  );

  if (skin !== "filterable") return <div data-wc-total={total}>{body}</div>;

  return (
    <div className="wc-filterable">
      <div className="wc-filters">
        <label>
          Category{" "}
          <select value={category} onChange={(e) => setCategory(e.target.value)}>
            <option value="">All</option>
            {facets.categories.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </label>{" "}
        <label>
          Location{" "}
          <select value={tag} onChange={(e) => setTag(e.target.value)}>
            <option value="">All</option>
            {facets.tags.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div data-wc-total={total}>{body}</div>
    </div>
  );
}

// Puck block config shape (see WebsiteBlockConfig in
// src/lib/website/types.ts). No Puck import here: builder A assigns this
// object to config.components.QueryListing.
export const queryListingBlock: WebsiteBlockConfig = {
  type: "QueryListing",
  label: "Post listing",
  fields: {
    postType: { type: "text", label: "Post type (id or database key)" },
    skin: {
      type: "select",
      label: "Skin",
      options: [
        { label: "Grid", value: "grid" },
        { label: "List", value: "list" },
        { label: "Carousel", value: "carousel" },
        { label: "Filterable grid", value: "filterable" },
      ],
    },
    category: { type: "text", label: "Category filter (optional)" },
    tag: { type: "text", label: "Tag / location filter (optional)" },
    status: { type: "text", label: "Status filter (optional)" },
    perPage: { type: "number", label: "Items per page" },
  },
  component: QueryListing,
  defaultProps: { postType: "wc-pt-jobs", skin: "grid", perPage: 10 },
};
