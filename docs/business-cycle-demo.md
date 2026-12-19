# Complete business operating cycle demo

One runner proves Actus works as one system, start to finish, for
two industries on the same codebase. The runner lives in
`src/lib/business-cycle.ts` and the proof in
`tests/business-cycle.test.mjs`.

## The loop

1. A website visitor submits a form. A retry with the same
   idempotency key resolves to the same submission, so exactly one
   CRM lead is created, with consent and source captured.
2. The lead becomes a quote, then an order, at one amount in one
   business.
3. The order waits on a process tree step past its response
   target. The work-queue projection shows the delay linked back
   to the order.
4. The constraint finder names that step: remaining labor minutes
   against the staffed person's available weekly capacity. In both
   demo industries the load is 200 percent of capacity.
5. A manager reallocates the step to the backup person. The queue
   is reprojected, load falls to 100 percent of the backup
   person's capacity, and the work moves to their My Day only.
6. The supplier invoice for the job is strictly over the review
   threshold, so the invoice-review custom widget flags it and a
   person approves it.
7. The customer invoice goes out. The first payment attempt
   fails and records nothing. The retry succeeds. A duplicate
   webhook delivery of the same payment records nothing twice.
8. Accounting reconciles exactly once: one payment, one journal
   entry, debit equals credit equals the invoice amount.

## Industries

- Dental clinic: Fictional Harbor Dental, implant treatment plan,
  lab case preparation, $2,400.
- Manufacturing: Fictional Maple Manufacturing, custom fixture
  production run, CNC finishing, $4,800.

All names are fictional. The demo is fixture wiring over the real
pure cores (form idempotency, work-queue projection, constraint
ranking, widget threshold math, and the mock Stripe webhook
contract). It writes to no database, publishes no page, and
charges no card. Live proof on a real install still needs the
normal install and verification pass.
