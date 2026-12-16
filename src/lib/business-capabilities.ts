// Business capabilities (Batch A item 4, Dec 16, 2026).
//
// A specialized workspace (the BPIC diagnostic pipeline) belongs to
// a configured business, never to a literal entity slot. The old
// My Day code gated the BPIC lists on the active business being
// "Entity 2", so a fresh install that created the BPIC-style
// business third (or any slot other than second) silently lost
// outreach, diagnostics in flight, and open issues.
//
// Resolution order, by stable business identity:
// 1. An explicit configuration naming the business tag (a workspace
//    tab installed for that business, or a stored setting).
// 2. A unique business whose legal name matches the capability's
//    known names. The human name is configuration/display text; the
//    tag it resolves to is whatever slot that business was created
//    in.
// 3. A unique business that owns the capability's data (for BPIC:
//    deals carrying a diagnostic stage). Data ownership is proof
//    the capability is installed there.
// No match, or an ambiguous match, resolves to null: the capability
// is not installed, and its lists stay hidden everywhere instead
// of leaking into the wrong business. There is deliberately no
// literal-slot fallback.

export type CapabilityBusiness = {
  tag: string;
  legalName?: string;
  status?: string;
};

export type CapabilityConfig = {
  /** Explicitly configured business tag, when one is stored. */
  configuredTag?: string;
  /** Legal names that identify the capability's business. */
  legalNames: string[];
  /** Business tags that own the capability's data, when known. */
  dataOwnerTags?: string[];
};

/** Known legal names for the BPIC diagnostic capability. */
export const BPIC_LEGAL_NAMES = ["Business Process Improvement Consultant"];

/**
 * Resolve which business carries a capability, or null when it is
 * not installed (or ambiguous). Pure; the caller supplies the
 * business list and any configuration/data signals it has.
 */
export function resolveCapabilityBusiness(
  businesses: CapabilityBusiness[],
  config: CapabilityConfig
): string | null {
  const tags = new Set(businesses.map((b) => b.tag).filter(Boolean));
  if (config.configuredTag && tags.has(config.configuredTag)) return config.configuredTag;

  const wanted = new Set(config.legalNames.map((n) => n.trim().toLowerCase()).filter(Boolean));
  const byName = businesses.filter(
    (b) => b.tag && wanted.has(String(b.legalName || "").trim().toLowerCase())
  );
  if (byName.length === 1) return byName[0].tag;
  if (byName.length > 1) return null;

  const owners = [...new Set((config.dataOwnerTags || []).filter((t) => tags.has(t)))];
  if (owners.length === 1) return owners[0];
  return null;
}

/** True when the active business is the capability's business. */
export function businessHasCapability(
  activeTag: string,
  businesses: CapabilityBusiness[],
  config: CapabilityConfig
): boolean {
  const owner = resolveCapabilityBusiness(businesses, config);
  return owner !== null && owner === activeTag;
}
