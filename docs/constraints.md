# Constraints

The Constraints page names what is limiting growth from the
business's own data, and the same summary sits at the top of
My Day. It answers six questions: what is limiting growth, what is
the evidence, which process, how much profit is unlocked, who owns
it, and what the intervention did.

## Verdicts and evidence

Supply and demand signals each carry a score, scaled by the money
behind them and the number of records, so one tiny item cannot
carry a verdict. The competing scores are shown on the page.

- Supply constrained: work is stuck waiting and booked hours fill
  the week. More marketing would create a mess.
- Demand constrained: there is room to serve more customers and
  not enough coming in.
- Mixed evidence: both sides score within two points. No
  bottleneck is named, because pairing one side's verdict with the
  other side's stage would be a false answer.
- Insufficient evidence: too few records, too little money behind
  the signals, or a required source feed failed. A failed read is
  reported as failed, never as zero activity, and a missing source
  is reported as missing.

Confidence follows the score margin, sample size, materiality,
lateness rate, source freshness, and how many records sit in
unmapped stages. The bottleneck always comes from the winning
side.

An Admin can record an owner-confirmed cause with its evidence and
a review date. The computed verdict stays visible beside it.

## Stage meanings

Every stage or status means one of four things: open, committed,
completed, or cancelled. Built-in names map on their own, so
Qualified and Discovery deals read the same, a Confirmed order
counts as committed load even when it is due in the future, and a
Cancelled order is excluded from load and lateness.

A stage with no built-in meaning is flagged as unmapped on the
Constraints page and does not count until an Admin or Manager maps
it once. The mapping is stored per business and follows the stage
when the option is renamed, so renaming a stage never changes what
it means. An explicit mapping wins over the built-in name.

## Capacity, conversion, and profit

Capacity reads booked hours against available hours per person
from Capacity planning, beside committed order load in count,
value, and booked hours where orders carry them. At 85 percent
booked or more, the page stops suggesting more leads until
capacity frees up.

Conversion uses a selectable window in days and a target number of
wins, compares the window with the prior window as its baseline,
and breaks acceptance down by service where quotes carry one.
Quotes need a decision date for window comparisons; without dates
the page says so and uses all recorded quotes.

Profit unlocked estimates incremental completed jobs capped by
demand on one side and spare or extra capacity on the other,
multiplied by contribution per job, less any change cost.
Contribution comes from recorded job margins when they exist. When
an assumption stands in for missing data, the page names it.

The limiting process or step ranks by queued hours and missed due
dates first, then recorded pain, and links to the process so the
queued jobs behind it can be worked.

## Experiments

A prescription becomes an experiment with a named owner, a target
metric and value, a review date, and the intervention. The
baseline is measured from the live analysis at the moment the
experiment starts and kept with it. Completing an experiment
records the result value and what happened, and the diagnosis
reruns, so the outcome is compared with the retained baseline
instead of memory.

## Data and migration

Migration `0021_constraints_centerpiece.sql` adds
`constraint_stage_meanings`, `constraint_experiments`, and
`constraint_verdict_overrides`. The doctor applies it like every
other migration, and all three tables travel in backups. Writes
are scoped to the active business, which the server validates
against the businesses the signed-in user may access. Business
names are shown to people; internal entity tags are not.
