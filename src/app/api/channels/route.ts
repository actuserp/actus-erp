import { getDb } from "@/lib/db";
import { authJson, getSessionUser } from "@/lib/auth";
import { resolveActingUser } from "@/lib/column-access";
import {
  addChannelMember,
  broadcastChannelChange,
  channelForRecord,
  createChannel,
  deleteChannel,
  deleteMessage,
  editMessage,
  getChannelMessages,
  isLinkedKind,
  isReaction,
  listChannels,
  markChannelRead,
  postMessage,
  realtimeConfig,
  removeChannelMember,
  searchMessages,
  toggleReaction,
  updateChannel,
  type ChannelCaller,
} from "@/lib/team-channels";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Team channels (Dec 13, 2026).
//
// GET, one of:
//   ?entity=            channel list, team, unread total, realtime config
//   ?entity=&channelId= top level messages, or thread replies with
//                       &thread=<parent message id>
//   ?entity=&q=         message search across channels the caller can read
//   ?entity=&recordKind=&recordId=
//                       the channel linked to that record, with recent messages
//
// POST takes one action:
//   create        { entity, name, topic, description, visibility,
//                   memberIds, linkedKind, linkedRecordId }
//   update        { entity, channelId, name, topic, description,
//                   visibility, archived }
//   delete        { entity, channelId }
//   add-member    { entity, channelId, userId }
//   remove-member { entity, channelId, userId }
//   post          { entity, channelId, body, parentId, mentionIds }
//   edit-message  { entity, messageId, body }
//   delete-message{ entity, messageId }
//   react         { entity, messageId, reaction }
//   mark-read     { entity, channelId }
//
// Identity follows the rest of the app: the Supabase session wins,
// else the actor name the client sends, looked up for its role. The
// library enforces entity access, private membership, and roles on
// every call. After a change, a content free Realtime broadcast ping
// tells other browsers to refetch. The ping is best effort and the
// client polls when the socket is unavailable.

async function callerFor(request: Request, actor: string | null): Promise<ChannelCaller | null> {
  const db = getDb();
  const session = await getSessionUser(request);
  const caller = await resolveActingUser(db, session, actor);
  if (!caller || !caller.userId) return null;
  return { userId: caller.userId, name: caller.name, role: caller.role };
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  const entity = url.searchParams.get("entity") ?? "";
  const caller = await callerFor(request, url.searchParams.get("asUser"));
  if (!caller) return authJson({ error: "Not signed in" }, 401);
  const db = getDb();
  try {
    const channelId = url.searchParams.get("channelId") ?? "";
    if (channelId) {
      const out = await getChannelMessages(db, caller, entity, channelId, url.searchParams.get("thread") ?? "");
      return authJson({ ok: true, ...out });
    }
    const q = url.searchParams.get("q") ?? "";
    if (q) {
      const out = await searchMessages(db, caller, entity, q);
      return authJson({ ok: true, ...out });
    }
    const recordKind = url.searchParams.get("recordKind") ?? "";
    const recordId = url.searchParams.get("recordId") ?? "";
    if (recordKind || recordId) {
      if (!isLinkedKind(recordKind) || !recordId) {
        return authJson({ error: "Pick the record first." }, 400);
      }
      const out = await channelForRecord(db, caller, entity, recordKind, recordId);
      return authJson({ ok: true, ...out });
    }
    const out = await listChannels(db, caller, entity);
    return authJson({ ok: true, ...out, realtime: await realtimeConfig(db) });
  } catch (err) {
    return authJson({ error: err instanceof Error ? err.message : "Could not load channels." }, 400);
  }
}

export async function POST(request: Request) {
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return authJson({ error: "Invalid JSON body" }, 400);
  }
  const caller = await callerFor(request, typeof body.actor === "string" ? body.actor : null);
  if (!caller) return authJson({ error: "Not signed in" }, 401);
  const db = getDb();
  const entity = typeof body.entity === "string" ? body.entity.trim() : "";
  const channelId = typeof body.channelId === "string" ? body.channelId : "";
  const action = typeof body.action === "string" ? body.action : "";
  const str = (key: string) => (typeof body[key] === "string" ? (body[key] as string) : "");
  const strList = (key: string) =>
    Array.isArray(body[key]) ? (body[key] as unknown[]).filter((x): x is string => typeof x === "string") : [];
  try {
    let pingChannelId = channelId;
    let result: Record<string, unknown>;
    if (action === "create") {
      const channel = await createChannel(db, caller, {
        entity,
        name: str("name"),
        topic: str("topic"),
        description: str("description"),
        visibility: body.visibility === "private" ? "private" : "public",
        memberIds: strList("memberIds"),
        linkedKind: str("linkedKind"),
        linkedRecordId: str("linkedRecordId"),
      });
      pingChannelId = channel.id;
      result = { channel };
    } else if (action === "update") {
      const channel = await updateChannel(db, caller, entity, channelId, {
        name: typeof body.name === "string" ? body.name : undefined,
        topic: typeof body.topic === "string" ? body.topic : undefined,
        description: typeof body.description === "string" ? body.description : undefined,
        visibility:
          body.visibility === "private" || body.visibility === "public" ? body.visibility : undefined,
        archived: typeof body.archived === "boolean" ? body.archived : undefined,
      });
      result = { channel };
    } else if (action === "delete") {
      result = await deleteChannel(db, caller, entity, channelId);
    } else if (action === "add-member") {
      result = { members: await addChannelMember(db, caller, entity, channelId, str("userId")) };
    } else if (action === "remove-member") {
      result = { members: await removeChannelMember(db, caller, entity, channelId, str("userId")) };
    } else if (action === "post") {
      const message = await postMessage(
        db,
        caller,
        entity,
        channelId,
        str("body"),
        str("parentId"),
        strList("mentionIds")
      );
      result = { message };
    } else if (action === "edit-message") {
      const message = await editMessage(db, caller, entity, str("messageId"), str("body"));
      pingChannelId = message.channelId;
      result = { message };
    } else if (action === "delete-message") {
      const out = await deleteMessage(db, caller, entity, str("messageId"));
      pingChannelId = out.channelId;
      result = { ...out };
    } else if (action === "react") {
      if (!isReaction(body.reaction)) return authJson({ error: "Pick a reaction first." }, 400);
      const message = await toggleReaction(db, caller, entity, str("messageId"), body.reaction);
      pingChannelId = message.channelId;
      result = { message };
    } else if (action === "mark-read") {
      await markChannelRead(db, caller, entity, channelId);
      result = { marked: true };
    } else {
      return authJson({ error: "Unknown action: " + action }, 400);
    }
    if (action !== "mark-read") {
      // Content free ping. Awaited so the answer can say whether
      // realtime is carrying changes, and never allowed to fail
      // the change itself.
      const ping = await broadcastChannelChange(db, entity, pingChannelId, action);
      result.realtimeSent = ping.sent;
    }
    return authJson({ ok: true, ...result });
  } catch (err) {
    return authJson({ error: err instanceof Error ? err.message : "Could not save that channel change." }, 400);
  }
}
