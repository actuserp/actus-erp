// Website form submission (builder F, features 28-31).
// Multipart POST: validates required fields, enforces conditional
// showIf visibility server-side (a hidden field's value is ignored),
// stores file fields in Supabase Storage via the uploads route's rules,
// saves the submission in website:form-submissions, and creates a CRM
// contact + "New lead" deal (feature 29).
import { websiteDb, getSeedRow } from "@/lib/website/store";
import { entityTag } from "@/lib/website/access";
import { createCrmLead, visibleFields } from "@/lib/website/content";
import { WEBSITE_DBS, newWfId, type FormField } from "@/lib/website/types";
import { uploadToStorage } from "@/lib/uploads";
import { jsonResponse } from "@/lib/crm-server";
import crypto from "node:crypto";
import { FormRateLimiter, guardFormSubmission } from "@/lib/website/builder";
import { recordUploadEntitlement } from "@/lib/upload-entitlements";
import { fireFormSubmittedTriggers } from "@/lib/process-execution";

const rateLimiter = new FormRateLimiter(5, 10 * 60 * 1000);

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const db = await websiteDb();
  const formRow = await getSeedRow(db, WEBSITE_DBS.forms, id);
  if (!formRow) return jsonResponse({ error: "form not found" }, 404);
  let fields: FormField[] = [];
  try { fields = JSON.parse(formRow.get("Fields")).fields as FormField[]; } catch { /* keep empty */ }

  let form: FormData;
  try { form = await request.formData(); } catch { return jsonResponse({ error: "multipart form required" }, 400); }
  const values: Record<string, string> = {};
  for (const [k, v] of form.entries()) if (typeof v === "string") values[k] = v;

  // Conditional logic (feature 30): only visible fields are validated
  // or stored; a value smuggled in for a hidden field is dropped.
  const shown = visibleFields(fields, values);
  const emailField = shown.find((f) => f.type === "email");
  const guard = guardFormSubmission({
    values,
    required: shown.filter((f) => f.required).map((f) => ({ id: f.id, label: f.label })),
    emailFieldId: emailField?.id,
  });
  if (!guard.ok) {
    return jsonResponse({ error: guard.error, ...(guard.missing ? { missing: guard.missing } : {}) }, guard.status);
  }
  const caller =
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    request.headers.get("x-real-ip") ||
    "unknown";
  if (!rateLimiter.check(`${id}:${caller}`)) {
    return jsonResponse({ error: "too many submissions, please wait a few minutes" }, 429);
  }

  // File uploads (feature 31): same 10 MB cap and UUID naming as the
  // uploads route, stored in Supabase Storage.
  const uploadUrls: string[] = [];
  for (const f of shown.filter((x) => x.type === "file")) {
    const file = form.get(f.id);
    if (!file || typeof file === "string" || file.size === 0) continue;
    if (file.size > 10 * 1024 * 1024) return jsonResponse({ error: `file ${f.label} over 10 MB` }, 400);
    const safe = file.name.replace(/[^a-zA-Z0-9._-]+/g, "_").slice(0, 80) || "file";
    const name = "private-" + crypto.randomUUID() + "-" + safe;
    try {
      await uploadToStorage(name, Buffer.from(await file.arrayBuffer()));
    } catch (err) {
      return jsonResponse({ error: err instanceof Error ? err.message : "Upload failed." }, 500);
    }
    await recordUploadEntitlement(db, {
      name,
      entity: entityTag(formRow.get("Entity")),
      kind: "form-submission",
    });
    uploadUrls.push("/api/uploads/" + name);
  }

  const today = new Date().toISOString().slice(0, 10);
  const name = values.name ?? values["full name"] ?? "Website visitor";
  const email = emailField ? values[emailField.id] ?? "" : "";
  const messageParts = shown
    .filter((f) => (f.type === "textarea" || f.type === "select" || (f.type === "text" && f.id !== "name")) && values[f.id])
    .map((f) => `${f.label}: ${values[f.id] ?? ""}`);
  if (uploadUrls.length) messageParts.push(`Files: ${uploadUrls.join(", ")}`);
  const message = messageParts.join(" | ").slice(0, 500);

  // F15: ownership comes from the form row, never the caller, and
  // submission + CRM contact + deal land in one transaction. A
  // mid-write failure leaves none of the three. Uploaded files are
  // stored before the transaction; if it fails they stay unreferenced
  // in private storage under the form business entitlement.
  const entity = entityTag(formRow.get("Entity"));
  const submissionId = newWfId("s");
  const lead = await createCrmLead(db, {
    name, email, message, formName: formRow.get("Form"), uploadUrls, entity,
    submission: {
      id: submissionId,
      cells: [submissionId, id, name, email, message, today, "", "", entity],
      dealCellIndex: 7,
    },
  });
  // Review B6: a typed Form submitted trigger starts its selected
  // published version once for this event. The event id is the
  // submission id, or a caller-supplied Idempotency-Key on a retry,
  // so a duplicate event is ignored by the trigger ledger. A trigger
  // failure never loses the submission itself.
  const eventId = request.headers.get("idempotency-key")?.trim() || submissionId;
  let triggerResults: unknown[] = [];
  let triggerError = "";
  try {
    triggerResults = await fireFormSubmittedTriggers(db, entity, {
      formId: id, eventId,
      payload: {
        ...Object.fromEntries(shown.map((f) => [f.id, values[f.id] ?? ""])),
        name, email, form: formRow.get("Form"),
      },
      linkedTitle: `${formRow.get("Form")}: ${name}`,
      linkedRecordId: submissionId,
    });
  } catch (err) {
    triggerError = err instanceof Error ? err.message : "Trigger failed.";
  }
  return jsonResponse({
    ok: true, submissionId, contactId: lead.contactId, dealId: lead.dealId, uploadUrls,
    triggerResults, ...(triggerError ? { triggerError } : {}),
  });
}
