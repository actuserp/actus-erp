# E-signatures (feature f67)

A free DocuSign-style flow, built fresh with pdf-lib (MIT). No
Documenso code is used anywhere: Documenso is AGPL-3.0, and copying it
would force Actus to AGPL. Actus stays MIT. DocuSign the company is
not integrated.

## Flow

1. Open a row in Sales, E-signatures and contracts, or open a quote
   proposal page. A draft starts from a document PDF or from a quote.
2. Upload the PDF when the draft comes from a document. Add the
   recipient name and email, then save the draft. A draft holds no
   signing link. The recipient can still change while it is a draft.
3. Send the draft and pick how long the link stays live: 7, 14, or
   30 days on screen, 1 to 90 days through the API. Sending returns
   a copyable signing link with its expiry date. Copy the link and
   send it to the recipient however you like. Actus sends no email
   yet, because Actus has no email provider.
4. Only the SHA-256 hash of the link token is stored. The plain link
   appears in the send response and nowhere else in Actus, so it
   cannot be shown again later. The Reminders list on the
   E-signatures page shows every record still waiting, with the sent
   date, the link expiry, and the last reminded date. Creating a
   reminder link makes a fresh link to copy, records the reminder
   date, and stops the earlier link from working.
5. The recipient opens `/sign/<token>` in the browser with no
   account. Opening the link moves the status to Viewed. The
   recipient types or draws a signature, fills the date and any text
   fields, and signs. The status becomes Signed and the signed PDF
   is stored for download. The recipient can also decline and give
   a reason. The status becomes Declined, the reason stays on the
   record, and the link stops working at once.
6. A link past its expiry reads Expired. Signing and declining stop
   there. Sending a fresh link from the record panel or the
   Reminders list puts the record back to Sent.
7. Statuses: Draft, Sent, Viewed, Signed, Declined, Expired. Signed
   and Declined are final for that record. A declined document
   starts again from a new draft, which keeps each outcome on its
   own record with its own audit trail.
8. Every step is written to the audit trail with who, when, and IP
   where the signer side provides one: draft saved, sent, reminder,
   viewed, signed, declined, expired. Token values never appear in
   the audit trail. The signed PDF SHA-256 hash is stored with the
   envelope.
9. Each envelope belongs to one business. Sender screens show the
   business name. A record from another business reads as missing.
   Viewer and Contractor roles read signing records. Other roles
   draft, send, and remind.

Proposal signing reuses the same system. The proposal document
itself is what gets accepted, and a snapshot hash taken at send time
refuses signing when the proposal changed after the link went out.
Declining a proposal flips its quote to Declined. Accepting flips
it to Accepted.

## Where signed PDFs live

Signed PDFs live in Supabase Storage, in the private bucket
`actus-uploads` created by migration `0003_storage.sql`, as the
object `signed-<envelope-id>.pdf`. The envelope row stores that
object name in `signed_file_name`. The bucket is private. Actus
streams the file back through `GET /api/uploads/<name>` with the
service-role key, so nothing is served straight from Storage to the
browser.

This path works on a Vercel self-deploy, because the file lives in
the deployer's own Supabase project and survives redeploys. Local
disk plays no part in new signing. Files uploaded before the
Storage move still read from disk as a legacy fallback.

Setup needs three things in place:

1. `SUPABASE_URL` (or `NEXT_PUBLIC_SUPABASE_URL`) set on the deploy.
2. `SUPABASE_SERVICE_ROLE_KEY` set on the deploy. Server only.
3. Database migrations applied, including `0003_storage.sql` for the
   bucket and `0018_esign.sql` for drafts, hashed tokens, expiry,
   decline, and reminders. The doctor applies migrations on launch.

When Storage is not configured, signing fails with a plain message
naming the missing setup, and nothing is marked signed. Actus never
falls back to writing a signed copy to local disk, because disk on
Vercel is ephemeral and the copy would vanish on the next deploy.

## What it is not, yet

- No PAdES certificate sealing. The audit trail plus the SHA-256 hash
  is the tamper evidence for now. A real digital signature backed by
  an X.509 certificate is a later step.
- No email sending. The sender copies the link and sends it however
  they like. Reminders work the same way, by hand.
- Fields are placed by default only. Dragging fields onto the page in
  the browser is a later step. The API already accepts placed fields
  (signature, initials, date, text) as fractions of the page, 0 to 1.
- One recipient per envelope. Signing order for several signers is a
  later step.

## Routes

- `POST /api/esign/draft`: save a draft from a document
  (`source: "document"`, uploaded `fileName`, optional `seedRowId`)
  or from a quote (`source: "quote"`, `quoteId`), with recipient
  name and email, business, and actor. With `envelopeId` it updates
  the recipient on an open draft.
- `POST /api/esign/send`: send a draft or an expired envelope.
  Returns the copyable signing link and its expiry.
- `POST /api/esign/remind`: manual reminder. Returns a fresh
  copyable link, records the last reminded date, and stops the
  earlier link from working.
- `GET /api/esign/reminders`: the reminders list for one business,
  with last reminded dates.
- `POST /api/esign/create`: one step create and send for a document,
  kept from the first signing flow. Returns the signing link.
- `POST /api/esign/view`: token in, envelope and fields out. Marks
  Sent as Viewed once. Signed, declined, and expired links answer
  with their status.
- `POST /api/esign/sign`: token, signer name, typed or drawn
  signature, field values. Draws onto the PDF with pdf-lib and
  stores the signed copy in Supabase Storage.
- `POST /api/esign/decline`: token, signer name, and a required
  reason. Records the decline and stops the link from working.
- `GET /api/esign/envelope?id=...` or `?seedRowId=...`: owner view
  for one business. Never returns a signing link.
- `GET /api/esign/audit?id=...`: the audit trail for one envelope
  in one business.
