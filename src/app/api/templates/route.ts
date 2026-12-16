// /api/templates: portable industry templates (Batch D, Dec 14,
// 2026, IDs 3 and 10).
//
// GET lists the included templates, the businesses the caller may
// use (by business name), and what the selected business already
// carries. GET ?export=1 downloads one business's setup as a
// template file: sidebar, schemas, fields, views, maps, SOPs,
// automations, skills, roles, dashboards, and constraint mappings,
// with zero customer rows and zero credentials. POST installs the
// included service business template, previews an uploaded file
// without writing, or imports it. Installs are idempotent: the
// same template into the same business twice creates no duplicates.
//
// Every request is session gated and scoped to a business the user
// may access. Export and install need Admin or Manager, because a
// template changes setup for the whole business. Only an Admin
// install may widen existing column-access or page-visibility
// restrictions; a Manager install strips those widening grants
// (see installTemplate). Business names
// stay user-facing; entity tags stay internal.
import { getDb } from "@/lib/db";
import { authJson, getSessionUser } from "@/lib/auth";
import { resolveConstraintEntity } from "@/lib/constraints";
import {
  exportTemplate,
  installTemplate,
  listTemplateInstalls,
  previewTemplateConflicts,
  templateSummary,
  undoTemplateInstall,
  validateTemplate,
} from "@/lib/portable-templates";
import { CAPABILITY_CATALOG, FUTURE_INDUSTRY_RESEARCH, LOADABLE_CONFIGURATIONS } from "@/lib/capability-catalog";
import { BUILTIN_TEMPLATES } from "@/lib/service-business-template";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const MAX_TEMPLATE_BYTES = 5 * 1024 * 1024;

async function businessNames(db: ReturnType<typeof getDb>): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  try {
    const rows = (await db.prepare("SELECT cells FROM seed_rows WHERE db_key = 'users:entities'").all()) as { cells: string }[];
    for (const r of rows) {
      const cells = JSON.parse(r.cells) as unknown[];
      if (cells[1]) names.set(String(cells[1]), String(cells[2] ?? ""));
    }
  } catch {
    // Names are display only; tags still resolve the business.
  }
  return names;
}

function slugify(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48) || "business";
}

export async function GET(request: Request) {
  const session = await getSessionUser(request);
  if (!session) return authJson({ error: "Not signed in" }, 401);
  const db = getDb();
  const params = new URL(request.url).searchParams;
  const entity = resolveConstraintEntity(session, params.get("entity"));
  const names = await businessNames(db);
  const entityName = names.get(entity) ?? "";

  if (params.get("export") === "1") {
    if (session.role !== "Admin" && session.role !== "Manager") {
      return authJson({ error: "Admin or Manager only" }, 403);
    }
    const name = (params.get("name") || `${entityName || "Business"} setup`).slice(0, 80);
    const template = await exportTemplate(db, entity, {
      id: slugify(params.get("id") || name),
      name,
      description: (params.get("description") || "").slice(0, 500),
      industry: (params.get("industry") || "").slice(0, 80),
      businessName: entityName,
    });
    return new Response(JSON.stringify(template, null, 2), {
      headers: {
        "Content-Type": "application/json",
        "Content-Disposition": `attachment; filename="actus-template-${template.id}.json"`,
      },
    });
  }

  return authJson({
    entity,
    entityName,
    businesses: session.entities.map((tag) => ({ entity: tag, name: names.get(tag) ?? tag })),
    templates: BUILTIN_TEMPLATES.map((t) => ({
      id: t.id, name: t.name, description: t.description, industry: t.industry,
      summary: templateSummary(t),
    })),
    installed: await listTemplateInstalls(db, entity),
    // V01: loadable configurations stay distinct from industry
    // names that are only future research.
    capabilityCatalog: CAPABILITY_CATALOG,
    loadableConfigurations: LOADABLE_CONFIGURATIONS,
    futureIndustryResearch: FUTURE_INDUSTRY_RESEARCH,
  });
}

export async function POST(request: Request) {
  const session = await getSessionUser(request);
  if (!session) return authJson({ error: "Not signed in" }, 401);
  if (session.role !== "Admin" && session.role !== "Manager") {
    return authJson({ error: "Admin or Manager only" }, 403);
  }
  const db = getDb();
  const raw = await request.text();
  if (raw.length > MAX_TEMPLATE_BYTES) {
    return authJson({ error: "Template file is too large (5 MB limit). Templates carry setup only, never records." }, 413);
  }
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return authJson({ error: "Send a JSON body with an action." }, 400);
  }
  const entity = resolveConstraintEntity(
    session,
    typeof body.entity === "string" ? body.entity : null
  );
  const names = await businessNames(db);
  const entityName = names.get(entity) ?? "";
  const action = typeof body.action === "string" ? body.action : "";

  try {
    if (action === "install-builtin") {
      const template = BUILTIN_TEMPLATES.find((t) => t.id === body.templateId);
      if (!template) return authJson({ error: "Pick an included template first." }, 400);
      const result = await installTemplate(db, entity, template, session.name, { actorRole: session.role });
      return authJson({ ok: true, entityName, ...result });
    }
    if (action === "undo-builtin") {
      const template = BUILTIN_TEMPLATES.find((t) => t.id === body.templateId);
      if (!template) return authJson({ error: "Pick an included template first." }, 400);
      const result = await undoTemplateInstall(db, entity, template);
      return authJson({ ok: result.blocked.length === 0, entityName, ...result }, result.blocked.length ? 409 : 200);
    }
    if (action === "preview" || action === "import") {
      const checked = validateTemplate(body.template);
      if (!checked.ok) return authJson({ error: checked.errors.join("; ") }, 400);
      if (action === "preview") {
        const preview = await previewTemplateConflicts(db, entity, checked.template);
        return authJson({
          ok: true, entityName, conflicts: preview.conflicts,
          template: {
            id: checked.template.id, name: checked.template.name,
            description: checked.template.description, industry: checked.template.industry,
            summary: templateSummary(checked.template),
          },
        });
      }
      const result = await installTemplate(db, entity, checked.template, session.name, { actorRole: session.role });
      return authJson({ ok: true, entityName, ...result });
    }
    return authJson({ error: "Action must be install-builtin, preview, import, or undo-builtin." }, 400);
  } catch (err) {
    return authJson({ error: err instanceof Error ? err.message : "Template install failed." }, 502);
  }
}
