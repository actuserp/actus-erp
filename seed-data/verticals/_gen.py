#!/usr/bin/env python3
"""Generate seed-data/verticals/agency.json and restaurants.json.

Demo datasets for the Actus demo-data loader (Stream 2, Dec 8 2026).
All business and person names are invented for the demo; no real names
from the user's life. Emails use .example domains, like the rest of the
seed data. Money is USD. Dates are Dec 2026, matching the seed's today.
"""
import json
import os

OUT = os.path.dirname(os.path.abspath(__file__))


def build_map(map_id, title, steps):
    """steps: list of dicts {title, role, minutes, rework, rate, perMonth,
    linkDbKey, linkRecordId, details}. Lays nodes out left to right in
    rows of seven, Start -> step 1 -> ... -> End (same layout the
    builder's Place-steps button uses: gapX 220, gapY 180, row y 382)."""
    nodes = [{"id": f"n-{map_id}-start", "kind": "start", "title": "Start",
              "x": 60, "y": 382}]
    edges = []
    step_objs = []
    prev = f"n-{map_id}-start"
    for i, s in enumerate(steps, start=1):
        col = (i - 1) % 7
        row = (i - 1) // 7
        node_id = f"n-{map_id}-{i}"
        step_id = f"s-{map_id}-{i}"
        nodes.append({"id": node_id, "kind": "task", "title": s["title"],
                      "x": 60 + (col + 1) * 220, "y": 382 + row * 180,
                      "stepId": step_id})
        step_objs.append({
            "id": step_id, "title": s["title"],
            "details": s.get("details", ""), "role": s["role"],
            "minutesPerRun": s["minutes"], "reworkMinutesPerRun": s.get("rework", 0),
            "hourlyRate": s["rate"], "timesPerMonth": s["perMonth"],
            "linkDbKey": s.get("linkDbKey", ""), "linkRecordId": s.get("linkRecordId", ""),
        })
        edges.append({"id": f"e-{map_id}-{i}", "from": prev, "to": node_id})
        prev = node_id
    last_col = (len(steps) - 1) % 7
    last_row = (len(steps) - 1) // 7
    nodes.append({"id": f"n-{map_id}-end", "kind": "end", "title": "End",
                  "x": 60 + (last_col + 2) * 220, "y": 382 + last_row * 180})
    edges.append({"id": f"e-{map_id}-end", "from": prev, "to": f"n-{map_id}-end"})
    return {"id": map_id, "title": title,
            "current": {"nodes": nodes, "edges": edges, "steps": step_objs}}


def S(title, role, minutes, rate, perMonth, **kw):
    d = {"title": title, "role": role, "minutes": minutes,
         "rate": rate, "perMonth": perMonth}
    d.update(kw)
    return d


AGENCY = {
    "slug": "agency",
    "name": "Marketing agency",
    "listRows": ["Marketing agencies", "Advertising agencies",
                 "E-commerce agencies", "Amazon agencies"],
    "shipWeek": "Week 1",
    "entity": {
        "id": "ent3", "tag": "Entity 3",
        "legalName": "Demo Company",
        "taxId": "", "currency": "USD",
        "fiscalYearEnd": "December 31", "invoicePrefix": "DEMO-",
        "bankAccounts": "Demo checking", "status": "Demo",
    },
    # Modules off for an agency: no inventory or suppliers (Purchasing),
    # and no HR module (a 9-person team managed through Projects and
    # Workflows in this demo). Everything else stays on.
    "modulesOff": ["purchasing", "hr"],
    "presetUsers": ["Brendan Steele", "Veronica Corningstone"],
    "crm": {
        "companies": [
            {"id": "co-ag0", "name": "Northwind Creative (Demo)",
             "industry": "Marketing and advertising", "type": "Own business",
             "since": "2024", "review": "2026-12-08", "owner": 0,
             "address": "214 Meridian Ave, Charlotte, NC 28203",
             "entity": "Entity 3", "location": "Fort Mill", "department": "Sales"},
            {"id": "co-ag1", "name": "Bluebell Fitness Co.",
             "industry": "Health and wellness", "type": "Client",
             "since": "2025", "review": "2026-12-15", "owner": 0,
             "address": "48 Harbor St, Fort Mill, SC 29708",
             "entity": "Entity 3", "location": "Fort Mill", "department": "Sales"},
            {"id": "co-ag2", "name": "Maple & Main Realty",
             "industry": "Real estate", "type": "Client",
             "since": "2025", "review": "2026-12-12", "owner": 1,
             "address": "12 Oak St, Fort Mill, SC 29708",
             "entity": "Entity 3", "location": "Fort Mill", "department": "Sales"},
            {"id": "co-ag3", "name": "Copperline Coffee Roasters",
             "industry": "Food and drink", "type": "Prospect",
             "since": "2026", "review": "2026-12-18", "owner": 0,
             "address": "7 Roast Way, Charlotte, NC 28202",
             "entity": "Entity 3", "location": "Fort Mill", "department": "Sales"},
        ],
        "contacts": [
            {"id": "c-ag1", "name": "Maya Chen", "company": "Bluebell Fitness Co.",
             "companyId": "co-ag1", "role": "Marketing director", "status": "Customer",
             "email": "maya@bluebellfitness.example", "follow": "2026-12-15", "owner": 0,
             "entity": "Entity 3", "location": "Fort Mill", "department": "Sales"},
            {"id": "c-ag2", "name": "Sam Okafor", "company": "Bluebell Fitness Co.",
             "companyId": "co-ag1", "role": "Owner", "status": "Customer",
             "email": "sam@bluebellfitness.example", "follow": "2026-12-16", "owner": 0,
             "entity": "Entity 3", "location": "Fort Mill", "department": "Sales"},
            {"id": "c-ag3", "name": "Elena Ruiz", "company": "Maple & Main Realty",
             "companyId": "co-ag2", "role": "Broker owner", "status": "Customer",
             "email": "elena@mapleandmain.example", "follow": "2026-12-12", "owner": 1,
             "entity": "Entity 3", "location": "Fort Mill", "department": "Sales"},
            {"id": "c-ag4", "name": "Tom Becker", "company": "Maple & Main Realty",
             "companyId": "co-ag2", "role": "Operations manager", "status": "Active",
             "email": "tom@mapleandmain.example", "follow": "2026-12-14", "owner": 1,
             "entity": "Entity 3", "location": "Fort Mill", "department": "Sales"},
            {"id": "c-ag5", "name": "Nina Kowalski", "company": "Copperline Coffee Roasters",
             "companyId": "co-ag3", "role": "Owner", "status": "Lead",
             "email": "nina@copperlinecoffee.example", "follow": "2026-12-18", "owner": 0,
             "entity": "Entity 3", "location": "Fort Mill", "department": "Sales"},
            {"id": "c-ag6", "name": "Priya Nair", "company": "Northwind Creative (Demo)",
             "companyId": "co-ag0", "role": "Account manager", "status": "Active",
             "email": "priya@northwindcreative.example", "follow": "2026-12-10", "owner": 0,
             "entity": "Entity 3", "location": "Fort Mill", "department": "Sales"},
        ],
        "deals": [
            {"id": "d-ag1", "name": "Bluebell Fitness Q1 retainer",
             "company": "Bluebell Fitness Co.", "companyId": "co-ag1",
             "contact": "Maya Chen", "contactId": "c-ag1", "stage": "Negotiation",
             "value": 5400, "next": "2026-12-15", "owner": 0,
             "entity": "Entity 3", "location": "Fort Mill", "department": "Sales",
             "project": "Bluebell Fitness Q1 campaign"},
            {"id": "d-ag2", "name": "Maple & Main listing campaign",
             "company": "Maple & Main Realty", "companyId": "co-ag2",
             "contact": "Elena Ruiz", "contactId": "c-ag3", "stage": "Proposal",
             "value": 3800, "next": "2026-12-14", "owner": 1,
             "entity": "Entity 3", "location": "Fort Mill", "department": "Sales",
             "project": "Maple & Main spring listings"},
            {"id": "d-ag3", "name": "Copperline Coffee launch package",
             "company": "Copperline Coffee Roasters", "companyId": "co-ag3",
             "contact": "Nina Kowalski", "contactId": "c-ag5", "stage": "Qualified",
             "value": 7200, "next": "2026-12-18", "owner": 0,
             "entity": "Entity 3", "location": "Fort Mill", "department": "Sales",
             "project": "Copperline launch"},
            {"id": "d-ag4", "name": "Bluebell Fitness holiday push",
             "company": "Bluebell Fitness Co.", "companyId": "co-ag1",
             "contact": "Sam Okafor", "contactId": "c-ag2", "stage": "Won",
             "value": 2900, "next": "2026-12-09", "owner": 0,
             "entity": "Entity 3", "location": "Fort Mill", "department": "Sales",
             "project": "Bluebell holiday push"},
            {"id": "d-ag5", "name": "Maple & Main SEO retainer",
             "company": "Maple & Main Realty", "companyId": "co-ag2",
             "contact": "Elena Ruiz", "contactId": "c-ag3", "stage": "Contacted",
             "value": 2400, "next": "2026-12-16", "owner": 1,
             "entity": "Entity 3", "location": "Fort Mill", "department": "Sales",
             "project": "Maple & Main SEO"},
        ],
    },
    # Seed rows WITHOUT the Entity cell: the loader appends the target
    # entity tag for databases that carry an Entity column.
    "seedRows": {
        "projects:projects": [
            ["pj-ag1", "Bluebell Fitness Q1 campaign", "@co:co-ag1", "In progress",
             "2027-03-31", "Fort Mill", "Delivery/Operations", 16200],
            ["pj-ag2", "Maple & Main spring listings", "@co:co-ag2", "In progress",
             "2027-02-28", "Fort Mill", "Delivery/Operations", 11400],
            ["pj-ag3", "Copperline launch", "@co:co-ag3", "Planning",
             "2027-04-15", "Fort Mill", "Delivery/Operations", 7200],
        ],
        "projects:jobs": [
            ["j-ag1", "Bluebell Q1 ad sets build", "@co:co-ag1", "In progress",
             "2026-12-08", "2026-12-19", "214 Meridian Ave, Charlotte, NC 28203",
             "Fort Mill", "Delivery/Operations"],
            ["j-ag2", "Maple & Main photo day", "@co:co-ag2", "Scheduled",
             "2026-12-16", "2026-12-16", "12 Oak St, Fort Mill, SC 29708",
             "Fort Mill", "Delivery/Operations"],
            ["j-ag3", "Copperline brand shoot", "@co:co-ag3", "Scheduled",
             "2027-01-06", "2027-01-07", "214 Meridian Ave, Charlotte, NC 28203",
             "Fort Mill", "Delivery/Operations"],
        ],
        "projects:tasks": [
            ["t-ag1", "Draft Bluebell January ad copy", "In progress", "2026-12-10",
             "High", "Priya Nair"],
            ["t-ag2", "Build Maple & Main landing page", "To do", "2026-12-15",
             "High", "Devon Marsh"],
            ["t-ag3", "Launch Copperline teaser ads", "To do", "2026-12-17",
             "Medium", "Lena Fischer"],
            ["t-ag4", "Write Bluebell February email", "To do", "2026-12-12",
             "Medium", "Omar Haddad"],
            ["t-ag5", "Send Maple & Main monthly report", "In progress", "2026-12-11",
             "High", "Priya Nair"],
            ["t-ag6", "Refresh Copperline logo files", "To do", "2026-12-19",
             "Low", "Devon Marsh"],
        ],
        "marketing:content-calendar": [
            ["ctn-ag1", "Bluebell New Year challenge post", "Instagram", "2026-12-09",
             "Scheduled", "Northwind Creative", "", ""],
            ["ctn-ag2", "Maple & Main sold story", "Facebook", "2026-12-12",
             "Scheduled", "Northwind Creative", "", ""],
            ["ctn-ag3", "Copperline behind the roast", "Instagram", "2026-12-16",
             "Draft", "Northwind Creative", "", ""],
            ["ctn-ag4", "Bluebell trainer tip reel", "TikTok", "2026-12-18",
             "Draft", "Northwind Creative", "", ""],
        ],
        "marketing:social-media": [
            ["sm-ag1", "Bluebell challenge launch",
             "Northwind Creative kicks off the Bluebell New Year challenge today. Thirty days, one small habit a day, and a community keeping each other honest. If your gym or studio wants the challenge kit, message us and we will send it over.",
             "The Bluebell New Year challenge starts today. Thirty days, one small habit a day. Join us.",
             "", "LinkedIn + Facebook", "2026-12-09", "Scheduled", "", ""],
            ["sm-ag2", "Maple & Main just sold",
             "Maple & Main just sold its latest listing after nine days on the market. Three open houses, twelve private showings, and one very happy seller. Northwind Creative ran the launch campaign from first photos to final post.",
             "Just sold: the latest Maple & Main listing went in nine days. Congratulations to the sellers.",
             "", "Facebook", "2026-12-12", "Scheduled", "", ""],
            ["sm-ag3", "Copperline roast day",
             "Roast day at Copperline Coffee, and the Northwind Creative team was there with the camera. Fresh beans, a full house, and a line out the door before 8 in the morning. The launch photos go out to the mailing list this week.",
             "Roast day at Copperline Coffee. Fresh beans, a full house, and a line out the door before 8.",
             "", "LinkedIn", "2026-12-16", "Draft", "", ""],
        ],
        "marketing:email-campaigns": [
            ["em-ag1", "Bluebell January challenge invite", "Bluebell members", 1240, 512, "Scheduled"],
            ["em-ag2", "Maple & Main new listings", "Maple buyers list", 860, 301, "Sent"],
            ["em-ag3", "Copperline launch waitlist", "Copperline subscribers", 430, 188, "Draft"],
        ],
        "marketing:ad-management": [
            ["ad-ag1", "Bluebell New Year signups", "Meta", 900, 74],
            ["ad-ag2", "Maple & Main spring listings", "Google", 650, 41],
            ["ad-ag3", "Copperline launch teaser", "Meta", 400, 22],
        ],
        "sales:quotes-and-proposals": [
            ["q-ag1", "Q-2001 Bluebell Q1 retainer", "@co:co-ag1", "@dl:d-ag1", "@ct:c-ag1",
             5400, 378, 5778, "Accepted", "2026-12-31", "Monthly retainer, net 15 days.",
             "Fort Mill", "Delivery/Operations", "Bluebell Fitness Q1 campaign"],
            ["q-ag2", "Q-2002 Maple & Main listing campaign", "@co:co-ag2", "@dl:d-ag2", "@ct:c-ag3",
             3800, 266, 4066, "Sent", "2026-12-28", "Net 30 days.",
             "Fort Mill", "Delivery/Operations", "Maple & Main spring listings"],
            ["q-ag3", "Q-2003 Copperline launch package", "@co:co-ag3", "@dl:d-ag3", "@ct:c-ag5",
             7200, 504, 7704, "Draft", "2027-01-15", "Net 30 days.",
             "Fort Mill", "Delivery/Operations", "Copperline launch"],
        ],
        # Renewals already carry an Entity column in seed.json; rows here
        # are stored WITHOUT it, like every other database, and the loader
        # appends the target entity tag.
        "sales:renewals-and-retainers": [
            ["rn-ag1", "Bluebell monthly retainer", "@co:co-ag1", 1800,
             "2027-01-05", "Monthly", "Active", "", "No"],
            ["rn-ag2", "Maple & Main SEO retainer", "@co:co-ag2", 800,
             "2027-01-09", "Monthly", "Active", "", "No"],
        ],
        "databases:document-templates": [
            ["dt-ag1", "Client onboarding checklist", "Onboarding", "2026-12-01", 12],
            ["dt-ag2", "Monthly report template", "Reporting", "2026-11-20", 9],
            ["dt-ag3", "Campaign brief template", "Campaigns", "2026-11-15", 14],
        ],
        "workflows:workflows": [
            ["wf-ag1", "Client onboarding", "New client signed", 3, "Active", "2026-12-10", "Account manager"],
            ["wf-ag2", "Campaign launch", "Campaign approved", 5, "Active", "2026-12-12", "Media buyer"],
            ["wf-ag3", "Monthly reporting", "Month end", 4, "Active", "2026-12-11", "Analyst"],
        ],
        "workflows:process-maps": [
            ["pm-ag1", "[Demo · Agency] Client onboarding", 7, "Priya Nair", "2026-12-08"],
            ["pm-ag2", "[Demo · Agency] Campaign launch", 8, "Lena Fischer", "2026-12-08"],
            ["pm-ag3", "[Demo · Agency] Monthly reporting", 6, "Omar Haddad", "2026-12-08"],
        ],
        "workflows:sop-library-and-knowledge-base": [
            ["sop-ag1", "How to run a client onboarding call", "Onboarding", "2026-12-02", 24],
            ["sop-ag2", "Monthly report checklist", "Reporting", "2026-12-05", 31],
        ],
        # Sidebar-customization rows ARE stored with their Entity cell:
        # Entity is a data column here, not an appended scope tag.
        "users:sidebar-customization": [
            ["sc-ag-ron-purchasing", "Brendan Steele", "Entity 3", "module:purchasing", "Off"],
            ["sc-ag-ron-hr", "Brendan Steele", "Entity 3", "module:hr", "Off"],
            ["sc-ag-veronica-purchasing", "Veronica Corningstone", "Entity 3", "module:purchasing", "Off"],
            ["sc-ag-veronica-hr", "Veronica Corningstone", "Entity 3", "module:hr", "Off"],
        ],
    },
    "customValues": {
        "workflows:workflows": {
            "owner": {"wf-ag1": "Priya Nair", "wf-ag2": "Lena Fischer", "wf-ag3": "Omar Haddad"},
            "deal": {"wf-ag1": "@dl:d-ag1", "wf-ag2": "@dl:d-ag2", "wf-ag3": "@dl:d-ag1"},
            "company": {"wf-ag1": "@co:co-ag1", "wf-ag2": "@co:co-ag2", "wf-ag3": "@co:co-ag1"},
            "job": {"wf-ag2": "@sb:projects:jobs:j-ag1"},
            "map": {"wf-ag1": "pm-ag1", "wf-ag2": "pm-ag2", "wf-ag3": "pm-ag3"},
        },
        "projects:tasks": {
            "assignee": {"t-ag1": "Priya Nair", "t-ag2": "Devon Marsh", "t-ag3": "Lena Fischer",
                         "t-ag4": "Omar Haddad", "t-ag5": "Priya Nair", "t-ag6": "Devon Marsh"},
            "deal": {"t-ag1": "@dl:d-ag1", "t-ag2": "@dl:d-ag2", "t-ag3": "@dl:d-ag3",
                     "t-ag5": "@dl:d-ag2"},
            "company": {"t-ag1": "@co:co-ag1", "t-ag2": "@co:co-ag2", "t-ag3": "@co:co-ag3",
                        "t-ag4": "@co:co-ag1", "t-ag5": "@co:co-ag2", "t-ag6": "@co:co-ag3"},
            "job": {"t-ag1": "@sb:projects:jobs:j-ag1", "t-ag2": "@sb:projects:jobs:j-ag2",
                    "t-ag3": "@sb:projects:jobs:j-ag3"},
        },
        "sales:quotes-and-proposals": {
            "taxrate": {"q-ag1": 7, "q-ag2": 7, "q-ag3": 7},
        },
    },
    "maps": [
        build_map("pm-ag1", "[Demo · Agency] Client onboarding", [
            S("Sign the agreement", "Account manager", 30, 65, 2,
              linkDbKey="crm:deals", linkRecordId="d-ag1"),
            S("Collect brand assets", "Account manager", 45, 65, 2),
            S("Set up ad accounts", "Media buyer", 60, 70, 2),
            S("Kickoff call", "Account manager", 60, 65, 2),
            S("Build the first campaign", "Media buyer", 120, 70, 2,
              linkDbKey="projects:jobs", linkRecordId="j-ag1"),
            S("Launch and check tracking", "Analyst", 45, 60, 2),
            S("Send the week-one update", "Account manager", 20, 65, 2),
        ]),
        build_map("pm-ag2", "[Demo · Agency] Campaign launch", [
            S("Approve the brief", "Account manager", 30, 65, 4),
            S("Write the ad copy", "Copywriter", 90, 60, 4),
            S("Design the creatives", "Designer", 120, 70, 4),
            S("Build the landing page", "Designer", 180, 70, 4),
            S("Set up tracking", "Analyst", 60, 60, 4),
            S("Launch the campaign", "Media buyer", 45, 70, 4),
            S("Check the first 48 hours", "Analyst", 30, 60, 4),
            S("Report the first results", "Account manager", 45, 65, 4),
        ]),
        build_map("pm-ag3", "[Demo · Agency] Monthly reporting", [
            S("Pull the ad platform numbers", "Analyst", 45, 60, 4),
            S("Pull the website numbers", "Analyst", 30, 60, 4),
            S("Write the summary", "Account manager", 60, 65, 4),
            S("Build the report deck", "Designer", 60, 70, 4),
            S("Send the report", "Account manager", 15, 65, 4),
            S("Book the review call", "Account manager", 10, 65, 4),
        ]),
    ],
}

RESTAURANT = {
    "slug": "restaurants",
    "name": "Restaurant",
    "listRows": ["Full-service restaurants"],
    "shipWeek": "Week 2",
    "entity": {
        "id": "ent3", "tag": "Entity 3",
        "legalName": "Demo Company",
        "taxId": "", "currency": "USD",
        "fiscalYearEnd": "December 31", "invoicePrefix": "DEMO-",
        "bankAccounts": "Demo checking", "status": "Demo",
    },
    # Modules off for a restaurant: no connected apps in this demo
    # (Integrations). Everything else is in daily use.
    "modulesOff": ["integrations"],
    "presetUsers": ["Brendan Steele", "Veronica Corningstone"],
    "crm": {
        "companies": [
            {"id": "co-rt0", "name": "Harbor & Thyme Bistro (Demo)",
             "industry": "Food and drink", "type": "Own business",
             "since": "2023", "review": "2026-12-08", "owner": 0,
             "address": "9 Dockside Ln, Fort Mill, SC 29708",
             "entity": "Entity 3", "location": "Fort Mill", "department": "Sales"},
            {"id": "co-rt1", "name": "Piedmont Produce Co.",
             "industry": "Food and drink", "type": "Supplier",
             "since": "2024", "review": "2026-12-10", "owner": 0,
             "address": "400 Farm Rd, Fort Mill, SC 29708",
             "entity": "Entity 3", "location": "Fort Mill", "department": "Sales"},
            {"id": "co-rt2", "name": "Harbor Seafood Supply",
             "industry": "Food and drink", "type": "Supplier",
             "since": "2024", "review": "2026-12-11", "owner": 0,
             "address": "22 Pier St, Charlotte, NC 28202",
             "entity": "Entity 3", "location": "Fort Mill", "department": "Sales"},
            {"id": "co-rt3", "name": "Blue Ridge Dairy",
             "industry": "Food and drink", "type": "Supplier",
             "since": "2025", "review": "2026-12-09", "owner": 0,
             "address": "88 Dairy Ln, Fort Mill, SC 29708",
             "entity": "Entity 3", "location": "Fort Mill", "department": "Sales"},
            {"id": "co-rt4", "name": "Willow Creek Events",
             "industry": "Events", "type": "Client",
             "since": "2025", "review": "2026-12-15", "owner": 0,
             "address": "15 Willow Way, Fort Mill, SC 29708",
             "entity": "Entity 3", "location": "Fort Mill", "department": "Sales"},
        ],
        "contacts": [
            {"id": "c-rt1", "name": "Rosa Delgado", "company": "Harbor & Thyme Bistro (Demo)",
             "companyId": "co-rt0", "role": "General manager", "status": "Active",
             "email": "rosa@harborandthyme.example", "follow": "2026-12-10", "owner": 0,
             "entity": "Entity 3", "location": "Fort Mill", "department": "Sales"},
            {"id": "c-rt2", "name": "Marcus Webb", "company": "Piedmont Produce Co.",
             "companyId": "co-rt1", "role": "Sales rep", "status": "Active",
             "email": "marcus@piedmontproduce.example", "follow": "2026-12-10", "owner": 0,
             "entity": "Entity 3", "location": "Fort Mill", "department": "Sales"},
            {"id": "c-rt3", "name": "Aisha Bello", "company": "Harbor Seafood Supply",
             "companyId": "co-rt2", "role": "Account manager", "status": "Active",
             "email": "aisha@harborseafood.example", "follow": "2026-12-11", "owner": 0,
             "entity": "Entity 3", "location": "Fort Mill", "department": "Sales"},
            {"id": "c-rt4", "name": "Grace Nakamura", "company": "Willow Creek Events",
             "companyId": "co-rt4", "role": "Events coordinator", "status": "Customer",
             "email": "grace@willowcreekevents.example", "follow": "2026-12-15", "owner": 0,
             "entity": "Entity 3", "location": "Fort Mill", "department": "Sales"},
            {"id": "c-rt5", "name": "Liam O'Connor", "company": "Harbor & Thyme Bistro (Demo)",
             "companyId": "co-rt0", "role": "Head chef", "status": "Active",
             "email": "liam@harborandthyme.example", "follow": "2026-12-12", "owner": 0,
             "entity": "Entity 3", "location": "Fort Mill", "department": "Sales"},
        ],
        "deals": [
            {"id": "d-rt1", "name": "Willow Creek holiday party catering",
             "company": "Willow Creek Events", "companyId": "co-rt4",
             "contact": "Grace Nakamura", "contactId": "c-rt4", "stage": "Proposal",
             "value": 4200, "next": "2026-12-15", "owner": 0,
             "entity": "Entity 3", "location": "Fort Mill", "department": "Sales",
             "project": "Willow Creek holiday party"},
            {"id": "d-rt2", "name": "New Year brunch buyout",
             "company": "Harbor & Thyme Bistro (Demo)", "companyId": "co-rt0",
             "contact": "Rosa Delgado", "contactId": "c-rt1", "stage": "Negotiation",
             "value": 6500, "next": "2026-12-12", "owner": 0,
             "entity": "Entity 3", "location": "Fort Mill", "department": "Sales",
             "project": "New Year brunch buyout"},
            {"id": "d-rt3", "name": "Spring wedding tasting",
             "company": "Willow Creek Events", "companyId": "co-rt4",
             "contact": "Grace Nakamura", "contactId": "c-rt4", "stage": "Qualified",
             "value": 1800, "next": "2026-12-18", "owner": 0,
             "entity": "Entity 3", "location": "Fort Mill", "department": "Sales",
             "project": "Spring wedding tasting"},
        ],
    },
    "seedRows": {
        "purchasing:suppliers-and-vendors": [
            ["sv-rt1", "Piedmont Produce Co.", "Net 14", "2", "4.8"],
            ["sv-rt2", "Harbor Seafood Supply", "Net 7", "1", "4.9"],
            ["sv-rt3", "Blue Ridge Dairy", "Net 14", "0", "4.7"],
            ["sv-rt4", "Dockside Linen Service", "Net 30", "0", "4.2"],
        ],
        "purchasing:purchase-orders": [
            ["po-rt1", "PO-501 Produce, week of Dec 8",
             "@sb:purchasing:suppliers-and-vendors:sv-rt1", 640, "Ordered", "2026-12-10"],
            ["po-rt2", "PO-502 Seafood, weekend service",
             "@sb:purchasing:suppliers-and-vendors:sv-rt2", 1120, "Ordered", "2026-12-11"],
            ["po-rt3", "PO-503 Dairy and eggs",
             "@sb:purchasing:suppliers-and-vendors:sv-rt3", 380, "Received", "2026-12-09"],
        ],
        "purchasing:products-and-stock": [
            ["pd-rt1", "Heirloom tomatoes, case", "PRD-TOM-01", 12, 4, "", 18.5],
            ["pd-rt2", "Atlantic salmon fillets, lb", "SEA-SAL-02", 40, 10, "", 14.25],
            ["pd-rt3", "House salad mix, case", "PRD-SAL-03", 8, 3, "", 22],
            ["pd-rt4", "Bistro dinner menu, printed", "MNU-DIN-04", 60, 20, "", 1.2],
            ["pd-rt5", "Private dining room hire", "SRV-PDR-01", 1, 0, "", 350],
            ["pd-rt6", "Catering delivery set-up", "SRV-CAT-02", 1, 0, "", 95],
        ],
        "website:bookings": [
            ["bk-rt1", "Anniversary dinner, table 12", "Dana Whitfield", "Anniversary dinner",
             "2026-12-12", "19:00", "Confirmed"],
            ["bk-rt2", "Birthday table, 8 guests", "Chris Dalton", "Birthday dinner",
             "2026-12-13", "18:30", "Confirmed"],
            ["bk-rt3", "Willow Creek tasting", "Grace Nakamura", "Catering tasting",
             "2026-12-18", "12:00", "Confirmed"],
            ["bk-rt4", "Private dining room, 20 guests", "Fatima Al-Sayed", "Private dining",
             "2026-12-19", "19:30", "Pending"],
        ],
        "hr:employees": [
            ["e-rt1", "Rosa Delgado", "General manager", "2023-05-01", "Active",
             "Front of house", 28, "rosa@harborandthyme.example", "803-555-0141",
             "Salary", 1100, "First Bank", "123456780", "100200300", "Checking"],
            ["e-rt2", "Liam O'Connor", "Head chef", "2023-05-01", "Active",
             "Kitchen", 32, "liam@harborandthyme.example", "803-555-0142",
             "Salary", 1250, "First Bank", "123456780", "100200301", "Checking"],
            ["e-rt3", "Ben Carter", "Server", "2024-02-15", "Active",
             "Front of house", 18, "ben.carter@example.com", "803-555-0143",
             "Hourly", "", "Community Credit Union", "234567898", "200300400", "Checking"],
            ["e-rt4", "Sofia Marino", "Server", "2024-06-01", "Active",
             "Front of house", 18, "sofia.marino@example.com", "803-555-0144",
             "Hourly", "", "Community Credit Union", "234567898", "200300401", "Savings"],
            ["e-rt5", "Dev Patel", "Line cook", "2025-01-10", "Active",
             "Kitchen", 22, "dev.patel@example.com", "803-555-0145",
             "Hourly", "", "Community Credit Union", "234567898", "200300402", "Checking"],
        ],
        "hr:shift-scheduling": [
            ["sh-rt1", "Friday dinner service", "Front of house", "17:00-22:00", "Fri"],
            ["sh-rt2", "Saturday brunch", "Front of house", "09:00-14:00", "Sat"],
            ["sh-rt3", "Saturday dinner, kitchen", "Kitchen", "16:00-23:00", "Sat"],
            ["sh-rt4", "Sunday brunch", "Kitchen", "09:00-14:00", "Sun"],
        ],
        "projects:jobs": [
            ["j-rt1", "Willow Creek holiday party", "@co:co-rt4", "Scheduled",
             "2026-12-19", "2026-12-19", "9 Dockside Ln, Fort Mill, SC 29708",
             "Fort Mill", "Delivery/Operations"],
            ["j-rt2", "New Year brunch buyout", "@co:co-rt0", "Planning",
             "2027-01-01", "2027-01-01", "9 Dockside Ln, Fort Mill, SC 29708",
             "Fort Mill", "Delivery/Operations"],
        ],
        "projects:tasks": [
            ["t-rt1", "Confirm Willow Creek headcount", "To do", "2026-12-15",
             "High", "Rosa Delgado"],
            ["t-rt2", "Order seafood for weekend service", "In progress", "2026-12-11",
             "High", "Liam O'Connor"],
            ["t-rt3", "Print New Year brunch menus", "To do", "2026-12-28",
             "Medium", "Sofia Marino"],
            ["t-rt4", "Deep clean the dining room", "To do", "2026-12-14",
             "Medium", "Ben Carter"],
        ],
        "sales:quotes-and-proposals": [
            ["q-rt1", "Q-3001 Willow Creek holiday catering", "@co:co-rt4", "@dl:d-rt1", "@ct:c-rt4",
             4200, 294, 4494, "Sent", "2026-12-20", "50% deposit to confirm.",
             "Fort Mill", "Delivery/Operations", "Willow Creek holiday party"],
            ["q-rt2", "Q-3002 New Year brunch buyout", "@co:co-rt0", "@dl:d-rt2", "@ct:c-rt1",
             6500, 455, 6955, "Draft", "2026-12-27", "Full buyout, 9am to 1pm.",
             "Fort Mill", "Delivery/Operations", "New Year brunch buyout"],
        ],
        "databases:document-templates": [
            ["dt-rt1", "Catering contract", "Catering", "2026-11-28", 6],
            ["dt-rt2", "Reservation confirmation", "Reservations", "2026-12-01", 18],
        ],
        "workflows:workflows": [
            ["wf-rt1", "Supplier ordering", "Weekly order run", 6, "Active", "2026-12-11", "Head chef"],
            ["wf-rt2", "Daily open and close", "Every day", 30, "Active", "2026-12-12", "General manager"],
            ["wf-rt3", "Catering booking", "Catering enquiry", 2, "Active", "2026-12-15", "Catering coordinator"],
        ],
        "workflows:process-maps": [
            ["pm-rt1", "[Demo · Restaurant] Supplier ordering", 6, "Liam O'Connor", "2026-12-08"],
            ["pm-rt2", "[Demo · Restaurant] Daily open and close", 9, "Rosa Delgado", "2026-12-08"],
            ["pm-rt3", "[Demo · Restaurant] Catering booking", 7, "Grace Nakamura", "2026-12-08"],
        ],
        "workflows:sop-library-and-knowledge-base": [
            ["sop-rt1", "How to close the dining room", "Closing", "2026-12-03", 19],
            ["sop-rt2", "Allergen and dietary notes", "Kitchen", "2026-12-06", 27],
        ],
        "users:sidebar-customization": [
            ["sc-rt-ron-integrations", "Brendan Steele", "Entity 3", "module:integrations", "Off"],
            ["sc-rt-veronica-integrations", "Veronica Corningstone", "Entity 3", "module:integrations", "Off"],
        ],
    },
    "customValues": {
        "workflows:workflows": {
            "owner": {"wf-rt1": "Liam O'Connor", "wf-rt2": "Rosa Delgado", "wf-rt3": "Grace Nakamura"},
            "deal": {"wf-rt3": "@dl:d-rt1"},
            "company": {"wf-rt1": "@co:co-rt1", "wf-rt3": "@co:co-rt4"},
            "job": {"wf-rt3": "@sb:projects:jobs:j-rt1"},
            "map": {"wf-rt1": "pm-rt1", "wf-rt2": "pm-rt2", "wf-rt3": "pm-rt3"},
        },
        "projects:tasks": {
            "assignee": {"t-rt1": "Rosa Delgado", "t-rt2": "Liam O'Connor",
                         "t-rt3": "Sofia Marino", "t-rt4": "Ben Carter"},
            "deal": {"t-rt1": "@dl:d-rt1", "t-rt2": "@dl:d-rt2"},
            "company": {"t-rt1": "@co:co-rt4", "t-rt2": "@co:co-rt2",
                        "t-rt3": "@co:co-rt0", "t-rt4": "@co:co-rt0"},
            "job": {"t-rt1": "@sb:projects:jobs:j-rt1", "t-rt3": "@sb:projects:jobs:j-rt2"},
        },
        "sales:quotes-and-proposals": {
            "taxrate": {"q-rt1": 7, "q-rt2": 7},
        },
    },
    "maps": [
        build_map("pm-rt1", "[Demo · Restaurant] Supplier ordering", [
            S("Check stock levels", "Head chef", 20, 32, 4),
            S("List what to order", "Head chef", 15, 32, 4),
            S("Send orders to suppliers", "Head chef", 20, 32, 4,
              linkDbKey="purchasing:purchase-orders", linkRecordId="po-rt1"),
            S("Confirm delivery times", "General manager", 15, 28, 4),
            S("Check the delivery in", "Line cook", 30, 22, 4),
            S("File the invoice", "General manager", 10, 28, 4),
        ]),
        build_map("pm-rt2", "[Demo · Restaurant] Daily open and close", [
            S("Unlock and check the dining room", "General manager", 15, 28, 30),
            S("Start the coffee and prep list", "Head chef", 20, 32, 30),
            S("Set the tables", "Server lead", 30, 20, 30),
            S("Brief the floor team", "General manager", 10, 28, 30),
            S("Run lunch service", "Server lead", 180, 20, 30),
            S("Run dinner service", "Server lead", 240, 20, 30),
            S("Count the till", "General manager", 20, 28, 30),
            S("Clean and reset the dining room", "Server lead", 45, 20, 30),
            S("Lock up and set the alarm", "General manager", 10, 28, 30),
        ]),
        build_map("pm-rt3", "[Demo · Restaurant] Catering booking", [
            S("Take the enquiry", "Catering coordinator", 20, 25, 2,
              linkDbKey="crm:deals", linkRecordId="d-rt1"),
            S("Send the tasting invite", "Catering coordinator", 15, 25, 2),
            S("Run the tasting", "Head chef", 90, 32, 2),
            S("Send the quote", "Catering coordinator", 30, 25, 2,
              linkDbKey="sales:quotes-and-proposals", linkRecordId="q-rt1"),
            S("Take the deposit", "General manager", 15, 28, 2),
            S("Plan the event as a job", "Catering coordinator", 45, 25, 2,
              linkDbKey="projects:jobs", linkRecordId="j-rt1"),
            S("Send the final headcount confirmation", "Catering coordinator", 15, 25, 2),
        ]),
    ],
}

if __name__ == "__main__":
    os.makedirs(OUT, exist_ok=True)
    for data in (AGENCY, RESTAURANT):
        path = os.path.join(OUT, data["slug"] + ".json")
        with open(path, "w", encoding="utf-8") as f:
            json.dump(data, f, indent=2, ensure_ascii=False)
            f.write("\n")
        crm_n = sum(len(v) for v in data["crm"].values())
        seed_n = sum(len(v) for v in data["seedRows"].values())
        cv_n = sum(len(v2) for v in data["customValues"].values() for v2 in v.values())
        print(f"{path}: CRM {crm_n}, seed rows {seed_n}, custom values {cv_n}, "
              f"maps {len(data['maps'])} ({sum(len(m['current']['steps']) for m in data['maps'])} steps)")
