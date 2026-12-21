// Field-group editor UI for the website builder V2 (ACF).
//
// Edits one field group: its name, its post type, and its fields (type,
// label, help text, required, select options, relation target). Saving
// POSTs to /api/website/field-groups, which stores the group in
// website:field-groups AND syncs each field onto a custom column of the
// post type's database, so the values live in custom_values and the same
// field is editable from the Actus table.
//
// Props:
//   postTypes: { id, label }[]       post types the group can attach to
//   databases: { key, label }[]      relation targets to pick from
//   group?: { id, name, postTypeId, fields }  existing group to edit
//   onSaved?: (group) => void

"use client";

import { useState } from "react";
import { FIELD_TYPES, type FieldDef, type FieldGroup } from "@/lib/website/types";
import { guardedFetch } from "@/lib/preview-guard"; // A01: preview never writes

const EMPTY_FIELD: FieldDef = { colId: "", type: "text", label: "", help: "", required: false };

export function FieldGroupEditor(props: {
  postTypes: { id: string; label: string }[];
  databases: { key: string; label: string }[];
  group?: FieldGroup | null;
  onSaved?: (group: FieldGroup) => void;
}) {
  const [name, setName] = useState(props.group?.name ?? "");
  const [postTypeId, setPostTypeId] = useState(props.group?.postTypeId ?? props.postTypes[0]?.id ?? "");
  const [fields, setFields] = useState<FieldDef[]>(props.group?.fields ?? [{ ...EMPTY_FIELD, colId: "salary", label: "Salary", type: "number" }]);
  const [status, setStatus] = useState<string>("");

  const setField = (i: number, patch: Partial<FieldDef>) =>
    setFields((fs) => fs.map((f, j) => (j === i ? { ...f, ...patch } : f)));

  async function save() {
    setStatus("Saving…");
    try {
      const res = await guardedFetch("/api/website/field-groups", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: props.group?.id, name, postTypeId, fields }),
      });
      const data = (await res.json()) as { ok?: boolean; fieldGroup?: FieldGroup; error?: string };
      if (!data.ok || !data.fieldGroup) throw new Error(data.error ?? "save failed");
      setStatus("Saved. Fields are now custom columns on the post type's database.");
      props.onSaved?.(data.fieldGroup);
    } catch (err) {
      setStatus("Error: " + (err instanceof Error ? err.message : "save failed"));
    }
  }

  return (
    <div className="wc-field-group-editor">
      <label>
        Group name <input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Job details" />
      </label>{" "}
      <label>
        Post type{" "}
        <select value={postTypeId} onChange={(e) => setPostTypeId(e.target.value)}>
          {props.postTypes.map((p) => (
            <option key={p.id} value={p.id}>
              {p.label}
            </option>
          ))}
        </select>
      </label>
      <table>
        <thead>
          <tr>
            <th>Column id</th>
            <th>Type</th>
            <th>Label</th>
            <th>Help text</th>
            <th>Required</th>
            <th>Options / target</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          {fields.map((f, i) => (
            <tr key={i}>
              <td>
                <input value={f.colId} onChange={(e) => setField(i, { colId: e.target.value })} placeholder="salary" />
              </td>
              <td>
                <select value={f.type} onChange={(e) => setField(i, { type: e.target.value as FieldDef["type"] })}>
                  {FIELD_TYPES.map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </select>
              </td>
              <td>
                <input value={f.label} onChange={(e) => setField(i, { label: e.target.value })} placeholder="Salary" />
              </td>
              <td>
                <input value={f.help ?? ""} onChange={(e) => setField(i, { help: e.target.value })} placeholder="Shown under the field" />
              </td>
              <td>
                <input type="checkbox" checked={!!f.required} onChange={(e) => setField(i, { required: e.target.checked })} />
              </td>
              <td>
                {f.type === "select" ? (
                  <input
                    value={(f.options ?? []).join(", ")}
                    onChange={(e) => setField(i, { options: e.target.value.split(",").map((s) => s.trim()).filter(Boolean) })}
                    placeholder="Full-time, Part-time"
                  />
                ) : f.type === "relation" ? (
                  <select value={f.target ?? ""} onChange={(e) => setField(i, { target: e.target.value })}>
                    <option value="">Pick a database…</option>
                    {props.databases.map((d) => (
                      <option key={d.key} value={d.key}>
                        {d.label} ({d.key})
                      </option>
                    ))}
                  </select>
                ) : f.type === "repeater" ? (
                  <span>items: text</span>
                ) : (
                  <span>—</span>
                )}
              </td>
              <td>
                <button type="button" onClick={() => setFields((fs) => fs.filter((_, j) => j !== i))}>
                  Remove
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p>
        <button type="button" onClick={() => setFields((fs) => [...fs, { ...EMPTY_FIELD }])}>
          Add field
        </button>{" "}
        <button type="button" onClick={() => void save()}>
          Save field group
        </button>
      </p>
      {status ? <p>{status}</p> : null}
    </div>
  );
}
