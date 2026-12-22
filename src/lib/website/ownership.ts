// Website ownership normalization, in a pure module so server
// access checks and operational reports share exactly the same
// rule with no import cycle.

/** Blank Entity cells read as the default business, everywhere. */
export function entityTag(value: unknown): string {
  return String(value ?? "").trim() || "Entity 1";
}
