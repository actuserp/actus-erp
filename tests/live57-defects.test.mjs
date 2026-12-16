import test from "node:test"; import assert from "node:assert/strict"; import fs from "node:fs";
const read=p=>fs.readFileSync(p,"utf8");
test("waitlist root CTA scrolls to contact form",()=>{const s=read("src/components/website/block-components.tsx");assert.match(s,/waitlist.*\/#contact/s);const b=read("src/lib/website/builder.ts");assert.match(b,/headerCtaHref: "\/waitlist"/);assert.match(b,/ctaHref: "\/open-source"/)});
test("mega footer suppresses duplicate plain links",()=>assert.match(read("src/components/website/block-components.tsx"),/links\.length && !arr\(p, "columns"\)\.length/));
test("widget library defaults active business",()=>{assert.match(read("src/app/widgets/page.tsx"),/actus-entity-choice/);assert.match(read("src/app/erp/crm-app.js"),/\/widgets\?entity=" \+ encodeURIComponent\(state\.activeEntity\)/)});
test("audio save reports result and validates https",()=>{const s=read("src/lib/widget-runtime.ts");assert.match(s,/data-widget-status/);assert.match(s,/Enter an https audio URL/);assert.match(read("src/app/widgets/page.tsx"),/type: "data-set", ok:/)});
