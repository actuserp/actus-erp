// The one build version every surface reads (Dec 12, 2026 sweep:
// Settings said Dec 10 while the pill said Dec 11). The source is
// src/lib/version.json, written by scripts/write-version.mjs at
// build time from package.json and git. When the file is absent
// (a fresh checkout before a build), the version falls back to
// package.json and the commit and date read as unknown, never as a
// stale hardcoded date.
import fs from "node:fs";
import path from "node:path";

export type BuildVersion = { version: string; commit: string; date: string };

export function readBuildVersion(root: string = process.cwd()): BuildVersion {
  try {
    // Strip a UTF-8 byte order mark: the Actus icon launcher writes
    // this file with PowerShell Out-File, which prepends one, and
    // JSON.parse rejects it.
    const raw = fs.readFileSync(path.join(root, "src", "lib", "version.json"), "utf8").replace(/^\uFEFF/, "");
    const parsed = JSON.parse(raw) as Partial<BuildVersion> & { buildDate?: string };
    // Schema check (audit F43): a malformed generated file reads as
    // absent, so the pill falls back instead of showing garbage.
    const version = String(parsed.version ?? "");
    const commit = String(parsed.commit ?? "dev");
    const date = String(parsed.date ?? parsed.buildDate ?? "");
    if (
      /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(version) &&
      /^(?:[0-9a-f]{7,40}|dev)$/i.test(commit) &&
      (date === "" || /^\d{4}-\d{2}-\d{2}$/.test(date))
    ) {
      return { version, commit, date };
    }
  } catch {
    // Fall through to package.json.
  }
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")) as { version?: string };
    return { version: String(pkg.version ?? "0.0.0"), commit: "dev", date: "" };
  } catch {
    return { version: "0.0.0", commit: "dev", date: "" };
  }
}

export function buildVersionLabel(v: BuildVersion): string {
  const parts = ["v" + v.version];
  if (v.date) parts.push(v.date);
  if (v.commit && v.commit !== "dev") parts.push(v.commit);
  return parts.join(", ");
}
