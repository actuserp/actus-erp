// Production build that fails on missing-export warnings.
// Next/webpack report a missing named export as a warning and exit 0,
// leaving the import undefined at runtime (abacb99 guardedFetch).
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const nextBin = require.resolve("next/dist/bin/next");
const child = spawn(process.execPath, [nextBin, "build"], { stdio: ["inherit", "pipe", "pipe"] });
let out = "";
child.stdout.on("data", (d) => { out += d; process.stdout.write(d); });
child.stderr.on("data", (d) => { out += d; process.stderr.write(d); });
child.on("close", (code) => {
  if (code === 0 && /Attempted import error|is not exported from|export '[^']+' \(imported as '[^']+'\) was not found/.test(out)) {
    console.error("Build emitted a missing-export warning; the named import would be undefined at runtime.");
    process.exit(1);
  }
  process.exit(code ?? 1);
});
