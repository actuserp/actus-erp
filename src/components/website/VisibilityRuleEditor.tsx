// Visibility rules editor (V3). Standalone component for the block
// properties panel in the visual editor (builders A/B own that panel;
// they mount this component with the block's `visibility` prop):
//   <VisibilityRuleEditor value={block.props.visibility} onChange={(rule) => updateBlock({ visibility: rule })} />
// The rule JSON is stored on the block props; at public render time the
// renderer calls evaluateVisibility(rule, context) from
// src/lib/website/visibility.ts and skips the block when it returns false.

"use client";

import type { VisibilityCondition, VisibilityRule } from "@/lib/website/visibility";
import { describeVisibilityRule } from "@/lib/website/visibility";

export type VisibilityRuleEditorProps = {
  value: VisibilityRule | null | undefined;
  onChange: (rule: VisibilityRule | null) => void;
};

const KINDS: { kind: VisibilityCondition["kind"]; label: string }[] = [
  { kind: "logged-in", label: "Visitor is signed in" },
  { kind: "logged-out", label: "Visitor is signed out" },
  { kind: "category", label: "Category is…" },
  { kind: "date-before", label: "Before a date" },
  { kind: "date-after", label: "From a date" },
  { kind: "date-between", label: "Between two dates" },
  { kind: "field-equals", label: "A field equals…" },
  { kind: "field-contains", label: "A field contains…" },
  { kind: "device", label: "Device is…" },
];

const inputStyle: React.CSSProperties = { padding: 6, border: "1px solid #c9ced4", borderRadius: 4, marginLeft: 6 };

function singleRule(cond: VisibilityCondition, onChange: (c: VisibilityCondition) => void) {
  switch (cond.kind) {
    case "category":
      return (
        <input style={inputStyle} value={cond.value} placeholder="Category name" onChange={(e) => onChange({ ...cond, value: e.target.value })} aria-label="Category" />
      );
    case "date-before":
    case "date-after":
      return (
        <input style={inputStyle} type="date" value={cond.value} onChange={(e) => onChange({ ...cond, value: e.target.value })} aria-label="Date" />
      );
    case "date-between":
      return (
        <>
          <input style={inputStyle} type="date" value={cond.start} onChange={(e) => onChange({ ...cond, start: e.target.value })} aria-label="Start date" />
          <input style={inputStyle} type="date" value={cond.end} onChange={(e) => onChange({ ...cond, end: e.target.value })} aria-label="End date" />
        </>
      );
    case "field-equals":
    case "field-contains":
      return (
        <>
          <input style={inputStyle} value={cond.field} placeholder="Field name" onChange={(e) => onChange({ ...cond, field: e.target.value })} aria-label="Field name" />
          <input style={inputStyle} value={cond.value} placeholder="Value" onChange={(e) => onChange({ ...cond, value: e.target.value })} aria-label="Field value" />
        </>
      );
    case "device":
      return (
        <select style={inputStyle} value={cond.value} onChange={(e) => onChange({ ...cond, value: e.target.value as "desktop" | "tablet" | "mobile" })} aria-label="Device">
          <option value="desktop">Desktop</option>
          <option value="tablet">Tablet</option>
          <option value="mobile">Mobile</option>
        </select>
      );
    default:
      return null;
  }
}

export default function VisibilityRuleEditor({ value, onChange }: VisibilityRuleEditorProps) {
  const cond: VisibilityCondition | null =
    value && !Array.isArray(value) && !("op" in value) ? (value as VisibilityCondition) : null;
  const kind: VisibilityCondition["kind"] = cond?.kind ?? "logged-in";

  const pickKind = (next: VisibilityCondition["kind"]) => {
    const base: Record<string, VisibilityCondition> = {
      "logged-in": { kind: "logged-in" },
      "logged-out": { kind: "logged-out" },
      category: { kind: "category", value: "" },
      "date-before": { kind: "date-before", value: "" },
      "date-after": { kind: "date-after", value: "" },
      "date-between": { kind: "date-between", start: "", end: "" },
      "field-equals": { kind: "field-equals", field: "", value: "" },
      "field-contains": { kind: "field-contains", field: "", value: "" },
      device: { kind: "device", value: "mobile" },
    };
    onChange(base[next]);
  };

  return (
    <div data-testid="visibility-rule-editor">
      <div style={{ fontWeight: 600, marginBottom: 6 }}>Show this block only when…</div>
      {value == null ? (
        <p style={{ fontSize: 13, color: "#5f6368" }}>No rule: the block always shows.</p>
      ) : (
        <p style={{ fontSize: 13 }}>Rule: show when {describeVisibilityRule(value)}.</p>
      )}
      <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 4 }}>
        <select style={inputStyle} value={kind} onChange={(e) => pickKind(e.target.value as VisibilityCondition["kind"])} aria-label="Visibility condition">
          {KINDS.map((k) => (
            <option key={k.kind} value={k.kind}>{k.label}</option>
          ))}
        </select>
        {cond ? singleRule(cond, (next) => onChange(next)) : null}
        {value == null ? (
          <button type="button" style={{ marginLeft: 6, padding: "6px 10px" }} onClick={() => onChange({ kind: "logged-in" })}>Add rule</button>
        ) : (
          <button type="button" style={{ marginLeft: 6, padding: "6px 10px" }} onClick={() => onChange(null)}>Remove rule</button>
        )}
      </div>
      <p style={{ fontSize: 12, color: "#5f6368" }}>At publish time the block is hidden unless the rule matches the visitor. Combine rules with and/or in the saved JSON; see src/lib/website/visibility.ts.</p>
    </div>
  );
}
