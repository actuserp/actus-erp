// Website admin API: field groups (ACF).
// GET  /api/website/field-groups?postType=<id>  -> { fieldGroups }
// POST /api/website/field-groups                -> create/update a group
//   AND sync its fields onto custom_cols of the post type's database.
//   Body: { id?, name, postTypeId, fields: [{ colId, type, label, help?,
//   required?, options?, target?, itemType? }] }.
// Storage mapping (see src/lib/website/README.md): every field type maps
// onto an existing custom_cols type except two website-layer aliases:
// image is stored as type "image" with a URL string value (same storage
// as file), and repeater is stored as type "repeater" with a JSON array
// in custom_values. No schema change was needed: custom_cols.type is
// free text and custom_values.value is TEXT holding JSON.

import { getDb } from "@/lib/db";
import { jsonResponse, seedDefaultFor } from "@/lib/crm-server";
import { getPostType, loadFieldGroups } from "@/lib/website/post-types";
import { FIELD_TYPES, type FieldDef } from "@/lib/website/types";
import { newWebsiteId, upsertWebsiteRow } from "@/lib/website/admin";
import { requireWebsiteAdminAuth, websiteErrorResponse } from "@/lib/website";
import { entityTag } from "@/lib/website/access";
import { getSeedRow, insertSeedRow, patchSeedCells } from "@/lib/website/store";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const db = getDb();
  let editor;
  try {
    editor = (await requireWebsiteAdminAuth(db, request, "any")).editor;
  } catch (err) {
    return websiteErrorResponse(err);
  }
  const postTypeId = new URL(request.url).searchParams.get("postType");
  const groups = (await loadFieldGroups(db)).filter(
    (g) => (!postTypeId || g.postTypeId === postTypeId) && entityTag((g as { entity?: string }).entity) === editor.entity
  );
  return jsonResponse({ ok: true, fieldGroups: groups });
}

function validField(f: unknown): f is FieldDef {
  if (!f || typeof f !== "object") return false;
  const d = f as Record<string, unknown>;
  return (
    typeof d.colId === "string" &&
    /^[a-z][a-z0-9_]*$/.test(d.colId) &&
    typeof d.type === "string" &&
    (FIELD_TYPES as readonly string[]).includes(d.type) &&
    typeof d.label === "string" &&
    d.label.trim().length > 0
  );
}

export async function POST(request: Request) {
  let editor;
  try {
    editor = (await requireWebsiteAdminAuth(getDb(), request, "any")).editor;
  } catch (err) {
    return websiteErrorResponse(err);
  }
  const body = (await request.json()) as { id?: string; name?: string; postTypeId?: string; fields?: unknown[] };
  if (typeof body.name !== "string" || !body.name.trim()) return jsonResponse({ error: "name required" }, 400);
  if (typeof body.postTypeId !== "string" || !body.postTypeId) return jsonResponse({ error: "postTypeId required" }, 400);
  if (!Array.isArray(body.fields)) return jsonResponse({ error: "fields array required" }, 400);
  for (const f of body.fields) if (!validField(f)) return jsonResponse({ error: "invalid field: " + JSON.stringify(f) }, 400);
  const fields = body.fields as FieldDef[];
  const db = getDb();
  const postType = await getPostType(db, body.postTypeId);
  if (!postType) return jsonResponse({ error: "unknown post type: " + body.postTypeId }, 404);
  const id = typeof body.id === "string" && body.id ? body.id : newWebsiteId("wc-fg");
  if (!id.startsWith("wc-")) return jsonResponse({ error: "field group ids are prefixed wc-" }, 400);
  const dbKey = postType.dbKey;
  await db.exec("BEGIN");
  try {
    // Sync each field onto custom_cols of the target database, creating
    // the column (with a default value on every existing row) when it
    // does not exist yet, mirroring /api/columns.
    const existing = await db.prepare("SELECT col_id FROM custom_cols WHERE db_key = ?").all(dbKey) as { col_id: string }[];
    const have = new Set(existing.map((c) => c.col_id));
    const maxPos = await db.prepare("SELECT COALESCE(MAX(position), -1) AS m FROM custom_cols WHERE db_key = ?").get(dbKey) as {
      m: number;
    };
    let pos = maxPos.m;
    const insertCol = db.prepare(
      "INSERT INTO custom_cols (db_key, col_id, label, type, options, target, multi, position) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
    );
    const updateCol = db.prepare(
      "UPDATE custom_cols SET label = ?, type = ?, options = ?, target = ? WHERE db_key = ? AND col_id = ?"
    );
    const insertVal = db.prepare("INSERT OR IGNORE INTO custom_values (db_key, col_id, row_id, value) VALUES (?, ?, ?, ?)");
    const rowIds = await db.prepare("SELECT id FROM seed_rows WHERE db_key = ?").all(dbKey) as { id: string }[];
    const crmIds =
      dbKey.startsWith("crm:")
        ? (await db.prepare("SELECT id FROM crm_records WHERE db = ?").all(dbKey.slice(4)) as { id: string }[])
        : [];
    for (const f of fields) {
      const options =
        f.type === "select" && f.options?.length
          ? JSON.stringify(f.options)
          : f.type === "relation" && f.target
            ? JSON.stringify([f.target])
            : null;
      const target = f.type === "relation" ? (f.target ?? null) : null;
      if (!have.has(f.colId)) {
        pos += 1;
        await insertCol.run(dbKey, f.colId, f.label, f.type, options, target, null, pos);
        // Default value on every existing row. Repeater defaults to an
        // empty list; everything else follows the standard seed default.
        const def = f.type === "repeater" ? [] : seedDefaultFor(f.type, f.options);
        for (const r of rowIds) await insertVal.run(dbKey, f.colId, r.id, JSON.stringify(def));
        // CRM records keep custom values inline on the record JSON; the
        // columns route writes them there, so mirror that here.
        if (crmIds.length) {
          const update = db.prepare("UPDATE crm_records SET data = ? WHERE db = ? AND id = ?");
          const recs = await db.prepare("SELECT id, data FROM crm_records WHERE db = ?").all(dbKey.slice(4)) as {
            id: string;
            data: string;
          }[];
          for (const r of recs) {
            const rec = JSON.parse(r.data) as Record<string, unknown>;
            rec[f.colId] = def;
            await update.run(JSON.stringify(rec), dbKey.slice(4), r.id);
          }
        }
        have.add(f.colId);
      } else {
        await updateCol.run(f.label, f.type, options, target, dbKey, f.colId);
      }
    }
    const existingGroup = await getSeedRow(db, "website:field-groups", id);
    if (existingGroup?.get("Entity") && entityTag(existingGroup.get("Entity")) !== editor.entity) {
      throw new Error("You do not have access to that business.");
    }
    if (existingGroup) {
      await patchSeedCells(db, "website:field-groups", id, {
        Group: body.name.trim(), "Post type": body.postTypeId, Fields: JSON.stringify(fields),
      });
    } else {
      await insertSeedRow(db, "website:field-groups", [id, body.name.trim(), body.postTypeId, JSON.stringify(fields), editor.entity]);
    }
    await db.exec("COMMIT");
  } catch (err) {
    await db.exec("ROLLBACK");
    throw err;
  }
  const group = (await loadFieldGroups(db)).find((g) => g.id === id);
  return jsonResponse({ ok: true, fieldGroup: group });
}
