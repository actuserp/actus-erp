# Actus quote-to-cash build (modules 5, 6, 9) — design notes

## Engine facts (verified in code)
- Seeded DB rows are arrays `[id, cell1, ...]` in `seed_rows`; base columns come from `seed.json` cols `[label, type?]` where type maps via `seedTypeOf`: chip->status, select, tags, money, date, file, place, else text. There is NO base "number" type; Quantity must be a custom number column (custom-columns.json, like Tasks assignee).
- Relation cells store markers: `@co:co1` (company), `@ct:c1` (contact), `@dl:d1` (deal), `@sb:module:key:id` (seeded row). Base relation columns work because `parseRel`/`relTargetOf`/`seedRelSelect` detect markers; the panel and table both render chips from them. Backlinks (`seedBacklinksForSeed`) automatically show records linking to the open one, from base cells AND custom values.
- Custom columns live in `custom_cols`/`custom_values`, seeded from `custom-columns.json` (columns + values). Types include number, money, status, relation (explicit `target`), person, date, map.
- Table footer sums Money/Number columns (`tableFooter`); Board groups by first status column; Calendar by first date column.
- Overdue: `dateCell` flags a date when `deadline` (label contains a DEADLINE_WORDS word) and not done (any chip value in DONE_WORDS) and date < TODAY. `rowIsDone` checks chip columns against DONE_WORDS.
- `chipFor(null, value)` renders a colored status pill (STAGE_COLORS first, else hash palette). `renderSeedCell` currently renders base chip/select columns grey; change it to `chipFor` for colored pills.
- Panel: `openSeedRecord` builds body from `seedPanelFields` + `seedBacklinksHtml` + `auditReportHtml`; Back history via `PANEL_HISTORY`/`pushPanelHistory`; Delete via `#panelDelete` handler and `confirmDeleteSeedRecord`.
- Saves: `api.saveSeedCell` (base cell), `api.saveSeedCustomValue` (custom), `api.createSeedRow` (blank row only). New: add `POST /api/seed-rows/create` accepting `{dbKey, id, cells, customValues}` for conversions.
- `openModal(title, sub, bodyHtml, saveLabel, onSave)` is the modal primitive.

## Data model (all inside the existing engine)
- `sales:quotes-and-proposals` base cols: Quote, Company, Deal, Contact, Subtotal (money), Tax (money), Total (money), Status (chip: Draft/Sent/Accepted/Declined/Expired), Valid until (date), Terms. Custom: taxrate (number, "Tax rate %", default 7).
- `sales:quote-lines` (new DB + subpage): base cols Line, Quote (relation), Product (relation). Custom: qty (number), unitprice (money), linetotal (money).
- `sales:sales-orders` base cols: Order, Company, Deal, Quote, Subtotal, Tax, Total (money), Delivery due (date), Status (chip: Confirmed/In production/Awaiting parts/Ready for delivery/Delivered/Invoiced/Paid/Cancelled). Custom: taxrate.
- `sales:order-lines` (new): same shape as quote-lines, parent Order.
- `accounting:invoices-and-payments` base cols: Invoice, Company, Sales order, Amount, Amount paid, Amount owed (money), Due date (date), Status (chip: Draft/Sent/Partially paid/Paid/Overdue). Custom: taxrate.
- `accounting:invoice-lines` (new): same line shape, parent Invoice.
- `accounting:payments` (new DB + subpage): base cols Payment, Invoice (relation), Amount (money), Date (date), Method (chip: Bank transfer/Card/Check/Cash).
- `purchasing:products-and-stock`: add base column Unit price (money); prices for pd1..pd6; add pd7 (Task chair, ergonomic, $420), pd8 (Desk lamp, LED, $56).
- `stage-colors.json`: semantic colors for the new statuses (Accepted/Paid green, Overdue/Declined/Cancelled red, Partially paid/In production/Awaiting parts amber, Sent/Confirmed/Invoiced blue, Draft/Expired grey, Delivered/Ready for delivery green/purple).
- DEADLINE_WORDS += "valid" (no existing label contains it; makes "Valid until" a deadline). DONE_WORDS += "accepted", "declined", "expired".
- Derived status (display only, stored status unchanged): quote Sent/Draft + Valid until < TODAY => "Expired"; invoice Sent/Partially paid + Due date < TODAY => "Overdue". Applied in `seedValueForCol` and `renderSeedCellForCol` for those two DBs; panel select keeps the stored value.
- Recompute helpers: `recomputeLine` (qty x unit price -> line total, then parent), `recomputeDocument` (sum line totals -> Subtotal, Tax = round(subtotal*rate/100), Total), `recomputeInvoice` (sum payments -> Amount paid, Owed = max(0, Amount - paid), status Paid/Partially paid/Sent). Hooked into `bindSeedPanelEvents` change handlers (base + custom + relation) and both delete paths.
- Convert actions (panel action row in `openSeedRecord`, plus "New quote" on the deal CRM panel): Quote "Convert to order" (copies lines, sets quote Accepted, order status Confirmed, delivery due = today+14); Order "Create invoice" (sets order Invoiced, invoice due = today+30, status Sent); Invoice "Record payment" / "Mark paid" (modal: amount/date/method; Mark paid prefills full balance). Doc numbering: next Q-/SO-/INV-/PAY- number scanned from existing titles.
- Chain section (`chainHtml`, like `auditReportHtml`) in the seed panel for quotes/orders/invoices/payments/lines: Deal -> Quote -> Order -> Invoice -> Paid with chips, statuses, and balance.
- Product price autofill: picking a Product on a line fills Unit price from the product (if the line price is empty/0).

## Seed chains (all fictional, movie-themed; tax 7% except q9 at 0%)
- q1 Q-1048 Kitchen refresh add ons (co1/d1/c1, Accepted) -> so1 SO-1042 (In production) -> in1 INV-2214 (Partially paid, paid 4500, owed 9196, due 2026-12-20). Lines 9600+1160+2040=12800, tax 896, total 13696. Payments pay1 2500 (2026-12-01, Bank transfer), pay2 2000 (2026-12-04, Card).
- q2 Q-1047 Website rebuild, phase 1 (co3/d3/c3, Accepted) -> so2 SO-1041 (Delivered) -> in2 INV-2213 (Paid 7062). Lines 5200+1400=6600, tax 462, total 7062. Payment pay3 7062 (2026-12-06, Bank transfer).
- q3 Q-1046 Fleet service agreement, year 1 (co4/d4/c4, Accepted) -> so3 SO-1039 (Awaiting parts) -> in3 INV-2212 (Sent, overdue, due 2026-12-03, owed 12840). Lines 10200+1800=12000, tax 840, total 12840. (Notification feed already references in3 as overdue.)
- q4 Q-1045 POS upgrade bundle (co8/d8/c8, Accepted) -> so4 SO-1036 (Delivered) -> in4 INV-2211 (Paid 6531). Lines 4600+304+1200=6104, tax 427, total 6531. Payment pay4 6531 (2026-12-05, Check).
- q5 Q-1049 Office fit-out, phase 1 (co5/d6/c6, Accepted) -> so5 SO-1043 (Confirmed) -> in5 INV-2215 (Sent, due 2026-12-25, owed 19962). Lines 14400+280+576+3400=18656, tax 1306, total 19962.
- q6 Q-1050 Parking lot resurfacing (co2/d17/c14, Accepted) -> so6 SO-1044 (In production) -> in6 INV-2216 (Partially paid, overdue, due 2026-12-05, paid 5000, owed 10515). Lines 12000+2500=14500, tax 1015, total 15515. Payments pay5 3000 (2026-12-01, Bank transfer), pay6 2000 (2026-12-02, Bank transfer).
- q7 Q-1051 Warehouse racking install (co1/d13/c10, Sent, valid 2026-12-16) — the convert demo target, no order yet. Lines 720+456+1360=2536, tax 178, total 2714.
- q8 Q-1052 Showroom lighting upgrade (co1/d14/c11, Declined, valid 2026-11-30). Lines 560+680=1240, tax 87, total 1327.
- q9 Q-1053 Landscaping retainer, quarterly (co21/d9/c9, Draft, tax rate 0, valid 2026-12-31). Lines 3600, tax 0, total 3600.
- New rows: products +2, quotes +5 (4->9), quote-lines 22, orders +2 (4->6), order-lines 16, invoices +2 (4->6), invoice-lines 16, payments 6 = +71 seeded rows (566 -> 637), databases 110 -> 114.
