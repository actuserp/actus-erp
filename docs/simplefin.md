# SimpleFIN live bank feed (Phase 2b)

Actus pulls live bank transactions through the SimpleFIN Bridge, the
same protocol Actual Budget uses. The user pays the Bridge $15 a year
(or $1.50 a month) for up to 25 institutions and 25 apps, and pastes
their own token into Actus. Actus pays nothing, needs no key or
approval, and never sees the bank password.

## Setup

1. Create a token at https://bridge.simplefin.org/simplefin/create and
   connect the bank account there.
2. In Actus, open Accounting, Bank feeds, paste the Base64 token, and
   press Connect. Actus posts the claim to the claim URL inside the
   token, stores the returned Access URL encrypted in the local
   database, and never shows it again.
3. Press Sync now. Actus pulls the accounts and transactions into the
   same feed inbox the CSV import uses, with the same suggestion,
   match, accept, and dismiss flow. Nothing posts to the ledger until
   an accepted row is categorized.

## Limits, shown in the panel

- At most 24 pulls a day, at most 90 days per pull. Sync is manual
  only, and Actus refuses a second pull within an hour unless forced.
- Bank data refreshes about daily, so a sync shows what the bank
  reported most recently, not live-to-the-minute balances.
- Pending transaction coverage varies by bank. Pending rows are marked
  " (pending)" in the description.
- SimpleFIN returns raw rows with no clean merchant names or
  categories, so Actus sorts them with its own rules and learned
  suggestions, exactly as it does for CSV rows.

## Safety

Every fetched URL is validated: HTTPS only, at most 5 redirect hops,
Authorization dropped on a cross-origin hop, 403 on claim handled
plainly. The Access URL is encrypted with AES-256-GCM (the same key
file as the social tokens) and is never logged or returned by any
route. Disconnect deletes the local Access URL; the user should also
revoke the token at the Bridge.

## What it is not

No Plaid in the local app. Plaid belongs to the hosted version that
comes after Day 100 (around May 20, 2027). No scheduled sync yet:
Sync now is the only path, on purpose.
