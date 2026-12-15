// Website builder: full-site backup/export (feature 70).
// Exports pages + posts + settings + analytics summary as a ZIP download.
// No zip dependency in the repo, so this writes a stored (uncompressed)
// ZIP with CRC32 by hand: deterministic, dependency-free, and readable
// by every unzip tool. The export is JSON per table plus the Puck data.

import { getDb } from "@/lib/db";
import { DB, getPuck, listPages, listPosts, listRows } from "./store";
import { entityTag, rowBelongsToSite, type SiteRecord } from "./access";

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export type ZipEntry = { name: string; data: Buffer };

// Minimal stored ZIP writer (method 0, no compression, no extra fields).
export function buildZip(entries: ZipEntry[]): Buffer {
  const local: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, "utf8");
    const crc = crc32(entry.data);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0x0800, 6); // UTF-8 filenames
    lh.writeUInt16LE(0, 8);
    lh.writeUInt16LE(0, 10);
    lh.writeUInt16LE(0, 12);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(entry.data.length, 18);
    lh.writeUInt32LE(entry.data.length, 22);
    lh.writeUInt16LE(name.length, 26);
    lh.writeUInt16LE(0, 28);
    local.push(lh, name, entry.data);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(0x0800, 8);
    ch.writeUInt16LE(0, 10);
    ch.writeUInt16LE(0, 12);
    ch.writeUInt16LE(0, 14);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(entry.data.length, 20);
    ch.writeUInt32LE(entry.data.length, 24);
    ch.writeUInt16LE(name.length, 28);
    ch.writeUInt16LE(0, 30);
    ch.writeUInt16LE(0, 32);
    ch.writeUInt16LE(0, 34);
    ch.writeUInt16LE(0, 36);
    ch.writeUInt32LE(0, 38);
    ch.writeUInt32LE(offset, 42);
    central.push(ch, name);
    offset += lh.length + name.length + entry.data.length;
  }
  const centralSize = central.reduce((n, b) => n + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);
  return Buffer.concat([...local, ...central, end]);
}

export async function siteBackup(site: SiteRecord): Promise<{ filename: string; zip: Buffer; files: string[] }> {
  const db = getDb();
  const siteName = site.name;
  // F15: export only this site and business. Comments, settings, and
  // analytics rows from other businesses never ride along.
  const pages = (await listPages()).filter((p) => rowBelongsToSite(p, site));
  const posts = (await listPosts()).filter((p) => rowBelongsToSite(p, site));
  const pageIds = new Set([...pages.map((p) => p.id), ...posts.map((p) => p.id)]);
  const own = (rows: Record<string, unknown>[]) =>
    rows.filter((r) => entityTag(r.Entity) === site.entity);
  const entries: ZipEntry[] = [];
  const json = (name: string, data: unknown) => {
    entries.push({ name, data: Buffer.from(JSON.stringify(data, null, 2), "utf8") });
  };
  json("site.json", { site: siteName, siteId: site.id, entity: site.entity, exportedAt: new Date().toISOString(), pages: pages.length, posts: posts.length });
  json("pages.json", pages);
  json("posts.json", posts);
  json("comments.json", own(await listRows(DB.comments)).filter((r) => !r.Page || pageIds.has(String(r.Page))));
  json("settings.json", own(await listRows(DB.seoSettings)));
  json("analytics.json", own(await listRows(DB.analytics)));
  json("submissions.json", own(await listRows("website:form-submissions")));
  for (const page of pages) {
    const puck = await getPuck(page.id);
    if (puck) json(`puck/${page.id}.json`, puck);
    const cssRow = await db
      .prepare("SELECT value FROM custom_values WHERE db_key = ? AND col_id = 'customCss' AND row_id = ?")
      .get(DB.pages, page.id) as { value: string } | undefined;
    if (cssRow?.value) entries.push({ name: `css/${page.id}.css`, data: Buffer.from(cssRow.value, "utf8") });
  }
  const slug = siteName.toLowerCase().replace(/[^a-z0-9]+/g, "-");
  return { filename: `actus-site-${slug}-backup.zip`, zip: buildZip(entries), files: entries.map((e) => e.name) };
}
