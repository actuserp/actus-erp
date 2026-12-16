// Conversion rollback operator path (W4, Dec 16, 2026 review).
// Doctor repair persists a versioned change set per conversion run
// in website:seo-settings (conversion-rollback:<siteId>:<hash>).
// This module lists those change sets, previews a restore against
// current rows, and applies it. Rows edited after conversion
// conflict and are never overwritten silently; the shared site
// design restores only when unchanged since conversion.
import type { ActusDb } from "../db";
import { deleteSeedRow, getSeedRow, listSeedRows, patchSeedCells } from "./store";
import {
  planConversionRestore,
  type ConversionChangeset,
  type ConversionRestorePlan,
  type ConversionSnapshot,
} from "./site-conversion";

export const CHANGESET_PREFIX = "conversion-rollback:";

export type ChangesetSummary = {
  id: string;
  siteId: string;
  entity: string;
  createdAt: string;
  converted: number;
  created: number;
  designCaptured: boolean;
};

function parseChangeset(value: string): ConversionChangeset | null {
  try {
    const parsed = JSON.parse(value) as ConversionChangeset;
    if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.entries)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export async function listConversionChangesets(db: ActusDb): Promise<ChangesetSummary[]> {
  const table = await listSeedRows(db, "website:seo-settings").catch(() => null);
  if (!table) return [];
  const out: ChangesetSummary[] = [];
  for (const row of table.rows) {
    if (!row.id.startsWith(CHANGESET_PREFIX)) continue;
    const changeset = parseChangeset(row.get("Value"));
    if (!changeset) continue;
    out.push({
      id: changeset.id || row.id,
      siteId: changeset.siteId,
      entity: changeset.entity,
      createdAt: changeset.createdAt,
      converted: changeset.entries.length,
      created: (changeset.created ?? []).length,
      designCaptured: changeset.siteDesignBefore !== changeset.siteDesignAfter,
    });
  }
  return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
}

async function loadChangeset(db: ActusDb, id: string): Promise<ConversionChangeset | null> {
  if (!id.startsWith(CHANGESET_PREFIX)) return null;
  const row = await getSeedRow(db, "website:seo-settings", id);
  return row ? parseChangeset(row.get("Value")) : null;
}

async function currentSnapshots(db: ActusDb): Promise<ConversionSnapshot[]> {
  const table = await listSeedRows(db, "website:pages");
  return table.rows.map((row) => ({
    id: row.id,
    slug: row.get("Slug"),
    title: row.get("Page"),
    status: row.get("Status"),
    site: row.get("Site"),
    template: row.get("Template"),
    body: row.get("Body"),
  }));
}

async function currentSiteDesign(db: ActusDb, siteId: string): Promise<string | null> {
  const row = await getSeedRow(db, "website:seo-settings", `site-design:${siteId}`);
  return row ? row.get("Value") : null;
}

export async function previewConversionRestore(
  db: ActusDb,
  changesetId: string
): Promise<{ changeset: ChangesetSummary; plan: ConversionRestorePlan } | null> {
  const changeset = await loadChangeset(db, changesetId);
  if (!changeset) return null;
  const plan = planConversionRestore(
    await currentSnapshots(db),
    changeset,
    await currentSiteDesign(db, changeset.siteId)
  );
  return {
    changeset: {
      id: changeset.id, siteId: changeset.siteId, entity: changeset.entity,
      createdAt: changeset.createdAt, converted: changeset.entries.length,
      created: (changeset.created ?? []).length,
      designCaptured: changeset.siteDesignBefore !== changeset.siteDesignAfter,
    },
    plan,
  };
}

/**
 * Apply a restore. The plan is recomputed at apply time, so a row
 * edited between preview and restore conflicts instead of being
 * overwritten. Conflicts are reported, never forced.
 */
export async function applyConversionRestore(
  db: ActusDb,
  changesetId: string
): Promise<{ restored: number; deleted: number; conflicts: ConversionRestorePlan["conflicts"]; lines: string[] } | null> {
  const preview = await previewConversionRestore(db, changesetId);
  if (!preview) return null;
  const { plan } = preview;
  for (const snap of plan.restores) {
    await patchSeedCells(db, "website:pages", snap.id, {
      Page: snap.title, Slug: snap.slug, Status: snap.status,
      Body: snap.body, Site: snap.site, Template: snap.template,
    });
  }
  for (const id of plan.deletes) {
    await deleteSeedRow(db, "website:pages", id);
  }
  if (plan.siteDesign) {
    const designId = `site-design:${preview.changeset.siteId}`;
    if (plan.siteDesign.restore === null) {
      await deleteSeedRow(db, "website:seo-settings", designId);
    } else {
      await patchSeedCells(db, "website:seo-settings", designId, { Value: plan.siteDesign.restore });
    }
  }
  return {
    restored: plan.restores.length,
    deleted: plan.deletes.length,
    conflicts: plan.conflicts,
    lines: plan.lines,
  };
}
