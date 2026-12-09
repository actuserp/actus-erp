// Live demo of dynamic visibility (V3), used by /website-preview.
// Lets the viewer flip the render context (signed in / device) and see
// which sample blocks the evaluator hides or shows. The production
// behaviour is the same call the public renderer makes:
// evaluateVisibility(block.props.visibility, context).

"use client";

import { useState } from "react";
import { evaluateVisibility, type DeviceKind, type VisibilityRule } from "@/lib/website/visibility";
import VisibilityRuleEditor from "./VisibilityRuleEditor";

const SAMPLE_RULES: { label: string; rule: VisibilityRule }[] = [
  { label: "Members-only notice", rule: { kind: "logged-in" } },
  { label: "Sign-in prompt", rule: { kind: "logged-out" } },
  { label: "Mobile-only banner", rule: { kind: "device", value: "mobile" } },
  { label: "Installations offer", rule: { kind: "category", value: "Installations" } },
];

export default function VisibilityDemo() {
  const [loggedIn, setLoggedIn] = useState(false);
  const [device, setDevice] = useState<DeviceKind>("desktop");
  const [editedRule, setEditedRule] = useState<VisibilityRule | null>({ kind: "logged-in" });

  const ctx = { loggedIn, categories: ["Installations"], now: new Date(), device, fields: {} };
  const editedVisible = evaluateVisibility(editedRule, ctx);

  return (
    <div data-testid="visibility-demo">
      <div style={{ display: "flex", gap: 16, flexWrap: "wrap", marginBottom: 8 }}>
        <label>
          <input type="checkbox" checked={loggedIn} onChange={(e) => setLoggedIn(e.target.checked)} /> Signed in
        </label>
        <label>
          Device:{" "}
          <select value={device} onChange={(e) => setDevice(e.target.value as DeviceKind)}>
            <option value="desktop">Desktop</option>
            <option value="tablet">Tablet</option>
            <option value="mobile">Mobile</option>
          </select>
        </label>
        <span>Category: Installations</span>
      </div>
      <ul>
        {SAMPLE_RULES.map((s) => {
          const visible = evaluateVisibility(s.rule, ctx);
          return (
            <li key={s.label}>
              {s.label}: <strong>{visible ? "shown" : "hidden"}</strong>
            </li>
          );
        })}
        <li>
          Your edited rule: <strong>{editedVisible ? "shown" : "hidden"}</strong>
        </li>
      </ul>
      <VisibilityRuleEditor value={editedRule} onChange={setEditedRule} />
    </div>
  );
}
