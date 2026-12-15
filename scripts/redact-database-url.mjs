// Redact database URLs and credential assignments from test output
// (audit Batch 1). A scratch-database failure used to print the
// admin Postgres URL with its password; child output and server log
// tails could carry the same. Everything the runner prints passes
// through here.

export function redactDatabaseUrls(text) {
  let out = String(text ?? "");
  out = out.replace(/\bpostgres(?:ql)?:\/\/[^\s"']+/gi, (url) => {
    try {
      const u = new URL(url);
      if (u.password) u.password = "***";
      if (u.username) u.username = "***";
      return u.toString();
    } catch {
      return "postgresql://***@redacted";
    }
  });
  out = out.replace(
    /\b([A-Za-z0-9_]*(?:DATABASE_URL|DSN|PASSWORD|SECRET|TOKEN|KEY)[A-Za-z0-9_]*)\s*=\s*[^\s,;]+/gi,
    "$1=[redacted]"
  );
  out = out.replace(/\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{8,}\b/g, "[redacted]");
  out = out.replace(/\bwhsec_[A-Za-z0-9]{8,}\b/g, "[redacted]");
  out = out.replace(/\bgsk_[A-Za-z0-9]{8,}\b/g, "[redacted]");
  out = out.replace(/\bactus_mcp_[A-Za-z0-9_-]{8,}\b/g, "[redacted]");
  return out;
}
