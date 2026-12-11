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
try {
  commit = execSync("git rev-parse --short HEAD", { cwd: root, encoding: "utf8" }).trim();
} catch {
  // Not a git checkout: keep the shipped commit when it looks real,
  // so a zip built from a clean checkout keeps its provenance.
  try {
    if (existsSync(versionPath)) {
      const shipped = JSON.parse(readFileSync(versionPath, "utf8"));
      if (typeof shipped.commit === "string" && /^[0-9a-f]{7,40}$/.test(shipped.commit)) {
        commit = shipped.commit;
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

const out = {
  version: pkg.version || "0.1.0",
  buildDate: localDateString(),
  commit,
};

mkdirSync(join(root, "src", "lib"), { recursive: true });
writeFileSync(join(root, "src", "lib", "version.json"), JSON.stringify(out, null, 2) + "\n", "utf8");
console.log("Wrote src/lib/version.json:", JSON.stringify(out));
