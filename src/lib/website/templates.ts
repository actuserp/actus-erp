// Website builder: starter site templates (feature 33).
// One-click import: each template is Puck JSON stored in code (not seed
// rows), with pages the importer creates in website:pages plus the Puck
// data stored per page. Fictional sample businesses only.

import type { PuckData } from "./types";

export type StarterTemplate = {
  id: string;
  name: string;
  blurb: string;
  siteName: string;
  entity: string;
  domain: string;
  tokens: { primary: string; secondary: string };
  pages: { title: string; slug: string; type: string; puck: PuckData }[];
};

function hero(heading: string, sub: string, cta: string): { type: string; props: Record<string, unknown> } {
  return { type: "Hero", props: { heading, subheading: sub, ctaText: cta, ctaHref: "/contact" } };
}

function textBlock(text: string): { type: string; props: Record<string, unknown> } {
  return { type: "Text", props: { text } };
}

export const STARTER_TEMPLATES: StarterTemplate[] = [
  {
    id: "plumber",
    name: "Plumber",
    blurb: "Local plumbing company: services, emergency call-out, booking.",
    siteName: "Main site",
    entity: "Entity 1",
    domain: "acme-plumbing.example.com",
    tokens: { primary: "#0e7490", secondary: "#f59e0b" },
    pages: [
      {
        title: "Home",
        slug: "/",
        type: "Page",
        puck: { root: { props: {} }, zones: {},
          content: [
            hero("Plumbing done right, the first time.", "Licensed, insured, and on time. Serving Fort Mill and the surrounding area.", "Book a visit"),
            textBlock("From drain cleaning to water heaters, our licensed plumbers fix it fast and explain it plainly."),
            { type: "Booking", props: { service: "Plumbing repair" } },
            { type: "ClickToCall", props: { phone: "(803) 555-0142", whatsapp: "18035550142" } },
          ],
        },
      },
      {
        title: "Services",
        slug: "/services",
        type: "Page",
        puck: { root: { props: {} }, zones: {},
          content: [
            hero("Our services", "Drains, water heaters, leaks, and remodels.", "Get a quote"),
            { type: "BeforeAfter", props: { beforeLabel: "Before", afterLabel: "After", beforeImage: "", afterImage: "" } },
            { type: "QuoteRequest", props: { service: "Plumbing" } },
          ],
        },
      },
      {
        title: "About",
        slug: "/about",
        type: "Page",
        puck: { root: { props: {} }, zones: {},
          content: [
            hero("A family plumbing shop", "Three generations of plumbers, one promise: honest work.", "Meet the team"),
            textBlock("We started in 1987 with one truck and a toolbox. Today we run five trucks and the same rule: fix it like it was our own house."),
          ],
        },
      },
      {
        title: "Contact",
        slug: "/contact",
        type: "Page",
        puck: { root: { props: {} }, zones: {},
          content: [
            hero("Get in touch", "Call, message, or book online. Emergency line answered 24/7.", "Call now"),
            { type: "ClickToCall", props: { phone: "(803) 555-0142", whatsapp: "18035550142" } },
          ],
        },
      },
    ],
  },
  {
    id: "consultant",
    name: "Consultant",
    blurb: "Business process consultant: services, case studies, intro call.",
    siteName: "Consulting site",
    entity: "Entity 2",
    domain: "northwind-consulting.example.com",
    tokens: { primary: "#1d4ed8", secondary: "#0f766e" },
    pages: [
      {
        title: "Home",
        slug: "/",
        type: "Page",
        puck: { root: { props: {} }, zones: {},
          content: [
            hero("Your operations, mapped and fixed.", "We find the bottleneck, fix the process, and hand you the playbook.", "Book an intro call"),
            { type: "Countdown", props: { label: "Next free diagnostic slot closes in", targetDate: "2026-12-15T17:00:00" } },
            { type: "QuoteRequest", props: { service: "Process diagnostic" } },
          ],
        },
      },
      {
        title: "Services",
        slug: "/services",
        type: "Page",
        puck: { root: { props: {} }, zones: {},
          content: [
            hero("What we do", "Diagnostics, process builds, and team training.", "Book an intro call"),
            { type: "Tabs", props: { tabs: [
              { label: "Diagnostic", content: "A two-week look at how work actually flows, with a written report." },
              { label: "Build", content: "We rebuild the broken process with your team, in your tools." },
              { label: "Train", content: "Your team learns the new process with SOPs and checklists." },
            ] } },
          ],
        },
      },
      {
        title: "Case studies",
        slug: "/case-studies",
        type: "Page",
        puck: { root: { props: {} }, zones: {},
          content: [
            hero("Results, not slide decks", "Real engagements, real numbers.", "Start yours"),
            { type: "SortableTable", props: { columns: ["Client", "Problem", "Result"], rows: [
              ["Regional distributor", "Orders took 3 days to ship", "Same-day shipping in 6 weeks"],
              ["Dental group", "No-show rate 22%", "Down to 6% with reminders"],
            ] } },
          ],
        },
      },
      {
        title: "Contact",
        slug: "/contact",
        type: "Page",
        puck: { root: { props: {} }, zones: {},
          content: [
            hero("Book an intro call", "Thirty minutes, no pitch. We will tell you honestly if we can help.", "Book a time"),
            { type: "Booking", props: { service: "Consulting intro" } },
          ],
        },
      },
    ],
  },
  {
    id: "landscaper",
    name: "Landscaper",
    blurb: "Landscaping and lawn care: seasonal plans, gallery, quotes.",
    siteName: "Landscaping site",
    entity: "Entity 1",
    domain: "greenacre-lawns.example.com",
    tokens: { primary: "#15803d", secondary: "#a16207" },
    pages: [
      {
        title: "Home",
        slug: "/",
        type: "Page",
        puck: { root: { props: {} }, zones: {},
          content: [
            hero("A lawn you are proud to come home to.", "Weekly care, seasonal cleanups, and garden design.", "Get a quote"),
            { type: "BeforeAfter", props: { beforeLabel: "Before", afterLabel: "After", beforeImage: "", afterImage: "" } },
            { type: "Accordion", props: { items: [
              { title: "What does weekly care include?", content: "Mowing, edging, blowing, and a health check on every visit." },
              { title: "Do you fertilize?", content: "Yes, seasonal feeding is part of every care plan." },
            ] } },
          ],
        },
      },
      {
        title: "Services",
        slug: "/services",
        type: "Page",
        puck: { root: { props: {} }, zones: {},
          content: [
            hero("Services", "Lawn care, garden beds, mulch, and seasonal cleanups.", "Get a quote"),
            { type: "QuoteRequest", props: { service: "Landscaping" } },
          ],
        },
      },
      {
        title: "Seasonal plans",
        slug: "/plans",
        type: "Page",
        puck: { root: { props: {} }, zones: {},
          content: [
            hero("Seasonal plans", "Pick the plan that fits your yard and your budget.", "See plans"),
            { type: "Countdown", props: { label: "Spring signup closes in", targetDate: "2027-03-01T00:00:00" } },
          ],
        },
      },
      {
        title: "Contact",
        slug: "/contact",
        type: "Page",
        puck: { root: { props: {} }, zones: {},
          content: [
            hero("Get a quote", "Tell us about your yard and we will price it within a day.", "Request a quote"),
            { type: "QuoteRequest", props: { service: "Landscaping" } },
          ],
        },
      },
    ],
  },
];

export function getTemplate(id: string): StarterTemplate | undefined {
  return STARTER_TEMPLATES.find((t) => t.id === id);
}
