# Warranty inspections

This is a private widget package for the existing widget library. Its filter, queue title and sort live in widget.json. The server supplies a typed warranty source. It does not run uploaded JavaScript.

1. From the repository root, run `node scripts/widget-cli.mjs preview examples/warranty-inspections/widget.json examples/warranty-inspections/sample-records.json`. Only Cracked housing should appear.
2. In the chosen test business, add one date column called **Last activity** to CRM → Warranty and returns. Enter the last contact date on each claim. Missing, invalid and future dates are ignored. The adapter counts elapsed UTC days. This version relies on the date you enter.
3. Import the JSON as a private widget in the builder. Review the requested record read and task creation permissions. Install privately as a Manager or Admin. Use the library placement controls to put it under CRM. Review the package before sharing it with a team.
4. An Open claim idle for three days should appear. Confirming creates one quality inspection task assigned to Returns. A retry returns the previous receipt. A changed or closed claim is rechecked before the first write. The queue reads the first 50 matches, oldest first. It does not send notifications or start background jobs.
5. To adapt the package with an agent, change the declared filter, sort and exception report title. Validate and preview it again. Increase the version for a new release. Keep the slug and action ID stable to preserve the one-task-per-claim rule. New record types require a reviewed server adapter.

The local PostgreSQL regression is in tests/w01-w03-widgets.test.mjs. It uses a fictional company, separate claims for another business, simultaneous confirmations and read-only role denials.
