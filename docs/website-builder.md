# Website builder

The website builder edits structured Puck JSON. One shared component
library renders every block in the editor, the staging preview, and
the public site, so a page looks the same in all three places.

## Blocks

Hero, Header, Features, Columns, Pricing, Testimonials, FAQ,
Accordion, Tabs, Gallery, Text, Heading, Image, Button, Before and
after, Countdown, Sortable table, Contact form, Quote request,
Booking, Click to call, Chat slot, Spacer, Footer, Jobs list,
Database section, Reusable component, and Custom CSS.

Starter templates for plumbers, consultants, and landscapers keep
every block through the editor parser. Template import writes the
page Body the editor opens.

## Design

Page root design holds heading and body fonts, brand colors,
background and text colors, section spacing, global header and
footer text, and scoped custom CSS. Each block also carries section
padding, mobile padding, background color, background image or
video, animation, and hide on mobile. Custom CSS is sanitized and
scoped under the site class. At-rules, imports, and remote urls are
removed.

## Forms

Contact, quote, and booking blocks post to the existing form
backend. A submission is validated, checked against a honeypot and
a rate limit, stored, and turned into a CRM contact and a New lead
deal for the form's business. The block shows a truthful success or
error message.

## Database sections

A Database section binds to an Actus database with field mapping for
title, subtitle, body, image, and link. Presets cover products,
services, team, jobs, projects, reviews, locations, promotions,
availability, and FAQ. When the mapped publish field exists on a
record, only checked or live values show. Records are scoped to the
site's business.

## Draft, preview, publish, rollback

Save keeps a draft and a version. Staging preview renders the draft
through the shared library. Publish saves first, then runs the
guarded publish route. Versions restore in one click, and Roll back
and publish restores a version and publishes it through the same
guard. Visual diff compares the canvas with the last saved version.

## AI drafts and approval

The approval queue holds AI draft pages, conversion proposals, and
constraint website actions. AI drafts are built from the business
brand, projects, and reviews as structured blocks. Approval creates
an unpublished draft page. Nothing publishes itself.

## Constraint actions

A demand verdict proposes a leads landing page and a stronger call
to action. A supply verdict proposes a waitlist, a careers page,
and an FAQ. Spare capacity proposes open slots. Low average order
value proposes packages. Excess inventory proposes featured
products. Approving a constraint action creates the draft and starts
a tracked experiment linked to the proposal.

## Actus starter draft

Fresh installs seed an unpublished Actus ERP site and home draft:
hero, constraints, process tree, workflows and AI, templates,
pricing, and a waitlist call to action. Existing installs use
Actus starter draft in the editor approval queue, which creates the
draft in the current business and never overwrites an existing
page. No domain is purchased and nothing is published.
