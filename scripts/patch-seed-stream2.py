#!/usr/bin/env python3
"""Stream 2 seed patch: verticals list, Entity columns on demo-touched
databases, demo entities + access, research:features rows.

Reads the verbatim 100-category list from
~/workspace/actus-verticals-100-2026-12-08.md (never reconstructed).
Idempotent: safe to re-run; it checks for existing rows first.
"""
import json
import os
import re
import sys

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SEED_PATH = os.path.join(REPO, "seed-data", "seed.json")
SUBPAGES_PATH = os.path.join(REPO, "seed-data", "subpages.json")
VERTICALS_MD = os.path.expanduser("~/workspace/actus-verticals-100-2026-12-08.md")

# Databases that carry demo rows and therefore gain an Entity column
# (appended last; existing rows take "Entity 1"). Renewals already has
# one and is NOT in this list.
ENTITY_DBS = [
    "projects:projects", "projects:jobs", "projects:tasks",
    "marketing:content-calendar", "marketing:social-media",
    "marketing:email-campaigns", "marketing:ad-management",
    "sales:quotes-and-proposals", "databases:document-templates",
    "workflows:workflows", "workflows:process-maps",
    "workflows:sop-library-and-knowledge-base",
    "purchasing:suppliers-and-vendors", "purchasing:purchase-orders",
    "purchasing:products-and-stock",
    "hr:employees", "hr:shift-scheduling", "website:bookings",
]

DEMO_READY = {"Marketing agencies", "Advertising agencies",
              "E-commerce agencies", "Amazon agencies",
              "Full-service restaurants"}
AGENCY_ROWS = {"Marketing agencies", "Advertising agencies",
               "E-commerce agencies", "Amazon agencies"}


def parse_verticals_md(path):
    """Return [(name, group)] in order, verbatim from the md file."""
    groups = []
    current = None
    with open(path, encoding="utf-8") as f:
        for line in f:
            m = re.match(r"## (.+)\s*$", line)
            if m:
                current = m.group(1).strip()
                continue
            m = re.match(r"\d+\. (.+)\s*$", line)
            if m and current:
                groups.append((m.group(1).strip(), current))
    assert len(groups) == 100, f"expected 100 categories, got {len(groups)}"
    return groups


def main():
    seed = json.load(open(SEED_PATH, encoding="utf-8"))

    # ---- 1. Verticals list database ----
    cats = parse_verticals_md(VERTICALS_MD)
    rows = []
    for i, (name, group) in enumerate(cats, start=1):
        status = "Demo ready" if name in DEMO_READY else "List only"
        week = ""
        if name in AGENCY_ROWS:
            week = "Week 1"
        elif name == "Full-service restaurants":
            week = "Week 2"
        rows.append([f"v{i}", name, group, status, week])
    if "databases:verticals" not in seed:
        seed["databases:verticals"] = {
            "cols": [["Vertical"], ["Group"], ["Demo status", "chip"], ["Ship week"]],
            "rows": rows,
        }
        print("added databases:verticals (100 rows)")
    else:
        assert len(seed["databases:verticals"]["rows"]) == 100
        print("databases:verticals already present (100 rows)")

    # ---- 2. Entity columns ----
    for key in ENTITY_DBS:
        entry = seed[key]
        col_names = [c[0] for c in entry["cols"]]
        if "Entity" in col_names:
            print(f"{key}: Entity column already present, skipped")
            continue
        entry["cols"].append(["Entity"])
        for r in entry["rows"]:
            r.append("Entity 1")
        print(f"{key}: +Entity column, {len(entry['rows'])} rows tagged Entity 1")

    # ---- 3. Demo entities + access ----
    ents = seed["users:entities"]
    have_tags = {r[1] for r in ents["rows"]}
    for row in [
        ["ent3", "Entity 3", "Northwind Creative (Demo)", "EIN 11-2233445",
         "USD", "December 31", "NW-", "Demo checking", "Demo"],
        ["ent4", "Entity 4", "Harbor & Thyme Bistro (Demo)", "EIN 55-6677889",
         "USD", "December 31", "HT-", "Demo checking", "Demo"],
    ]:
        if row[1] not in have_tags:
            ents["rows"].append(row)
            print(f"added users:entities row {row[1]} ({row[2]})")
    access = seed["users:entity-access"]
    for r in access["rows"]:
        allowed = [s.strip() for s in str(r[2]).split(",") if s.strip()]
        if "Entity 1" in allowed and "Entity 2" in allowed:
            changed = False
            for tag in ("Entity 3", "Entity 4"):
                if tag not in allowed:
                    allowed.append(tag)
                    changed = True
            if changed:
                r[2] = ", ".join(allowed)
                print(f"entity-access {r[1]}: allowed now '{r[2]}'")

    # ---- 4. research:features ----
    feats = seed["research:features"]
    have = {r[0] for r in feats["rows"]}
    new_feats = [
        ["f126", "Demo accounts: 100 business categories as the Verticals list",
         "Shipped", "High",
         "Stream 2 (Dec 8, 2026): the verbatim 100-category list loads as a "
         "Verticals database under Databases (Name, Group, Demo status, Ship "
         "week). Agency rows (Marketing, Advertising, E-commerce, Amazon) and "
         "Full-service restaurants are Demo ready; the other 95 are list entries only."],
        ["f127", "Demo accounts: reusable demo-data loader (loadVerticalDemo)",
         "Shipped", "High",
         "Stream 2 (Dec 8, 2026): one loader for every vertical. "
         "loadVerticalDemo(db, mapsDb, slug, {entityTag, user}) in "
         "src/lib/demo-loader.ts loads a vertical dataset + config profile "
         "into a fresh entity (or an explicitly picked empty one) and refuses "
         "a target that already has data. POST /api/demo and the Settings > "
         "Modules Demo accounts section call it; the Stream 4 onboarding "
         "wizard calls the same function. Per-vertical files live in "
         "seed-data/verticals/<slug>.json for one-vertical-per-week shipping."],
        ["f128", "Demo accounts: agency demo dataset (Northwind Creative)",
         "Shipped", "Medium",
         "Stream 2 (Dec 8, 2026): fictional marketing agency in Entity 3. "
         "CRM (4 companies, 6 contacts, 5 deals), 3 projects, 3 jobs, 6 tasks, "
         "content calendar, social, email, ads, 3 quotes, 2 retainers, 3 document "
         "templates, 3 workflows, 3 process maps with pre-drawn graphs, 2 SOPs. "
         "Module preset: Purchasing and HR off (per-user-per-entity sidebar "
         "customization for the multi-entity users)."],
        ["f129", "Demo accounts: restaurant demo dataset (Harbor & Thyme Bistro)",
         "Shipped", "Medium",
         "Stream 2 (Dec 8, 2026): fictional restaurant in Entity 4. "
         "CRM (5 companies incl. 3 suppliers, 5 contacts, 3 catering deals), "
         "4 suppliers, 3 purchase orders, 6 products/stock and menu/service "
         "items, 4 bookings, 5 employees, 4 shifts, 2 catering jobs, 4 tasks, "
         "2 catering quotes, 2 document templates, 3 workflows, 3 process maps "
         "with pre-drawn graphs, 2 SOPs. Module preset: Integrations off."],
        ["f130", "Demo accounts: per-entity module presets via sidebar customization",
         "Shipped", "Medium",
         "Stream 2 (Dec 8, 2026): the Admin Modules tab stays global, so a "
         "vertical preset must not flip it. Presets are data in the vertical "
         "file (modulesOff) materialized as users:sidebar-customization rows "
         "(module:<id> Off) for the multi-entity users in the demo entity: "
         "layer 3, per-user-per-entity customization, on top of the global "
         "layer 1 and the role-permission ceiling (layer 2, untouched)."],
    ]
    for f in new_feats:
        if f[0] not in have:
            feats["rows"].append(f)
            print(f"added research:features {f[0]}")

    # Preserve the file's existing key order and 1-space indent: insert
    # the new key after databases:voice-notes (end of the databases group).
    verticals = seed.pop("databases:verticals")
    ordered = {}
    for k, v in list(seed.items()):
        ordered[k] = v
        if k == "databases:voice-notes":
            ordered["databases:verticals"] = verticals
    seed = ordered
    with open(SEED_PATH, "w", encoding="utf-8") as f:
        json.dump(seed, f, indent=1, ensure_ascii=False)
        f.write("\n")

    # ---- 5. Subpage entry for the Verticals database ----
    sub = json.load(open(SUBPAGES_PATH, encoding="utf-8"))
    dbs = sub["databases"]
    if not any(s.get("label") == "Verticals" for s in dbs):
        dbs.insert(1, {
            "label": "Verticals",
            "icon": "layers",
            "desc": "The 100 business categories Actus ships a demo for, one vertical per week after Day 100. Agency and restaurant rows are demo-ready; the rest are list entries for now.",
            "module": "m12",
        })
        print("added subpages databases > Verticals (m12)")
    with open(SUBPAGES_PATH, "w", encoding="utf-8") as f:
        json.dump(sub, f, indent=1, ensure_ascii=False)
        f.write("\n")


if __name__ == "__main__":
    main()
