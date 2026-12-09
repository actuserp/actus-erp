// Product catalog (builder F, feature 25): fed by
// purchasing:products-and-stock.
import { websiteDb, listSeedRows } from "@/lib/website/store";
import { WEBSITE_DBS } from "@/lib/website/types";
import { OptimizedImage } from "@/components/website/blocks";

export const dynamic = "force-dynamic";

export default async function ProductsPage() {
  const db = await websiteDb();
  const products = (await listSeedRows(db, WEBSITE_DBS.products)).rows.map((r) => ({
    id: r.id, name: r.get("Product"), sku: r.get("SKU"), onHand: r.get("On hand"),
    photo: r.get("Photo"), price: r.get("Unit price"),
  }));
  return (
    <main style={{ maxWidth: 800, margin: "0 auto", padding: 24 }}>
      <h1>Products</h1>
      <ul style={{ listStyle: "none", padding: 0, display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 16 }}>
        {products.map((p) => (
          <li key={p.id} style={{ border: "1px solid #ddd", borderRadius: 8, padding: 12 }}>
            <OptimizedImage src={p.photo} alt={p.name} width={400} height={300} />
            <strong>{p.name}</strong>
            <p>SKU {p.sku} · ${Number(p.price).toLocaleString()} · {p.onHand} in stock</p>
          </li>
        ))}
      </ul>
    </main>
  );
}
