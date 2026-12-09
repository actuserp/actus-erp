// Menu block (V3): renders a website:menus menu on the public site.
// The public renderer calls getMenu(location) and passes the result here.
// This is the menu block; the Menus subpage manages the menu rows.

import type { WebsiteMenu, MenuItem } from "@/lib/website/menus";

function Items({ items }: { items: MenuItem[] }) {
  return (
    <ul style={{ listStyle: "none", display: "flex", gap: 16, margin: 0, padding: 0 }}>
      {items.map((i) => (
        <li key={i.url + i.label}>
          <a href={i.url}>{i.label}</a>
          {i.children ? <Items items={i.children} /> : null}
        </li>
      ))}
    </ul>
  );
}

export default function MenuNav({ menu }: { menu: WebsiteMenu }) {
  return (
    <nav aria-label={menu.name} data-testid="menu-nav" data-menu-id={menu.id}>
      <Items items={menu.items} />
    </nav>
  );
}
