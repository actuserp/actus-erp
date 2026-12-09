// Token picker UI for the website builder V2.
//
// Lists the dynamic tokens for a post type (from GET /api/website/tokens
// or passed in directly) grouped by Post / Field / Author / Related /
// Listing. Clicking a token calls onInsert(token), so the caller can
// insert it at the cursor of whatever text field or setting it edits.
// Tokens work inside any block's text or setting; they resolve at render
// time (src/lib/website/tokens.ts).

"use client";

import type { TokenDef } from "@/lib/website/types";

export function TokenPicker(props: { tokens: TokenDef[]; onInsert: (token: string) => void }) {
  const groups: TokenDef["group"][] = ["Post", "Field", "Author", "Related", "Listing"];
  return (
    <div className="wc-token-picker">
      {groups.map((g) => {
        const list = props.tokens.filter((t) => t.group === g);
        if (!list.length) return null;
        return (
          <div key={g}>
            <h4>{g}</h4>
            <ul>
              {list.map((t) => (
                <li key={t.token}>
                  <button type="button" onClick={() => props.onInsert(t.token)} title={t.example}>
                    <code>{t.token}</code> {t.label}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        );
      })}
      {props.tokens.length === 0 ? <p>No tokens for this post type yet.</p> : null}
    </div>
  );
}
