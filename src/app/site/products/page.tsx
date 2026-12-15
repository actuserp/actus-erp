// Product catalog (builder F, feature 25): fed by
// purchasing:products-and-stock.
import { websiteDb, listSeedRows } from "@/lib/website/store";
import { WEBSITE_DBS } from "@/lib/website/types";
import { headers } from "next/headers";
import { getSite } from "@/lib/website/data";
import { entityTag } from "@/lib/website/access";
import { OptimizedImage } from "@/components/website/blocks";

export const dynamic = "force-dynamic";

export default async function ProductsPage() {
  const db = await websiteDb();
  const site = await getSite((await headers()).get("host"));
  const products = (await listSeedRows(db, WEBSITE_DBS.products)).rows
    .filter((r) => site && entityTag(r.get("Entity")) === site.entity && ["In stock", "Published", "Active"].includes(r.get("Status")))
    .map((r) => ({
      id: r.id, name: r.get("Product"), sku: r.get("SKU"),
      photo: r.get("Photo"), price: r.get("Price") || r.get("Unit price"),
    }));
  return (
    <div style={{ maxWidth: 800, margin: "0 auto", padding: 24 }}>
      <h1>Products</h1>
      <ul style={{ listStyle: "none", padding: 0, display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 16 }}>
        {products.map((p) => (
          <li key={p.id} style={{ border: "1px solid #ddd", borderRadius: 8, padding: 12 }}>
            <OptimizedImage src={p.photo} alt={p.name} width={400} height={300} />
            <strong>{p.name}</strong>
            <p>SKU {p.sku} · ${Number(p.price).toLocaleString()}</p>
          </li>
        ))}
      </ul>
    </div>
  );
}
