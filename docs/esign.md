# E-signatures (feature f67)

A free DocuSign-style flow, built fresh with pdf-lib (MIT). No
Documenso code is used anywhere: Documenso is AGPL-3.0, and copying it
would force Actus to AGPL. Actus stays MIT.

## Flow

1. Open a row in Sales, E-signatures and contracts. The row is the
   document: Document, Company, Status, Sent date.
2. Upload the PDF, name the signer, and press Create signing link.
   Actus places a signature box and a date box near the bottom of
   page 1 by default. The row status becomes Sent.
3. Copy the signing link and send it to the signer. The signer opens
   `/sign/<token>` in the browser with no account. Opening the link
   moves the status to Viewed. The signer types or draws a signature,
   fills the date and any text fields, and signs. The status becomes
   Signed, the signed PDF is saved to `data/uploads`, and the panel
   offers it for download.
4. Every step is written to the audit trail with who, when, IP, and
   timestamp: created, viewed, signed. The signed PDF's SHA-256 hash
   is stored with the envelope.

## What it is not, yet

- No PAdES certificate sealing. The audit trail plus the SHA-256 hash
  is the tamper evidence for now; a real digital signature backed by
  an X.509 certificate is a later step.
- No email sending. The sender copies the link and sends it however
  they like.
- Fields are placed by default only. Dragging fields onto the page in
  the browser is a later step; the API already accepts placed fields
  (signature, initials, date, text) as fractions of the page, 0 to 1.

## Routes

- `POST /api/esign/create` — upload already done via `/api/uploads`,
  then create the envelope and seed row. Returns the token and
  `/sign/<token>`.
- `POST /api/esign/view` — token in, envelope and fields out. Marks
  Sent as Viewed once.
- `POST /api/esign/sign` — token, signer name, typed or drawn
  signature, field values. Draws onto the PDF with pdf-lib and saves
  the signed copy.
- `GET /api/esign/envelope?id=...` or `?seedRowId=...` — owner view,
  never returns the token.
- `GET /api/esign/audit?id=...` — the audit trail for one envelope.
