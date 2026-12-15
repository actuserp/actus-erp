# Codex audit instructions: Actus ERP and Actus website

You are auditing Actus ERP at main `85eca17` plus the audit docs commit. Read `AUDIT-BRIEF.md` first, then verify everything in code. Do not trust the brief; confirm or refute each claim with evidence.

## Deliverable

One report file, findings first, most severe first. No praise padding. Each finding in exactly this shape:

```
### F-01 [P0|P1|P2|P3] Short title
- Area: security | data isolation | accounting | website | SEO | accessibility | performance | widgets | doctor | other
- Evidence: path/to/file.ts:123, plus the exact code behavior
- Reproduction: numbered steps, or the failing test you wrote
- Impact: who is hurt and how, in one or two sentences
- Fix: concrete change, naming functions and files
- Acceptance: test or check that proves the fix, with expected values
- Effort: S | M | L
```

End with: scores out of 10 for ERP and for website separately, a top 10 fix order, and a list of claims in AUDIT-BRIEF.md you could not verify.

## Scope, all of it

1. Security: signed-out access to business data, draft page bodies, preview tokens; auth gates on every API route; cron secret handling; API key encryption, logging, backup exclusion; widget sandbox escape, CSP, manifest signature, permission enforcement; private widget install from GitHub URL; submission overwrite of another business or approved package.
2. Data isolation: business scoping on every query, counts, search, MCP tokens, AI chat, templates export with zero customer rows or credentials, uninstall delete-data scope, Add just for me personal tabs, sitemap site-owner scope.
3. Accounting: anchors exact (trial balance $241,138.50, December P&L net $73,199, balance sheet $133,489), atomic journal posting, period close, payroll export gate, concurrency.
4. Doctor: preview names concrete items, repair idempotent with second preview empty, user edits preserved, customized footer preserved, migrations 0001 to 0026 apply clean on a fresh database.
5. Website builder: one shared renderer, draft staging owner-only, nested paths, redirects, post types and section editor save preserving copy, Header and Footer editor, device overrides and hide per device, editor scroll behavior, forms creating CRM records.
6. Actus site content: 81 drafts, 0 published, every sitemap page present, mega footer links resolve in staging, no competitor mentions anywhere in copy or SEO fields, answer-first copy, focus keyphrase, FAQ, internal links, schema, llms.txt, robots, child sitemaps published only.
7. SEO and AI recommendation: entity clarity, AI assistants cheat sheet accuracy against pricing and features, comparison-free positioning, signup attribution, crawlability.
8. Accessibility: keyboard paths, focus states, contrast, labels, 44px touch targets, dropdown keyboard access, right-click menu arrow keys and escape.
9. Performance: bundle size, slow queries, N+1 patterns, image handling, editor responsiveness on a small screen.
10. Widgets: private install without library approval, review queue, core and community approval, update hiding approved release, Audio Podcast save and playback, data bridge scoping.
11. Stranger self-deploy: follow README and docs/deploy.md literally on a clean checkout; report every step that fails, is ambiguous, or assumes maintainer knowledge.
12. Tests: run `npm test`, full `tsc --noEmit` with no skipLibCheck, production build. Report counts and every failure. Note coverage gaps where a P0 flow has no test.

## Rules

- Verify in code and by running things. A finding without file and line evidence will be discarded.
- Do not propose copying another app's source code. Study behavior, propose Actus's own implementation. Installing an npm library is fine.
- Respect settled decisions in AUDIT-BRIEF.md known limitations; flag only if the limitation itself is unsafe.
- Copy rules for any suggested website text: no competitor names, no em dashes, no contrast construction, say small and mid-size businesses, process trees, Current state and Future state.
- Batch fixes so they can land as a few pull requests, each independently testable, anchors exact after every batch.
