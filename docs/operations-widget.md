# Actus operations dashboard guide

## Create a supplier dashboard

1. In Purchasing → Purchase orders, open Stock movements. Select the single-product order, product and location. Record the ordered quantity, receipt quantity and a unique delivery reference. Enter the original order date on the first receipt. Record defective units and incorrectly supplied units separately. Enter zero for inspected units with no issues. Leave unknown counts blank.
2. As an administrator open Widget Library → Build a private tracker. Enter Supplier review. Under Add live reports select Supplier performance and Delivery lead time. Set the review threshold to 85. Add any optional personal fields, one per line, such as Supplier, Action or Due:date.
3. Choose Preview dashboard. The preview uses illustrative data. Choose Review draft and permissions. Review the editable manifest, choose a main tab or subtab, save to My Library and open the installed widget to read the business records.
4. Alternatively choose Design with connected AI. Describe the reports and fields in the prompt. The configured business chat provider receives the prompt and a block catalog. No ERP rows are included. Each attempt consumes one recorded request. Inspect the proposed draft before installing. Supported designs combine approved charts with forms and lists. They cannot run supplied JavaScript.
5. To share, create a team copy from the private card. The team copy starts with an independent store. Its operational charts still require Admin access. Open that team widget in the library. Select a business role and enable notices. The authenticated automation tick queues a generic notification for the current eligible primary or backup when a score falls below the threshold. The deduplication key covers the installation, recipient and UTC day. A changed recipient can receive a new notice. No email is sent here. Reconfirm after changing the release. Stop notices from the same team widget.
6. A completed PO contributes one score. The three equally weighted components are completion by the current due date, share of units free of defects and share supplied correctly. Supplier scores average completed, inspected POs. Completion uses the UTC date of the last active receipt. Reversed receipts are excluded. Partial receipts, missing inspection data and missing dates never count as a perfect score. Average lead time uses first-receipt order date to final receipt. Backdated entry and post-receipt edits can affect results.

## Other reports

- Accepted quotes show the next stage across linked orders and invoices. A paid invoice with a newly posted refund can return to collection. This report uses record status and links. Reconcile split invoices, cancellations and missing links separately.
- Use in production accepts a project in the current business. The project report sums assigned movement values after reversals. This is a management view. No automatic AP, GL, legacy inventory or job-margin posting occurs.
- Process transfers show pending, overdue and escalated counts. The authenticated automation tick runs existing transfer escalation and queues notices. Confirm acceptance and SOP acknowledgement through the process page.
- Website checks cover draft ownership, body parsing, URL shape and conflicts with currently public pages and posts. They perform no publishing or repair.

## Restore rehearsal

Use an isolated blank migrated PostgreSQL project only. The existing recovery rehearsal now checks all backed-up tables under lock. Only unchanged migration defaults may be present. For referenced uploads and Drive versions, pass --uploads-dir, --storage-manifest and --storage-digest. The manifest is an array of objects with name, size in bytes and sha256. Obtain the digest independently from backupManifestDigest at backup time. File names are relative to the copied storage root. Restore refuses missing or changed bytes. Use separate controls for identity restoration and provider secrets.

## Hosted evidence

Run npm run hosted:preflight -- <directory> <release-sha256> with an independently obtained release digest. See tests/operations-storage.test.mjs for the packet structure. Supply evidence.json containing two installations, their deployment metadata, health samples, receipt list, cost and explicit approvals. Each installation needs its own domain, credential fingerprints and database and storage references. Deployment metadata follows scripts/hosted-preflight.mjs. Set the current migration level and disable outbound jobs in the lab.

The eight receipt kinds are isolation, recovery, support-log, alerts, rollback, billing-reconciliation, export and onboarding. Each matching <kind>.json artifact must have the same kind, operator, timestamp (at), installationPair and releaseDigest, plus a proofId, passed status and synthetic set to false. Include the recovery report under restore. Pin each raw artifact's SHA-256 in its receipt. Never relabel synthetic evidence. The command verifies consistency and recency of supplied files. It cannot confirm the operator's statements against provider resources. Independent review and owner authorization remain necessary. No customer invitation or deployment is performed.
