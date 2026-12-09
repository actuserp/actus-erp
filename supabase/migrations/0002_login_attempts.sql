--  Group B (auth), migration 0002: brute-force friction for logins.
-- 
--  The old auth kept failure counts in a per-process in-memory Map, so
--  a restart (or a second server process) forgot every failure. This
--  table is the Postgres replacement: one row per key, where the key
--  is the normalized login email, or "switch:<userId>" for the
--  password-gated user switch endpoint.
-- 
--  Policy (same shape as the old Map, see src/lib/auth.ts):
--    - A failed login is a short server-side delay (500ms).
--    - After 5 failures inside a 10-minute window, the delay grows to
--      5 seconds until the window expires.
--    - window_start marks the start of the current 10-minute window;
--      the first failure after the window expires resets the count to
--      1 and the window to now.
--  Rows are deleted on a successful login (clearLoginFailures), so the
--  table only ever holds keys with recent failures.

create table if not exists public.login_attempts (
  email text primary key,
  attempts integer not null default 0,
  window_start timestamptz not null default now()
);
