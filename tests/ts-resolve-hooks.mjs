// Test-only module resolver for importing TypeScript sources directly
// from node:test files.
//
// Node's type stripping needs an explicit file extension on relative
// imports, but the repo's TypeScript uses extensionless imports (bundler
// resolution), so `import "../src/lib/social-scheduler.ts"` fails on the
// scheduler's own `./db` import. Registering this hook maps an
// extensionless relative specifier to its .ts, .tsx, or index.ts file.
//
// Usage, at the top of a test file, before any TypeScript import:
//   import { register } from "node:module";
//   register("./ts-resolve-hooks.mjs", import.meta.url);
//   const mod = await import("../src/lib/<module>.ts");
import { existsSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";

export async function resolve(specifier, context, nextResolve) {
  if (
    (specifier.startsWith("./") || specifier.startsWith("../")) &&
    !path.extname(specifier)
  ) {
    const parentPath = fileURLToPath(context.parentURL);
    const base = path.resolve(path.dirname(parentPath), specifier);
    for (const candidate of [base + ".ts", base + ".tsx", path.join(base, "index.ts")]) {
      if (existsSync(candidate)) {
        return { url: pathToFileURL(candidate).href, shortCircuit: true };
      }
    }
  }
  return nextResolve(specifier, context);
}
