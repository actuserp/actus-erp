#!/usr/bin/env python3
"""Sync the 30 researched Actus modules (ranks 1-30) from the Actus 100
Modules Research space into the app's research:modules seed, add the
Meetings databases, and apply the Features seed updates for this build.
Source of truth: ~/workspace/actus-research-sync-2026-12-07.json (verified
Dec 7 2026 00:00 EST). Rank 36 is NOT in that file and is NOT synced.
Run from ~/workspace/actus: python3 scripts/sync-research.py
"""
import json, sys

SYNC = "/home/hatch/workspace/actus-research-sync-2026-12-07.json"
SEED = "seed-data/seed.json"
CRM = "seed-data/crm.json"

sync = json.load(open(SYNC))
modules = sync["modules"]
assert len(modules) == 30, len(modules)
assert [m["rank"] for m in modules] == list(range(1, 31))

seed = json.load(open(SEED))
crm = json.load(open(CRM))
contacts = {r["id"] for r in crm["contacts"]["records"]}
deals = {r["id"] for r in crm["deals"]["records"]}
companies = {r["id"] for r in crm["companies"]["records"]}

# --- research:modules: add the research columns, fill ranks 1-30 verbatim ---
mods = seed["research:modules"]
assert mods["cols"] == [["Module"], ["Rank", "number"], ["Description"],
                        ["Series", "chip"], ["Target date", "date"], ["Status", "chip"]], mods["cols"]
mods["cols"] = [["Module"], ["Rank", "number"], ["Description"], ["Series", "chip"],
                ["Target date", "date"], ["Status", "chip"],
                ["Approach", "chip"], ["Borrow candidate"], ["Borrow URL"],
                ["License"], ["Build effort", "chip"], ["Research notes"]]
by_rank = {r[2]: r for r in mods["rows"]}
assert len(by_rank) == 100
for m in modules:
    row = by_rank[m["rank"]]
    assert row[2] == m["rank"] and row[3] == m["description"], (row, m)
    assert row[0] == "m%d" % m["rank"]
    # Keep Series and Target date from the seed; Status, approach, borrow
    # candidate, URL, license, effort and notes come verbatim from the Space.
    # Row layout: [id, name, rank, description, series, target, status, ...]
    row[6] = "Researched" if m["status"] == "researched" else "Decided"
    row.extend([m["approach"], m["borrow_candidate"], m["borrow_url"],
                m["license"], m["effort"], m["notes"]])
for r in mods["rows"]:
    if len(r) < 13:
        r.extend([""] * (13 - len(r)))
assert all(len(r) == 13 for r in mods["rows"])

# --- research:features: f69, f18 Planned, five must-haves High ---
feats = seed["research:features"]["rows"]
by_id = {r[0]: r for r in feats}
expected = {
    "f18": ("Enable only the modules you need", "To add", "Medium"),
    "f22": ("Project profitability tracking", "To add", "Medium"),
    "f23": ("Recurring invoices and delayed charges", "To add", "Medium"),
    "f26": ("Project time and cost tracking per job", "To add", "Medium"),
    "f27": ("Lead routing and assignment rules", "To add", "Medium"),
    "f28": ("Flow automation for approvals and routine selling work", "To add", "Medium"),
    "f46": ("MCP server so AI assistants can schedule posts", "To add", "Medium"),
    "f56": ("MCP server for AI assistants to act across apps", "To add", "Medium"),
}
for fid, (title, status, prio) in expected.items():
    row = by_id.get(fid)
    assert row is not None, fid
    assert row[1] == title, (fid, row[1])
    assert row[2] == status and row[3] == prio, (fid, row)
by_id["f18"][2] = "Planned"
for fid in ("f22", "f23", "f26", "f27", "f28", "f46", "f56"):
    by_id[fid][3] = "High"
assert "f69" not in by_id
feats.append(["f69", "My Day: per-person daily to-do on login",
              "To add", "Medium",
              "A per-person daily to-do on login: tasks plus process steps "
              "from the roles the person holds, due/ready and overdue, plus "
              "meetings. Part of the dashboards round."])

# --- Meetings databases ---
def check_marker(marker):
    kind, ident = marker[1:].split(":", 1)
    pool = {"ct": contacts, "dl": deals, "co": companies}[kind]
    assert ident in pool, marker

meetings = {
    "cols": [["Meeting"], ["Date", "date"], ["Attendees"], ["Contact"],
             ["Deal"], ["Status", "chip"], ["Transcript"], ["Summary"],
             ["Audio", "file"]],
    "rows": [
        ["mt1", "Weekly check-in with Initech", "2026-12-03",
         "Peter Gibbons, Ron Burgundy", "@ct:c1", "@dl:d1", "Transcribed",
         "Peter confirmed the kitchen refresh add-ons are approved. The crew "
         "starts Monday. He asked for the invoice to go out the same day the "
         "work finishes, and for the final walkthrough to be booked before Friday.",
         "Add-ons approved, crew starts Monday, invoice on completion.", ""],
        ["mt2", "Fleet service agreement call", "2026-12-05",
         "John McClane", "@ct:c2", "", "Recorded", "", "", ""],
        ["mt3", "Website rebuild phase 1 review", "2026-12-08",
         "Tyler Durden", "@ct:c3", "@dl:d3", "Scheduled", "", "", ""],
    ],
}
for row in meetings["rows"]:
    for cell in row:
        if isinstance(cell, str) and cell.startswith("@"):
            check_marker(cell)
assert "meetings:meetings" not in seed
seed["meetings:meetings"] = meetings
assert "meetings:transcription-settings" not in seed
seed["meetings:transcription-settings"] = {
    "cols": [["Setting"], ["Value"], ["Applies to"]],
    "rows": [
        ["ts1", "Transcription mode", "Automatic local-first", "Everyone"],
        ["ts2", "Local model", "Small", "This computer"],
        ["ts3", "Local engine", "Not installed", "This computer"],
        ["ts4", "Local model file", "Not downloaded", "This computer"],
        ["ts5", "Groq API key", "", "This computer"],
    ],
}

json.dump(seed, open(SEED, "w"), indent=2, ensure_ascii=False)
open(SEED, "a").write("\n")
print("research:modules rows:", len(mods["rows"]))
print("research:features rows:", len(feats))
print("databases:", len(seed))
print("OK")
