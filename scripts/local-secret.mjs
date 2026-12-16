// Local widget signing secret (Dec 16, 2026 live fix).
// A local install should never fail health 1/6 because
// ACTUS_WIDGET_SIGNING_SECRET was never set: the Doctor and the
// launcher (start.bat) generate a dedicated random key once and
// persist it in .env.local. The value is never printed. Hosted or
// production installs are untouched: there the key belongs in the
// deploy environment, set by the operator.
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const WIDGET_SECRET_NAME = "ACTUS_WIDGET_SIGNING_SECRET";

export function widgetSecretUsable(value) {
  const raw = String(value || "").trim();
  return raw.length >= 32
    && raw !== "actus-widget-dev-secret"
    && raw !== "generate-a-long-random-secret"
    && !raw.startsWith("paste-");
}

/**
 * Ensure a usable local widget signing secret. Returns
 * { status: "present" | "generated" | "skipped", reason? } and
 * never returns or logs the value. Generation only happens for a
 * local install: not when ACTUS_HOSTED is set or NODE_ENV is
 * production with no .env.local to persist into.
 */
export function ensureLocalWidgetSecret(root, env = process.env) {
  if (widgetSecretUsable(env[WIDGET_SECRET_NAME])) return { status: "present" };
  if (String(env.ACTUS_HOSTED || "").trim()) {
    return { status: "skipped", reason: "hosted install: set ACTUS_WIDGET_SIGNING_SECRET in the deploy environment" };
  }
  const envPath = path.join(root, ".env.local");
  const exists = fs.existsSync(envPath);
  if (!exists && env.NODE_ENV === "production") {
    return { status: "skipped", reason: "production without .env.local: set ACTUS_WIDGET_SIGNING_SECRET in the deploy environment" };
  }
  let text = exists ? fs.readFileSync(envPath, "utf8") : "";
  // A usable value already persisted wins, even if this process
  // started before it was written.
  const line = new RegExp(`^${WIDGET_SECRET_NAME}\\s*=\\s*(.*)$`, "m").exec(text);
  if (line && widgetSecretUsable(line[1].replace(/^["']|["']$/g, ""))) {
    env[WIDGET_SECRET_NAME] = line[1].replace(/^["']|["']$/g, "");
    return { status: "present" };
  }
  const secret = randomBytes(32).toString("hex");
  if (line) {
    text = text.replace(new RegExp(`^${WIDGET_SECRET_NAME}\\s*=.*$`, "m"), `${WIDGET_SECRET_NAME}=${secret}`);
  } else {
    if (text && !text.endsWith("\n")) text += "\n";
    text += `${WIDGET_SECRET_NAME}=${secret}\n`;
  }
  fs.writeFileSync(envPath, text, { mode: 0o600 });
  env[WIDGET_SECRET_NAME] = secret;
  return { status: "generated" };
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (isMain) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  try {
    const out = ensureLocalWidgetSecret(root, process.env);
    if (out.status === "generated") {
      console.log("Widget signing key: generated and saved to .env.local (value not shown). Restart Actus to use it.");
    } else if (out.status === "skipped") {
      console.log("Widget signing key: not generated here. " + out.reason + ".");
    }
  } catch (err) {
    console.log("Widget signing key: could not write .env.local (" + (err && err.message ? err.message : "unknown error") + "). Set ACTUS_WIDGET_SIGNING_SECRET in .env.local yourself and restart.");
  }
}
