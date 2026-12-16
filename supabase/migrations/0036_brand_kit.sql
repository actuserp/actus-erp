-- Brand Kit (Dec 16, 2026).
--
-- One brand board per business under Marketing/advertising,
-- separate from Website: logo variants, colors, fonts, voice,
-- tone, templates, social profiles, assets, and guidelines in one
-- JSON document keyed by entity tag. The API route proves the
-- caller may open that business before reading or saving, so a kit
-- never crosses businesses.
--
-- The Demo kit below is fictional sample data for a fresh
-- install's Demo business (Entity 1). Installs whose Demo business
-- carries another tag, and every other business, get their kit
-- through the Doctor repair, named in its preview. An existing kit
-- is never overwritten.
CREATE TABLE IF NOT EXISTS brand_kits (
  entity TEXT PRIMARY KEY,
  data_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT '',
  updated_by TEXT NOT NULL DEFAULT ''
);
INSERT INTO brand_kits (entity, data_json, created_at, updated_at, updated_by)
VALUES ('Entity 1', '{"brandName":"Demo Company","tagline":"Built in, finished right.","logos":[{"name":"Primary logo","url":"","usage":"Light backgrounds, proposals, and the website header."},{"name":"Reversed logo","url":"","usage":"Dark backgrounds and photo overlays."},{"name":"Icon mark","url":"","usage":"Avatars, favicons, and small spaces."}],"colors":[{"name":"Workshop green","hex":"#16685a","usage":"Primary buttons and headings."},{"name":"Leaf","hex":"#279763","usage":"Accents, charts, and highlights."},{"name":"Warm paper","hex":"#f6f1e7","usage":"Page backgrounds and cards."},{"name":"Charcoal ink","hex":"#23272b","usage":"Body text."},{"name":"Brass","hex":"#c08a3e","usage":"Small calls to action and rules."}],"fonts":[{"name":"Headings","family":"Georgia, serif","usage":"Page titles and proposal covers.","sample":"Built in, finished right"},{"name":"Body","family":"system-ui, sans-serif","usage":"Body copy, tables, and email.","sample":"Your install is booked for Tuesday morning."}],"voice":"Plain, warm, and specific. Say what happens next, name the date, and skip the sales talk.","tone":"Confident on proposals, friendly on social, short and clear in reminders.","voiceExamples":["Your shelves are cut and ready. We install Tuesday between 9 and 11.","One flat price, written down before we start. No surprises later."],"templates":[{"name":"Proposal cover","kind":"Document","url":"","notes":"Logo top left, brass rule, photo of the finished room."},{"name":"Social post frame","kind":"Social","url":"","notes":"Warm paper border, icon mark bottom right."},{"name":"Email header","kind":"Email","url":"","notes":"Primary logo on warm paper, one line of tagline."}],"socialProfiles":[{"platform":"Instagram","handle":"@democompanybuilds","url":""},{"platform":"Facebook","handle":"Demo Company Builds","url":""},{"platform":"YouTube","handle":"@DemoCompanyBuilds","url":""}],"assets":[{"name":"Finished room photos","kind":"Photos","url":"","notes":"Before and after pairs, named by room."},{"name":"Logo pack","kind":"Logos","url":"","notes":"Primary, reversed, and icon mark in SVG and PNG."}],"guidelines":"Keep clear space around the logo equal to the height of the icon mark. Never stretch the logo or set it on a busy photo without the reversed version. Body text stays charcoal ink on warm paper or white."}', '', '', '')
ON CONFLICT (entity) DO NOTHING;
