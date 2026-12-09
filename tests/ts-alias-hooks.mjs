// Test-only module resolver for the "@/*" path alias in TypeScript
// sources (tsconfig paths map "@/*" to "src/*"). Node's type stripping
// needs an explicit file, but the repo's TypeScript uses the alias, so
// `import "../src/app/api/social/tick/route.ts"` fails on that file's
// own "@/lib/db" import. Registering this hook maps an "@/" specifier
// to its .ts, .tsx, or index.ts file under src/.
//
// Usage, at the top of a test file, before any TypeScript import that
// (transitively) uses the alias:
//   import { register } from "node:module";
//   register("./ts-resolve-hooks.mjs", import.meta.url);
//   register("./ts-alias-hooks.mjs", import.meta.url);
//   const mod = await import("../src/app/api/<route>/route.ts");
import { existsSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export async function resolve(specifier, context, nextResolve) {
  if (specifier === "@/" || specifier.startsWith("@/")) {
    const base = path.join(root, "src", specifier.slice(2));
    for (const candidate of [base + ".ts", base + ".tsx", path.join(base, "index.ts")]) {
      if (existsSync(candidate)) {
        return { url: pathToFileURL(candidate).href, shortCircuit: true };
      }
    }
  }
  return nextResolve(specifier, context);
}
