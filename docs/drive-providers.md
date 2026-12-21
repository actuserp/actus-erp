# Drive providers: Actus Drive, Google Drive, Microsoft OneDrive

Drive gives each business three choices on one screen. Actus Drive is
built in: 10 GB included, versions, expiring share links, files linked
to records. Google Drive and Microsoft OneDrive connect by OAuth, the
"approve access" flow. Nobody types a provider password into Actus.

## What each connection can see

- Google Drive uses the `drive.file` permission. Actus can only touch
  files it created or files the user picks for Actus through the
  Google Picker ("Pick existing Google files"). It cannot read the
  rest of the Drive. Show files lists the files Actus already has
  access to; the Picker is how existing documents get authorized,
  one pick at a time.
- Microsoft OneDrive uses `Files.ReadWrite.AppFolder`. Actus gets its
  own folder inside OneDrive and nothing else. Microsoft's docs
  disagree on work and school account support for the app folder; a
  tenant that refuses it fails the connect step plainly and nothing
  is stored. Personal accounts are the proven shape.
- A user connection is private to that person inside the business. A
  business connection is connected by an Admin and shared with the
  whole business. A connection never crosses businesses.
- Viewer and Contractor roles read and download on every provider.
- An Admin can switch Google or Microsoft off per business from the
  Drive tab. Actus Drive is always available.

## Link, import, export

There is no two-way sync. Three deliberate moves:

- Link: attach a provider file to Drive and to a record. Bytes stay
  with the provider and use none of the included 10 GB.
- Import copy: copy a provider file into Actus Drive. It counts
  toward the 10 GB and gains versions and share links. Google Docs,
  Sheets, and Slides import as PDF.
- Export copy: copy an Actus Drive file out to the provider. The copy
  is linked back in Drive. OneDrive exports never silently replace an
  existing app-folder file; the name is made unique first.

Actus share links work for Actus Drive files only. Linked files are
shared from the provider, where its own permissions decide who can
open them.

Disconnecting deletes the stored tokens and revokes Google access.
Microsoft has no per-app revoke call, so disconnect drops the token;
the user can also remove consent in their Microsoft account. Files
stay where they are and linked records stay as history.

## Setup (installer)

Actus Drive needs no setup. For the external providers, register one
app per provider for this install and set the server environment:

- Google: Google Cloud Console, APIs and Services, enable Google
  Drive API, create an OAuth client (Web application), add the
  redirect URI below, then set `GOOGLE_DRIVE_CLIENT_ID` and
  `GOOGLE_DRIVE_CLIENT_SECRET`. For picking existing files, also
  enable the Google Picker API, create a browser API key restricted
  to your Actus origin, and set `NEXT_PUBLIC_GOOGLE_PICKER_API_KEY`
  plus `NEXT_PUBLIC_GOOGLE_PICKER_APP_ID` (the Google Cloud project
  number). The Picker runs in the authorized user's browser with a
  short-lived access token for that connection; refresh tokens never
  leave the server.
- Microsoft: Microsoft Entra admin center, App registrations, new
  registration, add a Web redirect URI below, create a client secret,
  then set `MICROSOFT_DRIVE_CLIENT_ID` and
  `MICROSOFT_DRIVE_CLIENT_SECRET`. `MICROSOFT_DRIVE_TENANT` defaults
  to `common`; use `consumers` for personal accounts only.
- Redirect URI for both: `<your Actus origin>/api/drive/connections/callback`
  Set `ACTUS_BASE_URL` to the public origin when the request origin is
  not the public one.
- `ACTUS_AI_KEY` must be set in production: connection tokens are
  encrypted with that key family, stored per connection, never
  returned by an API (except the short-lived Google Picker access
  token handed to the authorized user's own browser), never logged,
  and excluded from backups.
  Connection identity (provider, scope, owner, account label) does
  back up without tokens, so linked files keep their connection;
  after a restore the connection reads as needs reconnecting, and
  reconnecting revives the same connection and its linked files.

Self-deploy users register their own provider apps, or use Actus
Drive only. A hosted deploy uses the operator's registered apps;
Google consent screen verification for the hosted app is an operator
task before public hosted onboarding.
