import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
const read=(p)=>fs.readFileSync(new URL("../"+p,import.meta.url),"utf8");
test("Actus home uses canonical mega header footer",()=>{
 const s=read("src/components/website/block-components.tsx");
 assert.match(s,/ACTUS_HEADER_LINKS/); assert.match(s,/footerColumns: ACTUS_FOOTER\.columns/);
 assert.match(s,/b\.type !== "Header" && b\.type !== "Footer"/);
 assert.match(s,/actus-dropdown/); assert.match(s,/focus-within/);
});
test("staging footer links stay in staging",()=>{
 const s=read("src/components/website/block-components.tsx");
 assert.match(s,/stagingHref/); assert.match(s,/bare === "\/" \? stagingBase/);
 const page=read("src/app/website-preview/[site]/[[...slug]]/page.tsx");
 assert.match(page,/stagingBase/); assert.match(page,/siteName=\{site\.name\}/);
});
test("root staging resolves home and hero does not steal process-tree anchor",()=>{
 const s=read("src/lib/website/staging.ts"); assert.match(s,/actus-home/);
 const b=read("src/components/website/block-components.tsx");
 assert.match(b,/\["Hero","Header","Footer"\]/);
});
