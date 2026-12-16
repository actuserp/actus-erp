#!/usr/bin/env node
// Widget package CLI (W01): validate, preview offline with sample
// records, and print the distributable JSON Schema. Built from the
// same allowlist the server enforces (src/lib/widget-contract.ts),
// so local errors match install-time errors, field paths included.
//
// Usage:
//   node scripts/widget-cli.mjs validate <widget.json>
//   node scripts/widget-cli.mjs preview <widget.json> [sample-records.json]
//   node scripts/widget-cli.mjs schema
import fs from "node:fs";
import { register } from "node:module";

register("../tests/ts-resolve-hooks.mjs", import.meta.url);

const contract = await import("../src/lib/widget-contract.ts");

const [command, manifestPath, samplePath] = process.argv.slice(2);

function fail(message) {
  console.error(message);
  process.exit(1);
}

if (command === "schema") {
  console.log(JSON.stringify(contract.widgetManifestJsonSchema(), null, 2));
  process.exit(0);
}

if (!["validate", "preview"].includes(command) || !manifestPath) {
  fail("Usage: node scripts/widget-cli.mjs validate|preview <widget.json> [sample-records.json]\n" +
    "       node scripts/widget-cli.mjs schema");
}

let manifest;
try {
  manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
} catch (err) {
  fail(`Cannot read ${manifestPath}: ${err.message}`);
}
if (manifest && typeof manifest === "object" && manifest.manifest) manifest = manifest.manifest;

const errors = contract.validateWidgetContract(manifest);
// Base shape checks an outside developer needs before install.
for (const field of ["slug", "name", "version", "category", "permissions", "blocks"]) {
  if (manifest[field] === undefined) errors.push({ path: field, message: `Missing required field "${field}".` });
}
if (errors.length) {
  console.error(`Invalid widget package (${errors.length} error${errors.length === 1 ? "" : "s"}):`);
  for (const e of errors) console.error(`  ${e.path}: ${e.message}`);
  process.exit(1);
}
console.log(`Valid: ${manifest.slug} ${manifest.version} (manifestVersion ${manifest.manifestVersion ?? 1})`);

if (command === "preview") {
  let sample = {};
  if (samplePath) {
    try {
      sample = JSON.parse(fs.readFileSync(samplePath, "utf8"));
    } catch (err) {
      fail(`Cannot read ${samplePath}: ${err.message}`);
    }
  }
  const results = contract.previewWidgetManifest(manifest, sample);
  if (!results.length) console.log("No data sources declared; nothing to preview.");
  for (const r of results) {
    console.log(`\nSource ${r.sourceId}: ${r.total} matching record(s), page ${r.page} of size ${r.pageSize}`);
    for (const row of r.rows) console.log("  " + JSON.stringify(row));
    if (r.aggregate) console.log("  aggregate: " + JSON.stringify(r.aggregate));
  }
  console.log("\nPreview only. Nothing was saved or installed.");
}
