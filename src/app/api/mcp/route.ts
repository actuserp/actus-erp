// Actus MCP server over Streamable HTTP (MCP protocol 2025-11-25,
// negotiated with the client; the server also accepts older client
// versions the SDK supports).
//
// One endpoint: POST for JSON-RPC requests. STATELESS: every request
// builds a fresh McpServer and transport (no sessionIdGenerator, so the
// SDK runs in stateless mode) and throws them away when the request is
// done. The old module-level sessions Map could not work across
// serverless instances, and the SDK forbids reusing a stateless transport
// across requests. Consequence: no server-to-client SSE stream (GET
// answers 405) and no session to DELETE (also 405). Clients that need
// notifications must poll with new requests instead.
//
// Two tiers of tools:
// - Read-only (list databases, get/list/search records, run saved
//   searches, and the website list/get tools): no auth, matching the app
//   itself (no sign-in until module 11).
// - Website write tools (create/update/publish pages and posts, upload
//   media, update SEO): each call needs a per-connection Bearer token
//   (Settings, MCP tokens). The route validates the Authorization header
//   and hands the result to the MCP transport as authInfo, so the tool
//   handlers see it as extra.authInfo. A missing token, an unknown
//   token, or a token without the needed scope (or publish permission)
//   is refused with a clear error. Draft-first: creates and updates
//   always produce drafts; only a token with publish permission can
//   publish. Every write is logged to website:ai-change-log.
//
// The raw token is never stored: only its SHA-256 hash lives in
// website:mcp-tokens. See src/lib/website.ts and docs/mcp.md.

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { isMcpEnabled, isMcpWritesEnabled } from "@/lib/ai";
import { getRecord, listDatabases, listRecords, runSavedSearchById, searchRecords } from "@/lib/mcp-tools";
import { draftSocialPost, listSocialConnections, listSocialPosts, scheduleSocialPost } from "@/lib/mcp-social";
import { validateMcpToken, parseBearerToken } from "@/lib/website";
import {
  buildAuthInfo,
  createPage,
  createPost,
  getPage,
  getPost,
  getSeo,
  listMedia,
  listPages,
  listPosts,
  listTemplates,
  publishPage,
  requireMcpAuth,
  updatePage,
  updatePost,
  updateSeo,
  uploadWebsiteMedia,
} from "@/lib/website";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const MCP_SERVER_NAME = "actus-erp";
const MCP_SERVER_VERSION = "0.1.0";

function textResult(value: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }] };
}

// Puck JSON bodies are arbitrary nested objects: accept any object here
// and let validatePuckData in src/lib/website.ts check the shape
// (content array, root.props object) with a precise error.
const puckBody = z.record(z.string(), z.unknown()).optional();
const seoSchema = z.union([z.record(z.string(), z.unknown()), z.string()]).optional();

async function createSession(entity: string, auth: { scopes: string[] }, writesEnabled = true): Promise<{ transport: WebStandardStreamableHTTPServerTransport }> {
  const server = new McpServer({ name: MCP_SERVER_NAME, version: MCP_SERVER_VERSION });
  const readOnly = { readOnlyHint: true } as const;
  const write = { readOnlyHint: false } as const;
  const scope = { entity };
  const requireRead = (extra: { authInfo?: unknown }) => requireMcpAuth(extra, "read");
  // A01 recovery: MCP writes switch off independently of MCP reads
  // and of AI. A disabled write refuses before any scope check.
  const requireWrite = (extra: { authInfo?: unknown }, scope: Parameters<typeof requireMcpAuth>[1]) => {
    if (!writesEnabled) throw new Error("MCP writes are turned off for this business. Reads still work; an admin can turn writes back on in the AI tab.");
    return requireMcpAuth(extra, scope);
  };

  server.registerTool(
    "list_databases",
    {
      description:
        "List every Actus database: the three CRM databases (crm:deals, crm:contacts, crm:companies) plus all seeded databases. Each entry has a key (use it as dbKey in the other tools), module, label, and row count.",
      inputSchema: {},
      annotations: readOnly,
    },
    async (_args, extra) => { requireRead(extra); return textResult({ databases: await listDatabases(getDb(), scope) }); }
  );

  server.registerTool(
    "get_record",
    {
      description: "Get one record from a database by its id, with all columns and display values.",
      inputSchema: {
        dbKey: z.string().describe("Database key from list_databases, e.g. crm:deals or sales:invoices-and-payments."),
        id: z.string().describe("Record id."),
      },
      annotations: readOnly,
    },
    async ({ dbKey, id }, extra) => { requireRead(extra); return textResult(await getRecord(getDb(), dbKey, id, scope)); }
  );

  server.registerTool(
    "list_records",
    {
      description: "List rows of a database, newest first as stored, with columns and display values.",
      inputSchema: {
        dbKey: z.string().describe("Database key from list_databases."),
        limit: z.number().int().min(1).max(200).optional().default(50).describe("Rows per page, 1-200, default 50."),
        offset: z.number().int().min(0).optional().default(0).describe("Rows to skip, default 0."),
      },
      annotations: readOnly,
    },
    async ({ dbKey, limit, offset }, extra) => { requireRead(extra); return textResult(await listRecords(getDb(), dbKey, limit, offset, scope)); }
  );

  server.registerTool(
    "search_records",
    {
      description:
        "Search records by text. Matches any column whose display value contains the query (case-insensitive). With no dbKey it searches every database. Returns at most 50 matches.",
      inputSchema: {
        query: z.string().min(1).describe("Text to search for."),
        dbKey: z.string().optional().describe("Optional database key from list_databases to search only that database."),
      },
      annotations: readOnly,
    },
    async ({ query, dbKey }, extra) => { requireRead(extra); return textResult(await searchRecords(getDb(), query, dbKey, scope)); }
  );

  server.registerTool(
    "run_saved_search",
    {
      description:
        "Run a saved search (dashboard chart or report) by its id or name, and return its rows, groups, totals, and money totals. Read-only: running it does not stamp the search's Last run date.",
      inputSchema: {
        id: z.string().describe("Saved search id (e.g. ss-deals-by-stage) or its exact name."),
      },
      annotations: readOnly,
    },
    async ({ id }, extra) => { requireRead(extra); return textResult(await runSavedSearchById(getDb(), id, scope)); }
  );

  // ---- Website tools: the same Puck JSON the visual editor uses. ----
  // Reads need no token. Every write needs a valid per-connection token
  // with the matching scope; publish_page needs publish permission.

  server.registerTool(
    "list_pages",
    {
      description: "List every website page (id, title, slug, Draft/Published status, template, Puck JSON body). Needs a token with the read scope for this business.",
      inputSchema: {},
      annotations: readOnly,
    },
    async (_args, extra) => { requireRead(extra); return textResult({ pages: await listPages(getDb(), entity) }); }
  );

  server.registerTool(
    "get_page",
    {
      description: "Get one website page by id, with its Puck JSON body. Needs a token with the read scope for this business.",
      inputSchema: {
        id: z.string().describe("Page id, e.g. wpg-home."),
      },
      annotations: readOnly,
    },
    async ({ id }, extra) => { requireRead(extra); return textResult({ page: await getPage(getDb(), id, entity) }); }
  );

  server.registerTool(
    "create_page",
    {
      description:
        "Create a website page. Always a DRAFT: a human reviews and publishes it. Needs a token with the pages scope. The body is Puck JSON ({ content: [...blocks], root: { props: {...} } }); omit it to start from a template (templateId) or an empty page.",
      inputSchema: {
        title: z.string().min(1).describe("Page title, e.g. Services."),
        slug: z.string().describe("URL path, e.g. /services. Must be unique across pages."),
        templateId: z.string().optional().describe("Template id from list_templates to copy the body from."),
        body: puckBody.describe("Puck JSON body. When omitted, the template body (or an empty page) is used."),
      },
      annotations: write,
    },
    async (args, extra) => {
      const auth = requireWrite(extra, "pages");
      return textResult({ page: await createPage(getDb(), args, auth) });
    }
  );

  server.registerTool(
    "update_page",
    {
      description:
        "Update a website page's title, slug, or Puck JSON body. Never publishes: the page keeps its status. Needs a token with the pages scope.",
      inputSchema: {
        id: z.string().describe("Page id."),
        title: z.string().min(1).optional().describe("New title."),
        slug: z.string().optional().describe("New URL path, e.g. /services. Must stay unique across pages."),
        body: puckBody.describe("New Puck JSON body (content array, root.props object)."),
      },
      annotations: write,
    },
    async (args, extra) => {
      const auth = requireWrite(extra, "pages");
      return textResult({ page: await updatePage(getDb(), args.id, args, auth) });
    }
  );

  server.registerTool(
    "publish_page",
    {
      description:
        "Publish a website page, making it live. Needs a token with explicit publish permission; a draft-only token is refused.",
      inputSchema: {
        id: z.string().describe("Page id."),
      },
      annotations: write,
    },
    async (args, extra) => {
      const auth = requireWrite(extra, "publish");
      return textResult({ page: await publishPage(getDb(), args.id, auth) });
    }
  );

  server.registerTool(
    "list_posts",
    {
      description: "List every website post (id, title, slug, status, category, Puck JSON body). Needs a token with the read scope for this business.",
      inputSchema: {},
      annotations: readOnly,
    },
    async (_args, extra) => { requireRead(extra); return textResult({ posts: await listPosts(getDb(), entity) }); }
  );

  server.registerTool(
    "create_post",
    {
      description:
        "Create a website post (blog, news, case study). Always a DRAFT. Needs a token with the posts scope. The body is Puck JSON; omit it for an empty post.",
      inputSchema: {
        title: z.string().min(1).describe("Post title."),
        slug: z.string().describe("URL path, e.g. /blog/welcome. Must be unique across posts."),
        category: z.string().optional().describe("Category, e.g. News."),
        body: puckBody.describe("Puck JSON body."),
      },
      annotations: write,
    },
    async (args, extra) => {
      const auth = requireWrite(extra, "posts");
      return textResult({ post: await createPost(getDb(), args, auth) });
    }
  );

  server.registerTool(
    "update_post",
    {
      description:
        "Update a website post's title, slug, category, or Puck JSON body. A status change to Published needs a token with publish permission; without it the call is refused. Needs a token with the posts scope.",
      inputSchema: {
        id: z.string().describe("Post id."),
        title: z.string().min(1).optional().describe("New title."),
        slug: z.string().optional().describe("New URL path. Must stay unique across posts."),
        category: z.string().optional().describe("New category."),
        body: puckBody.describe("New Puck JSON body."),
        status: z.enum(["Draft", "Published"]).optional().describe("Publish the post (needs publish permission)."),
      },
      annotations: write,
    },
    async (args, extra) => {
      const auth = requireWrite(extra, "posts");
      return textResult({ post: await updatePost(getDb(), args.id, args, auth) });
    }
  );

  server.registerTool(
    "list_templates",
    {
      description: "List the starter templates (id, name, description, Puck JSON body) a new page can be created from. Needs a token with the read scope for this business.",
      inputSchema: {},
      annotations: readOnly,
    },
    async (_args, extra) => { requireRead(extra); return textResult({ templates: await listTemplates(getDb(), entity) }); }
  );

  server.registerTool(
    "list_media",
    {
      description: "List the website media library (id, filename, URL, alt text, size, uploaded date). Needs a token with the read scope for this business.",
      inputSchema: {},
      annotations: readOnly,
    },
    async (_args, extra) => { requireRead(extra); return textResult({ media: await listMedia(getDb(), entity) }); }
  );

  server.registerTool(
    "upload_media",
    {
      description:
        "Upload a file to the website media library (images, PDF, video, audio; 10 MB max). Needs a token with the media scope. Returns the media record with its /api/uploads URL.",
      inputSchema: {
        filename: z.string().min(1).describe("File name, e.g. hero.jpg."),
        data: z.string().min(1).describe("Base64-encoded file bytes."),
        alt: z.string().optional().describe("Alt text for the image."),
      },
      annotations: write,
    },
    async (args, extra) => {
      const auth = requireWrite(extra, "media");
      const bytes = Buffer.from(args.data, "base64");
      return textResult({ media: await uploadWebsiteMedia(getDb(), { filename: args.filename, bytes, alt: args.alt }, auth) });
    }
  );

  server.registerTool(
    "get_seo",
    {
      description:
        "Get the SEO fields for a page or post: SEO title, meta description, focus keyphrase, and schema (JSON-LD object). When nothing was set yet it returns defaults from the page/post title, with exists:false. Needs a token with the read scope for this business.",
      inputSchema: {
        target: z.string().describe("Page or post id, e.g. wpg-home."),
      },
      annotations: readOnly,
    },
    async ({ target }, extra) => { requireRead(extra); return textResult({ seo: await getSeo(getDb(), target, entity) }); }
  );

  server.registerTool(
    "update_seo",
    {
      description:
        "Set the SEO fields for a page or post: SEO title, meta description, focus keyphrase, and schema (a JSON object such as {\"@type\": \"Article\"}, or a JSON string of one). Needs a token with the seo scope.",
      inputSchema: {
        target: z.string().describe("Page or post id, e.g. wpg-home."),
        title: z.string().optional().describe("SEO title."),
        description: z.string().optional().describe("Meta description."),
        keyphrase: z.string().optional().describe("Focus keyphrase."),
        schema: seoSchema.describe("Schema.org JSON-LD object, or a JSON string of one."),
      },
      annotations: write,
    },
    async (args, extra) => {
      const auth = requireWrite(extra, "seo");
      return textResult({ seo: await updateSeo(getDb(), args.target, args, auth) });
    }
  );

  // ---- Social tools: draft and schedule posts for LinkedIn and
  // Facebook. The list tools need no token, like the other reads.
  // Drafting and scheduling write rows the existing scheduler
  // publishes, so they need a token with the "social" scope, the same
  // check the website write tools use. There is no publish step here:
  // a scheduled post goes out on its date at the next scheduler tick.

  server.registerTool(
    "list_social_connections",
    {
      description:
        "List the connected social accounts (network, label, and for Facebook the Page id). Drafting a post needs a connected account for its network. Needs a token with the read scope for this business.",
      inputSchema: {},
      annotations: readOnly,
    },
    async (_args, extra) => { requireRead(extra); return textResult({ connections: await listSocialConnections(getDb()) }); }
  );

  server.registerTool(
    "list_social_posts",
    {
      description:
        "List the social posts in the Social media database: drafts, scheduled posts, published posts, and failures. Filter by status (Draft, Scheduled, Publishing, Published, Failed). Needs a token with the read scope for this business.",
      inputSchema: {
        status: z.string().optional().describe("Only posts with this status, e.g. Scheduled."),
        limit: z.number().int().min(1).max(200).optional().default(50).describe("Rows per page, 1-200, default 50."),
        offset: z.number().int().min(0).optional().default(0).describe("Rows to skip, default 0."),
      },
      annotations: readOnly,
    },
    async ({ status, limit, offset }, extra) => { requireRead(extra); return textResult(await listSocialPosts(getDb(), { status, limit, offset, entity })); }
  );

  server.registerTool(
    "draft_social_post",
    {
      description:
        "Draft a social post. Creates a Draft row in the Social media database; a draft never publishes until it is scheduled. Needs a token with the social scope. The post text is used for each network unless linkedinText or facebookText overrides it. The platform must have a connected account: a LinkedIn account for LinkedIn, a Facebook Page for Facebook.",
      inputSchema: {
        text: z.string().min(1).describe("The post text, used for each network without its own text."),
        platform: z.string().describe("linkedin, facebook, or both (e.g. \"LinkedIn + Facebook\")."),
        title: z.string().optional().describe("Short title for the Post column. Defaults to the start of the text."),
        linkedinText: z.string().optional().describe("LinkedIn text. Defaults to text. 3,000 characters max."),
        facebookText: z.string().optional().describe("Facebook text. Defaults to text."),
        image: z.string().optional().describe("Image for the post: a public URL or an uploaded file path."),
        entity: z.string().optional().describe("Company the post belongs to. Defaults to the ?entity= on the MCP URL."),
      },
      annotations: write,
    },
    async (args, extra) => {
      const auth = requireWrite(extra, "social");
      return textResult({
        post: await draftSocialPost(
          getDb(),
          { ...args, entity },
          { createdBy: auth.name }
        ),
      });
    }
  );

  server.registerTool(
    "schedule_social_post",
    {
      description:
        "Schedule a social post. With an id it sets the date on an existing Draft (or Failed) post; without one it creates a new post already scheduled for that date. The Scheduled column is a date: the scheduler publishes the post on that date at its next tick. Needs a token with the social scope.",
      inputSchema: {
        id: z.string().optional().describe("Id of an existing draft to schedule. Omit to create a new scheduled post."),
        text: z.string().optional().describe("The post text. Required when creating a new post."),
        platform: z.string().optional().describe("linkedin, facebook, or both. Required when creating a new post."),
        title: z.string().optional().describe("Short title for the Post column. Defaults to the start of the text."),
        linkedinText: z.string().optional().describe("LinkedIn text. Defaults to text. 3,000 characters max."),
        facebookText: z.string().optional().describe("Facebook text. Defaults to text."),
        image: z.string().optional().describe("Image for the post: a public URL or an uploaded file path."),
        scheduledAt: z.string().min(1).describe("Date to publish, YYYY-MM-DD or an ISO date and time. Today or later."),
        entity: z.string().optional().describe("Company the post belongs to. Defaults to the ?entity= on the MCP URL."),
      },
      annotations: write,
    },
    async (args, extra) => {
      const auth = requireWrite(extra, "social");
      return textResult({
        post: await scheduleSocialPost(
          getDb(),
          { ...args, entity },
          { createdBy: auth.name }
        ),
      });
    }
  );

  // Stateless transport: no sessionIdGenerator, so the SDK issues no
  // session id and keeps no session state. A fresh transport is built per
  // request (see POST below); reusing one across requests is an SDK error.
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
  });
  await server.connect(transport);
  return { transport };
}

// The Authorization header is validated on every request and handed to
// the transport as authInfo, so write-tool handlers see it as
// extra.authInfo. A missing or unknown token does not block the
// connection: read tools still work, and write tools refuse the call
// with a clear error.
//
// Stateless: every POST builds a fresh server and transport. There is no
// session to resume, so GET (SSE stream) and DELETE (end session) have
// nothing to do and answer 405.
export async function POST(request: Request) {
  // Disabled by default (Batch A P0): an admin turns MCP on per
  // business in the AI tab. The token binds the connection to one
  // business; a ?entity= naming another business is refused, never
  // honored. Revoking the token stops the next request.
  const raw = parseBearerToken(request);
  const auth = await validateMcpToken(getDb(), raw);
  if (!auth) {
    return Response.json(
      { error: "MCP needs a valid token. Create one in Settings, MCP tokens, and connect with Authorization: Bearer <token>." },
      { status: 401 }
    );
  }
  const entity = auth.entity || "Entity 1";
  const requested = new URL(request.url).searchParams.get("entity");
  if (requested && requested !== entity) {
    return Response.json({ error: "That token belongs to a different business." }, { status: 403 });
  }
  if (!(await isMcpEnabled(getDb(), entity))) {
    return Response.json(
      { error: "The MCP server is turned off for this company. An admin can turn it back on in the AI tab, MCP." },
      { status: 403 }
    );
  }
  const authInfo = await buildAuthInfo(getDb(), request);
  const session = await createSession(entity, auth, await isMcpWritesEnabled(getDb(), entity));
  return session.transport.handleRequest(request, { authInfo });
}

export async function GET() {
  return Response.json(
    { error: "This MCP server is stateless: no server-to-client stream. Send JSON-RPC requests with POST." },
    { status: 405 }
  );
}

export async function DELETE() {
  return Response.json(
    { error: "This MCP server is stateless: there is no session to end." },
    { status: 405 }
  );
}
