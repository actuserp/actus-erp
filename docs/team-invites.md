# Team invites

An admin invites a team member by email with a role, for one
business. The invite page lives under Users / roles / audit, as
Team invites.

## How inviting works

1. The admin enters the email, picks the role, and picks how long
   the link stays valid: 1, 7, 14, or 30 days. Seven days is the
   default.
2. Actus creates the invite and shows a copyable invite link.
   Actus has no email provider yet, so the admin copies the link
   and sends it to the person directly. The page says this
   plainly. Email sending arrives when Actus gets an email
   provider.
3. The person opens the link, sees the business, the role, and
   the invited email, then enters their name and creates a
   password. Accepting creates the account and joins the
   business with the invited role.
4. The new team member joins the public channels of the business
   and can read and post according to their role. Viewer and
   Contractor roles read. Private channels stay member only, and
   an admin or the channel creator adds people.

Inviting someone as Admin gives them full access to the business.
Only an admin with access to the business can create, list,
revoke, or renew invites for that business, and the server checks
that on every call.

## Pending invites

The Team invites page lists pending invites for the active
business, with the email, the role, who invited them, and when
the link expires. Past invites show below, accepted or revoked.

New link mints a fresh link with a fresh expiry and stops the old
link at once. Copy the new link and send it yourself. Revoke
kills the link for good. An expired invite stays in the pending
list marked Expired, and New link brings it back to life.

One pending invite per email per business. A second invite for
the same email points the admin at the pending list. A person
already on the team cannot be invited to the same business
again.

## People who already have an account

An email with an existing Actus login keeps its password.
Accepting adds the business to the account, and the person signs
in as usual. An invite link can never reset a password.

One role covers every business a person opens. A person who
already belongs to a business keeps their current role when they
accept an invite to another business, and gains access to the new
business. A person with no business yet gets the invited role.

## Link safety

The link token is 32 random bytes. Only its SHA-256 hash is
stored in the database, so a database read never reveals a usable
link. The plain link appears once, right after the admin creates
or renews it. Lists and audit entries never carry token values.

A link works once. Accepting claims the invite in one step, so
the same link cannot be accepted twice. Links expire on the date
the admin picked. Revoking and renewing both stop the old link
at once. Failed link lookups take the same growing delay as
failed sign-ins, so guessing links stays slow.

Anyone with the link can accept the invite for that email. Send
the link only to the person named, through a channel you trust.

## Audit and backups

Audit entries cover invite created, link renewed, invite
revoked, and invite accepted, with the business name and the
role. Token values never enter the audit trail.

Pending invites are short lived credentials, so the invites
table stays out of backups on purpose. A restored backup never
brings a revoked or used link back. After a restore, create
fresh invites for anyone still waiting.

## Setup

Migration 0017 creates the invites table. The doctor applies it
on launch, like the other migrations. Accepting an invite
creates the login through Supabase Auth, so the server needs
SUPABASE_SERVICE_ROLE_KEY set, the same key first-run setup and
admin password resets use. Without it, invites can be created
and listed, and the accept step reports the missing key plainly
while the link stays valid.
