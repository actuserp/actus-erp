// Automation is native only (Dec 9, 2026 decision; Dec 12, 2026 sweep
// cleanup). There is no external provider seam: the engine resolves
// the native handlers in actions.ts directly, and no third-party
// flow engine runs inside Actus. This file stays as the record of
// that decision so the seam is not reintroduced by accident.

export {};
