# Team channels

Decided Dec 13, 2026: Slack-style channels inside Actus, so team
talk stays with the work. Channels only. There are no direct
messages.

## What a channel is

A channel belongs to one business and never crosses into another
business. It has a name, a topic, a description, and members picked
from the business team. Public channels are readable by the whole
team and anyone on the team can join. Private channels are readable
by members only, and that includes admins: an admin who is not a
member cannot read a private channel.

Channels show in the full workspace under Channels in the left
rail, with an unread badge. The layout is Slack-style: the channel
list lives in the Channels sidebar with search, a show-archived
toggle, unread badges, and the New channel button, and the main
pane shows the selected channel, its messages, and the composer.
The sidebar carries no Add sub-tab or Add or hide tabs buttons;
tab customization stays in Account and on other module sidebars. The starter workspace starts with
Channels hidden, like every tab outside the standard starter set.
Turn Channels on in Add or hide tabs, or add it as a link tab under
any tab. The standard starter set is unchanged.

## Channels linked to records

A channel may link to one record: a project, job, company, deal,
task, workflow, or process tree. Create the channel from the record
page and the record shows the linked channel with its recent
messages. The channel header links back to the record. One record
has one channel. If the record is later deleted, the channel stays
and the header says the linked record was deleted.

## Messages, threads, reactions, mentions

Post, edit your own messages, and delete your own messages. An
admin can delete any message. Edited messages carry an edited
marker. Deleted messages show as deleted so threads keep their
shape.

Reply in thread opens a thread panel. The parent message shows the
reply count and the last reply time. Reactions are thumbs up and
thumbs down. Tap again to remove yours. Hover shows who reacted.

Type @ in the composer to mention a teammate. The person named
gets a notification feed entry. Only people who can read the
channel get mentioned.

Search covers channel names in the channel list and message text
across every channel you can read in the active business.

## Permissions

Viewer and Contractor roles read. Every other role posts, reacts,
and creates channels. Renaming, archiving, deleting, and member
changes belong to admins and the channel creator. Audit events
cover channel creation, rename, archive, delete, and member
changes. Message content is never copied into the audit trail.

## Real time

Real time uses Supabase Realtime broadcast. After a change, the
server sends a content free ping on a per-install topic. The ping
carries the business, the channel id, and the change kind. It
never carries message text. Browsers refetch through the
permission checked API, so private channels stay private. The
channel tables are never exposed to the anon key, and no table
publication or row level security policy is needed.

Enablement, step by step:

1. The doctor applies migration 0015 on launch, which creates the
   channel tables. Nothing else is switched on by hand.
2. Local install: the checked in supabase/config.toml already has
   realtime enabled. If the local stack was started before that
   setting existed, restart it once with supabase stop and
   supabase start. The app reads NEXT_PUBLIC_SUPABASE_URL and
   NEXT_PUBLIC_SUPABASE_ANON_KEY from .env.local, the same values
   sign-in uses.
3. Self-deploy on hosted Supabase: Realtime is on by default for a
   Supabase project. Broadcast works with the project URL and anon
   key already set for sign-in. No dashboard step is needed.

When the socket cannot connect, the client polls every few seconds
and the channel header says so in plain words. Messages still
arrive without a refresh. A slow safety check also runs while live,
in case a ping is missed while a laptop sleeps.

## Demo sample

A Demo business gets three sample channels the first time channels
load: general, wins-and-thanks, and one linked to a Demo project.
The sample runs once. Deleting the sample channels does not bring
them back. Other businesses get no sample channels.
