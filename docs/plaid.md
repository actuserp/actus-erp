# Plaid bank feed

Connect a bank account to Actus so balances and transactions flow into
the bank-feed inbox automatically. This is the Sandbox build (Dec 10,
2026): it works with Plaid's free test banks. Production (real banks,
real money movement) comes later, after the Plaid production
application, and is a separate step.

## The short version

1. You bring your own Plaid account. Actus never has one of its own.
2. In Plaid you copy two keys: the client_id and the Sandbox secret.
3. In Actus you paste those keys once, per company, under Bank feeds.
4. You connect a bank with Plaid Link. Actus pulls the accounts and
   balances, then pulls new transactions into the bank-feed inbox,
   where you accept or match them like any other import.

## What Plaid is

Plaid is the service that talks to banks. Actus asks Plaid for your
accounts, balances, and transactions; Plaid asks the bank. Actus
never sees your bank login or password: you type those into Plaid
Link, Plaid's own sign-in window, and Plaid hands Actus a token
instead.

## What you need first

- A Plaid account. Sign up at https://dashboard.plaid.com/signup.
  Pick **Business**, then **Business financial management** when it
  asks how you will use Plaid. The account in this build is the
  Actus ERP team; yours will be your own team.
- The server encryption key. Actus encrypts the Plaid keys and the
  bank token before storing them, with a key from the server
  environment called `ACTUS_PLAID_KEY` (base64 of 32 random bytes).
  On a self-deploy, add it to the Vercel environment variables (or
  `.env.local` for a local install) and restart:
  `openssl rand -base64 32` generates one. Without it, Actus refuses
  to save Plaid keys and says so on the Bank feeds page. The same key
  must stay in place: if it changes, the stored keys can no longer
  be read, and you re-enter them.

## Get the keys (Sandbox)

1. Sign in at https://dashboard.plaid.com and open
   **Developers > Keys** (https://dashboard.plaid.com/developers/keys).
2. Copy the **client_id** and the **Sandbox secret**. Do not paste
   them anywhere except the Actus Settings form below, and never in
   chat, email, or a support ticket. The Production secret shows no
   access on a Sandbox account; that is expected.
3. In Actus, open the bank-feeds page (Bank feeds under the account
   menu), find the **Plaid bank feed** panel, and paste the client_id
   and the Sandbox secret. Save.
4. The keys are stored encrypted, per company. Actus never shows
   them again: the panel only says whether keys are saved, and the
   last four of the client_id. To change keys, remove them and save
   new ones.

## Connect a bank (Sandbox test bank)

1. With keys saved, click **Connect with Plaid**. Plaid Link opens.
2. Pick a test bank. In Sandbox, Plaid lists test institutions such
   as **First Platypus Bank**. Pick one, then sign in with the test
   login Plaid shows you on the Link screen (a test username and
   password, not a real bank login). Any test login Plaid offers
   works; the usual Sandbox test user is `user_good` with password
   `pass_good`.
3. Pick the accounts to share and finish. Actus saves the connection
   and shows the accounts with their balances on the Bank feeds page.

## Sync now

Click **Sync now**. Actus pulls new transactions from Plaid into the
bank-feed inbox, with the same category suggestions as a CSV import.
Rows already imported are skipped, so running Sync now twice never
duplicates a transaction. Pending transactions show with (pending)
on the description and settle into their final form on the next
sync. Imported rows stay unposted until you accept or match them,
so the books never move until you say so.

Actus also runs a sync on its own when Plaid sends a webhook saying
new transactions are available. That needs a public URL for your
Actus install (Plaid cannot reach localhost), so on a local install
only the manual Sync now runs. The webhook receiver is at
`POST /api/plaid/webhook`; Plaid verifies it with a signed
`Plaid-Verification` header, and an unverified call runs nothing.

## If the bank asks you to sign in again

Banks sometimes break the connection (a password change, a security
check). The panel then says the last sync failed and shows a
**Reconnect bank** button. Click it: Plaid Link opens in update
mode, you sign in again, and the same connection keeps working.
Sync history is not lost.

## Disconnect

Click **Disconnect** to remove the bank at Plaid and delete the
stored token, cursor, and accounts from Actus. The Plaid keys stay
saved, so you can connect a different bank without pasting them
again. To remove the keys too, click **Remove keys** while no bank
is connected.

## What is stored where

| What | Where | Encrypted |
| --- | --- | --- |
| Plaid client_id and Sandbox secret | `plaid_settings`, one row per company | Yes, `ACTUS_PLAID_KEY` |
| Bank access token and Item id | `plaid_connections`, one row per company | Yes, `ACTUS_PLAID_KEY` |
| Accounts and balances | `plaid_accounts` | No (balances only, re-fetchable) |
| Sync cursor and last sync | `plaid_connections` | No |

No Plaid key or token is ever logged, returned by any route, or
included in a backup. A backup restore carries no Plaid state: after
a restore, reconnect the bank (the keys stay saved only if the
encryption key is unchanged; otherwise re-enter them too).

## What this build does not do

- **Production.** Sandbox only. There is no Production path, no
  Production secret field, and no way to turn one on. Production
  needs the Plaid production application first.
- **Posting to the ledger.** The feed only imports into the inbox.
  Accepting and matching is the same manual step as a CSV import.
- **Multiple banks per company.** One bank Item per company for now.
  Disconnect the current bank to connect a different one.
- **Scheduled sync.** Sync now and the Plaid webhook only. A
  scheduled background sync is a later step.
- **Plaid in the hosted plan.** Self-deploy customers use their own
  Plaid account and keys. A hosted plan using one Plaid account for
  many companies is a later, billed-per-Item decision.
