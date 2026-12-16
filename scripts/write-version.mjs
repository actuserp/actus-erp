// Writes src/lib/version.json for the version pill in the CrmApp topbar.
// Run at packaging time: `npm run build` triggers it via the "prebuild"
// script in package.json. The file is generated, never committed
// (see .gitignore). If git is unavailable (not a checkout), fall back to
// the commit already in the shipped version.json when it looks like a
// real commit (7-40 hex chars); only use "dev" when there is no usable
// shipped commit. Process rule: always commit first, then build, so the
// version pill reads the real commit (a build before the commit once
// shipped a 6aecc2d zip whose pill still read the previous commit).
import { execSync } from "node:child_process";
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));

const versionPath = join(root, "src", "lib", "version.json");

let commit = "dev";
let shippedBuildDate = "";
try {
  commit = execSync("git rev-parse --short HEAD", { cwd: root, encoding: "utf8" }).trim();
} catch {
  // Not a git checkout: keep the shipped commit when it looks real,
  // so a zip built from a clean checkout keeps its provenance. The
  // Actus icon launcher writes version.json with PowerShell Out-File,
  // which prepends a UTF-8 byte order mark; JSON.parse rejects that,
  // which used to discard the launcher commit and write "dev" over
  // it at prebuild while the pill still showed the right commit.
  try {
    if (existsSync(versionPath)) {
      const shipped = JSON.parse(readFileSync(versionPath, "utf8").replace(/^\uFEFF/, ""));
      if (typeof shipped.commit === "string" && /^[0-9a-f]{7,40}$/i.test(shipped.commit)) {
        commit = shipped.commit;
        if (typeof shipped.buildDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(shipped.buildDate)) {
          shippedBuildDate = shipped.buildDate;
        }
      }
    }
  } catch {
    /* No usable shipped commit: keep "dev". */
  }
}

/* The build date is a calendar date in the builder's local time, not UTC:
   a build made on Dec 10 in the evening in New York is a Dec 10 build,
   even though it is already Dec 11 in UTC. The version pill renders it
   in the viewer's local time for the same reason. */
function localDateString() {
  const d = new Date();
  const pad = (x) => String(x).padStart(2, "0");
  return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
}

// Package version schema (audit F43): the pill and every version
// surface read this file, so a malformed package version fails the
// write here instead of shipping a broken label.
if (!/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(String(pkg.version || ""))) {
  console.error(
    "package.json version " + JSON.stringify(pkg.version) +
      " is not a valid version (expected MAJOR.MINOR.PATCH). Fix package.json, then run again."
  );
  process.exit(1);
}

const out = {
  version: pkg.version,
  // A preserved launcher commit keeps its shipped date too, so a
  // rebuild in the install folder leaves version.json unchanged.
  buildDate: shippedBuildDate || localDateString(),
  commit,
};

if (!/^(?:[0-9a-f]{7,40}|dev)$/i.test(out.commit) || !/^\d{4}-\d{2}-\d{2}$/.test(out.buildDate)) {
  console.error("Refusing to write a malformed version.json: " + JSON.stringify(out));
  process.exit(1);
}
mkdirSync(join(root, "src", "lib"), { recursive: true });
writeFileSync(join(root, "src", "lib", "version.json"), JSON.stringify(out, null, 2) + "\n", "utf8");
console.log("Wrote src/lib/version.json:", JSON.stringify(out));
