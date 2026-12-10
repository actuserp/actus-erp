// Readability + SEO analysis in plain language (V3, Yoast-style).
// Pure functions with no imports, so the same analysis runs on the
// server (seo.ts) and in the browser (PostSeoPanel client component).
// Scores are 0-100. Cornerstone pages are judged strictly: a check that
// would be a warning on a normal page fails on a cornerstone page.

export type SeoAnalysisInput = {
  /** The page/post title as shown on the site. */
  title: string;
  /** The SEO title (what Google shows), or "" to fall back to title. */
  seoTitle: string;
  /** The meta description, or "". */
  metaDescription: string;
  /** Focus keyphrase, or "". */
  keyphrase: string;
  /** Plain text of the page body (first paragraph matters most). */
  bodyText: string;
  /** Heading texts in order, e.g. ["Intro", "Pricing"]. H1 is headings[0]. */
  headings: string[];
  /** Images on the page with their alt text ("" when missing). */
  images: { src: string; alt: string }[];
  /** Cornerstone content: the analysis is stricter. */
  cornerstone: boolean;
};

export type SeoCheck = {
  id: string;
  label: string;
  /** "pass" | "warn" | "fail" */
  status: "pass" | "warn" | "fail";
  detail: string;
};

export type SeoAnalysis = {
  score: number;
  checks: SeoCheck[];
};

/** Display strings for the live snippet preview, with the same
 *  fallbacks the preview renders: an untitled page, and the note that
 *  Google picks the snippet when no meta description is set. Pure, so
 *  the preview component and its tests share exactly this logic. */
export function snippetPreviewModel(input: {
  title: string;
  url: string;
  description: string;
  siteName: string;
}): { title: string; url: string; description: string; siteName: string } {
  return {
    title: input.title.trim() || "Untitled page",
    url: input.url.trim(),
    description:
      input.description.trim() ||
      "No meta description set yet. Google will pick text from the page instead.",
    siteName: input.siteName.trim(),
  };
}

function firstParagraph(bodyText: string): string {
  const para = bodyText.split(/\n\s*\n/)[0] ?? bodyText;
  return para.trim();
}

function sentences(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function words(text: string): string[] {
  return text.split(/\s+/).filter(Boolean);
}

function containsPhrase(haystack: string, phrase: string): boolean {
  const h = haystack.toLowerCase();
  const p = phrase.trim().toLowerCase();
  return p !== "" && h.includes(p);
}

/** Plain-language readability + SEO analysis with a 0-100 score. */
export function analyzeSeo(input: SeoAnalysisInput): SeoAnalysis {
  const checks: SeoCheck[] = [];
  const kp = input.keyphrase.trim();
  const title = (input.seoTitle || input.title).trim();
  const desc = input.metaDescription.trim();
  const body = input.bodyText.trim();
  const first = firstParagraph(body);
  const strict = input.cornerstone;

  // Keyphrase in the SEO title.
  if (!kp) {
    checks.push({ id: "keyphrase-set", label: "Focus keyphrase", status: "warn", detail: "No focus keyphrase set yet. Pick the phrase people search for." });
  } else if (containsPhrase(title, kp)) {
    checks.push({ id: "keyphrase-title", label: "Keyphrase in title", status: "pass", detail: `The SEO title contains "${kp}".` });
  } else {
    checks.push({ id: "keyphrase-title", label: "Keyphrase in title", status: "fail", detail: `The SEO title does not contain "${kp}". Put it near the start of the title.` });
  }

  // Keyphrase in the first paragraph.
  if (!kp) {
    checks.push({ id: "keyphrase-first-para", label: "Keyphrase in first paragraph", status: "warn", detail: "Set a focus keyphrase to check this." });
  } else if (containsPhrase(first, kp)) {
    checks.push({ id: "keyphrase-first-para", label: "Keyphrase in first paragraph", status: "pass", detail: "The first paragraph mentions the keyphrase." });
  } else {
    checks.push({ id: "keyphrase-first-para", label: "Keyphrase in first paragraph", status: strict ? "fail" : "warn", detail: `The first paragraph does not mention "${kp}". Say what the page is about in the first sentences.` });
  }

  // SEO title length (Google shows roughly 50-60 characters).
  if (title.length === 0) {
    checks.push({ id: "title-length", label: "SEO title length", status: "fail", detail: "There is no title for Google to show." });
  } else if (title.length >= 30 && title.length <= 60) {
    checks.push({ id: "title-length", label: "SEO title length", status: "pass", detail: `Title is ${title.length} characters, inside the 30 to 60 range Google shows fully.` });
  } else if (title.length < 30) {
    checks.push({ id: "title-length", label: "SEO title length", status: "warn", detail: `Title is ${title.length} characters, shorter than the 30 to 60 range. A longer, clearer title usually earns the click.` });
  } else {
    checks.push({ id: "title-length", label: "SEO title length", status: "warn", detail: `Title is ${title.length} characters, longer than the 60 Google shows. The end will be cut off.` });
  }

  // Meta description length (Google shows roughly 120-160 characters).
  if (desc.length === 0) {
    checks.push({ id: "meta-length", label: "Meta description length", status: strict ? "fail" : "warn", detail: "No meta description set. Google will pick text from the page instead." });
  } else if (desc.length >= 120 && desc.length <= 160) {
    checks.push({ id: "meta-length", label: "Meta description length", status: "pass", detail: `Meta description is ${desc.length} characters, inside the 120 to 160 range Google shows fully.` });
  } else if (desc.length < 120) {
    checks.push({ id: "meta-length", label: "Meta description length", status: "warn", detail: `Meta description is ${desc.length} characters, shorter than the 120 to 160 range. Say what the visitor gets.` });
  } else {
    checks.push({ id: "meta-length", label: "Meta description length", status: "warn", detail: `Meta description is ${desc.length} characters, longer than the 160 Google shows. The end will be cut off.` });
  }

  // Keyphrase in the meta description.
  if (kp && desc) {
    checks.push(
      containsPhrase(desc, kp)
        ? { id: "keyphrase-meta", label: "Keyphrase in meta description", status: "pass", detail: "The meta description mentions the keyphrase." }
        : { id: "keyphrase-meta", label: "Keyphrase in meta description", status: "warn", detail: `The meta description does not mention "${kp}".` }
    );
  }

  // Image alt text.
  if (input.images.length === 0) {
    checks.push({ id: "image-alt", label: "Image alt text", status: "warn", detail: "No images on this page to check." });
  } else {
    const missing = input.images.filter((i) => !i.alt.trim()).length;
    checks.push(
      missing === 0
        ? { id: "image-alt", label: "Image alt text", status: "pass", detail: `All ${input.images.length} image${input.images.length === 1 ? " has" : "s have"} alt text.` }
        : { id: "image-alt", label: "Image alt text", status: strict ? "fail" : "warn", detail: `${missing} of ${input.images.length} images are missing alt text. Describe each image in a few words.` }
    );
  }

  // Heading structure: one H1, then subheadings.
  if (input.headings.length === 0) {
    checks.push({ id: "headings", label: "Heading structure", status: "warn", detail: "No headings on this page. Headings break the page into sections people can scan." });
  } else {
    const h1HasKp = kp ? containsPhrase(input.headings[0], kp) : true;
    checks.push(
      h1HasKp
        ? { id: "headings", label: "Heading structure", status: "pass", detail: `Page has ${input.headings.length} heading${input.headings.length === 1 ? "" : "s"}, starting with the main heading.` }
        : { id: "headings", label: "Heading structure", status: "warn", detail: `The main heading does not mention "${kp}".` }
    );
  }

  // Sentence length: long sentences are hard to read.
  const sents = sentences(body);
  if (sents.length === 0) {
    checks.push({ id: "sentence-length", label: "Sentence length", status: "warn", detail: "No page text to check yet." });
  } else {
    const long = sents.filter((s) => words(s).length > 25).length;
    const pct = Math.round((long / sents.length) * 100);
    if (pct <= 25) {
      checks.push({ id: "sentence-length", label: "Sentence length", status: "pass", detail: `${pct}% of sentences are longer than 25 words. Short sentences read better.` });
    } else {
      checks.push({ id: "sentence-length", label: "Sentence length", status: strict ? "fail" : "warn", detail: `${pct}% of sentences are longer than 25 words. Break long sentences in two.` });
    }
  }

  // Body length: cornerstone pages need real depth.
  const wordCount = words(body).length;
  if (wordCount === 0) {
    checks.push({ id: "body-length", label: "Page length", status: "warn", detail: "No page text yet." });
  } else if (strict ? wordCount >= 600 : wordCount >= 300) {
    checks.push({ id: "body-length", label: "Page length", status: "pass", detail: `Page has about ${wordCount} words${strict ? ", enough for a cornerstone page" : ""}.` });
  } else {
    checks.push({ id: "body-length", label: "Page length", status: strict ? "fail" : "warn", detail: `Page has about ${wordCount} words. ${strict ? "Cornerstone pages should have at least 600 words." : "Aim for at least 300 words."}` });
  }

  const score = Math.round(
    (checks.reduce((sum, c) => sum + (c.status === "pass" ? 1 : c.status === "warn" ? 0.5 : 0), 0) / checks.length) * 100
  );
  return { score, checks };
}
