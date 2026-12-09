// Puck config for the Actus website builder (V1): the block library.
// Small and opinionated on purpose: Hero, Features, Pricing, Testimonials,
// FAQ, Gallery, Contact form, Footer, plus a dynamic Jobs block that
// renders live open roles from hr:job-postings (the hiring module's job
// postings database; hr:hiring-and-applicants holds candidates, not jobs).
// The AI composes only from these blocks, and the editor edits their props.
//
// Renders use inline styles so a block looks the same in the editor, in a
// preview, and on a published page, with no dependency on crm.css.
// Jobs data reaches the JobsList render through WebsiteJobsContext: the
// editor shell (and later the public page render) wraps Puck in
// <WebsiteJobsProvider jobs={...}>. With no provider the block renders
// its empty state, never a crash.

"use client";

import { createContext, useContext, type ReactNode } from "react";
import { Render, type Config, type Data, type Viewports } from "@measured/puck";
import type { PuckData } from "@/lib/website/puck-data";

export type WebsiteJob = {
  id: string;
  title: string;
  department: string;
  location: string;
  status: string;
  posted: string;
  description: string;
};

export const WebsiteJobsContext = createContext<WebsiteJob[]>([]);

export function WebsiteJobsProvider({ jobs, children }: { jobs: WebsiteJob[]; children: ReactNode }) {
  return <WebsiteJobsContext.Provider value={jobs}>{children}</WebsiteJobsContext.Provider>;
}

export function useWebsiteJobs(): WebsiteJob[] {
  return useContext(WebsiteJobsContext);
}

// Device previews for the editor shell. Puck switches the canvas width
// to the selected viewport; the values are the standard breakpoints.
export const WEBSITE_VIEWPORTS: Viewports = [
  { width: 1280, label: "Desktop", icon: "Monitor" },
  { width: 768, label: "Tablet", icon: "Tablet" },
  { width: 375, label: "Mobile", icon: "Smartphone" },
];

const section: React.CSSProperties = {
  padding: "56px 24px",
  maxWidth: 960,
  margin: "0 auto",
  fontFamily: "system-ui, -apple-system, sans-serif",
  color: "#1a1d21",
};

function SectionHeading({ heading, subheading }: { heading?: string; subheading?: string }) {
  return (
    <>
      {heading ? <h2 style={{ fontSize: 28, margin: "0 0 8px", lineHeight: 1.2 }}>{heading}</h2> : null}
      {subheading ? <p style={{ fontSize: 16, color: "#5a6068", margin: "0 0 28px", lineHeight: 1.5 }}>{subheading}</p> : null}
    </>
  );
}

export const puckConfig: Config = {
  root: {
    fields: {
      title: { type: "text", label: "Page title" },
    },
    render: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  },
  components: {
    Hero: {
      fields: {
        heading: { type: "text", label: "Heading" },
        subheading: { type: "textarea", label: "Subheading" },
        ctaLabel: { type: "text", label: "Button label" },
        ctaHref: { type: "text", label: "Button link" },
        align: {
          type: "select",
          label: "Alignment",
          options: [
            { label: "Left", value: "left" },
            { label: "Center", value: "center" },
          ],
        },
        background: {
          type: "select",
          label: "Background",
          options: [
            { label: "Light", value: "light" },
            { label: "Dark", value: "dark" },
          ],
        },
      },
      defaultProps: {
        heading: "A headline worth reading",
        subheading: "One clear sentence about what you do and who it is for.",
        ctaLabel: "Get in touch",
        ctaHref: "#contact",
        align: "left",
        background: "dark",
      },
      render: ({ heading, subheading, ctaLabel, ctaHref, align, background }) => {
        const dark = background === "dark";
        return (
          <div
            style={{
              background: dark ? "#1a2b3c" : "#f4f6f8",
              color: dark ? "#ffffff" : "#1a1d21",
              padding: "72px 24px",
              textAlign: align === "center" ? "center" : "left",
            }}
          >
            <div style={{ maxWidth: 960, margin: "0 auto" }}>
              <h1 style={{ fontSize: 40, lineHeight: 1.15, margin: "0 0 16px" }}>{heading}</h1>
              {subheading ? (
                <p style={{ fontSize: 18, lineHeight: 1.5, margin: "0 0 28px", color: dark ? "#c8d3dd" : "#5a6068", maxWidth: 640 }}>
                  {subheading}
                </p>
              ) : null}
              {ctaLabel ? (
                <a
                  href={ctaHref || "#"}
                  style={{
                    display: "inline-block",
                    background: "#2563eb",
                    color: "#fff",
                    padding: "12px 24px",
                    borderRadius: 8,
                    textDecoration: "none",
                    fontWeight: 600,
                  }}
                >
                  {ctaLabel}
                </a>
              ) : null}
            </div>
          </div>
        );
      },
    },
    Features: {
      fields: {
        heading: { type: "text", label: "Heading" },
        subheading: { type: "textarea", label: "Subheading" },
        items: {
          type: "array",
          label: "Features",
          arrayFields: {
            title: { type: "text", label: "Title" },
            text: { type: "textarea", label: "Text" },
          },
          defaultItemProps: { title: "New feature", text: "What it does for the customer." },
          getItemSummary: (item) => item.title || "Feature",
        },
      },
      defaultProps: {
        heading: "What we do",
        subheading: "",
        items: [
          { title: "First service", text: "What it does for the customer." },
          { title: "Second service", text: "What it does for the customer." },
          { title: "Third service", text: "What it does for the customer." },
        ],
      },
      render: ({ heading, subheading, items }) => (
        <div style={section}>
          <SectionHeading heading={heading} subheading={subheading} />
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 20 }}>
            {(items || []).map((item: { title: string; text: string }, i: number) => (
              <div key={i} style={{ border: "1px solid #e3e6e9", borderRadius: 10, padding: 20 }}>
                <h3 style={{ fontSize: 17, margin: "0 0 8px" }}>{item.title}</h3>
                <p style={{ fontSize: 15, color: "#5a6068", margin: 0, lineHeight: 1.5 }}>{item.text}</p>
              </div>
            ))}
          </div>
        </div>
      ),
    },
    Pricing: {
      fields: {
        heading: { type: "text", label: "Heading" },
        subheading: { type: "textarea", label: "Subheading" },
        plans: {
          type: "array",
          label: "Plans",
          arrayFields: {
            name: { type: "text", label: "Name" },
            price: { type: "text", label: "Price" },
            period: { type: "text", label: "Per" },
            features: { type: "textarea", label: "Features (one per line)" },
            highlighted: { type: "radio", label: "Highlighted", options: [
              { label: "Yes", value: true },
              { label: "No", value: false },
            ] },
          },
          defaultItemProps: { name: "Plan", price: "$0", period: "", features: "First feature", highlighted: false },
          getItemSummary: (item) => `${item.name || "Plan"} ${item.price || ""}`,
        },
      },
      defaultProps: {
        heading: "Pricing",
        subheading: "",
        plans: [
          { name: "Starter", price: "$0", period: "", features: "First feature", highlighted: false },
          { name: "Standard", price: "$0", period: "", features: "First feature", highlighted: true },
        ],
      },
      render: ({ heading, subheading, plans }) => (
        <div style={section}>
          <SectionHeading heading={heading} subheading={subheading} />
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 20 }}>
            {(plans || []).map((plan: { name: string; price: string; period: string; features: string | string[]; highlighted: boolean }, i: number) => {
              const features = Array.isArray(plan.features)
                ? plan.features
                : String(plan.features || "").split("\n").map((s) => s.trim()).filter(Boolean);
              return (
                <div
                  key={i}
                  style={{
                    border: plan.highlighted ? "2px solid #2563eb" : "1px solid #e3e6e9",
                    borderRadius: 10,
                    padding: 20,
                  }}
                >
                  <h3 style={{ fontSize: 17, margin: "0 0 4px" }}>{plan.name}</h3>
                  <p style={{ fontSize: 28, fontWeight: 700, margin: "0 0 4px" }}>
                    {plan.price}
                    {plan.period ? <span style={{ fontSize: 14, fontWeight: 400, color: "#5a6068" }}> {plan.period}</span> : null}
                  </p>
                  <ul style={{ margin: "12px 0 0", paddingLeft: 18, fontSize: 14, color: "#5a6068", lineHeight: 1.7 }}>
                    {features.map((f, j) => (
                      <li key={j}>{f}</li>
                    ))}
                  </ul>
                </div>
              );
            })}
          </div>
        </div>
      ),
    },
    Testimonials: {
      fields: {
        heading: { type: "text", label: "Heading" },
        items: {
          type: "array",
          label: "Testimonials",
          arrayFields: {
            quote: { type: "textarea", label: "Quote" },
            author: { type: "text", label: "Author" },
            role: { type: "text", label: "Role" },
          },
          defaultItemProps: { quote: "What they said.", author: "Customer", role: "" },
          getItemSummary: (item) => item.author || "Testimonial",
        },
      },
      defaultProps: {
        heading: "What customers say",
        items: [{ quote: "Add your first testimonial here.", author: "Customer", role: "" }],
      },
      render: ({ heading, items }) => (
        <div style={{ ...section, background: "#f4f6f8" }}>
          <SectionHeading heading={heading} />
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))", gap: 20 }}>
            {(items || []).map((item: { quote: string; author: string; role: string }, i: number) => (
              <figure key={i} style={{ margin: 0, background: "#fff", border: "1px solid #e3e6e9", borderRadius: 10, padding: 20 }}>
                <blockquote style={{ margin: "0 0 12px", fontSize: 16, lineHeight: 1.55 }}>&ldquo;{item.quote}&rdquo;</blockquote>
                <figcaption style={{ fontSize: 14, color: "#5a6068" }}>
                  <strong style={{ color: "#1a1d21" }}>{item.author}</strong>
                  {item.role ? `, ${item.role}` : ""}
                </figcaption>
              </figure>
            ))}
          </div>
        </div>
      ),
    },
    Faq: {
      fields: {
        heading: { type: "text", label: "Heading" },
        items: {
          type: "array",
          label: "Questions",
          arrayFields: {
            question: { type: "text", label: "Question" },
            answer: { type: "textarea", label: "Answer" },
          },
          defaultItemProps: { question: "A question customers ask?", answer: "The answer." },
          getItemSummary: (item) => item.question || "Question",
        },
      },
      defaultProps: {
        heading: "Common questions",
        items: [{ question: "How quickly can you come out?", answer: "Same day for emergencies." }],
      },
      render: ({ heading, items }) => (
        <div style={section}>
          <SectionHeading heading={heading} />
          {(items || []).map((item: { question: string; answer: string }, i: number) => (
            <details key={i} style={{ borderBottom: "1px solid #e3e6e9", padding: "14px 0" }}>
              <summary style={{ fontSize: 16, fontWeight: 600, cursor: "pointer" }}>{item.question}</summary>
              <p style={{ fontSize: 15, color: "#5a6068", lineHeight: 1.6, margin: "8px 0 0" }}>{item.answer}</p>
            </details>
          ))}
        </div>
      ),
    },
    Gallery: {
      fields: {
        heading: { type: "text", label: "Heading" },
        images: {
          type: "array",
          label: "Images",
          arrayFields: {
            src: { type: "text", label: "Image URL" },
            alt: { type: "text", label: "Alt text" },
          },
          defaultItemProps: { src: "https://picsum.photos/seed/actus/800/600", alt: "Photo" },
          getItemSummary: (item) => item.alt || item.src || "Image",
        },
      },
      defaultProps: {
        heading: "Gallery",
        images: [
          { src: "https://picsum.photos/seed/actus-1/800/600", alt: "Photo 1" },
          { src: "https://picsum.photos/seed/actus-2/800/600", alt: "Photo 2" },
          { src: "https://picsum.photos/seed/actus-3/800/600", alt: "Photo 3" },
        ],
      },
      render: ({ heading, images }) => (
        <div style={section}>
          <SectionHeading heading={heading} />
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 12 }}>
            {(images || []).map((img: { src: string; alt: string }, i: number) => (
              // eslint-disable-next-line @next/next/no-img-element
              <img key={i} src={img.src} alt={img.alt || ""} style={{ width: "100%", height: 180, objectFit: "cover", borderRadius: 8 }} />
            ))}
          </div>
        </div>
      ),
    },
    ContactForm: {
      fields: {
        heading: { type: "text", label: "Heading" },
        subheading: { type: "textarea", label: "Subheading" },
        buttonLabel: { type: "text", label: "Button label" },
      },
      defaultProps: {
        heading: "Get in touch",
        subheading: "Tell us what you need and we will call you back within one working day.",
        buttonLabel: "Send message",
      },
      render: ({ heading, subheading, buttonLabel }) => (
        <div style={section} id="contact">
          <SectionHeading heading={heading} subheading={subheading} />
          <form
            onSubmit={(e) => e.preventDefault()}
            style={{ display: "grid", gap: 12, maxWidth: 520 }}
          >
            <input required placeholder="Your name" aria-label="Your name" style={{ padding: "10px 12px", border: "1px solid #c9ced4", borderRadius: 8, fontSize: 15 }} />
            <input required type="email" placeholder="Email" aria-label="Email" style={{ padding: "10px 12px", border: "1px solid #c9ced4", borderRadius: 8, fontSize: 15 }} />
            <textarea required placeholder="How can we help?" aria-label="Message" rows={4} style={{ padding: "10px 12px", border: "1px solid #c9ced4", borderRadius: 8, fontSize: 15 }} />
            <button type="submit" style={{ background: "#2563eb", color: "#fff", border: "none", padding: "12px 24px", borderRadius: 8, fontWeight: 600, cursor: "pointer", justifySelf: "start" }}>
              {buttonLabel || "Send message"}
            </button>
            <p style={{ fontSize: 13, color: "#5a6068", margin: 0 }}>
              Form submissions are stored in Actus in a later release; for now this form is a preview.
            </p>
          </form>
        </div>
      ),
    },
    Footer: {
      fields: {
        businessName: { type: "text", label: "Business name" },
        tagline: { type: "text", label: "Tagline" },
        phone: { type: "text", label: "Phone" },
        email: { type: "text", label: "Email" },
      },
      defaultProps: {
        businessName: "Business",
        tagline: "",
        phone: "",
        email: "",
      },
      render: ({ businessName, tagline, phone, email }) => (
        <footer style={{ background: "#1a2b3c", color: "#c8d3dd", padding: "40px 24px" }}>
          <div style={{ maxWidth: 960, margin: "0 auto" }}>
            <p style={{ color: "#fff", fontWeight: 700, fontSize: 18, margin: "0 0 4px" }}>{businessName}</p>
            {tagline ? <p style={{ margin: "0 0 12px" }}>{tagline}</p> : null}
            <p style={{ margin: 0, fontSize: 14 }}>
              {[phone, email].filter(Boolean).join("  ·  ")}
            </p>
          </div>
        </footer>
      ),
    },
    JobsList: {
      fields: {
        heading: { type: "text", label: "Heading" },
        subheading: { type: "textarea", label: "Subheading" },
        showClosed: {
          type: "radio",
          label: "Show closed roles",
          options: [
            { label: "Open roles only", value: false },
            { label: "Include closed", value: true },
          ],
        },
      },
      defaultProps: {
        heading: "Open roles",
        subheading: "Join the team. Every role below is live from the hiring database.",
        showClosed: false,
      },
      render: ({ heading, subheading, showClosed }) => {
        const jobs = useWebsiteJobs();
        const visible = jobs.filter((j) => showClosed || j.status === "Open");
        return (
          <div style={section}>
            <SectionHeading heading={heading} subheading={subheading} />
            {visible.length === 0 ? (
              <p style={{ color: "#5a6068" }}>No open roles right now. Check back soon.</p>
            ) : (
              <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 12 }}>
                {visible.map((job) => (
                  <li key={job.id} style={{ border: "1px solid #e3e6e9", borderRadius: 10, padding: 18 }}>
                    <div style={{ display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
                      <strong style={{ fontSize: 17 }}>{job.title}</strong>
                      <span style={{ fontSize: 13, color: "#5a6068" }}>
                        {job.department} · {job.location}
                        {job.status !== "Open" ? ` · ${job.status}` : ""}
                      </span>
                    </div>
                    {job.description ? (
                      <p style={{ fontSize: 15, color: "#5a6068", lineHeight: 1.55, margin: "8px 0 0" }}>{job.description}</p>
                    ) : null}
                    {job.posted ? (
                      <p style={{ fontSize: 13, color: "#8a9199", margin: "8px 0 0" }}>Posted {job.posted}</p>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </div>
        );
      },
    },
  },
};

/**
 * Static render of a page (preview / published page). Wrap the caller in
 * <WebsiteJobsProvider jobs={...}> for a live JobsList; without it the
 * block renders its empty state. Other builders import this, not Puck
 * internals, to render a stored page body.
 */
export function WebsitePageView({ data, jobs }: { data: PuckData; jobs?: WebsiteJob[] }) {
  const inner = <Render config={puckConfig} data={data as unknown as Data} />;
  if (!jobs) return inner;
  return <WebsiteJobsProvider jobs={jobs}>{inner}</WebsiteJobsProvider>;
}
