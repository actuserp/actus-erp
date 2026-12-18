// Puck config for the Actus website builder.
// Every block type in WEBSITE_BLOCK_TYPES has fields, defaults, and a
// render here, and the render is the shared WebsiteBlockView, so the
// editor canvas, staging preview, and public site show the same block.
// Root fields carry the global design: fonts, brand colors, section
// spacing, global header and footer, and scoped custom CSS.

"use client";

import { useEffect, useState, type ReactNode } from "react";
import { Render, type Config, type Data, type Viewports } from "@measured/puck";
import { WEBSITE_BLOCK_TYPES, type PuckData, type WebsiteBlockType } from "@/lib/website/puck-data";
import { DEFAULT_DESIGN, designFromRoot } from "@/lib/website/builder";
import { TOUR_ICONS, makeTourItem, normalizeTourItems, type TourItem } from "@/lib/website/product-tour";
import {
  WebsiteBlockView,
  WebsiteDataProvider,
  type WebsiteBlockData,
  type WebsiteJob,
} from "./block-components";

export type { WebsiteJob };
export { WebsiteDataProvider };

export function WebsiteJobsProvider({ jobs, children }: { jobs: WebsiteJob[]; children: ReactNode }) {
  return <WebsiteDataProvider data={{ jobs, records: {} }}>{children}</WebsiteDataProvider>;
}

export const WEBSITE_VIEWPORTS: Viewports = [
  { width: 1280, label: "Desktop", icon: "Monitor" },
  { width: 768, label: "Tablet", icon: "Tablet" },
  { width: 375, label: "Mobile", icon: "Smartphone" },
];

const text = (label: string) => ({ type: "text" as const, label });
const area = (label: string) => ({ type: "textarea" as const, label });
const num = (label: string) => ({ type: "number" as const, label });
const select = (label: string, options: [string, string][]) => ({
  type: "select" as const,
  label,
  options: options.map(([l, v]) => ({ label: l, value: v })),
});
const radio = (label: string, yes: string, no: string) => ({
  type: "radio" as const,
  label,
  options: [
    { label: yes, value: true },
    { label: no, value: false },
  ],
});
const array = (
  label: string,
  arrayFields: Record<string, unknown>,
  defaultItemProps: Record<string, unknown>,
  summaryKey: string
) => ({
  type: "array" as const,
  label,
  arrayFields,
  defaultItemProps,
  getItemSummary: (item: Record<string, unknown>) => String(item[summaryKey] || label),
});

// Section controls shared by every block: spacing, background, motion,
// and the mobile override.
const sectionFields = {
  paddingY: num("Section padding (px)"),
  mobilePaddingY: num("Mobile padding (px)"),
  backgroundColor: text("Background color (#hex)"),
  backgroundImage: text("Background image URL"),
  backgroundVideo: text("Background video URL"),
  animation: select("Animation", [
    ["None", "none"],
    ["Fade up", "fade-up"],
    ["Fade in", "fade-in"],
  ]),
  hideOnMobile: radio("Hide on mobile", "Hidden", "Shown"),
  responsiveJson: area("Per-device overrides (JSON: tablet/mobile paddingY, fontSize, textAlign, columns, hide, hideImage)"),
};

type BlockDef = {
  label: string;
  fields: Record<string, unknown>;
  defaultProps: Record<string, unknown>;
};

// ProductTour item editor (Builder PR2): drag to reorder, add and
// remove screens, pick an image from the owned media library, and
// edit label, icon, heading, caption, alt text, and destination.
// Item IDs stay stable across reorder and edits.
function TourItemsEditor({ value, onChange }: { value: unknown; onChange: (items: TourItem[]) => void }) {
  const items = normalizeTourItems(value);
  const [media, setMedia] = useState<{ id: string; name: string; url: string; alt: string }[]>([]);
  const [dragId, setDragId] = useState("");
  useEffect(() => {
    let live = true;
    fetch("/api/website/media")
      .then((res) => (res.ok ? res.json() : { media: [] }))
      .then((j: { media?: { id: string; name: string; url: string; alt: string }[] }) => {
        if (live) setMedia(j.media ?? []);
      })
      .catch(() => { /* picker falls back to URL entry */ });
    return () => { live = false; };
  }, []);
  const patch = (id: string, changes: Partial<TourItem>) =>
    onChange(items.map((item) => (item.id === id ? { ...item, ...changes, id: item.id } : item)));
  const move = (id: string, dir: -1 | 1) => {
    const i = items.findIndex((item) => item.id === id);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= items.length) return;
    const next = [...items];
    [next[i], next[j]] = [next[j], next[i]];
    onChange(next);
  };
  const dropOn = (targetId: string) => {
    if (!dragId || dragId === targetId) return;
    const from = items.findIndex((item) => item.id === dragId);
    const to = items.findIndex((item) => item.id === targetId);
    if (from < 0 || to < 0) return;
    const next = [...items];
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    onChange(next);
    setDragId("");
  };
  const field = { width: "100%", boxSizing: "border-box" as const, padding: "6px 8px", marginTop: 2 };
  return (
    <div>
      {items.length === 0 ? (
        <p style={{ fontSize: 13, opacity: 0.8 }}>No screens yet. Add the first image below, then give it a label and caption.</p>
      ) : null}
      {items.map((item) => (
        <div
          key={item.id}
          draggable
          onDragStart={() => setDragId(item.id)}
          onDragOver={(e) => e.preventDefault()}
          onDrop={() => dropOn(item.id)}
          style={{ border: "1px solid #d9dfdb", borderRadius: 8, padding: 10, marginBottom: 10, background: "#fff" }}
        >
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
            <strong style={{ fontSize: 13, cursor: "grab" }} title="Drag to reorder">⠿ {item.label} <span style={{ opacity: 0.6 }}>({item.id})</span></strong>
            <span style={{ display: "flex", gap: 4 }}>
              <button type="button" aria-label={`Move ${item.label} earlier`} onClick={() => move(item.id, -1)}>↑</button>
              <button type="button" aria-label={`Move ${item.label} later`} onClick={() => move(item.id, 1)}>↓</button>
              <button type="button" aria-label={`Remove ${item.label}`} onClick={() => onChange(items.filter((x) => x.id !== item.id))}>×</button>
            </span>
          </div>
          {item.src ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={item.src} alt="" style={{ width: "100%", borderRadius: 6, margin: "8px 0" }} />
          ) : null}
          <label style={{ fontSize: 12 }}>Label
            <input style={field} value={item.label} onChange={(e) => patch(item.id, { label: e.target.value })} />
          </label>
          <label style={{ fontSize: 12 }}>Icon
            <select style={field} value={item.icon} onChange={(e) => patch(item.id, { icon: e.target.value })}>
              {TOUR_ICONS.map((icon) => <option key={icon} value={icon}>{icon}</option>)}
            </select>
          </label>
          <label style={{ fontSize: 12 }}>Image from media library
            <select
              style={field}
              value={item.mediaId}
              onChange={(e) => {
                const picked = media.find((m) => m.id === e.target.value);
                if (picked) patch(item.id, { mediaId: picked.id, src: picked.url, alt: item.alt || picked.alt });
              }}
            >
              <option value="">Choose an image</option>
              {media.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
            </select>
          </label>
          <label style={{ fontSize: 12 }}>Image URL
            <input style={field} value={item.src} onChange={(e) => patch(item.id, { src: e.target.value })} />
          </label>
          <label style={{ fontSize: 12 }}>Alt text
            <input style={field} value={item.alt} onChange={(e) => patch(item.id, { alt: e.target.value })} />
          </label>
          <label style={{ fontSize: 12 }}>Heading
            <input style={field} value={item.heading} onChange={(e) => patch(item.id, { heading: e.target.value })} />
          </label>
          <label style={{ fontSize: 12 }}>Caption
            <textarea style={field} value={item.caption} onChange={(e) => patch(item.id, { caption: e.target.value })} />
          </label>
          <label style={{ fontSize: 12 }}>Destination page ID
            <input style={field} value={item.pageId} onChange={(e) => patch(item.id, { pageId: e.target.value })} />
          </label>
          <label style={{ fontSize: 12 }}>Destination link
            <input style={field} value={item.href} onChange={(e) => patch(item.id, { href: e.target.value })} />
          </label>
        </div>
      ))}
      <button type="button" onClick={() => onChange([...items, makeTourItem()])}>
        Add a screen
      </button>
    </div>
  );
}

export const BLOCK_DEFS: Record<WebsiteBlockType, BlockDef> = {
  Hero: {
    label: "Hero",
    fields: {
      heading: text("Heading"),
      subheading: area("Subheading"),
      ctaLabel: text("Button label"),
      ctaHref: text("Button link (page or URL)"),
      secondaryLabel: text("Secondary button label"),
      secondaryHref: text("Secondary link (page or URL)"),
      secondaryTargetBlockId: text("Secondary target block ID (scrolls to it)"),
      secondaryStartItemId: text("Secondary start screen ID (product tour)"),
      image: text("Image URL"),
      alt: text("Image alt text"),
      mediaPosition: select("Media position", [["Above heading", "top"], ["Beside text", "side"]]),
      align: select("Alignment", [["Left", "left"], ["Center", "center"]]),
      width: select("Content width", [["Standard", "standard"], ["Wide", "wide"], ["Narrow", "narrow"]]),
      headingScale: select("Heading size", [["Standard", "standard"], ["Large", "large"], ["Small", "small"]]),
      background: select("Background", [["Dark", "dark"], ["Light", "light"]]),
    },
    defaultProps: {"heading": "A headline worth reading", "subheading": "One clear sentence about what you do and who it is for.", "ctaLabel": "Get in touch", "ctaHref": "#contact", "secondaryLabel": "", "secondaryHref": "", "secondaryTargetBlockId": "", "secondaryStartItemId": "", "image": "", "alt": "", "mediaPosition": "top", "align": "left", "width": "standard", "headingScale": "standard", "background": "dark"},
  },
  Header: {
    label: "Header",
    fields: {
      logoText: text("Logo text"),
      logoImage: text("Logo image URL"),
      links: array("Menu groups", { label: text("Label"), href: text("Link") }, { label: "Page", href: "/" }, "label"),
      sourceLabel: text("Source link label"),
      sourceHref: text("Source link URL"),
      ctaLabel: text("Waitlist action label"),
      ctaHref: text("Waitlist action link"),
      sticky: radio("Sticky header", "Sticky", "Static"),
    },
    defaultProps: {"logoText": "Business", "logoImage": "", "links": [{"label": "Home", "href": "/"}], "sourceLabel": "", "sourceHref": "", "ctaLabel": "", "ctaHref": "", "sticky": true},
  },
  Features: {
    label: "Features",
    fields: {
      heading: text("Heading"),
      subheading: area("Subheading"),
      presentation: select("Layout", [["Cards", "cards"], ["Timeline", "timeline"], ["Link directory", "directory"], ["Actions", "actions"]]),
      ctaLabel: text("Action label"),
      ctaHref: text("Action link"),
      items: array("Features", { title: text("Title"), text: area("Text"), href: text("Link") }, { title: "New item", text: "Item text." }, "title"),
    },
    defaultProps: {"heading": "What we do", "subheading": "", "items": [{"title": "First service", "text": "What it does for the customer."}, {"title": "Second service", "text": "What it does for the customer."}, {"title": "Third service", "text": "What it does for the customer."}]},
  },
  Columns: {
    label: "Columns",
    fields: {
      heading: text("Heading"),
      subheading: area("Subheading"),
      columns: num("Columns"),
      items: array("Columns", { title: text("Title"), text: area("Text") }, { title: "New item", text: "Item text." }, "title"),
    },
    defaultProps: {"heading": "", "subheading": "", "columns": 2, "items": [{"title": "Left column", "text": "Text for the left column."}, {"title": "Right column", "text": "Text for the right column."}]},
  },
  Pricing: {
    label: "Pricing",
    fields: {
      heading: text("Heading"),
      subheading: area("Subheading"),
      plans: array("Plans", { name: text("Name"), price: text("Price"), period: text("Per"), features: area("Features (one per line)"), highlighted: radio("Highlighted", "Yes", "No") }, { name: "Plan", price: "$0", period: "", features: "First feature", highlighted: false }, "name"),
    },
    defaultProps: {"heading": "Pricing", "subheading": "", "plans": [{"name": "Starter", "price": "$0", "period": "", "features": "First feature", "highlighted": false}, {"name": "Standard", "price": "$0", "period": "", "features": "First feature", "highlighted": true}]},
  },
  Testimonials: {
    label: "Testimonials",
    fields: {
      heading: text("Heading"),
      items: array("Testimonials", { quote: area("Quote"), author: text("Author"), role: text("Role") }, { quote: "What they said.", author: "Customer", role: "" }, "author"),
    },
    defaultProps: {"heading": "What customers say", "items": [{"quote": "Add your first testimonial here.", "author": "Customer", "role": ""}]},
  },
  Faq: {
    label: "FAQ",
    fields: {
      heading: text("Heading"),
      items: array("Questions", { question: text("Question"), answer: area("Answer") }, { question: "A question?", answer: "The answer." }, "question"),
    },
    defaultProps: {"heading": "Common questions", "items": [{"question": "How quickly can you come out?", "answer": "Same day for emergencies."}]},
  },
  Gallery: {
    label: "Gallery",
    fields: {
      heading: text("Heading"),
      images: array("Images", { src: text("Image URL"), alt: text("Alt text") }, { src: "", alt: "Photo" }, "alt"),
    },
    defaultProps: {"heading": "Gallery", "images": [{"src": "", "alt": "Photo 1"}]},
  },
  ContactForm: {
    label: "Contact form",
    fields: {
      heading: text("Heading"),
      subheading: area("Subheading"),
      buttonLabel: text("Button label"),
      formId: text("Form (Actus form id)"),
    },
    defaultProps: {"heading": "Get in touch", "subheading": "Tell us what you need and we will call you back within one working day.", "buttonLabel": "Send message", "formId": "wf-f1"},
  },
  QuoteRequest: {
    label: "Quote request",
    fields: {
      heading: text("Heading"),
      subheading: area("Subheading"),
      service: text("Service"),
      buttonLabel: text("Button label"),
      formId: text("Form (Actus form id)"),
    },
    defaultProps: {"heading": "Request a quote", "subheading": "", "service": "", "buttonLabel": "Request a quote", "formId": "wf-f2"},
  },
  Booking: {
    label: "Booking",
    fields: {
      heading: text("Heading"),
      subheading: area("Subheading"),
      service: text("Service"),
      buttonLabel: text("Button label"),
      formId: text("Form (Actus form id)"),
    },
    defaultProps: {"heading": "Book a visit", "subheading": "", "service": "", "buttonLabel": "Request a booking", "formId": "wf-f1"},
  },
  ClickToCall: {
    label: "Click to call",
    fields: {
      phone: text("Phone"),
      whatsapp: text("WhatsApp number"),
    },
    defaultProps: {"phone": "(555) 010-0000", "whatsapp": ""},
  },
  Text: {
    label: "Text",
    fields: {
      text: area("Text"),
    },
    defaultProps: {"text": "Write something worth reading."},
  },
  Heading: {
    label: "Heading",
    fields: {
      text: text("Heading"),
      level: num("Level (1 to 3)"),
    },
    defaultProps: {"text": "Section heading", "level": 2},
  },
  Image: {
    label: "Image",
    fields: {
      src: text("Image URL"),
      alt: text("Alt text"),
      caption: text("Caption"),
    },
    defaultProps: {"src": "", "alt": "Photo", "caption": ""},
  },
  Button: {
    label: "Button",
    fields: {
      label: text("Label"),
      href: text("Link"),
      align: select("Alignment", [["Left", "left"], ["Center", "center"]]),
    },
    defaultProps: {"label": "Get in touch", "href": "#contact", "align": "left"},
  },
  BeforeAfter: {
    label: "Before and after",
    fields: {
      heading: text("Heading"),
      beforeLabel: text("Before label"),
      afterLabel: text("After label"),
      beforeImage: text("Before image URL"),
      afterImage: text("After image URL"),
    },
    defaultProps: {"heading": "", "beforeLabel": "Before", "afterLabel": "After", "beforeImage": "", "afterImage": ""},
  },
  Countdown: {
    label: "Countdown",
    fields: {
      label: text("Label"),
      targetDate: text("Target date and time"),
    },
    defaultProps: {"label": "Offer ends in", "targetDate": "2027-01-01T00:00:00"},
  },
  Tabs: {
    label: "Tabs",
    fields: {
      heading: text("Heading"),
      tabs: array("Tabs", { label: text("Label"), content: area("Content") }, { label: "Tab", content: "Tab content." }, "label"),
    },
    defaultProps: {"heading": "", "tabs": [{"label": "First", "content": "First tab content."}]},
  },
  Accordion: {
    label: "Accordion",
    fields: {
      heading: text("Heading"),
      items: array("Items", { title: text("Title"), content: area("Content") }, { title: "Item", content: "Item content." }, "title"),
    },
    defaultProps: {"heading": "", "items": [{"title": "First item", "content": "Item content."}]},
  },
  SortableTable: {
    label: "Sortable table",
    fields: {
      heading: text("Heading"),
      rowsJson: area("Rows (JSON array of arrays)"),
    },
    defaultProps: {"heading": "", "columns": ["Item", "Detail"], "rows": [["Example", "Detail"]]},
  },
  ChatSlot: {
    label: "Chat slot",
    fields: {
      text: area("Placeholder text"),
    },
    defaultProps: {"text": "Live chat appears here when a chat provider is connected."},
  },
  Spacer: {
    label: "Spacer",
    fields: {
      height: num("Height (px)"),
    },
    defaultProps: {"height": 32},
  },
  Footer: {
    label: "Footer",
    fields: {
      businessName: text("Business name"),
      tagline: text("Tagline"),
      phone: text("Phone"),
      email: text("Email"),
      links: array("Links", { label: text("Label"), href: text("Link") }, { label: "Page", href: "/" }, "label"),
    },
    defaultProps: {"businessName": "Business", "tagline": "", "phone": "", "email": "", "links": []},
  },
  JobsList: {
    label: "Jobs list",
    fields: {
      heading: text("Heading"),
      subheading: area("Subheading"),
      showClosed: radio("Show closed roles", "Include closed", "Open roles only"),
    },
    defaultProps: {"heading": "Open roles", "subheading": "Join the team. Every role below is live from the hiring database.", "showClosed": false},
  },
  DatabaseSection: {
    label: "Database section",
    fields: {
      heading: text("Heading"),
      subheading: area("Subheading"),
      preset: select("Preset", [["Products", "products"], ["Services", "services"], ["Team", "team"], ["Jobs", "jobs"], ["Projects", "projects"], ["Reviews", "reviews"], ["Locations", "locations"], ["Promotions", "promotions"], ["Availability", "availability"], ["FAQ", "faq"], ["Custom database", "custom"]]),
      dbKey: text("Database key"),
      titleField: text("Title field"),
      subtitleField: text("Subtitle field"),
      bodyField: text("Body field"),
      imageField: text("Image field"),
      linkField: text("Link field"),
      publishField: text("Publish checkbox field"),
      layout: select("Layout", [["Grid", "grid"], ["List", "list"]]),
      limit: num("Max records"),
    },
    defaultProps: {"heading": "From our records", "subheading": "", "preset": "services", "dbKey": "website:offers", "titleField": "Plan", "subtitleField": "Period", "bodyField": "Features", "imageField": "", "linkField": "", "publishField": "Featured", "layout": "grid", "limit": 12},
  },
  ReusableBlock: {
    label: "Reusable component",
    fields: {
      name: text("Component name"),
      blocksJson: area("Blocks (structured JSON)"),
    },
    defaultProps: {"name": "Reusable section", "blocksJson": "[]"},
  },
  CustomCss: {
    label: "Custom CSS",
    fields: {
      css: area("CSS (scoped to this site)"),
    },
    defaultProps: {"css": "h2 { letter-spacing: 0.01em; }"},
  },
  VideoEmbed: { label: "Video embed", fields: { heading: text("Heading"), url: text("Video URL") }, defaultProps: { heading: "Watch", url: "" } },
  EmbedHtml: { label: "Embed (iframe)", fields: { heading: text("Heading"), src: text("Embed URL (https)"), height: num("Height (px)") }, defaultProps: { heading: "Embedded content", src: "", height: 420 } },
  TableOfContents: { label: "Table of contents", fields: { heading: text("Heading"), itemsJson: area("Items (JSON)") }, defaultProps: { heading: "On this page", items: [] } },
  RelatedPages: { label: "Related pages", fields: { heading: text("Heading"), itemsJson: area("Items (JSON)") }, defaultProps: { heading: "Related pages", items: [] } },
  AuthorBox: { label: "Author box", fields: { name: text("Name"), role: text("Role"), bio: area("Bio") }, defaultProps: { name: "Author name", role: "", bio: "" } },
  DirectorySearch: { label: "Directory search", fields: { heading: text("Heading"), itemsJson: area("Items (JSON)") }, defaultProps: { heading: "Directory", items: [] } },
  NewsletterForm: { label: "Newsletter form", fields: { heading: text("Heading"), subheading: text("Subheading"), buttonLabel: text("Button label") }, defaultProps: { heading: "Join the newsletter", subheading: "", buttonLabel: "Join the newsletter" } },
  CookieNotice: { label: "Cookie notice", fields: { text: area("Notice text") }, defaultProps: { text: "We use cookies to remember your preferences and measure visits." } },
  AnnouncementBar: { label: "Announcement bar", fields: { text: text("Announcement"), label: text("Link label"), href: text("Link URL") }, defaultProps: { text: "Announcement", label: "Learn more", href: "" } },
  DashboardCharts: { label: "Dashboard charts", fields: { heading: text("Heading"), itemsJson: area("Items (JSON)") }, defaultProps: { heading: "Dashboard", items: [] } },
  ProductTour: {
    label: "Product tour",
    fields: {
      heading: text("Heading"),
      subheading: area("Subheading"),
      initialItemId: text("Default screen ID"),
      enableZoom: radio("Enlarge on click", "Zoom on", "Zoom off"),
      items: {
        type: "custom",
        label: "Screens",
        render: ({ value, onChange }: { value: unknown; onChange: (v: TourItem[]) => void }) => (
          <TourItemsEditor value={value} onChange={onChange} />
        ),
      },
    },
    defaultProps: { heading: "See it at work", subheading: "", initialItemId: "", enableZoom: true, items: [] },
  },
};

function componentFor(type: WebsiteBlockType) {
  const def = BLOCK_DEFS[type];
  return {
    label: def.label,
    fields: { ...def.fields, ...sectionFields },
    defaultProps: { ...def.defaultProps },
    render: (props: Record<string, unknown>) => {
      const normalized = { ...props };
      if (typeof props.responsiveJson === "string" && props.responsiveJson.trim()) {
        try { normalized.responsive = JSON.parse(props.responsiveJson) as unknown; } catch { normalized.responsive = props.responsive; }
      }
      if (typeof props.itemsJson === "string" && props.itemsJson.trim()) {
        try { normalized.items = JSON.parse(props.itemsJson) as unknown; } catch { normalized.items = props.items; }
      }
      if (type === "SortableTable" && typeof props.rowsJson === "string" && props.rowsJson.trim()) {
        try {
          normalized.rows = JSON.parse(props.rowsJson) as unknown;
        } catch {
          normalized.rows = props.rows;
        }
      }
      return (
        <WebsiteBlockView
          block={{ type, props: { ...normalized, id: String(props.id ?? type) } }}
          design={DEFAULT_DESIGN}
        />
      );
    },
  };
}

export const puckConfig: Config = {
  root: {
    fields: {
      title: text("Page title"),
      design: {
        type: "object",
        label: "Global design",
        objectFields: {
          fontHeading: text("Heading font"),
          fontBody: text("Body font"),
          colorPrimary: text("Brand color (#hex)"),
          colorSecondary: text("Secondary color (#hex)"),
          colorBackground: text("Background color (#hex)"),
          colorText: text("Text color (#hex)"),
          sectionPadding: num("Section spacing (px)"),
          headerText: text("Global header text"),
          footerText: text("Global footer text"),
          customCss: area("Custom CSS (scoped to this site)"),
        },
      },
    },
    defaultProps: { title: "Untitled page", design: { ...DEFAULT_DESIGN } },
    render: ({ children, design }: { children?: ReactNode; design?: Record<string, unknown> }) => {
      const d = designFromRoot({ design });
      return (
        <div
          className="actus-site"
          style={{ background: d.colorBackground, color: d.colorText, fontFamily: d.fontBody }}
        >
          {children}
        </div>
      );
    },
  },
  components: Object.fromEntries(WEBSITE_BLOCK_TYPES.map((t) => [t, componentFor(t)])),
};

/** Static render of a page through the shared library. */
export function WebsitePageView({ data, jobs, blockData }: { data: PuckData; jobs?: WebsiteJob[]; blockData?: WebsiteBlockData }) {
  const inner = <Render config={puckConfig} data={data as unknown as Data} />;
  const resolved = blockData ?? (jobs ? { jobs, records: {} } : null);
  if (!resolved) return inner;
  return <WebsiteDataProvider data={resolved}>{inner}</WebsiteDataProvider>;
}
