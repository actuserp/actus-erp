// The provider extension point for the flow automation engine.
//
// An action (for example "send.email") is executed by the first registered
// provider whose handles() matches it, falling back to the native handlers
// in ./actions. Nothing is registered by default: out of the box the engine
// runs entirely on native handlers, with no outside server involved.
//
// Automation is native only (user decision Dec 9, 2026, which superseded
// the Dec 6, 2026 plan to embed a third-party flow engine). A provider
// registered here is an Actus-native provider; there is no outside engine
// to hand actions to. A registered provider takes precedence over the
// native handler for the codes it claims, so the takeover is explicit
// and visible in one place.

import type { AutomationEvent } from "../automation";
import type { ActusDb } from "../db";


export type ActionContext = {
  db: ActusDb;
  rule: { id: string; name: string };
  event: AutomationEvent;
  target: { db?: string; dbKey?: string; rowId?: string } | null;
};

export type ActionResult = {
  ok: boolean;
  message: string;
  effects: import("../automation").AutomationEffect[];
  detail?: string;
};

export type AutomationProvider = {
  id: string;
  handles(action: string): boolean;
  execute(ctx: ActionContext, action: string): Promise<ActionResult>;
};

const providers: AutomationProvider[] = [];

export function registerAutomationProvider(provider: AutomationProvider): void {
  const at = providers.findIndex((p) => p.id === provider.id);
  if (at >= 0) providers[at] = provider;
  else providers.push(provider);
}

export function findAutomationProvider(action: string): AutomationProvider | null {
  return providers.find((p) => {
    try {
      return p.handles(action);
    } catch {
      return false;
    }
  }) ?? null;
}
