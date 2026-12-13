# Waitlist and company setup

## Waitlist

The public page at `/` collects waitlist emails. Joining stores
the email in `waitlist_signups` (migration 0016), lowercased and
unique, so joining twice keeps one row and the form says the
address is already on the list. A signed-in admin reads the list
at `/waitlist`. The sidebar links there from every standalone
page. No email provider is connected yet, so the stored list is
the audience list until one exists.

## Company setup

Setup runs at `/onboarding` in nine steps. Every step can be
skipped. Typed fields save on Skip, Back, the step list, and
Finish later, so resuming shows each step as it was left. The
saved step and draft live in `data/onboarding.json`.

Who may open setup:

- On a fresh install, before any sign-in account exists, setup is
  open with no sign-in. That is the first-run window.
- Once a sign-in account exists, a signed-in Admin opens setup
  from Settings, then Company setup, or the Company setup link in
  the sidebar. It resumes at the saved step.
- Other roles are refused. Signed-out visitors get a sign-in
  prompt.
- After setup completes, the same page shows the summary. Review
  setup walks the steps again.

Re-running setup never wipes data. The clean start and demo start
run once, at first-run time. Finishing a second time changes
nothing. Finishing removes demo data only when the start step
loaded a demo to explore. Skipping the start step keeps the demo
companies, and starting clean with the demo companies kept keeps
them too. Removing demo companies later is a Settings action for
a signed-in admin.

Finishing setup opens the first process tree. The business starts
in the starter workspace, with the standard tabs. Add or hide
tabs switches any business between starter and full at any time,
and hidden tabs keep their data.
