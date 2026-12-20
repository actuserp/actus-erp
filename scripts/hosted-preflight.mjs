// Offline comparison of two lab deployment manifests. Never load .env or call providers.
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

export function checkLabPair(pair, schemaLevel) {
  const errors = [];
  if (!Number.isSafeInteger(schemaLevel) || schemaLevel < 1) errors.push("Local migrations unavailable");
  if (!Array.isArray(pair) || pair.length !== 2) return {ok:false,errors:["Supply exactly two lab manifests"]};
  const origins = new Set();
  const ids = new Set();
  const projects = new Set();
  const releases = new Set();
  const allowed = ["mode","instanceId","origin","supabaseProjectRef","releaseDigest","schemaLevel","outboundDisabled"];
  for (const [i,row] of pair.entries()) {
    const fail = reason => errors.push("Installation " + (i+1) + " " + reason);
    if (!row || typeof row !== "object" || Object.keys(row).some(k=>!allowed.includes(k))) {
      fail("has an invalid shape. Supply public metadata only.");
      continue;
    }
    if (row.mode !== "hosted-lab" || row.outboundDisabled !== true) fail("must be lab only with outbound jobs disabled");
    if (row.schemaLevel !== schemaLevel) fail("has a different migration level");
    if (typeof row.instanceId !== "string" || !/^[a-z0-9][a-z0-9-]{7,63}$/.test(row.instanceId)) fail("needs an instance ID");
    if (typeof row.supabaseProjectRef !== "string" || !/^[a-z0-9]{20}$/.test(row.supabaseProjectRef)) fail("needs a Supabase project reference");
    if (typeof row.releaseDigest !== "string" || !/^[a-f0-9]{64}$/.test(row.releaseDigest)) fail("needs a SHA-256 release digest");
    try {
      const url = new URL(row.origin);
      if (url.protocol !== "https:" || url.username || url.password || url.pathname !== "/" || url.search || url.hash) fail("needs a plain HTTPS origin");
      origins.add(url.origin);
    } catch { fail("has an invalid origin"); }
    ids.add(row.instanceId);
    projects.add(row.supabaseProjectRef);
    releases.add(row.releaseDigest);
  }
  if (origins.size !== 2) errors.push("Use separate origins");
  if (ids.size !== 2) errors.push("Use separate instance IDs");
  if (projects.size !== 2) errors.push("Use separate Supabase projects");
  if (releases.size !== 1) errors.push("Use the same release for both installations");
  return {ok:errors.length===0, errors, schemaLevel, providerVerified:false, paidInvites:false};
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const schema = Math.max(...fs.readdirSync(new URL("../supabase/migrations/",import.meta.url))
      .filter(f=>/^\d+_.*\.sql$/.test(f)).map(f=>parseInt(f,10)));
    const report = checkLabPair(JSON.parse(fs.readFileSync(process.argv[2],"utf8")),schema);
    console.log(JSON.stringify(report,null,2));
    if (!report.ok) process.exitCode=1;
  } catch {
    console.error("Provide a readable public metadata JSON array. Never supply a credentials file.");
    process.exitCode=1;
  }
}
