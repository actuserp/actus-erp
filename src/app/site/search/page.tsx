// Public site search page (builder F, feature 17).
import { SearchBox } from "@/components/website/blocks";

export const dynamic = "force-dynamic";

export default function SiteSearch() {
  return (
    <main style={{ maxWidth: 800, margin: "0 auto", padding: 24 }}>
      <h1>Search the site</h1>
      <SearchBox />
      <p>Results update as you type, from live pages and posts.</p>
    </main>
  );
}
