// ProductTour block model (Builder PR2, Dec 15, 2026).
//
// Pure helpers shared by the editor, staging preview, public site,
// HTML renderer, seed, and tests. A tour item is plain structured
// data: stable ID, label, constrained icon name, heading, caption,
// an owned media reference (media ID plus resolved URL), alt text,
// and a destination page (page ID plus resolved href). Switching
// tabs only changes local state; it never requests ERP records.

export const TOUR_ICONS = [
  "columns-3",
  "clipboard-list",
  "briefcase-business",
  "calendar-days",
  "package",
  "receipt-text",
  "workflow",
  "chart",
  "users",
  "settings",
  "image",
  "star",
] as const;

export type TourIcon = (typeof TOUR_ICONS)[number];

export type TourItem = {
  id: string;
  label: string;
  icon: string;
  heading: string;
  caption: string;
  /** Owned website:media row ID, when the image came from the library. */
  mediaId: string;
  /** Resolved image URL rendered by every surface. */
  src: string;
  alt: string;
  /** Destination page ID in website:pages, when linked internally. */
  pageId: string;
  /** Resolved destination href. */
  href: string;
};

const str = (v: unknown): string => (typeof v === "string" ? v : "");

export function isTourIcon(value: unknown): value is TourIcon {
  return typeof value === "string" && (TOUR_ICONS as readonly string[]).includes(value);
}

/**
 * Normalize stored tour items. IDs are stable: an item keeps its ID
 * across reorder, caption edits, and reload. Missing or duplicate
 * IDs get a deterministic replacement based on position, never a
 * random one, so a save and reload round trip is byte stable.
 */
export function normalizeTourItems(value: unknown): TourItem[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const items: TourItem[] = [];
  value.forEach((raw, i) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return;
    const r = raw as Record<string, unknown>;
    let id = str(r.id).trim();
    if (!id || seen.has(id)) id = `tour-item-${i + 1}`;
    while (seen.has(id)) id = `${id}-2`;
    seen.add(id);
    items.push({
      id,
      label: str(r.label) || `Screen ${i + 1}`,
      icon: isTourIcon(r.icon) ? r.icon : "image",
      heading: str(r.heading),
      caption: str(r.caption),
      mediaId: str(r.mediaId),
      src: str(r.src) || str(r.image),
      alt: str(r.alt),
      pageId: str(r.pageId),
      href: str(r.href),
    });
  });
  return items;
}

/** The item shown first: the configured default, else the first item. */
export function resolveInitialTourItem(items: TourItem[], initialItemId: unknown): TourItem | null {
  if (!items.length) return null;
  const wanted = str(initialItemId);
  return items.find((item) => item.id === wanted) ?? items[0];
}

let tourCounter = 0;

/** A blank item for the editor add action, with a fresh stable ID. */
export function makeTourItem(partial: Partial<TourItem> = {}): TourItem {
  tourCounter += 1;
  return normalizeTourItems([
    {
      id: `tour-item-${Date.now().toString(36)}-${tourCounter}`,
      label: "New screen",
      icon: "image",
      heading: "",
      caption: "",
      mediaId: "",
      src: "",
      alt: "",
      pageId: "",
      href: "",
      ...partial,
    },
  ])[0];
}

export function addTourItem(items: TourItem[], item: TourItem): TourItem[] {
  return normalizeTourItems([...items, item]);
}

export function removeTourItem(items: TourItem[], id: string): TourItem[] {
  return normalizeTourItems(items.filter((item) => item.id !== id));
}

/** Move an item to a new index; every other item keeps its ID. */
export function moveTourItem(items: TourItem[], id: string, toIndex: number): TourItem[] {
  const from = items.findIndex((item) => item.id === id);
  if (from < 0) return normalizeTourItems(items);
  const next = [...items];
  const [moved] = next.splice(from, 1);
  const target = Math.min(next.length, Math.max(0, toIndex));
  next.splice(target, 0, moved);
  return normalizeTourItems(next);
}

export function updateTourItem(items: TourItem[], id: string, patch: Partial<TourItem>): TourItem[] {
  return normalizeTourItems(items.map((item) => (item.id === id ? { ...item, ...patch, id: item.id } : item)));
}

// ---- Actus marketing tour (resolved from the design package) --------
// The seven captures are approved public marketing media. Each
// assetPath from tour-spec.json resolves to an owned website:media
// row and a public asset; each targetSlug resolves to the draft page
// ID ensureActusSiteDrafts creates (wb-actus-<slug>) and its href.
// The captures are static images of demo records; no live ERP data
// is read to render the tour.

export const ACTUS_TOUR_ITEMS: TourItem[] = [
  {
    id: "crm", label: "CRM", icon: "columns-3", heading: "Deals by stage",
    caption: "Compare open proposals with new leads and see which customer needs a follow-up.",
    mediaId: "wb-media-actus-crm", src: "/product/crm.svg",
    alt: "Actus demo company, Deals by stage",
    pageId: "wb-actus-features/crm", href: "/features/crm",
  },
  {
    id: "orders", label: "Sales orders", icon: "clipboard-list", heading: "Orders in production",
    caption: "Check the delivery date and order value before promising another installation.",
    mediaId: "wb-media-actus-orders", src: "/product/orders.svg",
    alt: "Actus demo company, Orders in production",
    pageId: "wb-actus-features/crm", href: "/features/crm",
  },
  {
    id: "jobs", label: "Jobs", icon: "briefcase-business", heading: "The jobs list",
    caption: "Find the customer, scheduled date and site address for each open job.",
    mediaId: "wb-media-actus-jobs", src: "/product/jobs.svg",
    alt: "Actus demo company, The jobs list",
    pageId: "wb-actus-features/projects", href: "/features/projects",
  },
  {
    id: "schedule", label: "Scheduling", icon: "calendar-days", heading: "Crew assignments",
    caption: "See who is measuring a room, installing cabinets or returning for a final walkthrough.",
    mediaId: "wb-media-actus-schedule", src: "/product/schedule.svg",
    alt: "Actus demo company, Crew assignments",
    pageId: "wb-actus-features/scheduling", href: "/features/scheduling",
  },
  {
    id: "stock", label: "Inventory", icon: "package", heading: "Products and stock",
    caption: "Check what is on hand and which items have reached their reorder point.",
    mediaId: "wb-media-actus-stock", src: "/product/stock.svg",
    alt: "Actus demo company, Products and stock",
    pageId: "wb-actus-features/inventory", href: "/features/inventory",
  },
  {
    id: "accounts", label: "Accounting", icon: "receipt-text", heading: "Invoices and payments",
    caption: "Check the amount due, what the customer paid and the balance still outstanding.",
    mediaId: "wb-media-actus-accounts", src: "/product/accounts.svg",
    alt: "Actus demo company, Invoices and payments",
    pageId: "wb-actus-features/accounting", href: "/features/accounting",
  },
  {
    id: "process", label: "Process trees", icon: "workflow", heading: "Client onboarding",
    caption: "Follow a job from the first inquiry through installation and final payment.",
    mediaId: "wb-media-actus-process", src: "/product/process.svg",
    alt: "Actus demo company, Client onboarding",
    pageId: "wb-actus-features/process-tree", href: "/features/process-tree",
  },
];

/** Media seed rows for the captures and logo, in website:media shape. */
export const ACTUS_MARKETING_MEDIA = [
  ...ACTUS_TOUR_ITEMS.map((item) => ({
    id: item.mediaId,
    name: `Actus ${item.label} screenshot`,
    file: item.src.replace("/product/", ""),
    folder: "Product",
    alt: item.alt,
    type: "image",
    url: item.src,
  })),
  {
    id: "wb-media-actus-logo",
    name: "Actus logo",
    file: "actus-logo.svg",
    folder: "Product",
    alt: "Actus logo",
    type: "image",
    url: "/actus-logo.svg",
  },
];
