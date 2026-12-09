// Relationship rendering (V3): a relation field as navigable output.
// The public renderer calls resolveRelations(dbKey, rowId) and passes the
// result here. Items without a public URL yet render as plain text.

import type { RelatedField } from "@/lib/website/relations";

export default function RelationList({ fields }: { fields: RelatedField[] }) {
  if (!fields.length) return null;
  return (
    <div data-testid="relation-list">
      {fields.map((f) => (
        <section key={f.columnId} style={{ marginBottom: 12 }}>
          <h3 style={{ margin: "0 0 4px" }}>{f.label}</h3>
          <ul style={{ margin: 0, paddingLeft: 18 }}>
            {f.items.map((item) => (
              <li key={item.dbKey + ":" + item.id}>
                {item.url ? <a href={item.url}>{item.title}</a> : item.title}
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
