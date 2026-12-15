// AI generation and refinement for the website builder (V1).
// The contract: the AI NEVER writes raw HTML/CSS. generate() returns Puck
// JSON for a full page and refine() returns edited Puck JSON for one
// section, so the visual editor can edit everything the AI produces.
//
// Providers, in order:
//  1. Groq (bring-your-own-key): the key is read from the same place the
//     transcription feature keeps it, meetings:transcription-settings row
//     ts5, cell 2. The key is never in code and is only sent to Groq.
//  2. Template fallback: with no key configured, a deterministic generator
//     composes blocks from the library by prompt keywords. Same shape,
//     no network, no surprise.

import { getDb } from "@/lib/db";
import { getIntegrationSecret, migrateLegacyIntegrationSecrets } from "@/lib/integration-secrets";
import {
  createEmptyPage,
  makeBlock,
  validatePuckData,
  type PuckData,
  type WebsiteBlockType,
} from "./puck-data";

export type WebsiteAiProviderName = "groq" | "template";

export interface WebsiteAiProvider {
  name: WebsiteAiProviderName;
  generate(prompt: string): Promise<PuckData>;
  refine(data: PuckData, instruction: string): Promise<PuckData>;
}

export interface WebsiteAiResult {
  data: PuckData;
  provider: WebsiteAiProviderName;
}

// ---- Groq key: same storage as transcription (meetings:transcription-settings, row ts5) ----
export async function readGroqKey(): Promise<string | null> {
  try {
    const db = getDb();
    await migrateLegacyIntegrationSecrets(db);
    const key = await getIntegrationSecret(db, { entity: "Entity 1", provider: "groq", name: "api-key" });
    return key || null;
  } catch {
    return null;
  }
}

const GROQ_MODEL = "llama-3.3-70b-versatile";
const GROQ_URL = "https://api.groq.com/openai/v1/chat/completions";

// ---- Template fallback: keyword -> composed page ----

type BusinessKind = "plumbing" | "consulting" | "restaurant" | "landscaping" | "generic";

function detectKind(prompt: string): BusinessKind {
  const p = prompt.toLowerCase();
  if (/(plumb|plumber|plumbing)/.test(p)) return "plumbing";
  if (/(consult|advisor|coaching|bpi|process)/.test(p)) return "consulting";
  if (/(restaurant|cafe|coffee|bakery|food|pizza)/.test(p)) return "restaurant";
  if (/(landscap|lawn|garden|tree)/.test(p)) return "landscaping";
  return "generic";
}

const KIND_COPY: Record<BusinessKind, { name: string; tagline: string; hero: string; services: [string, string][]; cta: string }> = {
  plumbing: {
    name: "Plumbing company",
    tagline: "Plumbing done right, the first time.",
    hero: "Fast, honest plumbing for homes and small businesses across Charlotte.",
    services: [
      ["Repairs", "Leaks, clogs, and broken fixtures fixed the same day."],
      ["Installations", "Water heaters, fixtures, and full bathroom refits."],
      ["Emergencies", "A real plumber on the phone, day or night."],
    ],
    cta: "Book a plumber",
  },
  consulting: {
    name: "Consulting firm",
    tagline: "Clear processes. Calmer operations.",
    hero: "We map how your business actually runs, then fix the parts that cost you time.",
    services: [
      ["Process mapping", "One map of every workflow, with owners and handoffs."],
      ["Diagnostics", "A written diagnosis of what is slow, stuck, or duplicated."],
      ["Rollout support", "We stay while the new way of working beds in."],
    ],
    cta: "Book a diagnostic",
  },
  restaurant: {
    name: "Restaurant",
    tagline: "Good food, made to be shared.",
    hero: "Seasonal cooking, a short menu, and a room that feels like a second home.",
    services: [
      ["Dine in", "Walk-ins welcome, bookings for the weekend."],
      ["Takeaway", "The full menu to go, ready in twenty minutes."],
      ["Private hire", "The back room seats twenty for birthdays and team dinners."],
    ],
    cta: "Book a table",
  },
  landscaping: {
    name: "Landscaping company",
    tagline: "Outdoor spaces people actually use.",
    hero: "Design, build, and care for gardens, lawns, and patios that last.",
    services: [
      ["Design", "A plan for your plot before a spade touches soil."],
      ["Build", "Patios, planting, and turf, installed by our own crew."],
      ["Care", "Seasonal visits that keep it looking the way it should."],
    ],
    cta: "Get a quote",
  },
  generic: {
    name: "Business",
    tagline: "A business worth recommending.",
    hero: "What we do, how we do it, and why our customers come back.",
    services: [
      ["Service one", "The first thing customers come to us for."],
      ["Service two", "The second thing, done just as carefully."],
      ["Service three", "The third, and the reason they tell friends."],
    ],
    cta: "Get in touch",
  },
};

function templatePage(prompt: string): PuckData {
  const kind = detectKind(prompt);
  const copy = KIND_COPY[kind];
  const page = createEmptyPage(copy.name);
  const features = copy.services.map(([title, text]) => ({ title, text }));
  page.content = [
    makeBlock("Hero", {
      heading: copy.tagline,
      subheading: copy.hero,
      ctaLabel: copy.cta,
      ctaHref: "#contact",
      align: "left",
      background: "dark",
    }),
    makeBlock("Features", {
      heading: "What we do",
      subheading: "Three things, done properly.",
      items: features,
    }),
    makeBlock("Testimonials", {
      heading: "What customers say",
      items: [
        { quote: "They turned up when they said they would, and the work was exactly as quoted.", author: "A happy customer", role: "Customer" },
        { quote: "The clearest quote we got, and the tidiest job. We recommend them to everyone.", author: "Another happy customer", role: "Customer" },
      ],
    }),
    makeBlock("Pricing", {
      heading: "Straightforward pricing",
      subheading: "No surprises. Every quote is written down before work starts.",
      plans: [
        { name: "Callout", price: "$89", period: "per visit", features: ["Diagnosis on site", "Written quote", "No fix, no fee beyond the callout"], highlighted: false },
        { name: "Standard", price: "$189", period: "per job", features: ["Everything in Callout", "Parts included up to $50", "12 month guarantee"], highlighted: true },
        { name: "Care plan", price: "$29", period: "per month", features: ["Annual check", "Priority booking", "10% off labour"], highlighted: false },
      ],
    }),
    makeBlock("Faq", {
      heading: "Common questions",
      items: [
        { question: "How quickly can you come out?", answer: "Same day for emergencies, usually within two working days for everything else." },
        { question: "Do you give written quotes?", answer: "Yes, every job is quoted in writing before work starts." },
        { question: "Are you insured?", answer: "Yes, fully insured, and happy to show the certificate." },
      ],
    }),
    makeBlock("ContactForm", {
      heading: "Get in touch",
      subheading: "Tell us what you need and we will call you back within one working day.",
      buttonLabel: "Send message",
    }),
    makeBlock("Footer", {
      businessName: copy.name,
      tagline: copy.tagline,
      phone: "(555) 010-0000",
      email: "hello@example.com",
    }),
  ];
  return page;
}

/** Template refinement: small, targeted edits to one section by keyword. */
function templateRefine(data: PuckData, instruction: string): PuckData {
  const lower = instruction.toLowerCase();
  const out: PuckData = JSON.parse(JSON.stringify(data)) as PuckData;
  const find = (type: WebsiteBlockType) => out.content.find((b) => b.type === type);
  const hero = find("Hero");
  // "make the hero darker" / "lighter hero"
  if (hero && /hero.*(dark|darker)/.test(lower)) hero.props.background = "dark";
  if (hero && /hero.*(light|lighter)/.test(lower)) hero.props.background = "light";
  // "change the headline to X" / "hero heading: X"
  const headline = instruction.match(/(?:headline|heading|hero text)(?: to|:)\s*(.+)$/i);
  if (hero && headline) hero.props.heading = headline[1].trim().replace(/["'.]+$/, "");
  // "add a testimonials section"
  if (/add.*testimonial/i.test(lower) && !find("Testimonials")) {
    const idx = out.content.findIndex((b) => b.type === "Pricing");
    const block = makeBlock("Testimonials", {
      heading: "What customers say",
      items: [{ quote: "Add your first testimonial here.", author: "Customer", role: "" }],
    });
    if (idx >= 0) out.content.splice(idx, 0, block);
    else out.content.push(block);
  }
  // "add a FAQ section"
  if (/add.*\bfaq\b/i.test(lower) && !find("Faq")) {
    out.content.push(
      makeBlock("Faq", {
        heading: "Common questions",
        items: [{ question: "Add your first question here.", answer: "And the answer here." }],
      })
    );
  }
  // "add a pricing section"
  if (/add.*pricing/i.test(lower) && !find("Pricing")) {
    out.content.push(
      makeBlock("Pricing", {
        heading: "Pricing",
        subheading: "",
        plans: [
          { name: "Starter", price: "$0", period: "", features: ["First feature"], highlighted: false },
          { name: "Standard", price: "$0", period: "", features: ["First feature"], highlighted: true },
        ],
      })
    );
  }
  // "add a jobs section" / "add careers"
  if (/add.*(jobs|careers|hiring)/i.test(lower) && !find("JobsList")) {
    out.content.push(
      makeBlock("JobsList", { heading: "Open roles", subheading: "Join the team.", showClosed: false })
    );
  }
  // "remove the pricing section" etc.
  const remove = lower.match(/remove.*(pricing|testimonials|faq|gallery|features|hero|contact|footer|jobs)/);
  if (remove) {
    const map: Record<string, WebsiteBlockType> = {
      pricing: "Pricing",
      testimonials: "Testimonials",
      faq: "Faq",
      gallery: "Gallery",
      features: "Features",
      hero: "Hero",
      contact: "ContactForm",
      footer: "Footer",
      jobs: "JobsList",
    };
    const type = map[remove[1]];
    if (type) out.content = out.content.filter((b) => b.type !== type);
  }
  return out;
}

// ---- Groq provider ----

const BLOCK_SHAPE = `Blocks (only these types, with these props):
- Hero { heading, subheading, ctaLabel, ctaHref, align ("left"|"center"), background ("light"|"dark") }
- Header { logoText, links: [{ label, href }], sticky }
- Features { heading, subheading, items: [{ title, text }] }
- Columns { heading, columns, items: [{ title, text }] }
- Pricing { heading, subheading, plans: [{ name, price, period, features: [string], highlighted: boolean }] }
- Testimonials { heading, items: [{ quote, author, role }] }
- Faq { heading, items: [{ question, answer }] }
- Accordion { heading, items: [{ title, content }] }
- Tabs { heading, tabs: [{ label, content }] }
- Gallery { heading, images: [{ src, alt }] }
- Text { text }
- Heading { text, level }
- Image { src, alt, caption }
- Button { label, href, align }
- BeforeAfter { beforeLabel, afterLabel, beforeImage, afterImage }
- Countdown { label, targetDate }
- SortableTable { heading, columns: [string], rows: [[string]] }
- ContactForm { heading, subheading, buttonLabel, formId }
- QuoteRequest { heading, service, formId }
- Booking { heading, service, formId }
- ClickToCall { phone, whatsapp }
- JobsList { heading, subheading, showClosed: boolean }
- DatabaseSection { heading, preset, dbKey, titleField, subtitleField, bodyField, publishField, layout, limit }
- Footer { businessName, tagline, phone, email, links: [{ label, href }] }
Every block may also carry paddingY, mobilePaddingY, backgroundColor, backgroundImage, backgroundVideo, animation ("none"|"fade-up"|"fade-in"), and hideOnMobile.
Root props may carry design { fontHeading, fontBody, colorPrimary, colorSecondary, colorBackground, colorText, sectionPadding, headerText, footerText }.
Never return raw HTML or CSS. Return ONLY a JSON object: {"root":{"props":{"title":"..."}},"content":[{"type":"Hero","props":{...}}, ...],"zones":{}}. No markdown, no explanation.`;

async function groqChat(system: string, user: string, key: string): Promise<string> {
  const res = await fetch(GROQ_URL, {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: GROQ_MODEL,
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
      temperature: 0.7,
      response_format: { type: "json_object" },
    }),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`Groq returned ${res.status}: ${text.slice(0, 200)}`);
  }
  const json = (await res.json()) as {
    choices?: { message?: { content?: string } }[];
  };
  const content = json.choices?.[0]?.message?.content;
  if (!content) throw new Error("Groq returned no content.");
  return content;
}

function extractJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    const start = text.indexOf("{");
    const end = text.lastIndexOf("}");
    if (start >= 0 && end > start) return JSON.parse(text.slice(start, end + 1));
    throw new Error("No JSON object in model output.");
  }
}

class GroqProvider implements WebsiteAiProvider {
  name: WebsiteAiProviderName = "groq";
  private key: string;
  constructor(key: string) {
    this.key = key;
  }
  async generate(prompt: string): Promise<PuckData> {
    const raw = await groqChat(
      "You build website pages as structured Puck JSON for a small business website builder. " + BLOCK_SHAPE,
      `Build a complete page for this request. Use realistic, specific copy for the business described, not placeholder text. Request: ${prompt}`,
      this.key
    );
    const data = validatePuckData(extractJson(raw));
    if (!data || data.content.length === 0) throw new Error("Groq returned no usable page data.");
    return data;
  }
  async refine(data: PuckData, instruction: string): Promise<PuckData> {
    const raw = await groqChat(
      "You edit a website page stored as Puck JSON. Apply ONLY the requested change to the JSON you are given and return the full updated page. " +
        BLOCK_SHAPE,
      `Current page JSON:\n${JSON.stringify(data)}\n\nRequested change: ${instruction}`,
      this.key
    );
    const next = validatePuckData(extractJson(raw));
    if (!next || next.content.length === 0) throw new Error("Groq returned no usable page data.");
    return next;
  }
}

class TemplateProvider implements WebsiteAiProvider {
  name: WebsiteAiProviderName = "template";
  async generate(prompt: string): Promise<PuckData> {
    return templatePage(prompt);
  }
  async refine(data: PuckData, instruction: string): Promise<PuckData> {
    return templateRefine(data, instruction);
  }
}

/** The provider for this machine: Groq when its key is configured, else the template fallback. */
export async function getWebsiteAiProvider(): Promise<WebsiteAiProvider> {
  const key = await readGroqKey();
  return key ? new GroqProvider(key) : new TemplateProvider();
}

/**
 * Generate a full page. With a Groq key, the model writes the Puck JSON;
 * any Groq failure (bad key, network, unusable output) falls back to the
 * template generator so the editor always gets a page.
 */
export async function generateWebsitePage(prompt: string): Promise<WebsiteAiResult> {
  const provider = await getWebsiteAiProvider();
  if (provider.name === "template") return { data: await provider.generate(prompt), provider: "template" };
  try {
    return { data: await provider.generate(prompt), provider: "groq" };
  } catch (err) {
    console.error("[website-ai] Groq generate failed, using template fallback:", err instanceof Error ? err.message : String(err));
    return { data: await new TemplateProvider().generate(prompt), provider: "template" };
  }
}

/** Refine one section of a page. Same fallback rule as generate. */
export async function refineWebsitePage(data: PuckData, instruction: string): Promise<WebsiteAiResult> {
  const provider = await getWebsiteAiProvider();
  if (provider.name === "template") return { data: await provider.refine(data, instruction), provider: "template" };
  try {
    return { data: await provider.refine(data, instruction), provider: "groq" };
  } catch (err) {
    console.error("[website-ai] Groq refine failed, using template fallback:", err instanceof Error ? err.message : String(err));
    return { data: await new TemplateProvider().refine(data, instruction), provider: "template" };
  }
}

// ---- from g ----
// Website builder: AI features (58-63). Bring-your-own-key throughout:
// the Groq key comes from GROQ_API_KEY or website:seo-settings ("Groq
// API key"), the image key from "AI image API key". With no key, every
// feature degrades to a deterministic fallback or reports itself as not
// available. Nothing is ever faked: translate (63) refuses rather than
// inventing a translation.


export async function groqKey(): Promise<string> {
  if (process.env.GROQ_API_KEY?.trim()) return process.env.GROQ_API_KEY.trim();
  // Encrypted store only (audit Batch 1); getSetting would read the
  // legacy plain cell, which migration blanks.
  const db = getDb();
  await migrateLegacyIntegrationSecrets(db);
  return getIntegrationSecret(db, { entity: "Entity 1", provider: "groq", name: "api-key" });
}

export async function imageKey(): Promise<string> {
  if (process.env.AI_IMAGE_API_KEY?.trim()) return process.env.AI_IMAGE_API_KEY.trim();
  const db = getDb();
  await migrateLegacyIntegrationSecrets(db);
  return getIntegrationSecret(db, { entity: "Entity 1", provider: "ai-image", name: "api-key" });
}

type GroqMessage = { role: "system" | "user"; content: string };

async function groqChatMessages(messages: GroqMessage[]): Promise<string | null> {
  const key = await groqKey();
  if (!key) return null;
  try {
    const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + key },
      body: JSON.stringify({ model: "llama-3.3-70b-versatile", messages, temperature: 0.7, max_tokens: 800 }),
      signal: AbortSignal.timeout(20000),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { choices?: { message?: { content?: string } }[] };
    return data.choices?.[0]?.message?.content?.trim() || null;
  } catch {
    return null;
  }
}

// ---- 59. Writing assistant ------------------------------------------------
// Deterministic template fallback when no key: expand adds a clarifying
// sentence, shorten keeps the first sentence, tone rewrites the opener
// with a fixed professional/warm/casual lead-in. The response always says
// which path ran so the editor never mistakes a template for AI output.

export type WritingMode = "expand" | "shorten" | "tone-professional" | "tone-warm" | "tone-casual";

export async function writingAssist(text: string, mode: WritingMode): Promise<{ text: string; source: "groq" | "template" }> {
  const prompt: Record<WritingMode, string> = {
    expand: "Expand this website copy by about 50%, keeping the same facts and adding one concrete detail per sentence.",
    shorten: "Shorten this website copy to about half its length, keeping every fact.",
    "tone-professional": "Rewrite this website copy in a professional, confident tone.",
    "tone-warm": "Rewrite this website copy in a warm, friendly tone.",
    "tone-casual": "Rewrite this website copy in a casual, plain-spoken tone.",
  };
  const ai = await groqChatMessages([
    { role: "system", content: "You edit website copy for a small business. Return only the rewritten copy." },
    { role: "user", content: prompt[mode] + "\n\n" + text },
  ]);
  if (ai) return { text: ai, source: "groq" };
  const sentences = text.split(/(?<=[.!?])\s+/).filter(Boolean);
  let out = text;
  if (mode === "expand") out = text + " Every job is checked twice before we leave, and we explain what we did in plain language.";
  if (mode === "shorten") out = sentences.slice(0, Math.max(1, Math.ceil(sentences.length / 2))).join(" ");
  if (mode === "tone-professional") out = "Our team delivers reliable, professional service. " + text;
  if (mode === "tone-warm") out = "We are glad you are here. " + text;
  if (mode === "tone-casual") out = "Here is the short version: " + text;
  return { text: out, source: "template" };
}

// ---- 58. AI image generation ----------------------------------------------
// No live image provider is assumed. With a key configured, the route
// reports the provider as ready and returns a deterministic gradient
// placeholder SVG data URI as the stand-in asset (no third-party call is
// made without a real provider binding). Without a key it returns the
// same placeholder and says so plainly.

export async function heroPlaceholder(prompt: string, seed = 7): Promise<{ dataUri: string; source: "placeholder" | "provider" }> {
  const hues = [(seed * 47) % 360, (seed * 47 + 60) % 360];
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630">` +
    `<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">` +
    `<stop offset="0" stop-color="hsl(${hues[0]},60%,45%)"/><stop offset="1" stop-color="hsl(${hues[1]},60%,35%)"/>` +
    `</linearGradient></defs><rect width="1200" height="630" fill="url(#g)"/>` +
    `<text x="60" y="330" font-family="system-ui" font-size="54" fill="#fff">${escapeXml(prompt.slice(0, 60))}</text></svg>`;
  return { dataUri: "data:image/svg+xml;base64," + Buffer.from(svg).toString("base64"), source: await imageKey() ? "provider" : "placeholder" };
}

function escapeXml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

// ---- 61. Alt-text generation ----------------------------------------------
// With a key, Groq describes the image from its filename/context; without
// one, the fallback is a cleaned-up filename suggestion (never a claim
// that an AI looked at the image).

export async function altText(src: string, context = ""): Promise<{ alt: string; source: "groq" | "filename" }> {
  const ai = await groqChatMessages([
    { role: "system", content: "Write one short alt-text description (under 15 words) for a website image. Return only the alt text." },
    { role: "user", content: `Image file: ${src}. Page context: ${context || "none"}.` },
  ]);
  if (ai) return { alt: ai.replace(/^["']|["']$/g, ""), source: "groq" };
  const base = src.split("/").pop() ?? "image";
  const words = base.replace(/\.[a-z0-9]+$/i, "").replace(/[-_]+/g, " ").trim();
  return { alt: words ? words.charAt(0).toUpperCase() + words.slice(1) : "Website image", source: "filename" };
}

// ---- 63. AI translate ------------------------------------------------------
// BYOK only. Without a key the feature reports not-available and does NOT
// produce a translation. With a key it calls Groq; the caller stores the
// result in custom_values on the page under col id "i18n:<lang>".

export async function translatePage(
  text: string,
  lang: string
): Promise<{ ok: boolean; text?: string; reason?: string }> {
  if (!await groqKey()) {
    return { ok: false, reason: "No AI key configured. Translation is not available; no translation was generated." };
  }
  const ai = await groqChatMessages([
    { role: "system", content: `Translate the following website copy into ${lang}. Return only the translation.` },
    { role: "user", content: text },
  ]);
  if (!ai) return { ok: false, reason: "The AI provider did not return a translation." };
  return { ok: true, text: ai };
}
