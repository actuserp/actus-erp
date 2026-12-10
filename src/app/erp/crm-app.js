import {
  ALIGN_ROW_MIDDLE,
  DECISION_NODE_W,
  GATEWAY_LABELS,
  PLACEMENT_NODE_HEIGHT,
  STAGE_H,
  STAGE_W,
  alignRowPositions,
  clampContextMenuPosition,
  isBranchedMap,
  nodeWidth,
  placementTopLeft,
  resolveDropPort,
  resolveDropTarget,
  routeAllEdges,
  roundedEdgePath,
  snapDragCenterY,
} from "./map-router";

export function initCrmApp(data, session) {
      "use strict";
      /* AUTH (login preview): the session comes from the React gate in
         CrmApp.tsx, which checks GET /api/auth/session before the app
         opens. AUTH_SESSION is the signed-in user ({userId, name, role,
         entities, defaultEntity}); currentUserName() returns its name,
         so the app never falls back to a default local user while a
         session exists. Null when the gate was bypassed (no backend
         yet): the old localStorage/first-Admin fallback below still
         applies, so the app stays usable in that case. */
      var AUTH_SESSION = session || null;
      /* CONSTRAINTS VISIBILITY (Dec 10, 2026): whether the signed-in
         user may see the Constraints tab. Fetched once from
         GET /api/visibility?item=constraints; true until the answer
         arrives, because the default is visible to all and the page
         itself enforces the setting server-side. When the answer says
         hidden, the sidebar re-renders without the tab. A failed
         fetch keeps the default: the tab stays, and the page decides. */
      var CONSTRAINTS_VISIBLE = true;
      try {
        fetch("/api/visibility?item=constraints")
          .then(function (res) { return res.json().catch(function () { return {}; }); })
          .then(function (json) {
            if (json && json.visible === false && CONSTRAINTS_VISIBLE) {
              CONSTRAINTS_VISIBLE = false;
              renderPage();
            }
          })
          .catch(function () { /* keep the default: visible */ });
      } catch (e) { /* keep the default: visible */ }
      /* Data now comes from the local SQLite database (loaded by the server
         and passed in), instead of living in this file. The shapes below
         match the mockup exactly: DBS is {deals,contacts,companies} with
         records as objects; SEED is {"module:key": {cols, rows}} with rows
         as arrays whose first cell is the id. */
      var OWNERS = data.owners;
      var STAGES = data.stages;
      var STAGE_COLORS = data.stageColors;
      var DBS = data.dbs;
      var MODULES = data.modules;
      var SUBPAGES = data.subpages;
      /* Website builder (module 15, builder B): a sub-page can carry a
         `dbKey` field in subpages.json when the database it lists lives
         under a different key than the sidebar slug. The sidebar ids are
         wb-* (website:wb-posts) and the databases are website:*
         (website:posts). WB_DBKEY maps sidebar key to database key, and
         WB_TABKEY is the reverse, so role permissions (keyed by sidebar
         tab) still resolve for the website databases. */
      var WB_DBKEY = {};
      var WB_TABKEY = {};
      Object.keys(SUBPAGES).forEach(function (modId) {
        (SUBPAGES[modId] || []).forEach(function (s) {
          if (s.dbKey) {
            var tabKey = modId + ":" + (s.key || slugify(s.label));
            WB_DBKEY[tabKey] = s.dbKey;
            WB_TABKEY[s.dbKey] = tabKey;
          }
        });
      });
      function resolveDbKey(moduleId, key) {
        return WB_DBKEY[moduleId + ":" + key] || (moduleId + ":" + key);
      }
      var SEED = data.seed;
      var META = data.meta || {}; /* dbKey -> { rowId: { createdAt, createdBy, updatedAt, updatedBy } } for the automatic Created/Last-edited columns */
      var FOOTER_ON = {}; /* dbKey -> false hides the count/sum footer */
      var GROUP_COLLAPSED = {}; /* dbKey + view + group -> true when a table group is collapsed */
      var GEO_CACHE = {}; /* address string -> {lat, lng} | null, so Map geocoding runs once per address per session */
      var CRM_REL = data.crmRel;
      var ICONS = data.icons;
      var MAPS = data.maps || {}; /* process trees, keyed by id: {id, title, seedKey, current, afterA, afterB, afterC, updatedAt} */
      var VERSION = data.version || null; /* {version, buildDate, commit} from src/lib/version.json; shown on Settings and What's new */
      var BANK_FEED = data.bankFeed || { txns: [], rules: [] }; /* Bank feed inbox (f21) and categorization rules, from /api/state */
      var SIMPLEFIN = data.simplefin || { connected: false, lastSyncAt: null, lastError: null, lastPullCount: 0 }; /* SimpleFIN live feed (Phase 2b): connection health only, never a credential */

      /* ---- Persistence: every mutation below writes through to the local
         SQLite database through these calls. The in-memory state stays the
         source of truth for rendering, exactly as in the mockup. ---- */
      function apiCall(path, body) {
        /* VIEW AS (f73): a preview never writes. This is the backstop
           for any save path a page forgot to disable; the visible
           controls are disabled first (canEditDb is false in preview). */
        if (isPreviewing()) { editBlockedToast(); return Promise.resolve({}); }
        return fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
          .then(function (res) { if (!res.ok) throw new Error("Request failed: " + res.status); return res.json().catch(function () { return {}; }); })
          .then(function (json) { noteAuditEntry(json); return json; })
          .catch(function () { toast("Could not save that change. It will be lost if you reload."); });
      }
      var api = {
        saveCrmRecords: function (touched) { return withAutomationEffects(apiCall("/api/records/batch", { records: touched })); },
        createCrmRecord: function (db, record) { return withAutomationEffects(apiCall("/api/records", { db: db, record: record })); },
        deleteCrmRecord: function (db, id) { return apiCall("/api/records/delete", { db: db, id: id }); },
        saveSeedCell: function (dbKey, rowId, seedIdx, value) { if (dbKey === "integrations:stripe-settings") q2cStripeStatus = null; return withAutomationEffects(apiCall("/api/seed-rows/cell", { dbKey: dbKey, rowId: rowId, seedIdx: seedIdx, value: value })); },
        saveSeedCustomValue: function (dbKey, colId, rowId, value) { if (dbKey === "integrations:stripe-settings") q2cStripeStatus = null; return apiCall("/api/seed-rows/custom", { dbKey: dbKey, colId: colId, rowId: rowId, value: value }); },
        deleteSeedRow: function (dbKey, rowId) { return apiCall("/api/seed-rows/delete", { dbKey: dbKey, rowId: rowId }); },
        addColumn: function (dbKey, column) { return apiCall("/api/columns", { dbKey: dbKey, column: column }); },
        renameColumn: function (dbKey, colId, label) { return apiCall("/api/columns/rename", { dbKey: dbKey, colId: colId, label: label }); },
        deleteColumn: function (dbKey, col) { return apiCall("/api/columns/delete", { dbKey: dbKey, colId: col.id, custom: !!col.custom, seedIdx: col.seedIdx == null ? null : col.seedIdx }); },
        setColumnHidden: function (dbKey, colId, hidden) { return apiCall("/api/columns/hidden", { dbKey: dbKey, colId: colId, hidden: hidden }); },
        createView: function (dbKey, view) { return apiCall("/api/views", { dbKey: dbKey, view: view }); },
        updateView: function (dbKey, viewId, patch) { return apiCall("/api/views/update", { dbKey: dbKey, viewId: viewId, patch: patch }); },
        deleteView: function (dbKey, viewId) { return apiCall("/api/views/delete", { dbKey: dbKey, viewId: viewId }); },
        setActiveView: function (dbKey, viewId) { return apiCall("/api/views/active", { dbKey: dbKey, viewId: viewId }); },
        saveMap: function (map) { return apiCall("/api/maps", { id: map.id, title: map.title, seedKey: map.seedKey || null, current: map.current, afterA: map.afterA, afterB: map.afterB, afterC: map.afterC, entity: map.entity || "Entity 1" }); },
        createSeedRow: function (dbKey) { return withAutomationEffects(apiCall("/api/seed-rows", { dbKey: dbKey })); },
        demoLoad: function (vertical) { return apiCall("/api/demo", { vertical: vertical }); },
        createSeedRowWith: function (dbKey, id, cells, customValues) { return withAutomationEffects(apiCall("/api/seed-rows/create", { dbKey: dbKey, id: id, cells: cells, customValues: customValues || {} })); },
        createDatabase: function (module, label) { return apiCall("/api/databases", { module: module, label: label }); },
        deleteDatabase: function (dbKey) { return apiCall("/api/databases/delete", { dbKey: dbKey }); },
        /* BANK FEEDS (f21/f24): statement import, accept/override, smart-match confirm/dismiss, rule management. */
        bankFeedImport: function (csvText, bankAccount) { return apiCall("/api/bank-feed/import", { csvText: csvText, bankAccount: bankAccount }); },
        bankFeedAccept: function (id, accountId) { return apiCall("/api/bank-feed/accept", { id: id, accountId: accountId }); },
        bankFeedMatch: function (id, entryId, kind) { return apiCall("/api/bank-feed/match", { id: id, entryId: entryId, kind: kind }); },
        bankFeedDismissMatch: function (id, entryId) { return apiCall("/api/bank-feed/dismiss-match", { id: id, entryId: entryId }); },
        bankFeedRuleAdd: function (keyword, accountId) { return apiCall("/api/bank-feed/rules", { action: "add", keyword: keyword, accountId: accountId }); },
        simplefinConnect: function (token) { return apiCall("/api/simplefin/connect", { token: token }); },
        simplefinSync: function (force) { return apiCall("/api/simplefin/sync", { force: !!force }); },
        simplefinDisconnect: function () { return apiCall("/api/simplefin/disconnect", {}); },
        simplefinStatus: function () { return fetch("/api/simplefin/status").then(function (r) { return r.json(); }); },
        bankFeedRuleDelete: function (id) { return apiCall("/api/bank-feed/rules", { action: "delete", id: id }); },
        updateColumn: function (dbKey, colId, patch) { return apiCall("/api/columns/update", Object.assign({ dbKey: dbKey, colId: colId }, patch)); },
        saveSearch: function (search) { return apiCall("/api/saved-searches", { action: "save-search", search: search }); },
        deleteSearch: function (id) { return apiCall("/api/saved-searches", { action: "delete-search", id: id }); },
        runReport: function (id) { return apiCall("/api/saved-searches", { action: "run-report", id: id }); },
        saveLayout: function (layout) { return apiCall("/api/saved-searches", { action: "save-layout", layout: layout }); },
        /* FLOW AUTOMATION: run one rule now, and evaluate the time-based
           rules once per app load. The tick uses a raw fetch on purpose:
           a tick that fails is not a save failure, so it must not toast. */
        runAutomation: function (ruleId, target) { return apiCall("/api/automations/run", Object.assign({ ruleId: ruleId }, target || {})); },
        tickAutomations: function () { return fetch("/api/automations/tick", { method: "POST" }).then(function (res) { return res.json().catch(function () { return {}; }); }).catch(function () { return {}; }); }
      };
      /* Refresh one seeded table from the server, in the shape
         loadState returns it, so rows the automation engine just
         created (a task, a notification, a drafted invoice) appear
         without reloading the whole app. */
      function refreshSeedDb(dbKey) {
        return fetch("/api/seed-rows?dbKey=" + encodeURIComponent(dbKey)).then(function (res) {
          return res.json().then(function (json) {
            if (json && json.ok && SEED[dbKey]) { SEED[dbKey].cols = json.cols; SEED[dbKey].rows = json.rows; }
            return json;
          });
        });
      }
      /* AUDIT TRAIL (Dec 8, 2026): a mutation route that wrote an audit
         entry answers auditDbKey. The entry lives in the server's
         users:audit-trail table, but this client renders from its
         in-memory SEED, so refresh that one table from the server: the
         entry is there the moment the user opens the Audit trail page,
         not only after a reload. Re-render only while that page is open. */
      function noteAuditEntry(res) {
        if (!res || !res.auditDbKey) return;
        refreshSeedDb(res.auditDbKey).then(function () {
          if (state.module === "users" && state.sub === "audit-trail") renderPage();
        }).catch(function () { /* audit refresh is best-effort; the save already succeeded */ });
      }
      /* Apply the engine's effects to the in-memory record and toast what
         it did. The record itself is already updated locally; only the
         fields the engine changed need applying (owner on a new lead).
         Rows the engine created live in tables this client has not
         fetched since load, so they are refreshed from the server and
         the page re-renders: the effect is visible on the triggering
         save, not on the next reload. */
      function applyAutomationEffects(res) {
        if (!res || !res.effects) return;
        var refresh = [];
        var patched = false;
        res.effects.forEach(function (eff) {
          if (eff.kind === "record.patched" && eff.db && eff.patch) {
            var d = DBS[eff.db];
            var rec = d && d.records.filter(function (x) { return x.id === eff.rowId; })[0];
            if (rec) { Object.assign(rec, eff.patch); patched = true; }
          }
          if (eff.kind === "record.created" && eff.message) toast(eff.message);
          if (eff.kind === "record.created" && eff.dbKey && refresh.indexOf(eff.dbKey) === -1) refresh.push(eff.dbKey);
          if (eff.kind === "task.created") {
            if (eff.message) toast(eff.message);
            if (refresh.indexOf("projects:tasks") === -1) refresh.push("projects:tasks");
          }
          if (eff.kind === "notification" && refresh.indexOf("users:notification-feed") === -1) refresh.push("users:notification-feed");
        });
        if (refresh.length) {
          Promise.all(refresh.map(function (k) { return refreshSeedDb(k).catch(function () { return null; }); })).then(function () { renderPage(); });
        } else if (patched) {
          renderPage();
        }
      }
      /* Wrap a save call so the automation engine's effects are applied
         the moment the save answers, on every save path (CRM records,
         seeded rows, seeded cells), not only on record creation. */
      function withAutomationEffects(promise) {
        return promise.then(function (res) { applyAutomationEffects(res); return res; });
      }
      /* ================= Data: one database, many views =================
         Every view below reads from the same records, loaded from the
         local SQLite database and passed in as `data`. */





      /* Sub-pages and sub-databases planned for the end of the 100-day build,
         grouped under each module. CRM entries with a "db" key are the live
         databases above; everything else opens as an empty placeholder. */

      /* ================= Seed data for every sub-database =================
         Fictional sample records so every page can be opened and navigation
         tested end to end. Format per database: cols are [label, type?]
         (type: chip, money, date), rows are [id, ...cells]. A cell starting
         with @ is a relation: @co/@ct/@dl link to a CRM company/contact/deal,
         @sb:module:key:id links to a record in another sub-database. */

      /* ---------- Seed helpers: rendering, relations, navigation ---------- */
      function seedDb(moduleId, key) { return SEED[resolveDbKey(moduleId, key)] || null; }
      function seedCount(moduleId, key) { var s = seedDb(moduleId, key); return s ? s.rows.length : 0; }
      function seedRow(moduleId, key, id) {
        var s = seedDb(moduleId, key); if (!s) return null;
        return s.rows.filter(function (r) { return r[0] === id; })[0] || null;
      }
      function parseRel(cell) {
        if (typeof cell !== "string" || cell.charAt(0) !== "@") return null;
        var p = cell.slice(1).split(":");
        if (p[0] === "sb") return { sub: true, module: p[1], key: p[2], id: p[3] };
        if (CRM_REL[p[0]]) return { sub: false, db: CRM_REL[p[0]], id: p[1] };
        return null;
      }
      /* A relation value may hold several markers, comma separated, when
         the column links to many records (Competitors to Actus modules).
         Splitting on commas is safe: a marker never contains one. */
      function parseRelList(cell) {
        if (typeof cell !== "string" || cell.indexOf("@") === -1) return [];
        return cell.split(",").map(function (part) { return parseRel(part.trim()); }).filter(Boolean);
      }
      function markerForRel(rel) {
        return markerFor(rel.sub ? rel.module + ":" + rel.key : "crm:" + rel.db, rel.id);
      }
      function relChipsHtml(rels) {
        return '<span class="rel-chips">' + rels.map(function (rel) {
          return rel.sub ? subRelChip(rel.module, rel.key, rel.id) : relChip(rel.db, findRec(rel.db, rel.id));
        }).join("") + "</span>";
      }
      function cellText(cell) {
        var rel = parseRel(cell);
        if (!rel) return String(cell == null ? "" : cell);
        if (!rel.sub) { var r = findRec(rel.db, rel.id); return r ? r.name : ""; }
        var row = seedRow(rel.module, rel.key, rel.id);
        return row ? cellText(row[1]) : "";
      }
      function subRelChip(moduleId, key, id) {
        var row = seedRow(moduleId, key, id);
        if (!row) return '<span class="rel-empty">No link</span>';
        var s = findSub(moduleId, key);
        var label = s ? s.label : key;
        return '<button type="button" class="rel-chip" data-subrel="' + moduleId + ":" + key + ":" + id + '" title="Open record in ' + esc(label) + '">' +
          '<span class="rel-ic">' + (s && ICONS[s.icon] ? ICONS[s.icon].replace('width="20" height="20"', 'width="13" height="13"') : "") + '</span><span class="rel-name">' + esc(cellText(row[1])) + "</span></button>";
      }
      /* Long text wraps in table cells instead of cutting off mid-word: the
         full value is readable in the cell, and the record panel shows it
         in full too. */
      function clampText(value) {
        var s = String(value == null ? "" : value);
        /* Table cells clamp long text to 3 lines (full value on hover and
           in the record panel) instead of wrapping one word per line in
           narrow columns. */
        return '<span class="cell-text" title="' + esc(s) + '">' + esc(s) + "</span>";
      }
      /* A Puck page/post Body, or a schema.org Schema cell, is stored as
         a JSON string. A table cell that shows the raw document wraps
         for lines and reads as noise, so render a plain-text excerpt
         instead: the readable text nodes of the Puck doc, or the schema
         type and name. The full value is still in the record panel. */
      var PUCK_TEXT_KEYS = ["heading", "subheading", "text", "title", "quote", "buttonLabel", "tagline", "businessName", "description"];
      function jsonTextExcerpt(cell, label) {
        if (typeof cell !== "string") return null;
        var t = cell.trim();
        if (t.charAt(0) !== "{" && t.charAt(0) !== "[") return null;
        var parsed;
        try { parsed = JSON.parse(t); } catch (e) { return null; }
        if (label === "Schema" && parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          var bits = [];
          if (parsed["@type"]) bits.push(String(parsed["@type"]));
          if (parsed.name) bits.push(String(parsed.name));
          return bits.length ? bits.join(": ") : "Schema (JSON)";
        }
        var content = parsed && parsed.content;
        if (Array.isArray(content)) {
          /* An empty page has no text nodes: show its title instead of
             the raw {"content": [], ...} document. */
          if (!content.length) {
            var title = parsed.root && parsed.root.props && parsed.root.props.title;
            return title ? String(title) + " (empty page)" : null;
          }
          var texts = [];
          function walk(v) {
            if (Array.isArray(v)) { v.forEach(walk); return; }
            if (v && typeof v === "object") {
              Object.keys(v).forEach(function (k) {
                var val = v[k];
                if (typeof val === "string" && PUCK_TEXT_KEYS.indexOf(k) !== -1) texts.push(val);
                else walk(val);
              });
            }
          }
          content.forEach(function (block) { if (block && block.props) walk(block.props); });
          var out = texts.map(function (s) { return s.trim(); }).filter(Boolean).join(" · ");
          if (!out) return null;
          return out.length > 160 ? out.slice(0, 157) + "…" : out;
        }
        /* Posts store their body as {"blocks": [{type, text, ...}]}. */
        var blocks = parsed && parsed.blocks;
        if (Array.isArray(blocks)) {
          var btexts = blocks.map(function (b) { return b && b.text ? String(b.text).trim() : ""; }).filter(Boolean);
          var bout = btexts.join(" · ");
          if (!bout) return null;
          return bout.length > 160 ? bout.slice(0, 157) + "…" : bout;
        }
        return null;
      }
      function renderSeedCell(col, cell, done) {
        var rels = parseRelList(cell);
        if (rels.length) return relChipsHtml(rels);
        /* A Body or Schema cell that holds JSON shows a readable excerpt,
           not the raw document. */
        var excerpt = jsonTextExcerpt(cell, col[0]);
        if (excerpt != null) return '<span class="cell-text">' + esc(excerpt) + "</span>";
        var type = col[1];
        if (type === "money") return '<span class="money">' + money(cell) + "</span>";
        if (type === "date") return dateCell(cell, { deadline: isDeadlineLabel(col[0]), done: !!done });
        /* Status and Select pills are colored, the same as the CRM board:
           the color comes from the stage colors, else a stable hash color. */
        if (type === "chip" || type === "select") return chipFor(null, String(cell == null ? "" : cell));
        if (type === "tags") return tagChips(cell);
        if (type === "file") return fileThumb(cell);
        if (type === "place") return clampText(cell);
        return clampText(cell);
      }
      function bindSubRelChips(root) {
        Array.prototype.forEach.call(root.querySelectorAll("[data-subrel]"), function (el) {
          el.addEventListener("click", function (e) {
            e.stopPropagation();
            var p = el.getAttribute("data-subrel").split(":");
            navigateSeedRecord(p[0], p[1], p[2]);
          });
        });
      }
      function navigateSeedRecord(moduleId, key, id) {
        if (!seedRow(moduleId, key, id)) return;
        state.page = null;
        state.module = moduleId;
        state.selected = moduleId;
        state.sub = key;
        closeSidebarMobile();
        renderPage();
        /* A workflow chip opens the full-page builder, not the record
           side panel (Stream 3, same rule as openSeedRowOrMap). */
        if (moduleId === "workflows" && key === "workflows") { openWorkflow(id); return; }
        openSeedRecord(moduleId, key, id);
      }
      /* ---------- Relation + panel helpers ---------- */
      function allDatabases() {
        var out = [
          { dbKey: "crm:deals", label: "Deals", module: "CRM" },
          { dbKey: "crm:contacts", label: "Contacts", module: "CRM" },
          { dbKey: "crm:companies", label: "Companies", module: "CRM" }
        ];
        Object.keys(SEED).forEach(function (key) {
          var parts = key.split(":");
          /* ADMIN MODULES (f18): this list is deliberately NOT filtered by
             module visibility. It feeds relation targets and link pickers,
             so a database a map step or relation already points at keeps
             resolving while its module is off. Hiding lives in the sidebar
             and the All databases registry, not in existing links. */
          var m = moduleById(parts[0]);
          var sub = findSub(parts[0], parts[1]);
          out.push({ dbKey: key, label: sub ? sub.label : parts[1], module: m ? m.label : parts[0] });
        });
        out.sort(function (a, b) { return (a.module + " " + a.label).localeCompare(b.module + " " + b.label); });
        return out;
      }
      function markerFor(dbKey, id) {
        if (dbKey.indexOf("crm:") === 0) {
          var db = dbKey.slice(4);
          return "@" + (db === "companies" ? "co" : db === "contacts" ? "ct" : "dl") + ":" + id;
        }
        var parts = dbKey.split(":");
        return "@sb:" + parts[0] + ":" + parts[1] + ":" + id;
      }
      function recordsForTarget(dbKey) {
        if (dbKey.indexOf("crm:") === 0) {
          var d = DBS[dbKey.slice(4)];
          return d ? d.records.map(function (r) { return { id: r.id, name: r.name }; }) : [];
        }
        var sd = SEED[dbKey];
        if (!sd) return [];
        return sd.rows.map(function (row) { return { id: row[0], name: cellText(row[1]) }; });
      }
      function markerChip(marker) {
        var rel = parseRel(marker);
        if (!rel) return '<span class="rel-empty">No link</span>';
        if (!rel.sub) return relChip(rel.db, findRec(rel.db, rel.id));
        return subRelChip(rel.module, rel.key, rel.id);
      }
      function distinctSeedValues(sd, seedIdx) {
        var seen = [];
        sd.rows.forEach(function (row) { var v = row[seedIdx + 1]; if (v != null && String(v) !== "" && seen.indexOf(String(v)) === -1) seen.push(String(v)); });
        return seen;
      }
      function relTargetOf(sd, seedIdx) {
        for (var i = 0; i < sd.rows.length; i++) {
          var rel = parseRel(sd.rows[i][seedIdx + 1]);
          if (rel) return rel.sub ? rel.module + ":" + rel.key : "crm:" + rel.db;
        }
        return null;
      }
      function seedRelSelect(dbKey, ident, rowId, currentMarker, targetDbKey) {
        var records = recordsForTarget(targetDbKey);
        var opts = '<option value="">No link</option>' + records.map(function (x) {
          var mk = markerFor(targetDbKey, x.id);
          return '<option value="' + esc(mk) + '"' + (currentMarker === mk ? " selected" : "") + ">" + esc(x.name) + "</option>";
        }).join("");
        var attr = ident.colId ? 'data-seed-custom-rel="' + ident.colId + '"' : 'data-seed-rel="' + ident.seedIdx + '"';
        return '<span class="rel-chips">' + markerChip(currentMarker) + '</span><div class="rel-edit"><select ' + attr + ' aria-label="Change linked record">' + opts + "</select></div>";
      }
      function seedFileControl(dbKey, ident, rowId, currentUrl) {
        var preview = currentUrl ? '<span class="file-cell">' + fileThumb(currentUrl) + "</span>" : "";
        var attr = ident.colId ? 'data-file-custom="' + ident.colId + '"' : 'data-file-seed="' + ident.seedIdx + '"';
        return preview + '<label class="file-upload-btn">Upload a file<input type="file" style="display:none" data-file-upload ' + attr + ' data-file-db="' + esc(dbKey) + '" data-file-row="' + esc(rowId) + '" accept="image/*,.pdf,.doc,.docx,.xls,.xlsx,.csv,.mp3,.wav,.webm,.m4a,.ogg"></label>' +
          (currentUrl ? ' <button type="button" class="btn" data-file-remove ' + attr + ' data-file-db="' + esc(dbKey) + '" data-file-row="' + esc(rowId) + '">Remove file</button>' : "");
      }
      function seedPanelFields(sd, dbKey, row) {
        return schemaFor(dbKey).map(function (col) {
          return propRow(esc(col.label), seedPanelControl(sd, dbKey, col, row));
        }).join("");
      }
      /* Long values get a multi-line field so the full value can be read and
         edited without scrolling a single-line box. Short values stay inputs. */
      function longTextControl(value, col, seedIdx) {
        var v = String(value == null ? "" : value);
        if (v.length > 80) return '<textarea data-seed-f="' + seedIdx + '" rows="3" aria-label="' + esc(col.label) + '">' + esc(v) + "</textarea>";
        return '<input data-seed-f="' + seedIdx + '" value="' + esc(v) + '" aria-label="' + esc(col.label) + '">';
      }
      function seedPanelControl(sd, dbKey, col, row) {
        var rowId = row[0];
        /* Live profitability column (feature f22): computed, never typed
           in. Rendered read-only like an automatic column. */
        if (col.computed) { var pv = profitJobValue(rowId, col.profitKey); return '<span class="p-val-static">' + esc(col.type === "money" ? moneyFmt(pv) : String(pv)) + "</span>"; }
        if (isAutoType(col.type)) return '<span class="p-val-static">' + esc(autoValue(dbKey, col, rowId) || "—") + "</span>";
        if (col.custom) return seedCustomPanelControl(dbKey, col, row);
        var cell = row[col.seedIdx + 1];
        if (col.seedIdx === 0) return longTextControl(cellText(cell), col, 0);
        if (col.type === "status" || col.type === "select") {
          var opts = distinctSeedValues(sd, col.seedIdx);
          if (opts.indexOf(String(cell)) === -1 && cell !== "" && cell != null) opts.push(String(cell));
          /* A blank stored value must show blank, not the first option:
             without an empty option the browser selects the first one
             (e.g. an invoice with no project showed "Kitchen remodel
             project" in the panel while the table cell was empty). */
          return '<select data-seed-f="' + col.seedIdx + '" aria-label="' + esc(col.label) + '"><option value="">No value</option>' + opts.map(function (o) { return '<option value="' + esc(o) + '"' + (String(cell) === o ? " selected" : "") + ">" + esc(o) + "</option>"; }).join("") + "</select>";
        }
        if (col.type === "tags") return '<input data-seed-f="' + col.seedIdx + '" value="' + esc(cell == null ? "" : String(cell)) + '" placeholder="Tag one, tag two" aria-label="' + esc(col.label) + '">';
        if (col.type === "date") return '<input data-seed-f="' + col.seedIdx + '" type="date" value="' + esc(cell || "") + '" aria-label="' + esc(col.label) + '">';
        if (col.type === "money" || col.type === "number") return '<input data-seed-f="' + col.seedIdx + '" type="number" value="' + esc(cell == null ? "" : cell) + '" aria-label="' + esc(col.label) + '">';
        /* Base checkbox column (onboarding task Done, rank 20): a real
           checkbox in the record panel, saved through the cell route. */
        if (col.type === "checkbox") return '<input type="checkbox" data-seed-f-check="' + col.seedIdx + '"' + (cell === true || cell === "true" ? " checked" : "") + ' aria-label="' + esc(col.label) + '">';
        if (col.type === "file") return seedFileControl(dbKey, { seedIdx: col.seedIdx }, rowId, String(cell || ""));
        if (col.type === "place") return '<input data-seed-f="' + col.seedIdx + '" value="' + esc(cell || "") + '" placeholder="Street address, city, state" aria-label="' + esc(col.label) + '">';
        var rel = parseRel(cell);
        var target = relTargetOf(sd, col.seedIdx);
        if (rel || target) return seedRelSelect(dbKey, { seedIdx: col.seedIdx }, rowId, String(cell || ""), target || "crm:companies");
        return longTextControl(cell == null ? "" : String(cell), col, col.seedIdx);
      }
      function seedCustomPanelControl(dbKey, col, row) {
        var rowId = row[0];
        var v = seedCustomValue(dbKey, col.id, rowId);
        if (col.type === "status" || col.type === "select") {
          var opts = optLabels(col.options);
          if (opts.indexOf(String(v)) === -1 && v !== "" && v != null) opts.push(String(v));
          return '<select data-seed-custom="' + col.id + '" aria-label="' + esc(col.label) + '"><option value="">No value</option>' + opts.map(function (o) { return '<option value="' + esc(o) + '"' + (String(v) === o ? " selected" : "") + ">" + esc(o) + "</option>"; }).join("") + "</select>";
        }
        if (col.type === "date") return '<input data-seed-custom="' + col.id + '" type="date" value="' + esc(v || "") + '" aria-label="' + esc(col.label) + '">';
        if (col.type === "money" || col.type === "number") return '<input data-seed-custom="' + col.id + '" type="number" value="' + esc(v == null ? "" : v) + '" aria-label="' + esc(col.label) + '">';
        if (col.type === "tags") return '<input data-seed-custom="' + col.id + '" value="' + esc(v || "") + '" placeholder="Tag one, tag two" aria-label="' + esc(col.label) + '">';
        if (col.type === "person") {
          return '<select data-seed-custom="' + col.id + '" aria-label="' + esc(col.label) + '"><option value="">No person</option>' + OWNERS.map(function (o) { return '<option value="' + esc(o.name) + '"' + (String(v) === o.name ? " selected" : "") + ">" + esc(o.name) + "</option>"; }).join("") + "</select>";
        }
        if (col.type === "relation") {
          if (col.multi) {
            /* Multi-link relation: chips for the current links plus a
               multi-select to add or remove them. The value is stored as
               comma-separated markers, like the table renders. */
            var curList = parseRelList(String(v || ""));
            var curSet = {};
            curList.forEach(function (r) { curSet[markerForRel(r)] = true; });
            var targetDb = col.target || "crm:companies";
            var recs = recordsForTarget(targetDb);
            var opts = recs.map(function (x) {
              var mk = markerFor(targetDb, x.id);
              return '<option value="' + esc(mk) + '"' + (curSet[mk] ? " selected" : "") + ">" + esc(x.name) + "</option>";
            }).join("");
            return relChipsHtml(curList) + '<div class="rel-edit"><select multiple size="6" data-seed-custom-rel-multi="' + col.id + '" aria-label="Change linked records">' + opts + "</select></div>";
          }
          return seedRelSelect(dbKey, { colId: col.id }, rowId, String(v || ""), col.target || "crm:companies");
        }
        if (col.type === "map") {
          var curMap = String(v || "");
          return '<span class="rel-chips">' + (curMap ? '<button type="button" class="rel-chip" data-map-open="' + esc(curMap) + '" title="' + esc(mapTitle(curMap)) + '"><span class="rel-name">' + esc(mapTitle(curMap)) + "</span></button>" : '<span class="rel-empty">No process tree</span>') + '</span>' +
            '<div class="rel-edit"><select data-seed-custom="' + col.id + '" aria-label="' + esc(col.label) + '"><option value="">No process tree</option>' + mapSelectOptions(curMap) + "</select></div>";
        }
        if (col.type === "file") return seedFileControl(dbKey, { colId: col.id }, rowId, String(v || ""));
        if (col.type === "checkbox") return '<input type="checkbox" data-seed-custom-check="' + col.id + '"' + (v === true || v === "true" ? " checked" : "") + ' aria-label="' + esc(col.label) + '">';
        if (col.type === "url") return '<input data-seed-custom="' + col.id + '" type="url" value="' + esc(v || "") + '" placeholder="https://example.com" aria-label="' + esc(col.label) + '">';
        if (col.type === "email") return '<input data-seed-custom="' + col.id + '" type="email" value="' + esc(v || "") + '" aria-label="' + esc(col.label) + '">';
        if (col.type === "phone") return '<input data-seed-custom="' + col.id + '" type="tel" value="' + esc(v || "") + '" aria-label="' + esc(col.label) + '">';
        var cv = v == null ? "" : String(v);
        if (cv.length > 80) return '<textarea data-seed-custom="' + col.id + '" rows="3" aria-label="' + esc(col.label) + '">' + esc(cv) + "</textarea>";
        return '<input data-seed-custom="' + col.id + '" value="' + esc(cv) + '" aria-label="' + esc(col.label) + '">';
      }
      function bindSeedPanelEvents(sd, dbKey, row) {
        var rowId = row[0];
        Array.prototype.forEach.call($("panelBody").querySelectorAll("[data-seed-f]"), function (el) {
          el.addEventListener("change", function () {
            var idx = Number(el.getAttribute("data-seed-f"));
            var val = el.type === "number" ? (el.value === "" ? "" : Number(el.value)) : el.value;
            row[idx + 1] = val;
            api.saveSeedCell(dbKey, rowId, idx, val);
            /* Hiring (rank 19): typing an email that already applied
               warns right away, while the record is being created. */
            if (dbKey === HIRING_DB && idx === hiringEmailIdx(sd)) {
              var dupes = hiringDupes(sd, rowId, val);
              if (dupes.length) toast("Warning: this email already applied as " + dupes.map(function (r) { return cellText(r[1]); }).join(", ") + ".");
              refreshHiringDupBanner(sd, row);
            }
            if (idx === 0) { var h2 = $("panelBody").querySelector("h2"); if (h2) h2.textContent = cellText(val); }
            q2cAfterSeedEdit(dbKey, row);
            renderPage();
            if (q2cIsDocDb(dbKey) && state.seedOpen && state.seedOpen.id === rowId) openSeedRecord(state.seedOpen.module, state.seedOpen.key, rowId);
            toast("Saved. Every view now shows the update.");
          });
        });
        Array.prototype.forEach.call($("panelBody").querySelectorAll("[data-seed-custom]"), function (el) {
          el.addEventListener("change", function () {
            var colId = el.getAttribute("data-seed-custom");
            var val = el.type === "number" ? (el.value === "" ? "" : Number(el.value)) : el.value;
            setSeedCustomValue(dbKey, colId, rowId, val);
            api.saveSeedCustomValue(dbKey, colId, rowId, val);
            q2cAfterSeedEdit(dbKey, row);
            renderPage();
            if (q2cIsDocDb(dbKey) && state.seedOpen && state.seedOpen.id === rowId) openSeedRecord(state.seedOpen.module, state.seedOpen.key, rowId);
            toast("Saved. Every view now shows the update.");
          });
        });
        Array.prototype.forEach.call($("panelBody").querySelectorAll("[data-seed-custom-check]"), function (el) {
          el.addEventListener("change", function () {
            var colId = el.getAttribute("data-seed-custom-check");
            setSeedCustomValue(dbKey, colId, rowId, el.checked);
            api.saveSeedCustomValue(dbKey, colId, rowId, el.checked);
            renderPage(); toast(el.checked ? "Checked." : "Unchecked.");
          });
        });
        /* Base checkbox column in the record panel (onboarding task Done,
           rank 20): the value lives in the row itself. */
        Array.prototype.forEach.call($("panelBody").querySelectorAll("[data-seed-f-check]"), function (el) {
          el.addEventListener("change", function () {
            var idx = Number(el.getAttribute("data-seed-f-check"));
            row[idx + 1] = el.checked ? "true" : "false";
            api.saveSeedCell(dbKey, rowId, idx, el.checked ? "true" : "false");
            renderPage(); toast(el.checked ? "Checked." : "Unchecked.");
          });
        });
        Array.prototype.forEach.call($("panelBody").querySelectorAll("[data-seed-rel]"), function (el) {
          el.addEventListener("change", function () {
            var idx = Number(el.getAttribute("data-seed-rel"));
            row[idx + 1] = el.value;
            api.saveSeedCell(dbKey, rowId, idx, el.value);
            if (Q2C_LINE_DBS[dbKey] && idx === q2cColIdx(dbKey, "Product")) {
              q2cAutofillLinePrice(dbKey, row);
              q2cRecomputeLine(dbKey, row);
            }
            renderPage(); openSeedRecord(state.seedOpen.module, state.seedOpen.key, rowId);
            toast(el.value ? "Linked." : "Link cleared.");
          });
        });
        Array.prototype.forEach.call($("panelBody").querySelectorAll("[data-seed-custom-rel]"), function (el) {
          el.addEventListener("change", function () {
            var colId = el.getAttribute("data-seed-custom-rel");
            setSeedCustomValue(dbKey, colId, rowId, el.value);
            api.saveSeedCustomValue(dbKey, colId, rowId, el.value);
            renderPage(); openSeedRecord(state.seedOpen.module, state.seedOpen.key, rowId);
            toast(el.value ? "Linked." : "Link cleared.");
          });
        });
        Array.prototype.forEach.call($("panelBody").querySelectorAll("[data-seed-custom-rel-multi]"), function (el) {
          el.addEventListener("change", function () {
            var colId = el.getAttribute("data-seed-custom-rel-multi");
            var sel = [];
            for (var i = 0; i < el.options.length; i++) if (el.options[i].selected) sel.push(el.options[i].value);
            var val = sel.join(", ");
            setSeedCustomValue(dbKey, colId, rowId, val);
            api.saveSeedCustomValue(dbKey, colId, rowId, val);
            renderPage(); openSeedRecord(state.seedOpen.module, state.seedOpen.key, rowId);
            toast(sel.length ? "Linked." : "Link cleared.");
          });
        });
        Array.prototype.forEach.call($("panelBody").querySelectorAll("[data-map-open]"), function (el) {
          el.addEventListener("click", function () { openMap(el.getAttribute("data-map-open")); });
        });
        Array.prototype.forEach.call($("panelBody").querySelectorAll("[data-file-upload]"), function (el) {
          el.addEventListener("change", function () {
            var file = el.files && el.files[0];
            if (!file) return;
            var fd = new FormData();
            fd.append("file", file);
            toast("Uploading " + file.name + "…");
            fetch("/api/uploads", { method: "POST", body: fd }).then(function (res) { return res.json(); }).then(function (json) {
              if (!json || !json.ok || !json.url) { toast("Upload failed."); return; }
              saveSeedFileValue(sd, dbKey, row, el, json.url);
            }).catch(function () { toast("Upload failed."); });
          });
        });
        Array.prototype.forEach.call($("panelBody").querySelectorAll("[data-file-remove]"), function (el) {
          el.addEventListener("click", function () { saveSeedFileValue(sd, dbKey, row, el, ""); });
        });
        /* Quote to cash actions on the record panel. */
        Array.prototype.forEach.call($("panelBody").querySelectorAll("[data-q2c-convert]"), function (el) {
          el.addEventListener("click", function () { q2cConvertQuoteToOrder(row); });
        });
        Array.prototype.forEach.call($("panelBody").querySelectorAll("[data-q2c-invoice]"), function (el) {
          el.addEventListener("click", function () { q2cCreateInvoiceFromOrder(row); });
        });
        Array.prototype.forEach.call($("panelBody").querySelectorAll("[data-q2c-pay]"), function (el) {
          el.addEventListener("click", function () { q2cRecordPaymentFlow(row, false); });
        });
        Array.prototype.forEach.call($("panelBody").querySelectorAll("[data-q2c-payfull]"), function (el) {
          el.addEventListener("click", function () { q2cRecordPaymentFlow(row, true); });
        });
        /* Vendor bill payments (feature f80): partial or in full. */
        Array.prototype.forEach.call($("panelBody").querySelectorAll("[data-apb-pay]"), function (el) {
          el.addEventListener("click", function () { apbRecordPaymentFlow(row, false); });
        });
        Array.prototype.forEach.call($("panelBody").querySelectorAll("[data-apb-payfull]"), function (el) {
          el.addEventListener("click", function () { apbRecordPaymentFlow(row, true); });
        });
        Array.prototype.forEach.call($("panelBody").querySelectorAll("[data-q2c-stripe]"), function (el) {
          el.addEventListener("click", function () { q2cCollectWithStripe(row); });
        });
        Array.prototype.forEach.call($("panelBody").querySelectorAll("[data-stripe-verify]"), function (el) {
          el.addEventListener("click", function () { stVerifyPayment(row); });
        });
        /* Hiring (rank 19): Mark as hired saves Stage through the
           standard cell-save path, so the hire automation fires. */
        Array.prototype.forEach.call($("panelBody").querySelectorAll("[data-hire-applicant]"), function (el) {
          el.addEventListener("click", function () { hireApplicant(dbKey, row); });
        });
        /* Stripe setup note on invoice panels (module 13, part 2). */
        if (dbKey === Q2C_INVOICES) { q2cRefreshStripeNote(); q2cRefreshWireBox(row); }
        /* E-signature panel (feature f67): fills the signing link, status,
           and audit trail for this document after the panel renders. */
        if (dbKey === ESIGN_DB) esignRefreshPanel(row);
        Array.prototype.forEach.call($("panelBody").querySelectorAll("[data-recur-run]"), function (el) {
          el.addEventListener("click", function () { recurRunOne(row); });
        });
        /* Expense report actions (module 24): submit / approve / reject. */
        Array.prototype.forEach.call($("panelBody").querySelectorAll("[data-exp-action]"), function (el) {
          el.addEventListener("click", function () { expAction(el.getAttribute("data-exp-action"), el.getAttribute("data-exp-stage"), row); });
        });
        /* Leave request actions (module 38): submit / approve / reject. */
        Array.prototype.forEach.call($("panelBody").querySelectorAll("[data-leave-action]"), function (el) {
          el.addEventListener("click", function () { leaveAction(el.getAttribute("data-leave-action"), row); });
        });
        /* Performance review completion (module 37). */
        Array.prototype.forEach.call($("panelBody").querySelectorAll("[data-review-complete]"), function (el) {
          el.addEventListener("click", function () { reviewComplete(row); });
        });
      }
      function saveSeedFileValue(sd, dbKey, row, el, url) {
        var rowId = row[0];
        if (el.hasAttribute("data-file-seed")) {
          var idx = Number(el.getAttribute("data-file-seed"));
          row[idx + 1] = url;
          api.saveSeedCell(dbKey, rowId, idx, url);
        } else {
          var colId = el.getAttribute("data-file-custom");
          setSeedCustomValue(dbKey, colId, rowId, url);
          api.saveSeedCustomValue(dbKey, colId, rowId, url);
        }
        renderPage();
        if (state.seedOpen) openSeedRecord(state.seedOpen.module, state.seedOpen.key, rowId);
        toast(url ? "File attached." : "File removed.");
      }
      /* Two-way relations: records in other databases that link to this one. */
      function seedBacklinksForSeed(moduleId, key, id) {
        /* The marker uses the real database key (website:categories),
           not the sidebar slug (website:wb-categories). */
        var realKey = resolveDbKey(moduleId, key);
        var parts = realKey.split(":");
        var needle = "@sb:" + parts[0] + ":" + parts[1] + ":" + id;
        var groups = {};
        /* A value may hold several markers, comma separated, so the match
           is membership in the marker list, not equality with the cell. */
        var hasMarker = function (v) {
          if (v == null) return false;
          return String(v).split(",").map(function (x) { return x.trim(); }).indexOf(needle) !== -1;
        };
        Object.keys(SEED).forEach(function (dbKey) {
          if (dbKey === realKey) return;
          var sd = SEED[dbKey];
          sd.rows.forEach(function (row) {
            var hit = false;
            for (var i = 1; i < row.length; i++) { if (hasMarker(row[i])) { hit = true; break; } }
            if (!hit) {
              /* Relation values in custom columns (added after seeding) live
                 in SEED_CUSTOM_VALUES, not in the row cells. */
              var cv = SEED_CUSTOM_VALUES[dbKey];
              if (cv) for (var colId in cv) { if (hasMarker(cv[colId] && cv[colId][row[0]])) { hit = true; break; } }
            }
            if (hit) { (groups[dbKey] = groups[dbKey] || []).push(row); }
          });
        });
        crmBacklinkGroups(needle, groups);
        return groups;
      }
      /* CRM records whose CUSTOM relation fields point at the needle. Built-in
         relation fields are left out: the CRM panels already show those. */
      function crmBacklinkGroups(needle, groups) {
        ["companies", "contacts", "deals"].forEach(function (db) {
          var d = DBS[db];
          if (!d) return;
          d.records.forEach(function (r) {
            for (var k in r) {
              if (k.indexOf("custom_") === 0 && r[k] === needle) { (groups["crm:" + db] = groups["crm:" + db] || []).push(r); break; }
            }
          });
        });
      }
      function seedBacklinksForCrm(db, id) {
        var prefix = db === "companies" ? "co" : (db === "contacts" ? "ct" : "dl");
        var needle = "@" + prefix + ":" + id;
        var groups = {};
        Object.keys(SEED).forEach(function (dbKey) {
          var sd = SEED[dbKey];
          sd.rows.forEach(function (row) {
            var hit = false;
            for (var i = 1; i < row.length; i++) { if (row[i] === needle) { hit = true; break; } }
            if (!hit) {
              var cv = SEED_CUSTOM_VALUES[dbKey];
              if (cv) for (var colId in cv) { if (cv[colId] && cv[colId][row[0]] === needle) { hit = true; break; } }
            }
            if (hit) { (groups[dbKey] = groups[dbKey] || []).push(row); }
          });
        });
        crmBacklinkGroups(needle, groups);
        return groups;
      }
      function seedBacklinksHtml(moduleId, key, id) {
        var groups = seedBacklinksForSeed(moduleId, key, id);
        var keys = Object.keys(groups);
        if (!keys.length) return "";
        return keys.map(function (dbKey) {
          var parts = dbKey.split(":");
          var sub = findSub(parts[0], parts[1]);
          var label = sub ? sub.label : parts[1];
          var chips = groups[dbKey].map(function (row) {
            /* "crm:" keys are seeded sub-pages as well as the three live CRM
               databases: only the live ones get relChip (a real CRM record).
               A seeded row under a crm: key opens with subRelChip. */
            if (dbKey.indexOf("crm:") === 0 && DBS[parts[1]]) return relChip(parts[1], row);
            return subRelChip(parts[0], parts[1], row[0]);
          }).join("");
          return '<div class="rel-section"><h3>' + esc(label) + ' · linked from ' + esc(label) + '</h3><span class="rel-chips">' + chips + "</span></div>";
        }).join("");
      }
      /* Audit reports: the detail panel shows what the report covers, from
         the live data, instead of an empty panel. */
      function auditReportHtml(dbKey, row) {
        if (dbKey !== "users:audit-reports") return "";
        var id = row[0];
        var h = '<div class="rel-section"><h3>Report contents</h3>';
        h += "<p>Period: " + esc(row[2]) + ". Prepared by " + esc(row[3]) + ". Status: " + esc(row[4]) + ".</p>";
        if (id === "ar1") {
          var trail = SEED["users:audit-trail"];
          h += "<p>" + (trail ? trail.rows.length : 0) + " changes are logged in the current audit trail:</p><ul class=\"report-list-items\">" +
            (trail ? trail.rows.map(function (t) { return "<li>" + esc(t[1]) + " · " + esc(cellText(t[2])) + " · " + esc(t[3]) + " · " + fmtDate(t[4]) + "</li>"; }).join("") : "") + "</ul>";
        } else if (id === "ar2") {
          var roles = SEED["users:roles-and-permissions"];
          h += "<p>Users by role:</p><ul class=\"report-list-items\">" +
            (roles ? roles.rows.map(function (r) { return "<li>" + esc(r[1]) + ": " + esc(r[2]) + " member" + (String(r[2]) === "1" ? "" : "s") + " · " + esc(r[3]) + "</li>"; }).join("") : "") + "</ul>";
        } else if (id === "ar3") {
          var trail3 = SEED["users:audit-trail"];
          var dels = trail3 ? trail3.rows.filter(function (t) { return String(t[1] || "").indexOf("Deleted") === 0; }) : [];
          if (!dels.length) h += "<p>No deletions are recorded in the current log. Deletions are recorded here when a record is removed.</p>";
          else h += "<p>" + dels.length + " deletion" + (dels.length === 1 ? "" : "s") + " recorded:</p><ul class=\"report-list-items\">" +
            dels.map(function (t) { return "<li>" + esc(t[1]) + " · " + esc(cellText(t[2])) + " · " + esc(t[3]) + " · " + fmtDate(t[4]) + "</li>"; }).join("") + "</ul>";
        } else if (id === "ar4") {
          var users = SEED["users:users"];
          h += "<p>Login history for " + (users ? users.rows.length : 0) + " users. Last active:</p><ul class=\"report-list-items\">" +
            (users ? users.rows.map(function (u) { return "<li>" + esc(u[1]) + " · " + esc(u[2]) + " · last active " + fmtDate(u[3]) + "</li>"; }).join("") : "") + "</ul>";
        }
        return h + "</div>";
      }
      /* ================= Quote to cash (modules 5, 6, 9) =================
         Quotes, orders, invoices and payments live in the seeded databases
         and use the same relation chips, panels and saves as every other
         database. The chain is Deal -> Quote -> Order -> Invoice -> Paid.
         Line items are their own databases (quote-lines, order-lines,
         invoice-lines) with Quantity, Unit price and Line total as custom
         columns; each document's Subtotal, Tax and Total are recomputed
         from its lines, and each invoice's Amount paid and Amount owed
         are recomputed from its payments. No second data layer: every
         value lives in seed_rows or custom_values, like the rest of the app. */
      var Q2C_QUOTES = "sales:quotes-and-proposals";
      var Q2C_QUOTE_LINES = "sales:quote-lines";
      var Q2C_ORDERS = "sales:sales-orders";
      var Q2C_ORDER_LINES = "sales:order-lines";
      var Q2C_INVOICES = "accounting:invoices-and-payments";
      var ESIGN_DB = "sales:e-signatures-and-contracts";
      var Q2C_INVOICE_LINES = "accounting:invoice-lines";
      var Q2C_PAYMENTS = "accounting:payments";
      /* Vendor bills and accounts payable (feature f80): the payables
         mirror of invoices and receivables. See the APB section after
         the Stripe verify flow for the posting and payment flows. */
      var APB_BILLS = "accounting:vendor-bills";
      var APB_BILL_LINES = "accounting:vendor-bill-lines";
      var APB_PAYMENTS = "accounting:bill-payments";
      var Q2C_PRODUCTS = "purchasing:products-and-stock";
      var Q2C_TAX_RATE_DEFAULT = 7;
      /* ---- Employee expense reports (module 24) ---- */
      var EXP_REPORTS = "hr:expense-reports";
      var EXP_LINES = "hr:expense-lines";
      var EXP_SETTINGS = "hr:expense-settings";
      var Q2C_LINE_DBS = {};
      Q2C_LINE_DBS[Q2C_QUOTE_LINES] = { parentDb: Q2C_QUOTES, parentLabel: "Quote" };
      Q2C_LINE_DBS[Q2C_ORDER_LINES] = { parentDb: Q2C_ORDERS, parentLabel: "Order" };
      Q2C_LINE_DBS[Q2C_INVOICE_LINES] = { parentDb: Q2C_INVOICES, parentLabel: "Invoice" };
      function q2cIsDocDb(dbKey) {
        return dbKey === Q2C_QUOTES || dbKey === Q2C_ORDERS || dbKey === Q2C_INVOICES || dbKey === Q2C_PAYMENTS || dbKey === APB_BILLS || dbKey === APB_PAYMENTS || !!Q2C_LINE_DBS[dbKey];
      }
      function q2cColIdx(dbKey, label) {
        var s = schemaFor(dbKey);
        for (var i = 0; i < s.length; i++) if (s[i].label === label && s[i].seedIdx != null) return s[i].seedIdx;
        return -1;
      }
      /* Entity of an invoice, from its own posting entry; Entity 1
         default. Mirrors invoiceEntity() in src/lib/stripe-payments.ts:
         the payment journal entry must post in the invoice's entity, so
         the cash and receivables accounts resolve in the right chart. */
      function q2cEntityOfInvoice(invoiceRow) {
        var jeIdx = q2cColIdx(Q2C_INVOICES, "Journal entry");
        var jeId = jeIdx >= 0 ? String(invoiceRow[jeIdx + 1] || "") : "";
        if (!jeId) return "Entity 1";
        var je = seedRow("accounting", "journal-entries", jeId);
        if (!je) return "Entity 1";
        var entIdx = q2cColIdx("accounting:journal-entries", "Entity");
        var ent = entIdx >= 0 ? String(je[entIdx + 1] || "") : "";
        return ent || "Entity 1";
      }
      function q2cSetCell(dbKey, row, seedIdx, value) {
        if (seedIdx < 0) return;
        row[seedIdx + 1] = value;
        api.saveSeedCell(dbKey, row[0], seedIdx, value);
      }
      function q2cSetCustom(dbKey, colId, rowId, value) {
        setSeedCustomValue(dbKey, colId, rowId, value);
        api.saveSeedCustomValue(dbKey, colId, rowId, value);
      }
      function q2cTaxRate(dbKey, rowId) {
        var raw = seedCustomValue(dbKey, "taxrate", rowId);
        if (raw === "" || raw == null) return Q2C_TAX_RATE_DEFAULT;
        var n = Number(raw);
        return isNaN(n) ? Q2C_TAX_RATE_DEFAULT : n;
      }
      function q2cAddDays(iso, days) {
        var p = String(iso).split("-");
        var d = new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]) + days);
        var m = d.getMonth() + 1, day = d.getDate();
        return d.getFullYear() + "-" + (m < 10 ? "0" : "") + m + "-" + (day < 10 ? "0" : "") + day;
      }
      /* Stored status, or Expired / Overdue while an open document is past
         its date. The stored value is what the panel select edits. */
      function q2cDerivedStatus(dbKey, row) {
        var overdueLabel, openStatuses, dateLabel;
        if (dbKey === Q2C_QUOTES) { overdueLabel = "Expired"; openStatuses = ["Sent", "Draft"]; dateLabel = "Valid until"; }
        else if (dbKey === Q2C_INVOICES) { overdueLabel = "Overdue"; openStatuses = ["Sent", "Partially paid"]; dateLabel = "Due date"; }
        else if (dbKey === APB_BILLS) { overdueLabel = "Overdue"; openStatuses = ["Unpaid", "Partially paid"]; dateLabel = "Due date"; }
        else return null;
        var schema = schemaFor(dbKey);
        var statusIdx = -1, dateIdx = -1;
        schema.forEach(function (c) {
          if (c.seedIdx != null && c.label === "Status" && c.type === "status") statusIdx = c.seedIdx;
          if (c.seedIdx != null && c.label === dateLabel && c.type === "date") dateIdx = c.seedIdx;
        });
        if (statusIdx < 0 || dateIdx < 0) return null;
        var stored = String(row[statusIdx + 1] || "");
        var due = String(row[dateIdx + 1] || "");
        if (openStatuses.indexOf(stored) !== -1 && due && due < TODAY) return overdueLabel;
        return stored;
      }
      function q2cDerivedStatusFor(dbKey, row, col) {
        if (!dbKey || !col || col.type !== "status" || col.label !== "Status") return null;
        if (dbKey !== Q2C_QUOTES && dbKey !== Q2C_INVOICES && dbKey !== APB_BILLS) return null;
        return q2cDerivedStatus(dbKey, row);
      }
      function q2cParentMarker(lineDbKey, row) {
        var info = Q2C_LINE_DBS[lineDbKey]; if (!info) return "";
        var idx = q2cColIdx(lineDbKey, info.parentLabel);
        return idx >= 0 ? String(row[idx + 1] || "") : "";
      }
      function q2cLinesFor(lineDbKey, parentDbKey, parentId) {
        var sd = SEED[lineDbKey]; if (!sd) return [];
        var marker = markerFor(parentDbKey, parentId);
        var info = Q2C_LINE_DBS[lineDbKey];
        var idx = info ? q2cColIdx(lineDbKey, info.parentLabel) : 1;
        if (idx < 0) idx = 1;
        return sd.rows.filter(function (r) { return r[idx + 1] === marker; });
      }
      function q2cRecomputeLine(lineDbKey, row) {
        var info = Q2C_LINE_DBS[lineDbKey]; if (!info) return;
        var qty = Number(seedCustomValue(lineDbKey, "qty", row[0]) || 0);
        var price = Number(seedCustomValue(lineDbKey, "unitprice", row[0]) || 0);
        if (isNaN(qty)) qty = 0;
        if (isNaN(price)) price = 0;
        var total = Math.round(qty * price);
        var cur = Number(seedCustomValue(lineDbKey, "linetotal", row[0]) || 0);
        if (total !== cur) q2cSetCustom(lineDbKey, "linetotal", row[0], total);
        var rel = parseRel(q2cParentMarker(lineDbKey, row));
        if (rel && rel.sub) q2cRecomputeDocument(info.parentDb, lineDbKey, rel.id);
      }
      function q2cRecomputeDocument(parentDbKey, lineDbKey, parentId) {
        var sd = SEED[parentDbKey]; if (!sd) return;
        var row = sd.rows.filter(function (r) { return r[0] === parentId; })[0];
        if (!row) return;
        var sub = 0;
        q2cLinesFor(lineDbKey, parentDbKey, parentId).forEach(function (l) {
          sub += Number(seedCustomValue(lineDbKey, "linetotal", l[0]) || 0);
        });
        var rate = q2cTaxRate(parentDbKey, parentId);
        var tax = Math.round(sub * rate / 100);
        var total = sub + tax;
        if (parentDbKey === Q2C_INVOICES) {
          var amtIdx = q2cColIdx(parentDbKey, "Amount");
          if (amtIdx >= 0 && row[amtIdx + 1] !== total) q2cSetCell(parentDbKey, row, amtIdx, total);
          q2cRecomputeInvoice(parentId);
          return;
        }
        if (parentDbKey === APB_BILLS) {
          /* Vendor bills carry no tax: the amount is the line subtotal. */
          var billAmtIdx = q2cColIdx(parentDbKey, "Amount");
          if (billAmtIdx >= 0 && row[billAmtIdx + 1] !== sub) q2cSetCell(parentDbKey, row, billAmtIdx, sub);
          apbRecomputeBill(parentId);
          return;
        }
        var subIdx = q2cColIdx(parentDbKey, "Subtotal");
        var taxIdx = q2cColIdx(parentDbKey, "Tax");
        var totIdx = q2cColIdx(parentDbKey, "Total");
        if (subIdx >= 0 && row[subIdx + 1] !== sub) q2cSetCell(parentDbKey, row, subIdx, sub);
        if (taxIdx >= 0 && row[taxIdx + 1] !== tax) q2cSetCell(parentDbKey, row, taxIdx, tax);
        if (totIdx >= 0 && row[totIdx + 1] !== total) q2cSetCell(parentDbKey, row, totIdx, total);
      }
      function q2cPaymentsFor(invoiceId) {
        var sd = SEED[Q2C_PAYMENTS]; if (!sd) return [];
        var marker = markerFor(Q2C_INVOICES, invoiceId);
        var idx = q2cColIdx(Q2C_PAYMENTS, "Invoice");
        if (idx < 0) idx = 1;
        return sd.rows.filter(function (r) { return r[idx + 1] === marker; });
      }
      function q2cRecomputeInvoice(invoiceId) {
        var sd = SEED[Q2C_INVOICES]; if (!sd) return;
        var row = sd.rows.filter(function (r) { return r[0] === invoiceId; })[0];
        if (!row) return;
        var amtIdx = q2cColIdx(Q2C_INVOICES, "Amount");
        var paidIdx = q2cColIdx(Q2C_INVOICES, "Amount paid");
        var owedIdx = q2cColIdx(Q2C_INVOICES, "Amount owed");
        var statusIdx = q2cColIdx(Q2C_INVOICES, "Status");
        var amount = amtIdx >= 0 ? Number(row[amtIdx + 1] || 0) : 0;
        var amtColIdx = q2cColIdx(Q2C_PAYMENTS, "Amount");
        var paid = 0;
        q2cPaymentsFor(invoiceId).forEach(function (p) { paid += Number(p[amtColIdx + 1] || 0); });
        var owed = Math.max(0, amount - paid);
        var status = statusIdx >= 0 ? String(row[statusIdx + 1] || "Sent") : "Sent";
        if (amount > 0 && paid >= amount) status = "Paid";
        else if (paid > 0) status = "Partially paid";
        else if (status !== "Draft") status = "Sent";
        if (paidIdx >= 0 && row[paidIdx + 1] !== paid) q2cSetCell(Q2C_INVOICES, row, paidIdx, paid);
        if (owedIdx >= 0 && row[owedIdx + 1] !== owed) q2cSetCell(Q2C_INVOICES, row, owedIdx, owed);
        if (statusIdx >= 0 && row[statusIdx + 1] !== status) q2cSetCell(Q2C_INVOICES, row, statusIdx, status);
      }
      /* After a seeded panel edit, keep the quote-to-cash totals honest:
         a line edit recomputes its line and parent document, a payment
         edit recomputes its invoice, an invoice amount edit recomputes
         what is owed. */
      function q2cAfterSeedEdit(dbKey, row) {
        if (Q2C_LINE_DBS[dbKey]) { q2cRecomputeLine(dbKey, row); return; }
        if (dbKey === Q2C_PAYMENTS) {
          var idx = q2cColIdx(dbKey, "Invoice");
          var rel = idx >= 0 ? parseRel(String(row[idx + 1] || "")) : null;
          if (rel && rel.sub) q2cRecomputeInvoice(rel.id);
          return;
        }
        if (dbKey === Q2C_INVOICES) q2cRecomputeInvoice(row[0]);
        if (dbKey === APB_PAYMENTS) {
          var bIdx = q2cColIdx(dbKey, "Bill");
          var bRel = bIdx >= 0 ? parseRel(String(row[bIdx + 1] || "")) : null;
          if (bRel && bRel.sub) apbRecomputeBill(bRel.id);
          return;
        }
        if (dbKey === APB_BILLS) { apbRecomputeBill(row[0]); apbMaybePostBill(row); }
      }
      function q2cSeedRowDeleted(dbKey, row) {
        if (!row) return;
        if (Q2C_LINE_DBS[dbKey]) {
          var rel = parseRel(q2cParentMarker(dbKey, row));
          if (rel && rel.sub) q2cRecomputeDocument(Q2C_LINE_DBS[dbKey].parentDb, dbKey, rel.id);
          return;
        }
        if (dbKey === Q2C_PAYMENTS) {
          var idx = q2cColIdx(dbKey, "Invoice");
          var rel2 = idx >= 0 ? parseRel(String(row[idx + 1] || "")) : null;
          if (rel2 && rel2.sub) q2cRecomputeInvoice(rel2.id);
        }
        if (dbKey === APB_PAYMENTS) {
          var bIdx = q2cColIdx(dbKey, "Bill");
          var bRel = bIdx >= 0 ? parseRel(String(row[bIdx + 1] || "")) : null;
          if (bRel && bRel.sub) apbRecomputeBill(bRel.id);
        }
        /* Deleting a journal entry header also drops its lines from the
           local state: the server cascades the delete, and without this
           the orphan lines would stay on screen until a reload. */
        if (dbKey === "accounting:journal-entries") {
          var jlSd = seedDb("accounting", "journal-lines");
          if (jlSd) jlSd.rows = jlSd.rows.filter(function (l) { return String(l[2] || "") !== row[0]; });
        }
      }
      /* Picking a product on a line fills the unit price from the product
         catalogue when the line has no price yet. */
      function q2cAutofillLinePrice(lineDbKey, row) {
        var prodIdx = q2cColIdx(lineDbKey, "Product");
        if (prodIdx < 0) return;
        var rel = parseRel(String(row[prodIdx + 1] || ""));
        if (!rel || !rel.sub) return;
        var prod = seedRow(rel.module, rel.key, rel.id);
        if (!prod) return;
        var priceIdx = q2cColIdx(Q2C_PRODUCTS, "Unit price");
        var price = priceIdx >= 0 ? Number(prod[priceIdx + 1] || 0) : 0;
        var cur = Number(seedCustomValue(lineDbKey, "unitprice", row[0]) || 0);
        if (price > 0 && cur === 0) q2cSetCustom(lineDbKey, "unitprice", row[0], price);
      }
      function q2cNextDocNumber(dbKey, prefix) {
        var sd = SEED[dbKey]; if (!sd) return 1;
        var max = 0;
        sd.rows.forEach(function (row) {
          var m = String(row[1] || "").match(new RegExp("^" + prefix + "-(\\d+)"));
          if (m) max = Math.max(max, Number(m[1]));
        });
        return max + 1;
      }
      function q2cNextRowId(dbKey, prefix) {
        var sd = SEED[dbKey]; if (!sd) return prefix + "1";
        var max = 0;
        sd.rows.forEach(function (row) {
          var m = String(row[0]).match(new RegExp("^" + prefix + "(\\d+)$"));
          if (m) max = Math.max(max, Number(m[1]));
        });
        return prefix + (max + 1);
      }
      function q2cCreateRow(dbKey, id, cells, customValues) {
        return api.createSeedRowWith(dbKey, id, cells, customValues || {}).then(function (res) {
          if (!res || !res.ok) return null;
          var sd = SEED[dbKey]; if (!sd) return null;
          sd.rows.push(cells);
          for (var colId in (customValues || {})) setSeedCustomValue(dbKey, colId, id, customValues[colId]);
          (META[dbKey] = META[dbKey] || {})[id] = { createdAt: TODAY, createdBy: "Ron Burgundy", updatedAt: TODAY, updatedBy: "Ron Burgundy" };
          return id;
        });
      }
      function q2cRowsLinking(dbKey, marker) {
        var sd = SEED[dbKey]; if (!sd) return [];
        return sd.rows.filter(function (r) {
          for (var i = 1; i < r.length; i++) if (r[i] === marker) return true;
          return false;
        });
      }
      function q2cOrderForQuote(quoteId) {
        return q2cRowsLinking(Q2C_ORDERS, markerFor(Q2C_QUOTES, quoteId))[0] || null;
      }
      function q2cInvoiceForOrder(orderId) {
        return q2cRowsLinking(Q2C_INVOICES, markerFor(Q2C_ORDERS, orderId))[0] || null;
      }
      function q2cQuoteForOrder(orderRow) {
        var idx = q2cColIdx(Q2C_ORDERS, "Quote");
        var rel = idx >= 0 ? parseRel(String(orderRow[idx + 1] || "")) : null;
        if (!rel || !rel.sub) return null;
        return seedRow(rel.module, rel.key, rel.id);
      }
      function q2cOrderForInvoice(invRow) {
        var idx = q2cColIdx(Q2C_INVOICES, "Sales order");
        var rel = idx >= 0 ? parseRel(String(invRow[idx + 1] || "")) : null;
        if (!rel || !rel.sub) return null;
        return seedRow(rel.module, rel.key, rel.id);
      }
      /* ---- Chain: where this record sits in Deal -> Quote -> Order -> Invoice -> Paid ---- */
      function q2cQuoteChainHtml(row) {
        var dealIdx = q2cColIdx(Q2C_QUOTES, "Deal");
        var dealCell = dealIdx >= 0 ? String(row[dealIdx + 1] || "") : "";
        var order = q2cOrderForQuote(row[0]);
        var status = q2cDerivedStatus(Q2C_QUOTES, row);
        var h = '<div class="rel-section"><h3>Chain</h3><p>';
        h += "Deal: " + (dealCell ? markerChip(dealCell) : '<span class="rel-empty">No deal</span>');
        h += " · This quote: <strong>" + esc(status || "") + "</strong>";
        h += " · Order: " + (order ? subRelChip("sales", "sales-orders", order[0]) : '<span class="rel-empty">Not converted yet</span>');
        h += "</p><p>Totals are calculated from the quote lines linked below.</p>";
        h += '<p>Proposal: <a href="/proposals/' + esc(row[0]) + '" target="_blank" rel="noreferrer">Open the proposal document</a> to send it for online signature.</p></div>';
        return h;
      }
      function q2cOrderChainHtml(row) {
        var quote = q2cQuoteForOrder(row);
        var dealIdx = q2cColIdx(Q2C_ORDERS, "Deal");
        var dealCell = dealIdx >= 0 ? String(row[dealIdx + 1] || "") : "";
        var invoice = q2cInvoiceForOrder(row[0]);
        var statusIdx = q2cColIdx(Q2C_ORDERS, "Status");
        var status = statusIdx >= 0 ? String(row[statusIdx + 1] || "") : "";
        var h = '<div class="rel-section"><h3>Chain</h3><p>';
        h += "Deal: " + (dealCell ? markerChip(dealCell) : '<span class="rel-empty">No deal</span>');
        h += " · Quote: " + (quote ? subRelChip("sales", "quotes-and-proposals", quote[0]) : '<span class="rel-empty">No quote</span>');
        h += " · This order: <strong>" + esc(status) + "</strong>";
        h += " · Invoice: " + (invoice ? subRelChip("accounting", "invoices-and-payments", invoice[0]) : '<span class="rel-empty">Not invoiced yet</span>');
        h += "</p></div>";
        return h;
      }
      function q2cInvoiceChainHtml(row) {
        var order = q2cOrderForInvoice(row);
        var quote = order ? q2cQuoteForOrder(order) : null;
        var amtIdx = q2cColIdx(Q2C_INVOICES, "Amount");
        var paidIdx = q2cColIdx(Q2C_INVOICES, "Amount paid");
        var owedIdx = q2cColIdx(Q2C_INVOICES, "Amount owed");
        var amount = amtIdx >= 0 ? Number(row[amtIdx + 1] || 0) : 0;
        var paid = paidIdx >= 0 ? Number(row[paidIdx + 1] || 0) : 0;
        var owed = owedIdx >= 0 ? Number(row[owedIdx + 1] || 0) : 0;
        var status = q2cDerivedStatus(Q2C_INVOICES, row);
        var h = '<div class="rel-section"><h3>Chain</h3><p>';
        h += "Order: " + (order ? subRelChip("sales", "sales-orders", order[0]) : '<span class="rel-empty">No order</span>');
        h += " · Quote: " + (quote ? subRelChip("sales", "quotes-and-proposals", quote[0]) : '<span class="rel-empty">No quote</span>');
        h += " · This invoice: <strong>" + esc(status || "") + "</strong>";
        h += "</p><p>" + money(paid) + " paid of " + money(amount) + " · " + money(owed) + " still owed.</p></div>";
        return h;
      }
      function q2cPaymentChainHtml(row) {
        var idx = q2cColIdx(Q2C_PAYMENTS, "Invoice");
        var invCell = idx >= 0 ? String(row[idx + 1] || "") : "";
        var rel = parseRel(invCell);
        var inv = (rel && rel.sub) ? seedRow(rel.module, rel.key, rel.id) : null;
        var order = inv ? q2cOrderForInvoice(inv) : null;
        var quote = order ? q2cQuoteForOrder(order) : null;
        var h = '<div class="rel-section"><h3>Chain</h3><p>';
        h += "Invoice: " + (invCell ? markerChip(invCell) : '<span class="rel-empty">No invoice</span>');
        h += " · Order: " + (order ? subRelChip("sales", "sales-orders", order[0]) : '<span class="rel-empty">No order</span>');
        h += " · Quote: " + (quote ? subRelChip("sales", "quotes-and-proposals", quote[0]) : '<span class="rel-empty">No quote</span>');
        h += "</p></div>";
        return h;
      }
      function q2cLineChainHtml(dbKey, row) {
        var info = Q2C_LINE_DBS[dbKey];
        var rel = parseRel(q2cParentMarker(dbKey, row));
        var parent = (rel && rel.sub) ? seedRow(rel.module, rel.key, rel.id) : null;
        var h = '<div class="rel-section"><h3>Chain</h3><p>';
        h += info.parentLabel + ": " + (parent ? subRelChip(rel.module, rel.key, rel.id) : '<span class="rel-empty">No ' + info.parentLabel.toLowerCase() + ' linked</span>');
        h += "</p><p>Changing the quantity or unit price updates this line total and the " + info.parentLabel.toLowerCase() + " totals.</p></div>";
        return h;
      }
      function q2cChainHtml(dbKey, row) {
        if (dbKey === ESIGN_DB) return esignPanelHtml(row);
        if (dbKey === Q2C_QUOTES) return q2cQuoteChainHtml(row);
        if (dbKey === Q2C_ORDERS) return q2cOrderChainHtml(row);
        if (dbKey === Q2C_INVOICES) return q2cInvoiceChainHtml(row) + q2cStripeHtml(row);
        if (dbKey === Q2C_PAYMENTS) return q2cPaymentChainHtml(row);
        if (dbKey === APB_BILLS) return apbBillChainHtml(row);
        if (dbKey === APB_PAYMENTS) return apbPaymentChainHtml(row);
        if (Q2C_LINE_DBS[dbKey]) return q2cLineChainHtml(dbKey, row);
        /* Time off and leave (module 38): balances + team calendar. */
        if (dbKey === LEAVE_DB) return leavePanelHtml(row);
        /* Performance reviews (module 37): the form, or the saved ratings. */
        if (dbKey === REVIEWS_DB) return reviewPanelHtml(row);
        return "";
      }
      function q2cPanelActionsHtml(dbKey, row) {
        var wrap = function (inner) { return '<div style="display:flex;gap:8px;margin:12px 0 4px;flex-wrap:wrap">' + inner + "</div>"; };
        if (dbKey === Q2C_QUOTES) {
          var statusIdx = q2cColIdx(dbKey, "Status");
          var status = statusIdx >= 0 ? String(row[statusIdx + 1] || "") : "";
          if (status === "Declined" || status === "Expired") return "";
          if (q2cOrderForQuote(row[0])) return "";
          return wrap('<button type="button" class="btn btn-primary" data-q2c-convert="1">Convert to order</button>');
        }
        if (dbKey === Q2C_ORDERS) {
          if (q2cInvoiceForOrder(row[0])) return "";
          return wrap('<button type="button" class="btn btn-primary" data-q2c-invoice="1">Create invoice</button>');
        }
        if (dbKey === Q2C_INVOICES) {
          if (q2cDerivedStatus(dbKey, row) === "Paid") return "";
          /* Stripe verify (module 13, part 3): only when a Stripe
             payment is linked to this invoice. Stripe cannot reach
             this computer directly, so the button asks Stripe and
             confirms through the same record-payment path as the
             webhook. */
          var stSession = seedCustomValue(dbKey, "stripeSessionId", row[0]);
          var stIntent = seedCustomValue(dbKey, "stripePaymentIntentId", row[0]);
          var stBtn = (stSession || stIntent)
            ? '<button type="button" class="btn" data-stripe-verify="1">Verify Stripe payment</button>'
            : "";
          var stNote = (stSession || stIntent)
            ? '<p class="result-note" style="margin:4px 0 0">Stripe can\'t reach this computer directly, so use Verify payment to confirm.</p>'
            : "";
          return wrap('<button type="button" class="btn btn-primary" data-q2c-pay="1">Record payment</button><button type="button" class="btn" data-q2c-payfull="1">Mark paid</button><button type="button" class="btn" data-q2c-stripe="1">Collect payment with Stripe</button>' + stBtn) + stNote;
        }
        if (dbKey === APB_BILLS) {
          /* A bill pays down Accounts payable, so it can only be paid
             once it has posted: an unposted bill has no payable to pay
             down. A complete bill posts automatically on save. */
          var apbJeIdx = q2cColIdx(APB_BILLS, "Journal entry");
          if (apbJeIdx < 0 || !String(row[apbJeIdx + 1] || "")) return '<p class="result-note" style="margin:12px 0 4px">Not posted to the books yet, so it cannot be paid here. Fill in vendor, date, amount, and expense account and it posts automatically.</p>';
          if (q2cDerivedStatus(dbKey, row) === "Paid") return "";
          return wrap('<button type="button" class="btn btn-primary" data-apb-pay="1">Record payment</button><button type="button" class="btn" data-apb-payfull="1">Mark paid</button>');
        }
        if (dbKey === RECUR_DB) {
          if (recurStatusOf(row) === "Ended") return "";
          return wrap('<button type="button" class="btn btn-primary" data-recur-run="1">Run now</button>');
        }
        if (dbKey === HIRING_DB) {
          var stageCol = schemaFor(dbKey).filter(function (c) { return c.label === "Stage"; })[0];
          var stage = stageCol ? String(row[stageCol.seedIdx + 1] || "") : "";
          if (stage === "Hired") return "";
          return wrap('<button type="button" class="btn btn-primary" data-hire-applicant="1">Mark as hired</button>');
        }
        if (dbKey === EXP_REPORTS) {
          var expStatusIdx = q2cColIdx(dbKey, "Status");
          var expStatus = expStatusIdx >= 0 ? String(row[expStatusIdx + 1] || "") : "";
          var expMgrIdx = q2cColIdx(dbKey, "Manager");
          var expFinIdx = q2cColIdx(dbKey, "Finance approver");
          var expMgr = expMgrIdx >= 0 ? String(row[expMgrIdx + 1] || "") : "";
          var expFin = expFinIdx >= 0 ? String(row[expFinIdx + 1] || "") : "";
          var expNote = '<p class="result-note" style="margin:4px 0 0">Mileage lines price at $' + expMileageRate().toFixed(2) + ' per mile (HR &rarr; Expense settings).</p>';
          if (expStatus === "Draft" || expStatus === "") return wrap('<button type="button" class="btn btn-primary" data-exp-action="submit">Submit for approval</button>') + expNote;
          if (expStatus === "Submitted") return wrap('<button type="button" class="btn btn-primary" data-exp-action="approve" data-exp-stage="manager">Approve as manager' + (expMgr ? ' (' + esc(expMgr) + ')' : '') + '</button><button type="button" class="btn" data-exp-action="reject">Reject</button>') + '<p class="result-note" style="margin:4px 0 0">Awaiting manager approval. Approving routes it to finance (' + esc(expFin || "no finance approver set") + ').</p>';
          if (expStatus === "Manager approved") return wrap('<button type="button" class="btn btn-primary" data-exp-action="approve" data-exp-stage="finance">Approve as finance' + (expFin ? ' (' + esc(expFin) + ')' : '') + '</button><button type="button" class="btn" data-exp-action="reject">Reject</button>') + '<p class="result-note" style="margin:4px 0 0">Manager approved. Finance approval posts the report to accounting:expenses-and-receipts as a balanced journal entry.</p>';
          if (expStatus === "Posted") {
            var expJeIdx = q2cColIdx(dbKey, "Journal entry");
            var expJe = expJeIdx >= 0 ? String(row[expJeIdx + 1] || "") : "";
            return '<p class="result-note" style="margin:12px 0 4px">Posted to the books' + (expJe ? ' (journal entry ' + esc(expJe) + ')' : '') + '. See the linked rows in accounting:expenses-and-receipts.</p>';
          }
          if (expStatus === "Rejected") return '<p class="result-note" style="margin:12px 0 4px">Rejected. Nothing was posted to the books.</p>';
          return "";
        }
        /* ---- Time off and leave (module 38) ----
           Draft submits to the manager; Submitted approves (and spends
           the balance) or rejects; Approved shows what was spent. */
        if (dbKey === LEAVE_DB) {
          var lvStatusIdx = q2cColIdx(dbKey, "Status");
          var lvStatus = lvStatusIdx >= 0 ? String(row[lvStatusIdx + 1] || "") : "";
          var lvMgrIdx = q2cColIdx(dbKey, "Manager");
          var lvMgr = lvMgrIdx >= 0 ? String(row[lvMgrIdx + 1] || "") : "";
          var lvTypeIdx = q2cColIdx(dbKey, "Leave type");
          var lvType = lvTypeIdx >= 0 ? String(row[lvTypeIdx + 1] || "") : "";
          var lvDaysIdx = q2cColIdx(dbKey, "Days");
          var lvDays = lvDaysIdx >= 0 ? Number(row[lvDaysIdx + 1] || 0) : 0;
          var lvNote = '<p class="result-note" style="margin:4px 0 0">Days count weekdays (Monday to Friday) from Start to End. Approval spends the balance; rejection leaves it alone. Leave does not change pay.</p>';
          if (lvStatus === "Draft" || lvStatus === "") return wrap('<button type="button" class="btn btn-primary" data-leave-action="submit">Submit for approval</button>') + lvNote;
          if (lvStatus === "Submitted") return wrap('<button type="button" class="btn btn-primary" data-leave-action="approve">Approve as manager' + (lvMgr ? ' (' + esc(lvMgr) + ')' : '') + '</button><button type="button" class="btn" data-leave-action="reject">Reject</button>') + '<p class="result-note" style="margin:4px 0 0">Awaiting manager approval' + (lvMgr ? " from " + esc(lvMgr) : "") + '. Approving spends ' + lvDays + ' ' + esc(lvType) + ' days from the balance below.</p>';
          if (lvStatus === "Approved") return '<p class="result-note" style="margin:12px 0 4px">Approved. ' + lvDays + ' ' + esc(lvType) + ' days were spent from the balance below.</p>';
          if (lvStatus === "Rejected") return '<p class="result-note" style="margin:12px 0 4px">Rejected. The leave balance is untouched.</p>';
          return "";
        }
        /* ---- Performance reviews (module 37) ----
           The form lives below in the panel; the button there completes
           the review. A completed review just states its outcome. */
        if (dbKey === REVIEWS_DB) {
          var rvStatusIdx = q2cColIdx(dbKey, "Status");
          var rvStatus = rvStatusIdx >= 0 ? String(row[rvStatusIdx + 1] || "") : "";
          var rvOverallIdx = q2cColIdx(dbKey, "Overall rating");
          var rvOverall = rvOverallIdx >= 0 ? String(row[rvOverallIdx + 1] || "") : "";
          if (rvStatus === "Complete") return '<p class="result-note" style="margin:12px 0 4px">Completed' + (rvOverall ? " · Overall rating: <strong>" + esc(rvOverall) + "</strong>" : "") + '. The ratings and summary are below, and this review is on the employee record under Review history.</p>';
          return '<p class="result-note" style="margin:12px 0 4px">Complete the review form below: a rating and comment per criterion, an overall rating, and a summary.</p>';
        }
        return "";
      }
      /* ---- Employee expense reports (module 24) ----
         The panel buttons call POST /api/expenses, which runs the whole
         chain server-side: submit creates the manager's Pending approval
         request (the engine creates the approval task), each approval
         flips that request through the engine and opens the next stage,
         and finance approval posts the balanced journal entry. */
      function expMileageRate() {
        var sd = SEED[EXP_SETTINGS];
        if (sd) {
          var iSetting = q2cColIdx(EXP_SETTINGS, "Setting");
          var iValue = q2cColIdx(EXP_SETTINGS, "Value");
          for (var i = 0; i < sd.rows.length; i++) {
            if (iSetting >= 0 && String(sd.rows[i][iSetting + 1] || "") === "Mileage rate per mile (USD)") {
              var rate = Number(sd.rows[i][iValue + 1]);
              if (isFinite(rate) && rate > 0) return rate;
            }
          }
        }
        return 0.67;
      }
      /* Receipts on the expense report panel: one row per line, with
         whether a receipt is attached. Rendered for EVERY status, from
         the report's own lines, so the section is there before approval
         and stays there after approval: it is never gated on status,
         and it never depends on the posting. A line with no receipt
         yet says so plainly instead of disappearing. */
      function expReceiptsHtml(dbKey, row) {
        if (dbKey !== EXP_REPORTS) return "";
        var sd = SEED[EXP_LINES];
        if (!sd) return "";
        var needle = "@sb:" + EXP_REPORTS + ":" + row[0];
        var iReport = q2cColIdx(EXP_LINES, "Report");
        var iReceipt = q2cColIdx(EXP_LINES, "Receipt");
        var lines = sd.rows.filter(function (r) { return String(r[iReport + 1] || "") === needle; });
        if (!lines.length) return '<div class="rel-section"><h3>Receipts</h3><p class="result-note">No expense lines yet. Add lines to attach receipts.</p></div>';
        var items = lines.map(function (r) {
          var receipt = iReceipt >= 0 ? String(r[iReceipt + 1] || "") : "";
          var state = receipt ? "Receipt attached: " + esc(fileNameOf(receipt)) : "No receipt yet";
          return "<li>" + subRelChip("hr", "expense-lines", r[0]) + " " + esc(state) + "</li>";
        }).join("");
        return '<div class="rel-section"><h3>Receipts</h3><ul class="report-list-items">' + items + "</ul></div>";
      }
      function expAction(action, stage, row) {
        var body = { action: action, reportId: row[0] };
        if (stage) body.stage = stage;
        toast(action === "submit" ? "Submitting expense report…" : action === "approve" ? "Recording approval…" : "Rejecting expense report…");
        fetch("/api/expenses", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
          .then(function (res) { return res.json().then(function (json) { return { res: res, json: json }; }); })
          .then(function (out) {
            if (!out.res.ok || !out.json || !out.json.ok) { toast((out.json && out.json.error) || "Expense action failed."); return; }
            toast(out.json.message || "Done.");
            /* The server changed several tables (the report, its lines,
               the approval requests, the task and notification the engine
               created, and on posting the journal and expense rows), so
               refresh them all from the server before re-rendering, or
               the panel would show the pre-action status. */
            var refreshKeys = [EXP_REPORTS, EXP_LINES, "workflows:approval-workflows", "projects:tasks", "users:notification-feed", "accounting:journal-entries", "accounting:journal-lines", "accounting:expenses-and-receipts"];
            Promise.all(refreshKeys.map(function (k) { return refreshSeedDb(k).catch(function () { return null; }); })).then(function () {
              renderPage();
              if (state.seedOpen) openSeedRecord(state.seedOpen.module, state.seedOpen.key, row[0]);
            });
          })
          .catch(function () { toast("Expense action failed."); });
      }
      /* ---- Time off and leave (module 38) ----
         The panel buttons call POST /api/leave, which runs the whole
         chain server-side: submit creates the manager's Pending approval
         request (the engine creates the approval task), approval flips
         that request through the engine and decrements the balance, and
         rejection leaves the balance alone. Days count weekdays. */
      var LEAVE_DB = "hr:time-off-and-leave";
      var LEAVE_TYPES_DB = "hr:leave-types";
      var LEAVE_BAL_DB = "hr:leave-balances";
      var REVIEWS_DB = "hr:performance-reviews";
      var REVIEW_CRITERIA_DB = "hr:review-criteria";
      var REVIEW_RATINGS_DB = "hr:review-ratings";
      var REVIEW_RATING_OPTIONS = ["Exceeds expectations", "Meets expectations", "Needs improvement", "Unsatisfactory"];
      function leaveBalancesFor(employee) {
        var sd = SEED[LEAVE_BAL_DB]; if (!sd) return [];
        var iEmp = q2cColIdx(LEAVE_BAL_DB, "Employee");
        return sd.rows.filter(function (r) { return String(r[iEmp + 1] || "") === employee; });
      }
      function leaveBalanceFor(employee, leaveType) {
        var iType = q2cColIdx(LEAVE_BAL_DB, "Leave type");
        return leaveBalancesFor(employee).filter(function (r) { return String(r[iType + 1] || "") === leaveType; })[0] || null;
      }
      function leaveApprovedRequests() {
        var sd = SEED[LEAVE_DB]; if (!sd) return [];
        var iStatus = q2cColIdx(LEAVE_DB, "Status");
        var iStart = q2cColIdx(LEAVE_DB, "Start");
        return sd.rows.filter(function (r) { return String(r[iStatus + 1] || "") === "Approved"; })
          .sort(function (a, b) { return String(a[iStart + 1] || "") < String(b[iStart + 1] || "") ? -1 : 1; });
      }
      /* The leave panel: this employee's balances, plus the team
         calendar (every approved request, who is out and when). The
         Calendar view on this database shows the same dates on a
         calendar; this list is the at-a-glance version. */
      function leavePanelHtml(row) {
        var iEmp = q2cColIdx(LEAVE_DB, "Employee");
        var iType = q2cColIdx(LEAVE_DB, "Leave type");
        var iDays = q2cColIdx(LEAVE_DB, "Days");
        var employee = iEmp >= 0 ? String(row[iEmp + 1] || "") : "";
        var leaveType = iType >= 0 ? String(row[iType + 1] || "") : "";
        var days = iDays >= 0 ? Number(row[iDays + 1] || 0) : 0;
        var h = '<div class="rel-section"><h3>Leave balance</h3>';
        var bals = leaveBalancesFor(employee);
        if (!bals.length) {
          h += '<p class="result-note">No leave balance rows for ' + esc(employee) + ' yet.</p>';
        } else {
          var iAllow = q2cColIdx(LEAVE_BAL_DB, "Allowance");
          var iUsed = q2cColIdx(LEAVE_BAL_DB, "Used");
          var iRem = q2cColIdx(LEAVE_BAL_DB, "Remaining");
          var iBalType = q2cColIdx(LEAVE_BAL_DB, "Leave type");
          h += '<ul class="report-list-items">' + bals.map(function (b) {
            return "<li>" + esc(b[iBalType + 1]) + ": " + esc(b[iAllow + 1]) + " days a year · " + esc(b[iUsed + 1]) + " used · <strong>" + esc(b[iRem + 1]) + " left</strong></li>";
          }).join("") + "</ul>";
          var bal = leaveType ? leaveBalanceFor(employee, leaveType) : null;
          if (bal) h += '<p class="result-note">This ' + esc(leaveType) + ' request is ' + days + ' weekdays; ' + esc(bal[iRem + 1]) + ' ' + esc(leaveType) + ' days remain after approval.</p>';
        }
        h += '<p class="result-note">Leave does not change pay. Time off never adjusts a pay run; payroll is separate.</p></div>';
        h += '<div class="rel-section"><h3>Team calendar: who is out</h3>';
        var out = leaveApprovedRequests();
        if (!out.length) {
          h += '<p class="result-note">Nobody has approved time off right now.</p>';
        } else {
          var oEmp = q2cColIdx(LEAVE_DB, "Employee");
          var oType = q2cColIdx(LEAVE_DB, "Leave type");
          var oStart = q2cColIdx(LEAVE_DB, "Start");
          var oEnd = q2cColIdx(LEAVE_DB, "End");
          var oDays = q2cColIdx(LEAVE_DB, "Days");
          h += '<ul class="report-list-items">' + out.map(function (r) {
            return "<li>" + esc(r[oEmp + 1]) + " · " + esc(r[oType + 1]) + " · " + fmtDate(r[oStart + 1]) + " to " + fmtDate(r[oEnd + 1]) + " (" + esc(r[oDays + 1]) + " weekdays)</li>";
          }).join("") + "</ul>";
        }
        h += '<p class="result-note">The Calendar view on Time off and leave shows the same time off on a calendar.</p></div>';
        return h;
      }
      function leaveAction(action, row) {
        toast(action === "submit" ? "Submitting leave request…" : action === "approve" ? "Recording approval…" : "Rejecting leave request…");
        fetch("/api/leave", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: action, requestId: row[0] }) })
          .then(function (res) { return res.json().then(function (json) { return { res: res, json: json }; }); })
          .then(function (out) {
            if (!out.res.ok || !out.json || !out.json.ok) { toast((out.json && out.json.error) || "Leave action failed."); return; }
            toast(out.json.message || "Done.");
            /* The server changed the request, its balance, the approval
               request, and the task and notification the engine created,
               so refresh them all before re-rendering. */
            var refreshKeys = [LEAVE_DB, LEAVE_BAL_DB, "workflows:approval-workflows", "projects:tasks", "users:notification-feed"];
            Promise.all(refreshKeys.map(function (k) { return refreshSeedDb(k).catch(function () { return null; }); })).then(function () {
              renderPage();
              if (state.seedOpen) openSeedRecord(state.seedOpen.module, state.seedOpen.key, row[0]);
            });
          })
          .catch(function () { toast("Leave action failed."); });
      }
      /* ---- Performance reviews (module 37) ----
         The review form on the record panel: one rating + comment per
         criterion, an overall rating, and a summary. Completing posts
         to POST /api/reviews, which writes the per-criterion rows and
         flips the review to Complete. */
      function reviewCriteria() {
        var sd = SEED[REVIEW_CRITERIA_DB]; if (!sd) return [];
        var iCrit = q2cColIdx(REVIEW_CRITERIA_DB, "Criterion");
        return sd.rows.map(function (r) { return String(r[iCrit + 1] || ""); }).filter(function (c) { return !!c; });
      }
      function reviewRatingsFor(reviewId) {
        var sd = SEED[REVIEW_RATINGS_DB]; if (!sd) return [];
        var iRev = q2cColIdx(REVIEW_RATINGS_DB, "Review");
        var marker = markerFor(REVIEWS_DB, reviewId);
        return sd.rows.filter(function (r) { return String(r[iRev + 1] || "") === marker; });
      }
      function reviewRatingsHtml(reviewId) {
        var ratings = reviewRatingsFor(reviewId);
        if (!ratings.length) return '<p class="result-note">No criterion ratings saved yet.</p>';
        var iCrit = q2cColIdx(REVIEW_RATINGS_DB, "Criterion");
        var iRate = q2cColIdx(REVIEW_RATINGS_DB, "Rating");
        var iCom = q2cColIdx(REVIEW_RATINGS_DB, "Comments");
        return '<ul class="report-list-items">' + ratings.map(function (r) {
          return "<li><strong>" + esc(r[iCrit + 1]) + ":</strong> " + esc(r[iRate + 1]) + (r[iCom + 1] ? " · " + esc(r[iCom + 1]) : "") + "</li>";
        }).join("") + "</ul>";
      }
      function reviewPanelHtml(row) {
        var iStatus = q2cColIdx(REVIEWS_DB, "Status");
        var iOverall = q2cColIdx(REVIEWS_DB, "Overall rating");
        var iSummary = q2cColIdx(REVIEWS_DB, "Summary");
        var iPeriod = q2cColIdx(REVIEWS_DB, "Review period");
        var status = iStatus >= 0 ? String(row[iStatus + 1] || "") : "";
        var h = '<div class="rel-section"><h3>Review' + (iPeriod >= 0 && row[iPeriod + 1] ? " · " + esc(row[iPeriod + 1]) : "") + "</h3>";
        if (status === "Complete") {
          h += '<p>Overall rating: <strong>' + esc(row[iOverall + 1]) + "</strong></p>";
          if (iSummary >= 0 && row[iSummary + 1]) h += "<p>" + esc(row[iSummary + 1]) + "</p>";
          h += reviewRatingsHtml(row[0]);
          h += '<p class="result-note">This review is on the employee record under Review history.</p>';
        } else {
          var criteria = reviewCriteria();
          var saved = {};
          reviewRatingsFor(row[0]).forEach(function (r) {
            var iCrit = q2cColIdx(REVIEW_RATINGS_DB, "Criterion");
            var iRate = q2cColIdx(REVIEW_RATINGS_DB, "Rating");
            var iCom = q2cColIdx(REVIEW_RATINGS_DB, "Comments");
            saved[String(r[iCrit + 1])] = { rating: String(r[iRate + 1] || ""), comments: String(r[iCom + 1] || "") };
          });
          h += '<p class="result-note">Rate each criterion, add a comment where it helps, then complete the review. The review lands on the employee record under Review history.</p>';
          criteria.forEach(function (c) {
            var sv = saved[c] || { rating: "", comments: "" };
            h += '<div style="margin:10px 0"><label style="display:block;font-weight:600">' + esc(c) + '</label>' +
              '<select data-review-criterion="' + esc(c) + '" style="margin:4px 0"><option value="">Pick a rating</option>' +
              REVIEW_RATING_OPTIONS.map(function (o) { return '<option value="' + esc(o) + '"' + (sv.rating === o ? " selected" : "") + ">" + esc(o) + "</option>"; }).join("") +
              '</select> <input type="text" data-review-comment="' + esc(c) + '" placeholder="Comment (optional)" value="' + esc(sv.comments) + '" style="width:60%"></div>';
          });
          h += '<div style="margin:10px 0"><label style="display:block;font-weight:600">Overall rating</label>' +
            '<select id="reviewOverall" style="margin:4px 0"><option value="">Pick an overall rating</option>' +
            REVIEW_RATING_OPTIONS.map(function (o) { return '<option value="' + esc(o) + '"' + (String(row[iOverall + 1] || "") === o ? " selected" : "") + ">" + esc(o) + "</option>"; }).join("") +
            "</select></div>";
          h += '<div style="margin:10px 0"><label style="display:block;font-weight:600">Summary</label>' +
            '<textarea id="reviewSummary" rows="3" style="width:100%" placeholder="Summary for the employee">' + esc(row[iSummary + 1] || "") + "</textarea></div>";
          h += '<div style="display:flex;gap:8px;margin:12px 0 4px"><button type="button" class="btn btn-primary" data-review-complete="1">Complete review</button></div>';
        }
        return h + "</div>";
      }
      function reviewComplete(row) {
        var overallEl = $("reviewOverall");
        var summaryEl = $("reviewSummary");
        var overall = overallEl ? overallEl.value : "";
        var summary = summaryEl ? summaryEl.value : "";
        var ratings = [];
        var missing = [];
        reviewCriteria().forEach(function (c) {
          var sel = document.querySelector('[data-review-criterion="' + c.replace(/"/g, "") + '"]');
          var inp = document.querySelector('[data-review-comment="' + c.replace(/"/g, "") + '"]');
          var rating = sel ? sel.value : "";
          if (!rating) missing.push(c);
          ratings.push({ criterion: c, rating: rating, comments: inp ? inp.value : "" });
        });
        if (missing.length) { toast("Pick a rating for: " + missing.join(", ") + "."); return; }
        if (!overall) { toast("Pick an overall rating."); return; }
        toast("Completing review…");
        fetch("/api/reviews", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "complete", reviewId: row[0], ratings: ratings, overallRating: overall, summary: summary }) })
          .then(function (res) { return res.json().then(function (json) { return { res: res, json: json }; }); })
          .then(function (out) {
            if (!out.res.ok || !out.json || !out.json.ok) { toast((out.json && out.json.error) || "Review completion failed."); return; }
            toast(out.json.message || "Done.");
            var refreshKeys = [REVIEWS_DB, REVIEW_RATINGS_DB];
            Promise.all(refreshKeys.map(function (k) { return refreshSeedDb(k).catch(function () { return null; }); })).then(function () {
              renderPage();
              if (state.seedOpen) openSeedRecord(state.seedOpen.module, state.seedOpen.key, row[0]);
            });
          })
          .catch(function () { toast("Review completion failed."); });
      }
      /* ---- Stripe Checkout (module 13, part 2) ----
         The Checkout session id and Payment Intent id live as custom
         values on the invoice row (col ids stripeSessionId and
         stripePaymentIntentId), written by POST /api/stripe/checkout.
         Nothing here marks an invoice paid: the webhook (part 3) owns
         that. Until it lands, "payment sent" means a Checkout link was
         created and the customer has not paid yet. Manual mark-paid is
         untouched and still the only way to record a payment here. */
      function q2cStripeSessionId(row) { return String(seedCustomValue(Q2C_INVOICES, "stripeSessionId", row[0]) || ""); }
      function q2cStripePaymentState(row) {
        var status = q2cDerivedStatus(Q2C_INVOICES, row);
        var sessionId = q2cStripeSessionId(row);
        if (status === "Paid") return sessionId ? "Paid via Stripe" : "Paid (manual payment)";
        if (sessionId) return "Payment sent via Stripe Checkout, awaiting payment";
        return "Unpaid, no Stripe payment sent yet";
      }
      function q2cStripeHtml(row) {
        var sessionId = q2cStripeSessionId(row);
        var piId = String(seedCustomValue(Q2C_INVOICES, "stripePaymentIntentId", row[0]) || "");
        var h = '<div class="rel-section"><h3>Stripe payment</h3><p>Payment status: <strong>' + esc(q2cStripePaymentState(row)) + '</strong></p>';
        if (sessionId) h += '<p class="result-note">Checkout session ' + esc(sessionId) + (piId ? " · Payment Intent " + esc(piId) : "") + '</p>';
        h += '<p class="result-note" id="q2cStripeNote">Checking Stripe setup…</p>';
        h += '<div id="q2cWireBox"><p class="result-note">Loading wire options…</p></div></div>';
        return h;
      }
      /* Stripe setup as the server sees it (stored keys plus any env
         override): { configured, mode }, or null while unknown. Refreshed
         every time an invoice panel opens. */
      var q2cStripeStatus = null;
      function q2cStripeNotSetupHtml() {
        return 'Stripe is not set up. <button type="button" class="btn" data-goto-sub="integrations:stripe-settings">Set up Stripe in Settings</button>';
      }
      function q2cStripeNoteHtml(status) {
        if (!status || !status.configured) return q2cStripeNotSetupHtml();
        return status.mode === "live"
          ? "Stripe is set up in Live mode: this opens a real payment page."
          : "Stripe is set up in Test mode: use a Stripe test card, no real money moves.";
      }
      function q2cRefreshStripeNote() {
        var note = $("q2cStripeNote");
        /* The setup state is fetched once per app load and cached: the
           panel used to re-fetch on every open, so a slow first check
           (a cold dev server compiling the route) showed "Checking
           Stripe setup…" for ~10s on invoice after invoice. The cache
           is cleared whenever a Stripe setting is saved (see
           saveSeedCell/saveSeedCustomValue), so entering keys in
           Settings takes effect on the next panel open. */
        if (q2cStripeStatus) {
          if (note) note.innerHTML = q2cStripeNoteHtml(q2cStripeStatus);
          return;
        }
        fetch("/api/stripe/publishable-key").then(function (res) {
          if (!res.ok) {
            q2cStripeStatus = { configured: false, mode: "test" };
            if (note) note.innerHTML = q2cStripeNotSetupHtml();
            return null;
          }
          return res.json().then(function (json) {
            q2cStripeStatus = { configured: true, mode: (json && json.mode) || "test" };
            if (note) note.textContent = q2cStripeNoteHtml(q2cStripeStatus);
          });
        }).catch(function () {
          q2cStripeStatus = null;
          if (note) note.textContent = "Could not check Stripe setup. The Collect payment button will report the Stripe status when you use it.";
        });
      }
      /* ---- Wire transfers (module 13, wire round) ----
         The box below the Stripe note shows the fee math for the amount
         owed and the two wire paths. Manual wire: the business bank
         details come from Settings (integrations:wire-settings), empty
         until the user fills them in. "I sent the wire" only records
         that the customer says they sent it; only "Confirm wire
         receipt" marks the invoice paid, through the same balanced
         posting as a card payment. Stripe wire: the Checkout session
         needs a customer attached, so the panel asks for the customer
         id when it does not have one stored. */
      function q2cRefreshWireBox(row) {
        var box = $("q2cWireBox");
        if (!box) return;
        var owedIdx = q2cColIdx(Q2C_INVOICES, "Amount owed");
        var owed = owedIdx >= 0 ? Number(row[owedIdx + 1] || 0) : 0;
        fetch("/api/stripe/wire?invoiceId=" + encodeURIComponent(row[0])).then(function (res) { return res.json(); }).then(function (json) {
          if (!json || !json.ok) { box.innerHTML = '<p class="result-note">Wire options could not be loaded.</p>'; return; }
          var h = '<h4>Pay by wire</h4>';
          if (json.fees && json.fees.length) {
            h += '<div class="table-wrap"><table class="db"><thead><tr><th>Method</th><th>Stripe fee on ' + money(owed) + '</th><th>Note</th></tr></thead><tbody>' +
              json.fees.map(function (f) { return "<tr><td>" + esc(f.label) + "</td><td>" + money(f.fee) + "</td><td>" + esc(f.note) + "</td></tr>"; }).join("") +
              '</tbody></table></div>';
          }
          if (json.wireStatus) h += '<p>Wire status: <strong>' + esc(json.wireStatus) + '</strong>' + (json.wireMethod ? ' (' + esc(json.wireMethod === "stripe-wire" ? "Stripe wire" : "Manual wire") + ')' : '') + '</p>';
          if (json.wireSettingsComplete) {
            h += '<p class="result-note">Manual wire instructions to send the customer: ' + esc(json.bankName) + ', ' + esc(json.accountName) +
              ', routing ' + esc(json.routingNumber) + ', account ' + esc(json.accountNumber) + '. Amount: ' + money(owed) + '.</p>';
          } else {
            h += '<p class="result-note">Manual wire needs your business bank details first. <button type="button" class="btn" data-goto-sub="integrations:wire-settings">Add wire details in Settings</button></p>';
          }
          h += '<p class="result-note">Stripe wire: enable Bank Transfers in the Stripe Dashboard (Settings, Billing, Invoices, Bank transfer). Stripe then shows a virtual account on the hosted invoice page and auto-reconciles the payment.</p>';
          if (owed > 0) {
            h += '<p><button type="button" class="btn" data-wire-stripe>Collect by Stripe wire</button> ' +
              '<button type="button" class="btn" data-wire-sent>I sent the wire</button> ' +
              '<button type="button" class="btn btn-primary" data-wire-confirm>Confirm wire receipt</button></p>' +
              '<p class="result-note">Confirm wire receipt only after the money is in the bank account. It marks the invoice paid.</p>';
          }
          box.innerHTML = h;
          Array.prototype.forEach.call(box.querySelectorAll("[data-wire-sent]"), function (el) {
            el.addEventListener("click", function () { q2cWireAction(row, "sent"); });
          });
          Array.prototype.forEach.call(box.querySelectorAll("[data-wire-confirm]"), function (el) {
            el.addEventListener("click", function () { q2cWireAction(row, "confirm"); });
          });
          Array.prototype.forEach.call(box.querySelectorAll("[data-wire-stripe]"), function (el) {
            el.addEventListener("click", function () { q2cCollectByStripeWire(row); });
          });
        }).catch(function () {
          box.innerHTML = '<p class="result-note">Wire options could not be loaded.</p>';
        });
      }
      function q2cWireAction(row, action) {
        fetch("/api/stripe/wire", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ invoiceId: row[0], action: action, method: "manual-wire" }) })
          .then(function (res) { return res.json().then(function (json) { return { res: res, json: json }; }); })
          .then(function (out) {
            if (!out.res.ok) { toast((out.json && out.json.error) || "Wire action failed."); return; }
            toast(action === "confirm" ? "Wire receipt confirmed. Invoice marked paid." : "Wire marked as awaiting confirmation. The invoice stays unpaid until receipt is confirmed.");
            renderPage();
            openSeedRecord("accounting", "invoices-and-payments", row[0]);
          }).catch(function () { toast("Wire action failed."); });
      }
      function q2cCollectByStripeWire(row) {
        var customerId = window.prompt("Stripe customer id for this invoice (cus_...). Bank Transfers only show on a Checkout page with a customer attached.", "");
        if (!customerId) { toast("A Stripe customer id is needed for a Stripe wire. Collect by card instead, or add the customer id and try again."); return; }
        fetch("/api/stripe/checkout", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ invoiceId: row[0], method: "bank_transfer", customerId: customerId.trim() }) })
          .then(function (res) { return res.json().then(function (json) { return { res: res, json: json }; }); })
          .then(function (out) {
            if (!out.res.ok) { toast((out.json && out.json.error) || "Stripe wire Checkout could not be started."); return; }
            setSeedCustomValue(Q2C_INVOICES, "stripeSessionId", row[0], out.json.sessionId || "");
            setSeedCustomValue(Q2C_INVOICES, "stripePaymentIntentId", row[0], out.json.paymentIntentId || "");
            window.open(out.json.url, "_blank");
            renderPage();
            openSeedRecord("accounting", "invoices-and-payments", row[0]);
          }).catch(function () { toast("Stripe wire Checkout could not be started."); });
      }
      function q2cCollectWithStripe(invoiceRow) {
        var invId = invoiceRow[0];
        var invTitle = String(invoiceRow[1] || "");
        var owedIdx = q2cColIdx(Q2C_INVOICES, "Amount owed");
        var owed = owedIdx >= 0 ? Number(invoiceRow[owedIdx + 1] || 0) : 0;
        if (owed <= 0) { toast("This invoice is already paid in full."); return; }
        var check = q2cStripeStatus
          ? Promise.resolve(q2cStripeStatus)
          : fetch("/api/stripe/publishable-key").then(function (res) {
              if (!res.ok) return { configured: false, mode: "test" };
              return res.json().then(function (json) { return { configured: true, mode: (json && json.mode) || "test" }; });
            }).catch(function () { return null; });
        check.then(function (status) {
          if (!status) { toast("Could not check Stripe setup. Try again."); return; }
          if (!status.configured) {
            var note = $("q2cStripeNote");
            if (note) note.innerHTML = q2cStripeNotSetupHtml();
            toast("Stripe is not set up. Add your keys in Settings first.");
            return;
          }
          var modeNote = status.mode === "live"
            ? '<p class="m-sub" style="margin:0"><strong>Live mode:</strong> this opens a real Stripe payment page for ' + money(owed) + '.</p>'
            : '<p class="m-sub" style="margin:0">Test mode: the Stripe page takes a test card and no real money moves.</p>';
          openModal("Collect payment with Stripe?", "Invoice “" + invTitle + "” · " + money(owed) + " still owed.",
            modeNote + '<p class="m-sub" style="margin:8px 0 0">Stripe Checkout opens in a new tab. The invoice stays unpaid until Stripe confirms the payment; this step only creates the payment page.</p>',
            "Open Stripe Checkout", function () {
              closeModal();
              fetch("/api/stripe/checkout", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ invoiceId: invId }) })
                .then(function (res) { return res.json().then(function (json) { return { res: res, json: json }; }); })
                .then(function (out) {
                  if (!out.res.ok) {
                    if (out.res.status === 503) {
                      var note2 = $("q2cStripeNote");
                      if (note2) note2.innerHTML = q2cStripeNotSetupHtml();
                      toast("Stripe is not set up. Add your keys in Settings first.");
                    } else {
                      toast((out.json && out.json.error) || "Stripe Checkout could not be started.");
                    }
                    return;
                  }
                  setSeedCustomValue(Q2C_INVOICES, "stripeSessionId", invId, out.json.sessionId || "");
                  setSeedCustomValue(Q2C_INVOICES, "stripePaymentIntentId", invId, out.json.paymentIntentId || "");
                  window.open(out.json.url, "_blank");
                  renderPage();
                  openSeedRecord("accounting", "invoices-and-payments", invId);
                  toast("Stripe Checkout opened. Payment status: payment sent.");
                })
                .catch(function () { toast("Could not reach Stripe Checkout. Check the connection and try again."); });
            });
        });
      }
      /* ---- E-signatures (feature f67) ----
         The list row in sales:e-signatures-and-contracts is the document.
         When no envelope exists yet, the panel offers a prepare form:
         upload the PDF, name the signer, and Actus creates the envelope
         and the token signing link. When one exists, the panel shows the
         link to copy, the status, the audit trail, and the signed PDF.
         Email sending is not built: the sender copies the link. */
      function esignPanelHtml(row) {
        return '<div class="rel-section"><h3>E-signature</h3><div id="esignPanel"><p class="result-note">Loading signing details…</p></div></div>';
      }
      function esignRefreshPanel(row) {
        var box = $("esignPanel");
        if (!box) return;
        var rowId = row[0];
        var title = String(row[1] || "Document");
        fetch("/api/esign/envelope?seedRowId=" + encodeURIComponent(rowId)).then(function (res) { return res.json(); }).then(function (json) {
          if (!json || !json.ok || !json.envelope) {
            box.innerHTML = '<p class="result-note">No signing envelope yet for this document. Upload the PDF, name the signer, and Actus creates a signing link.</p>' +
              '<p><label class="acct-label">PDF <input type="file" id="esignFile" accept=".pdf,application/pdf" aria-label="PDF to sign"></label></p>' +
              '<p><label class="acct-label">Signer name <input type="text" id="esignSignerName" placeholder="e.g. Jordan Ellis" aria-label="Signer name"></label> ' +
              '<label class="acct-label">Signer email <input type="email" id="esignSignerEmail" placeholder="signer@example.com" aria-label="Signer email"></label></p>' +
              '<p><button type="button" class="btn btn-primary" id="esignCreate">Create signing link</button></p>' +
              '<p class="result-note">The signer opens the link in the browser with no account. Fields placed by default: a signature box and a date box near the bottom of page 1.</p>';
            var createBtn = $("esignCreate");
            if (createBtn) createBtn.addEventListener("click", function () {
              var fileInput = $("esignFile");
              var f = fileInput && fileInput.files && fileInput.files[0];
              if (!f) { toast("Choose the PDF to sign first."); return; }
              var signerName = $("esignSignerName") ? $("esignSignerName").value.trim() : "";
              var signerEmail = $("esignSignerEmail") ? $("esignSignerEmail").value.trim() : "";
              if (!signerName && !signerEmail) { toast("Name the signer first."); return; }
              var fd = new FormData();
              fd.append("file", f);
              fetch("/api/uploads", { method: "POST", body: fd }).then(function (r) { return r.json(); }).then(function (up) {
                if (!up || !up.ok || !up.url) { toast("Could not upload that PDF."); return; }
                var fileName = String(up.url).replace(/^\/api\/uploads\//, "");
                var companyId = String(row[2] || "").replace(/^@co:/, "");
                return fetch("/api/esign/create", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ title: title, companyId: companyId || null, signerName: signerName || null, signerEmail: signerEmail || null, fileName: fileName }) });
              }).then(function (r) { return r ? r.json() : null; }).then(function (out) {
                if (!out) return;
                if (!out.ok) { toast((out && out.error) || "Could not create the signing link."); return; }
                toast("Signing link created. Copy it from the panel.");
                renderPage();
                openSeedRecord("sales", "e-signatures-and-contracts", rowId);
              }).catch(function () { toast("Could not create the signing link."); });
            });
            return;
          }
          var env = json.envelope;
          var auditUrl = "/api/esign/audit?id=" + encodeURIComponent(env.id);
          fetch(auditUrl).then(function (r) { return r.json(); }).then(function (ajson) {
            var audit = (ajson && ajson.audit) || [];
            var auditRows = audit.map(function (a) { return "<tr><td>" + esc(a.createdAt || "") + "</td><td>" + esc(a.event) + "</td><td>" + esc(a.actor) + "</td><td>" + esc(a.detail || "") + "</td></tr>"; }).join("");
            box.innerHTML = '<p>Status: <strong>' + esc(env.status) + '</strong>' + (env.signerName ? ' · Signer: ' + esc(env.signerName) : '') + '</p>' +
              '<p>Signing link: <a href="' + esc(env.signingUrl) + '" target="_blank" rel="noreferrer">' + esc(env.signingUrl) + '</a> <button type="button" class="btn btn-small" id="esignCopy">Copy link</button></p>' +
              (env.signedFileName ? '<p><a href="/api/uploads/' + esc(env.signedFileName) + '">Download the signed PDF</a>' + (env.contentHash ? ' · SHA-256 ' + esc(String(env.contentHash).slice(0, 16)) + '…' : '') + '</p>' : '<p class="result-note">Not signed yet. Send the link above; the signer needs no account.</p>') +
              '<h4>Audit trail</h4><div class="table-wrap"><table class="db"><thead><tr><th>When</th><th>Event</th><th>Who</th><th>Detail</th></tr></thead><tbody>' +
              (auditRows || '<tr><td colspan="4">No audit events yet.</td></tr>') + '</tbody></table></div>';
            var copyBtn = $("esignCopy");
            if (copyBtn) copyBtn.addEventListener("click", function () {
              var link = window.location.origin + env.signingUrl;
              if (navigator.clipboard && navigator.clipboard.writeText) {
                navigator.clipboard.writeText(link).then(function () { toast("Signing link copied."); }).catch(function () { toast(link); });
              } else { toast(link); }
            });
          }).catch(function () {
            box.innerHTML = '<p>Status: <strong>' + esc(env.status) + '</strong></p><p>Signing link: <a href="' + esc(env.signingUrl) + '" target="_blank" rel="noreferrer">' + esc(env.signingUrl) + '</a></p><p class="result-note">Audit trail could not be loaded.</p>';
          });
        }).catch(function () {
          box.innerHTML = '<p class="result-note">Signing details could not be loaded.</p>';
        });
      }
      /* ---- Conversions ---- */
      function q2cConvertQuoteToOrder(quoteRow) {
        var statusIdx = q2cColIdx(Q2C_QUOTES, "Status");
        var status = statusIdx >= 0 ? String(quoteRow[statusIdx + 1] || "") : "";
        var quoteTitle = String(quoteRow[1] || "");
        var coIdx = q2cColIdx(Q2C_QUOTES, "Company");
        var dealIdx = q2cColIdx(Q2C_QUOTES, "Deal");
        var subIdx = q2cColIdx(Q2C_QUOTES, "Subtotal");
        var taxIdx = q2cColIdx(Q2C_QUOTES, "Tax");
        var totIdx = q2cColIdx(Q2C_QUOTES, "Total");
        var note = status === "Accepted"
          ? "An order will be created from this quote, with its lines copied over."
          : "An order will be created from this quote, with its lines copied over. The quote will be marked Accepted.";
        openModal("Convert to order?", "Quote “" + quoteTitle + "”.",
          '<p class="m-sub" style="margin:0">' + esc(note) + "</p>", "Convert to order", function () {
            closeModal();
            var num = q2cNextDocNumber(Q2C_ORDERS, "SO");
            var orderId = q2cNextRowId(Q2C_ORDERS, "so");
            var qLocIdx = q2cColIdx(Q2C_QUOTES, "Location");
            var qDepIdx = q2cColIdx(Q2C_QUOTES, "Department");
            var qProjIdx = q2cColIdx(Q2C_QUOTES, "Project");
            /* 13 cells: 12 order columns plus the id. Location,
               Department, and Project follow Status; the create route
               requires one entry per column plus the id. */
            var cells = [orderId, "SO-" + num,
              coIdx >= 0 ? quoteRow[coIdx + 1] : "",
              dealIdx >= 0 ? quoteRow[dealIdx + 1] : "",
              markerFor(Q2C_QUOTES, quoteRow[0]),
              subIdx >= 0 ? quoteRow[subIdx + 1] : 0,
              taxIdx >= 0 ? quoteRow[taxIdx + 1] : 0,
              totIdx >= 0 ? quoteRow[totIdx + 1] : 0,
              q2cAddDays(TODAY, 14), "Confirmed",
              qLocIdx >= 0 ? quoteRow[qLocIdx + 1] : "",
              qDepIdx >= 0 ? quoteRow[qDepIdx + 1] : "",
              qProjIdx >= 0 ? quoteRow[qProjIdx + 1] : ""];
            var customs = { taxrate: q2cTaxRate(Q2C_QUOTES, quoteRow[0]) };
            q2cCreateRow(Q2C_ORDERS, orderId, cells, customs).then(function (ok) {
              if (!ok) { toast("Could not create the order."); return; }
              var lines = q2cLinesFor(Q2C_QUOTE_LINES, Q2C_QUOTES, quoteRow[0]);
              var chain = Promise.resolve();
              lines.forEach(function (l) {
                chain = chain.then(function () {
                  var lid = q2cNextRowId(Q2C_ORDER_LINES, "ol");
                  var lcells = [lid, String(l[1] || ""), markerFor(Q2C_ORDERS, orderId), String(l[3] || "")];
                  var lcustoms = {
                    qty: seedCustomValue(Q2C_QUOTE_LINES, "qty", l[0]),
                    unitprice: seedCustomValue(Q2C_QUOTE_LINES, "unitprice", l[0]),
                    linetotal: seedCustomValue(Q2C_QUOTE_LINES, "linetotal", l[0])
                  };
                  return q2cCreateRow(Q2C_ORDER_LINES, lid, lcells, lcustoms);
                });
              });
              return chain.then(function () {
                if (status !== "Accepted" && statusIdx >= 0) q2cSetCell(Q2C_QUOTES, quoteRow, statusIdx, "Accepted");
                state.module = "sales"; state.selected = "sales"; state.sub = "sales-orders";
                closeSidebarMobile();
                renderPage();
                openSeedRecord("sales", "sales-orders", orderId);
                toast("Order SO-" + num + " created from the quote.");
              });
            });
          });
      }
      function q2cCreateInvoiceFromOrder(orderRow) {
        var orderTitle = String(orderRow[1] || "");
        var coIdx = q2cColIdx(Q2C_ORDERS, "Company");
        var totIdx = q2cColIdx(Q2C_ORDERS, "Total");
        var statusIdx = q2cColIdx(Q2C_ORDERS, "Status");
        openModal("Create invoice?", "Order “" + orderTitle + "”.",
          '<p class="m-sub" style="margin:0">An invoice will be created for the order total, due in 30 days. The order will be marked Invoiced.</p>', "Create invoice", function () {
            closeModal();
            var num = q2cNextDocNumber(Q2C_INVOICES, "INV");
            var invId = q2cNextRowId(Q2C_INVOICES, "in");
            var total = totIdx >= 0 ? Number(orderRow[totIdx + 1] || 0) : 0;
            var locIdx = q2cColIdx(Q2C_ORDERS, "Location");
            var depIdx = q2cColIdx(Q2C_ORDERS, "Department");
            var projIdx = q2cColIdx(Q2C_ORDERS, "Project");
            var customs = { taxrate: q2cTaxRate(Q2C_ORDERS, orderRow[0]) };
            /* 14 cells: 13 invoice columns plus the id. Location,
               Department, Project, Journal entry, and Job follow Status.
               Post the seed-pattern journal entry first (Dr Receivables
               1100 / Cr Service revenue 4000, in the active entity, as
               the billing engine does); a failed posting leaves the
               entry blank rather than failing the invoice. */
            recurPostInvoiceJe("INV-" + num, TODAY, total, state.activeEntity).then(function (jeId) {
              var cells = [invId, "INV-" + num,
                coIdx >= 0 ? orderRow[coIdx + 1] : "",
                markerFor(Q2C_ORDERS, orderRow[0]),
                total, 0, total, q2cAddDays(TODAY, 30), "Sent",
                locIdx >= 0 ? orderRow[locIdx + 1] : "",
                depIdx >= 0 ? orderRow[depIdx + 1] : "",
                projIdx >= 0 ? orderRow[projIdx + 1] : "",
                jeId || "", ""];
              return q2cCreateRow(Q2C_INVOICES, invId, cells, customs);
            }).then(function (ok) {
              if (!ok) { toast("Could not create the invoice."); return; }
              var lines = q2cLinesFor(Q2C_ORDER_LINES, Q2C_ORDERS, orderRow[0]);
              var chain = Promise.resolve();
              lines.forEach(function (l) {
                chain = chain.then(function () {
                  var lid = q2cNextRowId(Q2C_INVOICE_LINES, "il");
                  var lcells = [lid, String(l[1] || ""), markerFor(Q2C_INVOICES, invId), String(l[3] || "")];
                  var lcustoms = {
                    qty: seedCustomValue(Q2C_ORDER_LINES, "qty", l[0]),
                    unitprice: seedCustomValue(Q2C_ORDER_LINES, "unitprice", l[0]),
                    linetotal: seedCustomValue(Q2C_ORDER_LINES, "linetotal", l[0])
                  };
                  return q2cCreateRow(Q2C_INVOICE_LINES, lid, lcells, lcustoms);
                });
              });
              return chain.then(function () {
                if (statusIdx >= 0) q2cSetCell(Q2C_ORDERS, orderRow, statusIdx, "Invoiced");
                state.module = "accounting"; state.selected = "accounting"; state.sub = "invoices-and-payments";
                closeSidebarMobile();
                renderPage();
                openSeedRecord("accounting", "invoices-and-payments", invId);
                toast("Invoice INV-" + num + " created for " + money(total) + ".");
              });
            });
          });
      }
      function q2cRecordPaymentFlow(invoiceRow, full) {
        var invId = invoiceRow[0];
        var invTitle = String(invoiceRow[1] || "");
        var owedIdx = q2cColIdx(Q2C_INVOICES, "Amount owed");
        var owed = owedIdx >= 0 ? Number(invoiceRow[owedIdx + 1] || 0) : 0;
        if (owed <= 0) { toast("This invoice is already paid in full."); return; }
        openModal(full ? "Mark paid in full?" : "Record payment",
          "Invoice “" + invTitle + "” · " + money(owed) + " still owed.",
          '<div class="m-field"><label for="mPayAmt">Amount</label><input id="mPayAmt" type="number" min="0" value="' + owed + '"></div>' +
          '<div class="m-field"><label for="mPayDate">Date</label><input id="mPayDate" type="date" value="' + TODAY + '"></div>' +
          '<div class="m-field"><label for="mPayMethod">Method</label><select id="mPayMethod"><option>Bank transfer</option><option>Card</option><option>Check</option><option>Cash</option></select></div>',
          full ? "Mark paid" : "Record payment", function () {
            var amt = Number(($("mPayAmt") || {}).value || 0);
            var date = ($("mPayDate") || {}).value || TODAY;
            var method = ($("mPayMethod") || {}).value || "Bank transfer";
            if (!amt || amt <= 0) { toast("Enter an amount greater than zero."); return; }
            if (amt > owed) { toast("That is more than the " + money(owed) + " owed."); return; }
            closeModal();
            /* The payment row needs all 7 cells (the 7th is Journal
               entry). Post the seed-pattern journal entry first (Dr Cash
               1000 / Cr Receivables 1100, in the invoice's entity) and
               let the shared helper create the payment with the entry
               id, exactly like the Stripe-charged path does. */
            recurRecordStripePayment(invoiceRow, q2cEntityOfInvoice(invoiceRow), { amount: amt, date: date, method: method }).then(function (ok) {
              if (!ok) { toast("Could not record the payment."); return; }
              q2cRecomputeInvoice(invId);
              renderPage();
              openSeedRecord("accounting", "invoices-and-payments", invId);
              var left = Math.max(0, owed - amt);
              toast(left === 0 ? "Invoice paid in full." : "Payment recorded. " + money(left) + " still owed.");
            });
          });
      }
      /* Stripe verify (module 13, part 3): ask Stripe whether the
         Checkout Session / Payment Intent linked to this invoice is
         paid, and confirm it through the server's record-payment
         path when it is. The server's reply carries the new totals,
         but the panel renders from the in-memory copy, so a confirmed
         payment reloads the page to show the paid invoice. */
      function stVerifyPayment(invoiceRow) {
        var invId = invoiceRow[0];
        toast("Checking Stripe for this invoice…");
        fetch("/api/stripe/sync", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ invoiceId: invId }) })
          .then(function (res) { return res.json().then(function (json) { return { status: res.status, json: json }; }); })
          .then(function (r) {
            var json = r.json || {};
            if (r.status === 503) { toast("Stripe is not set up yet. Add the keys in Settings, Stripe settings."); return; }
            if (r.status === 404) { toast("That invoice no longer exists. Reload the page and try again."); return; }
            if (!json.ok) { toast("Could not check Stripe: " + (json.error || "unknown error")); return; }
            if (json.confirmed) {
              if (json.alreadyRecorded) toast("This Stripe payment was already recorded.");
              else if (json.amountOwed === 0) toast("Stripe payment confirmed. Invoice paid in full.");
              else toast("Stripe payment confirmed. " + money(json.amountOwed) + " still owed.");
              setTimeout(function () { window.location.reload(); }, 900);
              return;
            }
            toast(json.reason || "Stripe has not reported this payment as paid yet.");
          })
          .catch(function () { toast("Could not check Stripe. Check the connection and try again."); });
      }
      /* ================= Vendor bills and accounts payable (feature f80) =================
         The payables mirror of invoices and receivables. A vendor bill
         posts Dr Expense / Cr Accounts payable 2000, a bill payment
         posts Dr Accounts payable 2000 / Cr Business checking 1000, with
         both accounts resolved by CODE in the bill's entity chart, never
         by hardcoded ids (Entity 2's copies are "ac3-ent2" and friends).
         Bills live in accounting:vendor-bills, lines in
         accounting:vendor-bill-lines (the same Quantity / Unit price /
         Line total custom columns as invoice lines, so a line edit
         recomputes the bill amount through q2cRecomputeDocument), and
         payments in accounting:bill-payments. A bill entered through the
         record panel posts its journal entry as soon as it is complete
         (vendor, date, amount, expense account code) and has no entry
         yet; the entry is dated at the bill date. The AP aging view is
         a computed accounting report (see apbAgingHtml). */
      Q2C_LINE_DBS[APB_BILL_LINES] = { parentDb: APB_BILLS, parentLabel: "Bill" };
      /* Entity of a bill, from its own posting entry; the active entity
         while it has none yet. Mirrors q2cEntityOfInvoice. */
      function apbEntityOfBill(billRow) {
        var jeIdx = q2cColIdx(APB_BILLS, "Journal entry");
        var jeId = jeIdx >= 0 ? String(billRow[jeIdx + 1] || "") : "";
        if (!jeId) return state.activeEntity;
        var je = seedRow("accounting", "journal-entries", jeId);
        if (!je) return state.activeEntity;
        var entIdx = q2cColIdx("accounting:journal-entries", "Entity");
        var ent = entIdx >= 0 ? String(je[entIdx + 1] || "") : "";
        return ent || "Entity 1";
      }
      function apbExpenseName(code, entityTag) {
        var found = null;
        acctCoa().forEach(function (c) { if (acctEntityOfCoa(c) === entityTag && String(c[2]) === String(code)) found = c[1]; });
        return found;
      }
      function apbPaymentsFor(billId) {
        var sd = SEED[APB_PAYMENTS]; if (!sd) return [];
        var marker = markerFor(APB_BILLS, billId);
        var idx = q2cColIdx(APB_PAYMENTS, "Bill");
        if (idx < 0) idx = 1;
        return sd.rows.filter(function (r) { return r[idx + 1] === marker; });
      }
      /* Amount paid is the sum of the bill's payments, Amount owed is
         amount minus paid (never below zero), Status is Paid when paid
         covers the amount, Partially paid when something is paid,
         otherwise Unpaid. Mirrors q2cRecomputeInvoice. */
      function apbRecomputeBill(billId) {
        var sd = SEED[APB_BILLS]; if (!sd) return;
        var row = sd.rows.filter(function (r) { return r[0] === billId; })[0];
        if (!row) return;
        var amtIdx = q2cColIdx(APB_BILLS, "Amount");
        var paidIdx = q2cColIdx(APB_BILLS, "Amount paid");
        var owedIdx = q2cColIdx(APB_BILLS, "Amount owed");
        var statusIdx = q2cColIdx(APB_BILLS, "Status");
        var amount = amtIdx >= 0 ? Number(row[amtIdx + 1] || 0) : 0;
        var amtColIdx = q2cColIdx(APB_PAYMENTS, "Amount");
        var paid = 0;
        apbPaymentsFor(billId).forEach(function (p) { paid += Number(p[amtColIdx + 1] || 0); });
        var owed = Math.max(0, amount - paid);
        var status = statusIdx >= 0 ? String(row[statusIdx + 1] || "Unpaid") : "Unpaid";
        if (amount > 0 && paid >= amount) status = "Paid";
        else if (paid > 0) status = "Partially paid";
        else if (status !== "Draft") status = "Unpaid";
        if (paidIdx >= 0 && row[paidIdx + 1] !== paid) q2cSetCell(APB_BILLS, row, paidIdx, paid);
        if (owedIdx >= 0 && row[owedIdx + 1] !== owed) q2cSetCell(APB_BILLS, row, owedIdx, owed);
        if (statusIdx >= 0 && row[statusIdx + 1] !== status) q2cSetCell(APB_BILLS, row, statusIdx, status);
      }
      /* Post the bill-entry journal entry first (Dr expense / Cr Accounts
         payable 2000, in the bill's entity, dated at the bill date), the
         seed pattern from recurPostInvoiceJe. A failed posting leaves
         the entry blank rather than failing the bill. */
      function apbPostBillJe(billTitle, billDate, amount, expenseCode, entityTag) {
        var expId = recurAcctCodeIdForEntity(expenseCode, entityTag);
        var apId = recurAcctCodeIdForEntity("2000", entityTag);
        if (!expId || !apId) return Promise.resolve(null);
        var num = q2cNextDocNumber("accounting:journal-entries", "JE");
        var jeId = q2cNextRowId("accounting:journal-entries", "je");
        var jeTitle = "JE-" + num;
        var expName = apbExpenseName(expenseCode, entityTag) || "Expense";
        var entryCells = [jeId, jeTitle, billDate, "Vendor bill " + billTitle + " posted", entityTag];
        return q2cCreateRow("accounting:journal-entries", jeId, entryCells, {}).then(function (ok) {
          if (!ok) return null;
          var l1 = q2cNextRowId("accounting:journal-lines", "jl");
          var line1 = [l1, jeTitle + " - " + expenseCode + " " + expName, jeId, expId, amount, 0, "Vendor bill " + billTitle + " posted"];
          return q2cCreateRow("accounting:journal-lines", l1, line1, {}).then(function (ok1) {
            if (!ok1) return null;
            var l2 = q2cNextRowId("accounting:journal-lines", "jl");
            var line2 = [l2, jeTitle + " - 2000 Accounts payable", jeId, apId, 0, amount, "Vendor bill " + billTitle + " posted"];
            return q2cCreateRow("accounting:journal-lines", l2, line2, {}).then(function (ok2) { return ok2 ? jeId : null; });
          });
        });
      }
      /* A bill posts exactly once: the in-flight map stops a flurry of
         panel edits from posting a second entry before the first one
         lands in the Journal entry cell. */
      var apbPosting = {};
      function apbMaybePostBill(row) {
        var jeIdx = q2cColIdx(APB_BILLS, "Journal entry");
        if (jeIdx < 0 || String(row[jeIdx + 1] || "")) return;
        if (apbPosting[row[0]]) return;
        var amtIdx = q2cColIdx(APB_BILLS, "Amount");
        var venIdx = q2cColIdx(APB_BILLS, "Vendor");
        var dateIdx = q2cColIdx(APB_BILLS, "Date");
        var expIdx = q2cColIdx(APB_BILLS, "Expense account");
        var amount = amtIdx >= 0 ? Number(row[amtIdx + 1] || 0) : 0;
        var vendor = venIdx >= 0 ? String(row[venIdx + 1] || "") : "";
        var date = dateIdx >= 0 ? String(row[dateIdx + 1] || "") : "";
        var code = expIdx >= 0 ? String(row[expIdx + 1] || "") : "";
        if (!(amount > 0) || !vendor || !date || !code) return;
        if (!recurAcctCodeIdForEntity(code, state.activeEntity)) return;
        apbPosting[row[0]] = true;
        apbPostBillJe(String(row[1] || ""), date, amount, code, state.activeEntity).then(function (jeId) {
          delete apbPosting[row[0]];
          if (!jeId) { toast("Could not post this bill to the books. Check the expense account code."); return; }
          q2cSetCell(APB_BILLS, row, jeIdx, jeId);
          toast("Bill posted to the books (Dr " + code + " / Cr Accounts payable 2000).");
          renderPage();
          if (state.seedOpen && state.seedOpen.id === row[0]) openSeedRecord("accounting", "vendor-bills", row[0]);
        });
      }
      /* Record a bill payment: post Dr Accounts payable 2000 / Cr
         Business checking 1000 in the bill's entity, then create the
         bill-payments row naming that entry, exactly like the manual
         invoice-payment path (recurRecordStripePayment). */
      function apbRecordBillPayment(billRow, entityTag, pay) {
        var num = q2cNextDocNumber(APB_PAYMENTS, "BPAY");
        var payId = q2cNextRowId(APB_PAYMENTS, "bp");
        var billId = billRow[0];
        var apId = recurAcctCodeIdForEntity("2000", entityTag);
        var cashId = recurAcctCodeIdForEntity("1000", entityTag);
        if (!apId || !cashId) return Promise.resolve(false);
        var jeNum = q2cNextDocNumber("accounting:journal-entries", "JE");
        var jeId = q2cNextRowId("accounting:journal-entries", "je");
        var jeTitle = "JE-" + jeNum;
        var payTitle = "BPAY-" + num;
        var entryCells = [jeId, jeTitle, pay.date, "Bill payment " + payTitle + " made", entityTag];
        return q2cCreateRow("accounting:journal-entries", jeId, entryCells, {}).then(function (ok) {
          if (!ok) return false;
          var l1 = q2cNextRowId("accounting:journal-lines", "jl");
          var line1 = [l1, jeTitle + " - 2000 Accounts payable", jeId, apId, pay.amount, 0, "Bill payment " + payTitle + " made"];
          return q2cCreateRow("accounting:journal-lines", l1, line1, {}).then(function (ok1) {
            if (!ok1) return false;
            var l2 = q2cNextRowId("accounting:journal-lines", "jl");
            var line2 = [l2, jeTitle + " - 1000 Business checking", jeId, cashId, 0, pay.amount, "Bill payment " + payTitle + " made"];
            return q2cCreateRow("accounting:journal-lines", l2, line2, {}).then(function (ok2) {
              if (!ok2) return false;
              var cells = [payId, payTitle, markerFor(APB_BILLS, billId), pay.amount, pay.date, pay.method || "Bank transfer", jeId];
              return q2cCreateRow(APB_PAYMENTS, payId, cells, {}).then(function (ok3) {
                if (!ok3) return false;
                apbRecomputeBill(billId);
                return true;
              });
            });
          });
        });
      }
      function apbRecordPaymentFlow(billRow, full) {
        var billId = billRow[0];
        var billTitle = String(billRow[1] || "");
        var owedIdx = q2cColIdx(APB_BILLS, "Amount owed");
        var owed = owedIdx >= 0 ? Number(billRow[owedIdx + 1] || 0) : 0;
        if (owed <= 0) { toast("This bill is already paid in full."); return; }
        openModal(full ? "Mark paid in full?" : "Record bill payment",
          "Bill \u201c" + billTitle + "\u201d \u00b7 " + money(owed) + " still owed.",
          '<div class="m-field"><label for="mPayAmt">Amount</label><input id="mPayAmt" type="number" min="0" value="' + owed + '"></div>' +
          '<div class="m-field"><label for="mPayDate">Date</label><input id="mPayDate" type="date" value="' + TODAY + '"></div>' +
          '<div class="m-field"><label for="mPayMethod">Method</label><select id="mPayMethod"><option>Bank transfer</option><option>Card</option><option>Check</option><option>Cash</option></select></div>',
          full ? "Mark paid" : "Record payment", function () {
            var amt = Number(($("mPayAmt") || {}).value || 0);
            var date = ($("mPayDate") || {}).value || TODAY;
            var method = ($("mPayMethod") || {}).value || "Bank transfer";
            if (!amt || amt <= 0) { toast("Enter an amount greater than zero."); return; }
            if (amt > owed) { toast("That is more than the " + money(owed) + " owed."); return; }
            closeModal();
            apbRecordBillPayment(billRow, apbEntityOfBill(billRow), { amount: amt, date: date, method: method }).then(function (ok) {
              if (!ok) { toast("Could not record the payment."); return; }
              apbRecomputeBill(billId);
              renderPage();
              openSeedRecord("accounting", "vendor-bills", billId);
              var left = Math.max(0, owed - amt);
              toast(left === 0 ? "Bill paid in full." : "Payment recorded. " + money(left) + " still owed.");
            });
          });
      }
      function apbBillChainHtml(row) {
        var venIdx = q2cColIdx(APB_BILLS, "Vendor");
        var venCell = venIdx >= 0 ? String(row[venIdx + 1] || "") : "";
        var expIdx = q2cColIdx(APB_BILLS, "Expense account");
        var code = expIdx >= 0 ? String(row[expIdx + 1] || "") : "";
        var jeIdx = q2cColIdx(APB_BILLS, "Journal entry");
        var jeId = jeIdx >= 0 ? String(row[jeIdx + 1] || "") : "";
        var amtIdx = q2cColIdx(APB_BILLS, "Amount");
        var paidIdx = q2cColIdx(APB_BILLS, "Amount paid");
        var owedIdx = q2cColIdx(APB_BILLS, "Amount owed");
        var amount = amtIdx >= 0 ? Number(row[amtIdx + 1] || 0) : 0;
        var paid = paidIdx >= 0 ? Number(row[paidIdx + 1] || 0) : 0;
        var owed = owedIdx >= 0 ? Number(row[owedIdx + 1] || 0) : 0;
        var status = q2cDerivedStatus(APB_BILLS, row);
        var entity = apbEntityOfBill(row);
        var expName = code ? apbExpenseName(code, entity) : null;
        var h = '<div class="rel-section"><h3>Bill</h3><p>';
        h += "Vendor: " + (venCell ? markerChip(venCell) : '<span class="rel-empty">No vendor</span>');
        h += " \u00b7 This bill: <strong>" + esc(status || "") + "</strong>";
        h += "</p><p>" + money(paid) + " paid of " + money(amount) + " \u00b7 " + money(owed) + " still owed.</p>";
        if (code) {
          h += expName
            ? "<p>Expense account: " + esc(expName) + " (" + esc(code) + ") in " + esc(entity) + ".</p>"
            : '<p class="result-note">Expense account code ' + esc(code) + " is not in the " + esc(entity) + " chart of accounts, so this bill cannot post until the code is fixed.</p>";
        } else {
          h += '<p class="result-note">No expense account code yet: enter the chart code (for example 5000 for Materials expense) and the bill posts Dr expense / Cr Accounts payable 2000.</p>';
        }
        if (!jeId) h += '<p class="result-note">Not posted to the books yet. It posts automatically once vendor, date, amount, and expense account are all filled in.</p>';
        else {
          var je = seedRow("accounting", "journal-entries", jeId);
          h += "<p>Posted as journal entry " + (je ? esc(String(je[1] || jeId)) : esc(jeId)) + ".</p>";
        }
        h += "</div>";
        return h;
      }
      function apbPaymentChainHtml(row) {
        var idx = q2cColIdx(APB_PAYMENTS, "Bill");
        var billCell = idx >= 0 ? String(row[idx + 1] || "") : "";
        var rel = parseRel(billCell);
        var bill = (rel && rel.sub) ? seedRow(rel.module, rel.key, rel.id) : null;
        var h = '<div class="rel-section"><h3>Chain</h3><p>';
        h += "Bill: " + (billCell ? markerChip(billCell) : '<span class="rel-empty">No bill</span>');
        if (bill) {
          var venIdx = q2cColIdx(APB_BILLS, "Vendor");
          var venCell = venIdx >= 0 ? String(bill[venIdx + 1] || "") : "";
          h += " \u00b7 Vendor: " + (venCell ? markerChip(venCell) : '<span class="rel-empty">No vendor</span>');
        }
        h += "</p></div>";
        return h;
      }
      /* AP aging: days past the due date against today, bucketed per
         vendor. Current means not yet due; paid bills are excluded, so
         only the amount still owed ages. */
      function apbDaysOverdue(due) {
        if (!due) return 0;
        var p = String(due).split("-"), t = TODAY.split("-");
        var d = new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]));
        var now = new Date(Number(t[0]), Number(t[1]) - 1, Number(t[2]));
        return Math.floor((now.getTime() - d.getTime()) / 86400000);
      }
      function apbAgingHtml() {
        var sd = seedDb("accounting", "vendor-bills");
        var rows = sd ? sd.rows : [];
        var dueIdx = q2cColIdx(APB_BILLS, "Due date");
        var owedIdx = q2cColIdx(APB_BILLS, "Amount owed");
        var venIdx = q2cColIdx(APB_BILLS, "Vendor");
        var bucketDefs = [["Current", null, 0], ["1-30 days", 1, 30], ["31-60 days", 31, 60], ["61-90 days", 61, 90], ["90+ days", 91, null]];
        var byVendor = {}, order = [], totals = [0, 0, 0, 0, 0], grand = 0, billCount = 0;
        rows.forEach(function (r) {
          if (apbEntityOfBill(r) !== state.activeEntity) return;
          var owed = owedIdx >= 0 ? Number(r[owedIdx + 1] || 0) : 0;
          if (!(owed > 0)) return;
          var due = dueIdx >= 0 ? String(r[dueIdx + 1] || "") : "";
          var days = apbDaysOverdue(due);
          var b = 0;
          if (days >= 91) b = 4; else if (days >= 61) b = 3; else if (days >= 31) b = 2; else if (days >= 1) b = 1;
          var vendor = venIdx >= 0 ? cellText(r[venIdx + 1]) || "No vendor" : "No vendor";
          if (!byVendor[vendor]) { byVendor[vendor] = [0, 0, 0, 0, 0, 0]; order.push(vendor); }
          byVendor[vendor][b] += owed; byVendor[vendor][5] += owed;
          totals[b] += owed; grand += owed; billCount++;
        });
        var head = "<tr><th>Vendor</th>" + bucketDefs.map(function (d) { return "<th>" + esc(d[0]) + "</th>"; }).join("") + "<th>Total owed</th></tr>";
        var body = order.length ? order.map(function (v) {
          var b = byVendor[v];
          return "<tr><td>" + esc(v) + "</td>" + b.slice(0, 5).map(function (x) { return "<td>" + (x ? acctMoney(x) : "—") + "</td>"; }).join("") + "<td>" + acctMoney(b[5]) + "</td></tr>";
        }).join("") : '<tr><td colspan="7">Nothing owed: every vendor bill is paid.</td></tr>';
        var foot = '<tr class="acct-total"><td>Totals (' + esc(state.activeEntity) + ")</td>" + totals.map(function (x) { return "<td>" + acctMoney(x) + "</td>"; }).join("") + "<td>" + acctMoney(grand) + "</td></tr>";
        return '<p class="result-note">Aged from each open bill\u2019s due date against today (' + esc(fmtDate(TODAY)) + "). Current means not yet due. Paid bills are excluded; only the amount still owed ages. " + billCount + " open bill" + (billCount === 1 ? "" : "s") + " totalling " + moneyFmt(grand, "2") + ".</p>" +
          '<div class="table-wrap"><table class="db"><thead>' + head + "</thead><tbody>" + body + foot + "</tbody></table></div>";
      }
      function q2cNewQuoteFromDeal(dealRec) {
        var num = q2cNextDocNumber(Q2C_QUOTES, "Q");
        var quoteId = q2cNextRowId(Q2C_QUOTES, "q");
        var cells = [quoteId, "Q-" + num + " " + (dealRec.name || "Quote"),
          dealRec.companyId ? markerFor("crm:companies", dealRec.companyId) : "",
          markerFor("crm:deals", dealRec.id),
          dealRec.contactId ? markerFor("crm:contacts", dealRec.contactId) : "",
          0, 0, 0, "Draft", q2cAddDays(TODAY, 30), "Net 30 days. Prices valid until the date above.",
          /* 14 cells: 13 quote columns plus the id. Location,
             Department, and Project follow Terms; the create route
             requires one entry per column plus the id. */
          typeof dealRec.location === "string" ? dealRec.location : "Fort Mill",
          typeof dealRec.department === "string" ? dealRec.department : "Sales",
          typeof dealRec.project === "string" ? dealRec.project : ""];
        q2cCreateRow(Q2C_QUOTES, quoteId, cells, { taxrate: Q2C_TAX_RATE_DEFAULT }).then(function (ok) {
          if (!ok) { toast("Could not create the quote."); return; }
          state.module = "sales"; state.selected = "sales"; state.sub = "quotes-and-proposals";
          closeSidebarMobile();
          renderPage();
          openSeedRecord("sales", "quotes-and-proposals", quoteId);
          toast("Quote Q-" + num + " created. Add lines to build the total.");
        });
      }
      /* ================= Recurring billing (feature f23) =================
         The engine that bills retainers on schedule. The renewals list
         (sales:renewals-and-retainers) is the schedule: one row per
         contract, with a Monthly amount, a Renews date (the NEXT run
         date), a Frequency (Monthly / Quarterly / Yearly), a Status
         (Active / Paused / Ended), an Entity tag, a Last run date, and
         an Auto-charge flag. A run generates an invoice for the period,
         posts it to the ledger exactly like a seeded invoice (Dr
         Accounts receivable 1100 / Cr Service revenue 4000, resolved by
         CODE in the retainer's entity chart, never by hardcoded ids),
         advances Renews by the frequency, and writes a row to
         sales:billing-runs so every run is traceable. Runs are
         idempotent: a retainer is never billed twice for the same run
         date (the run log is checked first, and Renews advances on
         success). The invoice amount is Monthly times the months in
         the frequency (Quarterly bills 3 months, Yearly bills 12).
         Tax is 0 on generated invoices: the Monthly amount IS the
         invoice total, so a later line edit cannot recompute it with
         tax added. The journal entry is dated at the run date
         (issuance), which is the correct treatment; the seeded
         invoices happen to date theirs at the due date. Charging is
         NOT done here: see recurChargeViaStripe, the one Stripe seam
         the merge step wires to module 13. */
      var RECUR_DB = "sales:renewals-and-retainers";
      var RECUR_RUNS_DB = "sales:billing-runs";
      var RECUR_AUTO_RAN = false;
      function recurRetainers() { var sd = SEED[RECUR_DB]; return sd ? sd.rows : []; }
      function recurRuns() { var sd = SEED[RECUR_RUNS_DB]; return sd ? sd.rows : []; }
      function recurFrequencyMonths(row) {
        var f = String(row[q2cColIdx(RECUR_DB, "Frequency") + 1] || "Monthly");
        if (f === "Quarterly") return 3;
        if (f === "Yearly") return 12;
        return 1;
      }
      function recurStatusOf(row) { var v = String(row[q2cColIdx(RECUR_DB, "Status") + 1] || ""); return v === "" ? "Active" : v; }
      function recurEntityOf(row) { var v = String(row[q2cColIdx(RECUR_DB, "Entity") + 1] || ""); return v === "" ? "Entity 1" : v; }
      function recurAutoCharge(row) { return String(row[q2cColIdx(RECUR_DB, "Auto-charge") + 1] || "") === "Yes"; }
      function recurMonthly(row) { return Number(row[q2cColIdx(RECUR_DB, "Monthly") + 1] || 0); }
      function recurRunDateOf(row) { return String(row[q2cColIdx(RECUR_DB, "Renews") + 1] || ""); }
      function recurAddMonths(iso, months) {
        var p = String(iso).split("-");
        var y = Number(p[0]), m = Number(p[1]) - 1 + months, d = Number(p[2]);
        var ny = y + Math.floor(m / 12), nm = ((m % 12) + 12) % 12;
        var last = new Date(ny, nm + 1, 0).getDate();
        if (d > last) d = last;
        function q(x) { return (x < 10 ? "0" : "") + x; }
        return ny + "-" + q(nm + 1) + "-" + q(d);
      }
      function recurPeriodLabel(runDate) {
        var p = String(runDate).split("-");
        var months = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
        return months[Number(p[1]) - 1] + " " + p[0];
      }
      function recurIsDue(row) {
        if (recurStatusOf(row) !== "Active") return false;
        var run = recurRunDateOf(row);
        if (!run) return false;
        if (!canAccessEntity(recurEntityOf(row))) return false;
        return run <= TODAY;
      }
      function recurDueRetainers() { return recurRetainers().filter(function (r) { return recurIsDue(r); }); }
      function recurAlreadyRan(retainerId, runDate) {
        var marker = markerFor(RECUR_DB, retainerId);
        var idx = q2cColIdx(RECUR_RUNS_DB, "Retainer");
        var dateIdx = q2cColIdx(RECUR_RUNS_DB, "Run date");
        var statusIdx = q2cColIdx(RECUR_RUNS_DB, "Status");
        return recurRuns().some(function (r) {
          return String(r[idx + 1] || "") === marker && String(r[dateIdx + 1] || "") === runDate && String(r[statusIdx + 1] || "") === "Generated";
        });
      }
      function recurAcctCodeIdForEntity(code, entityTag) {
        var found = null;
        acctCoa().forEach(function (c) { if (acctEntityOfCoa(c) === entityTag && String(c[2]) === code) found = c[0]; });
        return found;
      }
      /* STRIPE HOOK — the one seam where a generated invoice is charged.
         Wired at the merge to module 13 (Stripe): this calls
         POST /api/stripe/checkout with { invoiceId }, which creates a
         Stripe Checkout Session and records the session and Payment
         Intent ids on the invoice. A Checkout Session is NOT a charge:
         v1 keeps no stored card, so no card can be charged here. The
         hook returns charged: false with reason "checkout-created";
         the engine leaves the invoice Sent and logs the note, and when
         the customer pays on Stripe, the webhook (or manual Verify)
         records the payment server-side via recordStripePayment in
         src/lib/stripe-payments.ts and marks the invoice paid. The
         charged:true branch of the engine is therefore only reachable
         if a future Stripe path reports a completed payment directly;
         it is exercised by the engine's own fake-charge check, not by
         this hook. Only retainers with Auto-charge "Yes" ever reach
         this hook. The hook writes no rows itself: it only creates the
         Checkout Session and stores the session ids as custom values,
         exactly as the manual Collect payment flow does. */
      function recurChargeViaStripe(invoiceRow) {
        var invId = invoiceRow[0];
        return fetch("/api/stripe/checkout", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ invoiceId: invId }) })
          .then(function (res) { return res.json().then(function (json) { return { res: res, json: json }; }); })
          .then(function (out) {
            if (!out.res.ok) {
              if (out.res.status === 503) return { ok: false, charged: false, reason: "stripe-not-configured", note: "Stripe is not set up; the invoice is left Sent for manual payment or Stripe checkout." };
              return { ok: false, charged: false, reason: "checkout-failed", note: "Stripe Checkout could not be started (" + ((out.json && out.json.error) || ("HTTP " + out.res.status)) + "); the invoice is left Sent." };
            }
            setSeedCustomValue(Q2C_INVOICES, "stripeSessionId", invId, out.json.sessionId || "");
            setSeedCustomValue(Q2C_INVOICES, "stripePaymentIntentId", invId, out.json.paymentIntentId || "");
            return { ok: true, charged: false, reason: "checkout-created", note: "Stripe payment page created (" + (out.json.sessionId || "no session") + "); the invoice stays Sent until the customer pays, then the webhook or Verify marks it paid." };
          })
          .catch(function () { return { ok: false, charged: false, reason: "checkout-failed", note: "Could not reach Stripe Checkout; the invoice is left Sent." }; });
      }
      function recurPostInvoiceJe(invoiceTitle, invoiceDate, amount, entityTag) {
        var arId = recurAcctCodeIdForEntity("1100", entityTag);
        var revId = recurAcctCodeIdForEntity("4000", entityTag);
        if (!arId || !revId) return Promise.resolve(null);
        var num = q2cNextDocNumber("accounting:journal-entries", "JE");
        var jeId = q2cNextRowId("accounting:journal-entries", "je");
        var jeTitle = "JE-" + num;
        var entryCells = [jeId, jeTitle, invoiceDate, "Invoice " + invoiceTitle + " posted", entityTag];
        return q2cCreateRow("accounting:journal-entries", jeId, entryCells, {}).then(function (ok) {
          if (!ok) return null;
          var l1 = q2cNextRowId("accounting:journal-lines", "jl");
          var line1 = [l1, jeTitle + " - 1100 Accounts receivable", jeId, arId, amount, 0, "Invoice " + invoiceTitle + " issued"];
          return q2cCreateRow("accounting:journal-lines", l1, line1, {}).then(function (ok1) {
            if (!ok1) return null;
            var l2 = q2cNextRowId("accounting:journal-lines", "jl");
            var line2 = [l2, jeTitle + " - 4000 Service revenue", jeId, revId, 0, amount, "Invoice " + invoiceTitle + " issued"];
            return q2cCreateRow("accounting:journal-lines", l2, line2, {}).then(function (ok2) { return ok2 ? jeId : null; });
          });
        });
      }
      function recurRecordStripePayment(invoiceRow, entityTag, pay) {
        var num = q2cNextDocNumber(Q2C_PAYMENTS, "PAY");
        var payId = q2cNextRowId(Q2C_PAYMENTS, "pay");
        var invId = invoiceRow[0];
        var cashId = recurAcctCodeIdForEntity("1000", entityTag);
        var arId = recurAcctCodeIdForEntity("1100", entityTag);
        if (!cashId || !arId) return Promise.resolve(false);
        var jeNum = q2cNextDocNumber("accounting:journal-entries", "JE");
        var jeId = q2cNextRowId("accounting:journal-entries", "je");
        var jeTitle = "JE-" + jeNum;
        var payTitle = "PAY-" + num;
        var entryCells = [jeId, jeTitle, pay.date, "Payment " + payTitle + " received", entityTag];
        return q2cCreateRow("accounting:journal-entries", jeId, entryCells, {}).then(function (ok) {
          if (!ok) return false;
          var l1 = q2cNextRowId("accounting:journal-lines", "jl");
          var line1 = [l1, jeTitle + " - 1000 Business checking", jeId, cashId, pay.amount, 0, "Payment " + payTitle + " received"];
          return q2cCreateRow("accounting:journal-lines", l1, line1, {}).then(function (ok1) {
            if (!ok1) return false;
            var l2 = q2cNextRowId("accounting:journal-lines", "jl");
            var line2 = [l2, jeTitle + " - 1100 Accounts receivable", jeId, arId, 0, pay.amount, "Payment " + payTitle + " received"];
            return q2cCreateRow("accounting:journal-lines", l2, line2, {}).then(function (ok2) {
              if (!ok2) return false;
              var cells = [payId, payTitle, markerFor(Q2C_INVOICES, invId), pay.amount, pay.date, pay.method || "Stripe", jeId];
              return q2cCreateRow(Q2C_PAYMENTS, payId, cells, {}).then(function (ok3) {
                if (!ok3) return false;
                q2cRecomputeInvoice(invId);
                return true;
              });
            });
          });
        });
      }
      function recurLogRun(retainerRow, runDate, invoiceId, amount, status, note) {
        var runId = q2cNextRowId(RECUR_RUNS_DB, "brun");
        var title = String(retainerRow[1] || "Retainer") + " · " + runDate;
        var cells = [runId, title, markerFor(RECUR_DB, retainerRow[0]), runDate, invoiceId ? markerFor(Q2C_INVOICES, invoiceId) : "", amount, status, note || ""];
        return q2cCreateRow(RECUR_RUNS_DB, runId, cells, {}).then(function (ok) { return !!ok; });
      }
      function recurGenerateInvoice(retainerRow, runDate) {
        var retainerId = retainerRow[0];
        var title = String(retainerRow[1] || "Retainer");
        var companyMarker = String(retainerRow[q2cColIdx(RECUR_DB, "Company") + 1] || "");
        var monthly = recurMonthly(retainerRow);
        var months = recurFrequencyMonths(retainerRow);
        var amount = Math.round(monthly * months);
        var entityTag = recurEntityOf(retainerRow);
        if (!companyMarker) return Promise.resolve({ ok: false, retainerId: retainerId, reason: "no company set on the retainer" });
        if (!(amount > 0)) return Promise.resolve({ ok: false, retainerId: retainerId, reason: "no amount set on the retainer" });
        if (recurAlreadyRan(retainerId, runDate)) return Promise.resolve({ ok: false, retainerId: retainerId, skipped: true, reason: "already billed for " + runDate });
        var num = q2cNextDocNumber(Q2C_INVOICES, "INV");
        var invId = q2cNextRowId(Q2C_INVOICES, "in");
        var invTitle = "INV-" + num;
        var due = q2cAddDays(runDate, 30);
        var rel = parseRel(companyMarker);
        var co = rel ? crmCompanyById(rel.id) : null;
        var location = co ? String(co.location || "") : "";
        var department = co ? String(co.department || "") : "";
        return recurPostInvoiceJe(invTitle, runDate, amount, entityTag).then(function (jeId) {
          if (!jeId) return { ok: false, retainerId: retainerId, reason: "could not post the journal entry" };
          var cells = [invId, invTitle, companyMarker, "", amount, 0, amount, due, "Sent", location, department, "", jeId, ""];
          /* 14 cells: 13 invoice columns plus the id. The trailing "" is
             the Job column, appended by the profitability build; the
             seed-rows/create route requires one entry per column plus
             the id, so leaving it off fails with 400. */
          return q2cCreateRow(Q2C_INVOICES, invId, cells, { taxrate: 0 }).then(function (ok) {
            if (!ok) return { ok: false, retainerId: retainerId, reason: "could not create the invoice" };
            var lid = q2cNextRowId(Q2C_INVOICE_LINES, "il");
            var lineTitle = title + " — " + recurPeriodLabel(runDate);
            var lcells = [lid, lineTitle, markerFor(Q2C_INVOICES, invId), ""];
            return q2cCreateRow(Q2C_INVOICE_LINES, lid, lcells, { qty: 1, unitprice: amount, linetotal: amount }).then(function () {
              var nextRun = recurAddMonths(runDate, months);
              q2cSetCell(RECUR_DB, retainerRow, q2cColIdx(RECUR_DB, "Renews"), nextRun);
              q2cSetCell(RECUR_DB, retainerRow, q2cColIdx(RECUR_DB, "Last run"), runDate);
              var invRow = SEED[Q2C_INVOICES].rows.filter(function (r) { return r[0] === invId; })[0];
              var chargeP = Promise.resolve({ ok: false, charged: false });
              if (recurAutoCharge(retainerRow)) chargeP = recurChargeViaStripe(invRow);
              return chargeP.then(function (cr) {
                if (cr && cr.charged && cr.payment) {
                  return recurRecordStripePayment(invRow, entityTag, cr.payment).then(function (paid) {
                    var note = paid ? "Charged via Stripe (" + (cr.payment.stripeRef || "no ref") + ")." : "Stripe reported charged but the payment could not be recorded.";
                    return recurLogRun(retainerRow, runDate, invId, amount, "Generated", note).then(function () {
                      return { ok: true, retainerId: retainerId, invoiceId: invId, invoiceTitle: invTitle, amount: amount, nextRun: nextRun, charged: !!paid };
                    });
                  });
                }
                var note2 = (cr && cr.note) || "Invoice left Sent for manual payment.";
                return recurLogRun(retainerRow, runDate, invId, amount, "Generated", note2).then(function () {
                  return { ok: true, retainerId: retainerId, invoiceId: invId, invoiceTitle: invTitle, amount: amount, nextRun: nextRun, charged: false };
                });
              });
            });
          });
        });
      }
      function recurRunDue(opts) {
        var due = recurDueRetainers();
        var results = { generated: [], skipped: [], failed: [] };
        var chain = Promise.resolve();
        due.forEach(function (retainerRow) {
          chain = chain.then(function () {
            var runDate = recurRunDateOf(retainerRow);
            if (recurAlreadyRan(retainerRow[0], runDate)) { results.skipped.push({ retainerId: retainerRow[0], reason: "already billed for " + runDate }); return; }
            return recurGenerateInvoice(retainerRow, runDate).then(function (res) {
              if (res.ok) { results.generated.push(res); return; }
              if (res.skipped) { results.skipped.push(res); return; }
              results.failed.push(res);
              return recurLogRun(retainerRow, runDate, null, recurMonthly(retainerRow) * recurFrequencyMonths(retainerRow), "Failed", res.reason || "failed");
            });
          });
        });
        return chain.then(function () { return results; });
      }
      function recurSummarizeResults(results, manual) {
        var lines = [];
        results.generated.forEach(function (g) { lines.push("• " + g.invoiceTitle + " — " + money(g.amount) + " (next run " + g.nextRun + ")" + (g.charged ? " · charged via Stripe" : "")); });
        results.skipped.forEach(function (s) { lines.push("• Skipped: " + s.reason); });
        results.failed.forEach(function (f) { lines.push("• Failed: " + (f.reason || "unknown error")); });
        var msg = results.generated.length + " invoice" + (results.generated.length === 1 ? "" : "s") + " generated" +
          (results.failed.length ? ", " + results.failed.length + " failed" : "") +
          (results.skipped.length ? ", " + results.skipped.length + " skipped" : "") + ".";
        if (!results.generated.length && !results.failed.length && !results.skipped.length) {
          if (manual) toast("Recurring billing: nothing due right now.");
          return;
        }
        if (manual) openModal("Billing run complete", msg, '<p class="m-sub" style="margin:0">' + lines.join("<br>") + "</p>", "Done", function () { closeModal(); renderPage(); });
        else toast("Recurring billing: " + msg);
        renderPage();
      }
      function recurRunNow() {
        if (isPreviewing()) { editBlockedToast(); return; }
        var due = recurDueRetainers();
        if (!due.length) { toast("Recurring billing: nothing due right now."); return; }
        var list = due.map(function (r) { return "• " + String(r[1] || "Retainer") + " — " + money(recurMonthly(r) * recurFrequencyMonths(r)) + " (due " + recurRunDateOf(r) + ")"; }).join("<br>");
        openModal("Run billing now?", due.length + " retainer" + (due.length === 1 ? "" : "s") + " due.",
          '<p class="m-sub" style="margin:0">' + list + "</p><p class=\"m-sub\">One invoice is generated per retainer, posted to the ledger, and the next run date advances. Invoices are left Sent for manual payment unless the retainer has Auto-charge on.</p>",
          "Run billing", function () {
            closeModal();
            recurRunDue({ manual: true }).then(function (results) { recurSummarizeResults(results, true); });
          });
      }
      function recurRunOne(retainerRow) {
        if (isPreviewing()) { editBlockedToast(); return; }
        var runDate = TODAY;
        var nextRun = recurAddMonths(runDate, recurFrequencyMonths(retainerRow));
        var amount = recurMonthly(retainerRow) * recurFrequencyMonths(retainerRow);
        openModal("Bill this retainer now?", String(retainerRow[1] || "Retainer") + " · " + money(amount) + ".",
          '<p class="m-sub" style="margin:0">An invoice dated today (' + runDate + ') is generated and posted to the ledger, and the next run moves to ' + nextRun + '.</p>',
          "Bill now", function () {
            closeModal();
            recurGenerateInvoice(retainerRow, runDate).then(function (res) {
              if (res.ok) { toast("Invoice " + res.invoiceTitle + " created for " + money(res.amount) + "."); renderPage(); openSeedRecord("accounting", "invoices-and-payments", res.invoiceId); }
              else toast("Could not bill this retainer: " + (res.reason || "unknown error"));
            });
          });
      }
      /* Automatic check: once per page load, bill whatever is due. It
         runs after the first render, fire and forget, and stays silent
         when nothing is due. */
      function recurAutoCheck() {
        if (RECUR_AUTO_RAN) return;
        RECUR_AUTO_RAN = true;
        var due = recurDueRetainers();
        if (!due.length) return;
        recurRunDue({ manual: false }).then(function (results) { recurSummarizeResults(results, false); });
      }

      /* The view's "open pages in" setting decides how the record panel
         opens: the side panel (default), a wider centered peek, or nearly
         full page. */
      function applyPanelOpenMode(dbKey) {
        var panel = $("panel");
        panel.classList.remove("panel-center", "panel-full");
        var v = null;
        try { v = activeView(dbKey); } catch (e) { /* default side panel */ }
        var mode = v ? viewSettings(v).openIn : null;
        if (mode === "center") panel.classList.add("panel-center");
        else if (mode === "full") panel.classList.add("panel-full");
      }
      /* ================= Hiring (rank 19) =================
         Applicants are deduped on email: two rows with the same email
         (case-insensitive, blanks ignored) are the same person applying
         twice, so the record carries a plain warning. Marking an
         applicant Hired is an ordinary Stage edit through the standard
         cell-save path, so the automation engine (and the rank 20
         onboarding hook on it) sees the same event as a board drag or a
         Stage dropdown change. */
      var HIRING_DB = "hr:hiring-and-applicants";
      function hiringEmailIdx(sd) { return sd.cols.findIndex(function (c) { return c[0] === "Email"; }); }
      function hiringDupes(sd, rowId, email) {
        var em = String(email || "").trim().toLowerCase();
        if (!em) return [];
        var ei = hiringEmailIdx(sd);
        if (ei < 0) return [];
        return sd.rows.filter(function (r) { return r[0] !== rowId && String(r[ei + 1] || "").trim().toLowerCase() === em; });
      }
      function hiringDupWarningHtml(sd, row) {
        var ei = hiringEmailIdx(sd);
        if (ei < 0) return "";
        var dupes = hiringDupes(sd, row[0], row[ei + 1]);
        if (!dupes.length) return "";
        var names = dupes.map(function (r) { return cellText(r[1]); }).join(", ");
        return '<p class="dup-warning" id="hiring-dup-warning">Duplicate application: this email was already used by ' + esc(names) + '. Check the earlier application before moving this one forward.</p>';
      }
      function refreshHiringDupBanner(sd, row) {
        var body = $("panelBody");
        if (!body) return;
        var old = body.querySelector("#hiring-dup-warning");
        if (old) old.remove();
        var html = hiringDupWarningHtml(sd, row);
        if (!html) return;
        var sub = body.querySelector(".panel-sub");
        if (sub) sub.insertAdjacentHTML("afterend", html);
        else body.insertAdjacentHTML("afterbegin", html);
      }
      function hireApplicant(dbKey, row) {
        var stageCol = schemaFor(dbKey).filter(function (c) { return c.label === "Stage"; })[0];
        if (!stageCol) return;
        row[stageCol.seedIdx + 1] = "Hired";
        api.saveSeedCell(dbKey, row[0], stageCol.seedIdx, "Hired").then(function () {
          renderPage();
          openSeedRecord(state.seedOpen.module, state.seedOpen.key, row[0]);
          toast("Marked as hired. The new employee record is in Employees.");
        });
      }
      function openSeedRecord(moduleId, key, id) {
        var s = seedDb(moduleId, key);
        var sub = findSub(moduleId, key);
        var row = seedRow(moduleId, key, id);
        if (!s || !row) return;
        /* MULTI-ENTITY (Part 3): a record in an entity the viewing user
           cannot access never opens, even from a relation chip. */
        if (!seedRowVisible(resolveDbKey(moduleId, key), row)) { toast("You do not have access to that entity's records."); return; }
        var m = moduleById(moduleId);
        if (!state.seedOpen || state.seedOpen.module !== moduleId || state.seedOpen.key !== key || state.seedOpen.id !== id) pushPanelHistory();
        state.openId = id; state.panelDb = null;
        state.seedOpen = { module: moduleId, key: key, id: id };
        var dbKey = resolveDbKey(moduleId, key);
        var props = seedPanelFields(s, dbKey, row);
        $("panelBody").innerHTML = "<h2>" + esc(cellText(row[1])) + '</h2><p class="panel-sub">' + esc(sub ? sub.label : "") + " · " + esc(m ? m.label : "") + " module</p>" + (dbKey === HIRING_DB ? hiringDupWarningHtml(s, row) : "") + q2cPanelActionsHtml(dbKey, row) + props +
          seedBacklinksHtml(moduleId, key, id) + expReceiptsHtml(dbKey, row) + q2cChainHtml(dbKey, row) + auditReportHtml(dbKey, row) +
          '<p class="result-note" style="margin-top:14px">Sample record from the seeded data. Relation chips open the linked record. Edits update every view at once.</p>';
        /* Website builder (module 15, builder B): publish controls, public
           and preview links, and the Body validity check for pages/posts. */
        if (dbKey === "website:pages" || dbKey === "website:posts") {
          $("panelBody").insertAdjacentHTML("beforeend", websitePanelExtrasHtml(s, dbKey, row));
          bindWebsitePanelExtras(s, dbKey, row);
        }
        /* The eyebrow is set after the body builds, so a failure while
           building the body can never leave a mismatched eyebrow. */
        $("panelKind").textContent = sub ? sub.label : "Record";
        applyPanelOpenMode(dbKey);
        $("panel").classList.add("open");
        $("scrim").classList.add("open");
        updatePanelBack();
        bindRelChips($("panelBody"));
        bindSubRelChips($("panelBody"));
        bindSeedPanelEvents(s, dbKey, row);
        if (dbKey === "accounting:chart-of-accounts") { $("panelBody").insertAdjacentHTML("beforeend", acctDetailHtml(id)); bindRelChips($("panelBody")); bindSubRelChips($("panelBody")); }
        /* Live profitability (feature f22): the job's numbers, itemized. */
        if (dbKey === "projects:jobs") { $("panelBody").insertAdjacentHTML("beforeend", profitJobPanelHtml(id)); bindRelChips($("panelBody")); bindSubRelChips($("panelBody")); bindProfitPanelButtons($("panelBody")); }
        /* HR basics (feature f74): the process steps this employee's role owns, plus direct reports. */
        if (dbKey === "hr:employees") { $("panelBody").insertAdjacentHTML("beforeend", employeePanelHtml(id)); bindRelChips($("panelBody")); bindSubRelChips($("panelBody")); bindEmployeePanelButtons(); }
        if (dbKey === "accounting:journal-entries") bindJournalEditor(id);
        if (dbKey === "hr:pay-stubs") { var ps = payStubPanelHtml(row); $("panelBody").insertAdjacentHTML("beforeend", ps.html); bindRelChips($("panelBody")); bindSubRelChips($("panelBody")); bindPayStubPanel(ps.runId); }
        applyPanelReadOnly(dbKey);
      }

      function smallIcon(name) {
        return (ICONS[name] || ICONS.table).replace('width="20" height="20"', 'width="16" height="16"');
      }

      /* ================= State ================= */
      var state = {
        module: "reporting",
        selected: "reporting",
        sub: "my-day",
        db: "deals",
        dashLayout: "db5", /* active dashboard layout on the Dashboards page; db5 is the Leadership dashboard */
        view: "table",
        query: "",
        groupFilter: "all",
        sort: "date",
        calCursor: (function () { var n = new Date(); return { y: n.getFullYear(), m: n.getMonth() }; })(), /* current month */
        calWeekAnchor: null, /* ISO date anchoring the calendar week view; null means today */
        openId: null,
        panelDb: null,
        seedOpen: null,
        mapId: null, /* open process tree canvas, workflows:process-maps */
        workflowId: null, /* open workflow builder, #/workflows/workflows/:id */
        websitePageId: null, /* open website page in the Puck editor, #/website/editor/:pageId */
        activeEntity: "Entity 1", /* MULTI-ENTITY (Part 3): the entity new records default to; see renderEntitySwitcher */
        page: null, /* Utility page outside the module tree: "account" | "settings" | "help" | "whats-new" | null. See renderUtilityPage. */
        notFound: null /* { hash } when the hash route matches no real page */
      };
      /* DEMO AUTO-ACTIVATION (Stream 1 forward-compat hook): the
         onboarding wizard writes localStorage "actus-active-entity" with
         the demo entity tag (e.g. "Entity 5") and navigates to /erp.
         Read it once at boot: if it names an entity that exists, start
         in that entity. The key is cleared either way, so it applies
         once and never overrides a later entity choice. */
      var bootEntityApplied = false;
      try {
        var bootEntity = window.localStorage.getItem("actus-active-entity");
        if (bootEntity && entityList().some(function (e) { return e.tag === bootEntity; })) { state.activeEntity = bootEntity; bootEntityApplied = true; }
        window.localStorage.removeItem("actus-active-entity");
      } catch (err) { /* localStorage unavailable (private mode): stay on Entity 1. */ }
      /* AUTH: the session's default entity is the starting entity,
         unless the onboarding demo activation above named one (that
         wins: a demo load wants its own entity). The signed-in name is
         also mirrored into localStorage so any direct reader agrees
         with the session. */
      if (AUTH_SESSION && AUTH_SESSION.name) {
        try { window.localStorage.setItem("actus-current-user", AUTH_SESSION.name); } catch (e2) { /* private mode */ }
        if (!bootEntityApplied && AUTH_SESSION.defaultEntity) {
          var sessionAcc = entityAccessFor(AUTH_SESSION.name);
          if (sessionAcc.allowed.indexOf(AUTH_SESSION.defaultEntity) !== -1) state.activeEntity = AUTH_SESSION.defaultEntity;
        }
      }
      /* A deleted entity must never stay active: resolveActiveEntity (below)
         falls back to a live entity, so a reload after a delete cannot
         reopen the app in a tag that no longer exists. */
      resolveActiveEntity();
      var TODAY = (function () { /* "today" is the real current date, local time */
        var n = new Date();
        function p(x) { return (x < 10 ? "0" : "") + x; }
        return n.getFullYear() + "-" + p(n.getMonth() + 1) + "-" + p(n.getDate());
      })();
      function todayParts() { var p = TODAY.split("-"); return { y: Number(p[0]), m: Number(p[1]) - 1 }; }

      /* ================= MULTI-ENTITY (Part 3) =================
         One login, one database, many legal entities. An entity is the
         hard boundary: its own chart of accounts, bank accounts, tax ID,
         fiscal year-end and invoice numbering. Location, Department and
         Project are tags inside one entity's books, never new entities.
         Data sources: users:entities (the entities), users:entity-access
         (Allowed Entities + Default Entity per user). bpic:* databases
         belong to Entity 2; every other seeded database belongs to
         Entity 1 unless it carries its own Entity column. Customers,
         contacts and deals each carry their own Entity tag and only
         show in their entity (see crmRecordVisible); a company of Type
         "Own business" is additionally hidden from users with no access
         to its entity. The signed-in user comes from the sign-in
         session (see AUTH_SESSION); the Account page shows who that
         is and lets it change. Per-entity roles,
         multi-currency and intercompany automation are deferred (v2). */
      var ENTITY_REPORTS = data.entityReports || null;
      function entityList() {
        var sd = SEED["users:entities"];
        if (!sd) return [{ id: "ent1", tag: "Entity 1", legalName: "Demo Company", currency: "USD", fiscalYearEnd: "December 31", invoicePrefix: "DEMO-" }];
        return sd.rows.map(function (r) {
          return { id: r[0], tag: r[1], legalName: r[2], taxId: r[3], currency: r[4], fiscalYearEnd: r[5], invoicePrefix: r[6], bankAccounts: r[7], status: r[8] };
        });
      }
      function entityAccessFor(userName) {
        var sd = SEED["users:entity-access"];
        var fallback = { allowed: entityList().map(function (e) { return e.tag; }), def: "Entity 1" };
        if (!sd) return fallback;
        var row = sd.rows.filter(function (r) { return r[1] === userName; })[0];
        if (!row) return fallback;
        var allowed = String(row[2] || "").split(",").map(function (s) { return s.trim(); }).filter(Boolean);
        return { allowed: allowed.length ? allowed : [String(row[3] || "Entity 1")], def: String(row[3] || "Entity 1") };
      }
      function allowedEntities() { return entityAccessFor(effectiveUserName()).allowed; }
      function canAccessEntity(tag) { return allowedEntities().indexOf(tag) !== -1; }
      function entityTagOf(dbKey, row) {
        if (dbKey.indexOf("bpic:") === 0) return "Entity 2";
        if (dbKey.indexOf("mbp:") === 0) return "Entity 5";
        var sd = SEED[dbKey];
        if (!sd) return null;
        var idx = -1;
        for (var i = 0; i < sd.cols.length; i++) if (sd.cols[i][0] === "Entity") { idx = i; break; }
        if (idx === -1) return null;
        var v = row[idx + 1];
        return v == null || v === "" ? "Entity 1" : String(v);
      }
      function isEntityScopedDb(dbKey) {
        if (dbKey === "users:entities" || dbKey === "users:entity-access") return false;
        if (dbKey.indexOf("bpic:") === 0) return true;
        if (dbKey.indexOf("mbp:") === 0) return true;
        var sd = SEED[dbKey];
        if (!sd) return false;
        for (var i = 0; i < sd.cols.length; i++) if (sd.cols[i][0] === "Entity") return true;
        return false;
      }
      /* A row is visible when the viewing user may access its entity AND
         it belongs to the active entity. Admin tables (entities, access)
         are never scoped. Untagged rows default to Entity 1. */
      function seedRowVisible(dbKey, row) {
        if (dbKey === "users:entities" || dbKey === "users:entity-access") return true;
        var tag = entityTagOf(dbKey, row);
        if (!tag) return true;
        return canAccessEntity(tag) && tag === state.activeEntity;
      }
      function crmCompanyById(id) {
        var d = DBS.companies;
        if (!d) return null;
        for (var i = 0; i < d.records.length; i++) if (d.records[i].id === id) return d.records[i];
        return null;
      }
      /* CRM records are scoped to the active entity, like seeded rows:
         a record is visible when its own Entity tag (blank means
         Entity 1) is the active entity and the viewing user may access
         it. A company of Type "Own business" (and its deals and
         contacts) is additionally hidden from users with no access to
         that company's entity, even when the record's own tag matches. */
      function crmRecordVisible(dbName, rec) {
        var tag = rec.entity == null || rec.entity === "" ? "Entity 1" : String(rec.entity);
        if (!canAccessEntity(tag) || tag !== state.activeEntity) return false;
        var company = null;
        if (dbName === "companies") company = rec;
        else if (rec.companyId) company = crmCompanyById(rec.companyId);
        if (company && company.type === "Own business") {
          return canAccessEntity(company.entity || "Entity 1");
        }
        return true;
      }
      function entityScopeNote(dbKey, sd, shownRows) {
        if (!sd || !sd.rows.length || shownRows.length) return "";
        if (dbKey.indexOf("bpic:") === 0 && state.activeEntity !== "Entity 2") {
          return "This database belongs to Entity 2 (" + esc("Business Process Improvement Consultant") + "). Switch entities above to see its records.";
        }
        if (dbKey.indexOf("mbp:") === 0 && state.activeEntity !== "Entity 5") {
          return "This database belongs to Entity 5 (" + esc("Murphy Bed Plans") + "). Switch entities above to see its records.";
        }
        if (isEntityScopedDb(dbKey)) {
          return "No records for " + esc(state.activeEntity) + " in this database. Switch entities above to see the other entity's records.";
        }
        return "";
      }
      /* The entity picker is a real dropdown, not a native <select>.
         A native select's <option> elements have no layout box, so a
         mouse click on an option cannot select it in a headless or
         automated browser: the option reports "not_visible" and the
         click only closes the popup (keyboard selection worked because
         it never needs the option to be clickable). These options are
         ordinary buttons, so a mouse click, a tap, or keyboard Enter
         selects the entity the same way. The picker lives at the top
         of the sidebar, Notion workspace-switcher style: the top-bar
         copy was removed, so there is one switcher to keep in sync.
         ENTITY_MENU_OPEN holds the prefix of the open menu, or
         "" when every menu is closed.
         The person switcher that used to sit next to it ("Viewing as")
         was removed: who you are logged in as now lives on the Account
         page, reached from the account menu under the initials circle
         at the bottom of the sidebar. */
      var ENTITY_MENU_OPEN = "";
      /* STALE ACTIVE ENTITY (Dec 10, 2026): the active entity used to be
         taken as-is from the session default or the last pick, even after
         that entity was deleted. The switcher then kept showing the
         deleted tag ("Entity 3") while the list itself was correct, and
         every entity-filtered view (My Day included) showed nothing.
         Resolve it whenever the switcher renders and once at boot: a
         missing or inaccessible active entity falls back to the session
         default when that one is valid, else the first accessible
         entity. Never persisted here: the server default is repaired by
         the demo removal, which is what makes the fallback stick across
         reloads. */
      function resolveActiveEntity() {
        var ents = entityList();
        if (!ents.length) return;
        var allowed = allowedEntities();
        var valid = function (tag) {
          return ents.some(function (e) { return e.tag === tag; }) && allowed.indexOf(tag) !== -1;
        };
        if (valid(state.activeEntity)) return;
        var fallback = null;
        if (AUTH_SESSION && AUTH_SESSION.defaultEntity && valid(AUTH_SESSION.defaultEntity)) fallback = AUTH_SESSION.defaultEntity;
        if (!fallback) {
          var first = ents.filter(function (e) { return allowed.indexOf(e.tag) !== -1; })[0] || ents[0];
          fallback = first.tag;
        }
        state.activeEntity = fallback;
      }
      function entityDropdownHtml(prefix) {
        resolveActiveEntity();
        var cur = entityList().filter(function (e) { return e.tag === state.activeEntity; })[0];
        var label = cur ? cur.tag + " · " + cur.legalName : state.activeEntity;
        var open = ENTITY_MENU_OPEN === prefix;
        var h = '<button type="button" class="entity-menu-btn" id="' + prefix + 'MenuBtn" aria-haspopup="listbox" aria-expanded="' + (open ? "true" : "false") + '" aria-label="Active entity">' +
          '<span class="entity-ic" aria-hidden="true">' + (ICONS.companies || ICONS.table).replace('width="20" height="20"', 'width="16" height="16"') + '</span>' +
          '<span class="entity-btn-lbl">' + esc(label) + '</span> <span class="entity-caret" aria-hidden="true">▾</span></button>';
        if (open) {
          var allowed = allowedEntities();
          var ents = entityList().filter(function (e) { return allowed.indexOf(e.tag) !== -1; });
          h += '<div class="entity-menu-scrim" data-entity-menu-close aria-hidden="true"></div>' +
            '<div class="entity-menu" role="listbox" aria-label="Choose entity">' +
            ents.map(function (e) {
              return '<button type="button" class="entity-opt' + (e.tag === state.activeEntity ? " selected" : "") + '" role="option" aria-selected="' + (e.tag === state.activeEntity ? "true" : "false") + '" data-entity-pick="' + esc(e.tag) + '">' +
                '<span class="entity-opt-tag">' + esc(e.tag) + '</span><span class="entity-opt-name">' + esc(e.legalName) + "</span>" +
                (e.tag === state.activeEntity ? '<span class="entity-opt-check" aria-hidden="true">✓</span>' : "") + "</button>";
            }).join("") + "</div>";
        }
        return h;
      }
      function bindEntityDropdown(host, prefix) {
        var btn = host.querySelector("#" + prefix + "MenuBtn");
        if (btn) btn.addEventListener("click", function (e) {
          e.stopPropagation();
          ENTITY_MENU_OPEN = ENTITY_MENU_OPEN === prefix ? "" : prefix;
          renderEntitySwitcher();
          if (ENTITY_MENU_OPEN === prefix) { var first = host.querySelector(".entity-opt"); if (first) first.focus(); }
        });
        Array.prototype.forEach.call(host.querySelectorAll("[data-entity-pick]"), function (el) {
          el.addEventListener("click", function () {
            ENTITY_MENU_OPEN = "";
            state.activeEntity = el.getAttribute("data-entity-pick");
            renderPage();
            var cur = entityList().filter(function (e) { return e.tag === state.activeEntity; })[0];
            toast("Now working in " + state.activeEntity + (cur ? " (" + cur.legalName + ")" : "") + ". New records default to it.");
          });
        });
        var scrim = host.querySelector("[data-entity-menu-close]");
        if (scrim) scrim.addEventListener("click", function () { ENTITY_MENU_OPEN = ""; renderEntitySwitcher(); });
        if (btn) btn.addEventListener("keydown", function (e) {
          if (e.key === "Escape" && ENTITY_MENU_OPEN === prefix) {
            ENTITY_MENU_OPEN = ""; renderEntitySwitcher();
            var b2 = host.querySelector("#" + prefix + "MenuBtn"); if (b2) b2.focus();
          }
          else if ((e.key === "ArrowDown" || e.key === "Enter" || e.key === " ") && ENTITY_MENU_OPEN !== prefix) {
            e.preventDefault(); ENTITY_MENU_OPEN = prefix; renderEntitySwitcher();
            var f = host.querySelector(".entity-opt"); if (f) f.focus();
          }
        });
        Array.prototype.forEach.call(host.querySelectorAll(".entity-opt"), function (el) {
          el.addEventListener("keydown", function (e) {
            if (e.key === "Escape") { ENTITY_MENU_OPEN = ""; renderEntitySwitcher(); var b = host.querySelector("#" + prefix + "MenuBtn"); if (b) b.focus(); }
          });
        });
      }
      function renderEntitySwitcher() {
        var host = $("entitySwitcher");
        if (!host) return;
        var allowed = allowedEntities();
        if (allowed.indexOf(state.activeEntity) === -1) state.activeEntity = entityAccessFor(effectiveUserName()).def;
        host.innerHTML =
          '<span class="entity-switcher-lbl">Entity</span>' +
          entityDropdownHtml("entity");
        bindEntityDropdown(host, "entity");
        /* The menu is position:fixed (the sidebar clips overflow), so
           place it from the button's rect after every render that
           leaves it open, same pattern as openPopover. */
        if (ENTITY_MENU_OPEN === "entity") {
          var menu = host.querySelector(".entity-menu");
          var btn = host.querySelector("#entityMenuBtn");
          if (menu && btn) positionEntityMenu(btn, menu);
        }
      }
      /* Fixed menu placement for the entity switcher: below the button,
         extending right over the main content, clamped to the viewport
         and flipped above the button when there is no room below. */
      function positionEntityMenu(btn, menu) {
        var rect = btn.getBoundingClientRect();
        var mw = Math.min(300, window.innerWidth - 16);
        var left = Math.max(8, Math.min(rect.left, window.innerWidth - mw - 8));
        menu.style.left = left + "px";
        menu.style.top = (rect.bottom + 6) + "px";
        var mh = menu.offsetHeight;
        if (rect.bottom + 6 + mh > window.innerHeight) {
          var above = rect.top - 6 - mh;
          menu.style.top = Math.max(8, above >= 8 ? above : window.innerHeight - mh - 8) + "px";
        }
      }
      /* ================= Global search (top bar, Dec 8, 2026) =================
         Searches record TITLES across databases, in the active entity
         only, over the client-side data the shell already loads (DBS for
         the three CRM databases, SEED for the rest). No server round-trip
         and no filters: type at least two characters, pick a result, and
         the record opens in the detail panel, exactly as a relation chip
         opens it. The input is rendered once, at boot, into #topSearch
         in the top bar (CrmApp.tsx); only the results dropdown changes
         as the user types. */
      var TOP_SEARCH_LIMIT = 10;
      function topSearchResults(q) {
        var needle = String(q || "").trim().toLowerCase();
        if (needle.length < 2) return { rows: [], more: 0 };
        var out = [];
        var role = currentUserRole(currentUserName());
        ["deals", "contacts", "companies"].forEach(function (dbName) {
          var d = DBS[dbName];
          if (!d || !roleCanView(role, "crm:" + dbName)) return;
          d.records.forEach(function (r) {
            if (!crmRecordVisible(dbName, r)) return;
            var title = String(r.name || "");
            if (title.toLowerCase().indexOf(needle) === -1) return;
            out.push({ kind: "crm", db: dbName, id: r.id, title: title, dbLabel: d.label });
          });
        });
        Object.keys(SEED).forEach(function (dbKey) {
          /* Website databases live under a different key than their
             sidebar tab (website:posts vs website:wb-posts): the tab key
             is what visibility, labels and openSeedRecord all take. */
          var tabKey = WB_TABKEY[dbKey] || dbKey;
          var tparts = tabKey.split(":");
          var moduleId = tparts[0], key = tparts.slice(1).join(":");
          if (!seedDbVisible(moduleId, key) || !roleCanView(role, tabKey)) return;
          var sd = SEED[dbKey];
          var sub = findSub(moduleId, key);
          var m = moduleById(moduleId);
          sd.rows.forEach(function (row) {
            if (!seedRowVisible(dbKey, row)) return;
            var title = cellText(row[1]);
            if (!title || title.toLowerCase().indexOf(needle) === -1) return;
            out.push({ kind: "seed", module: moduleId, key: key, id: row[0], title: title, dbLabel: (sub ? sub.label : key) + (m ? " · " + m.label : "") });
          });
        });
        return { rows: out.slice(0, TOP_SEARCH_LIMIT), more: Math.max(0, out.length - TOP_SEARCH_LIMIT) };
      }
      function renderTopSearch() {
        var host = $("topSearch");
        if (!host) return;
        host.innerHTML =
          '<label class="top-search-box">' + (ICONS.search || "") +
          '<input id="topSearchInput" type="search" placeholder="Search records…" aria-label="Search records" autocomplete="off"></label>' +
          '<div class="top-search-results" id="topSearchResults" style="display:none"></div>';
        var input = $("topSearchInput");
        var box = $("topSearchResults");
        var activeIdx = -1;
        var current = [];
        function hideResults() { box.style.display = "none"; box.innerHTML = ""; activeIdx = -1; current = []; }
        function setActive(i) {
          activeIdx = i;
          Array.prototype.forEach.call(box.querySelectorAll("[data-ts-idx]"), function (el) {
            el.classList.toggle("active", Number(el.getAttribute("data-ts-idx")) === i);
          });
        }
        function openTopSearchResult(i) {
          var r = current[i];
          if (!r) return;
          input.value = "";
          hideResults();
          if (r.kind === "crm") openRecordIn(r.db, r.id);
          else openSeedRecord(r.module, r.key, r.id);
        }
        function renderResults() {
          var q = input.value;
          if (q.trim().length < 2) { hideResults(); return; }
          var found = topSearchResults(q);
          current = found.rows;
          activeIdx = current.length ? 0 : -1;
          var html = "";
          if (!current.length) html = '<div class="top-search-empty">No records match "' + esc(q.trim()) + '" in ' + esc(state.activeEntity) + ".</div>";
          else {
            html = current.map(function (r, i) {
              return '<button type="button" class="top-search-result' + (i === activeIdx ? " active" : "") + '" data-ts-idx="' + i + '"><span class="tsr-title">' + esc(r.title) + '</span><span class="tsr-db">' + esc(r.dbLabel) + "</span></button>";
            }).join("");
            if (found.more) html += '<div class="top-search-more">' + found.more + " more matching records — keep typing to narrow it down.</div>";
          }
          box.innerHTML = html;
          box.style.display = "block";
          Array.prototype.forEach.call(box.querySelectorAll("[data-ts-idx]"), function (el) {
            el.addEventListener("click", function () { openTopSearchResult(Number(el.getAttribute("data-ts-idx"))); });
            el.addEventListener("mousemove", function () { setActive(Number(el.getAttribute("data-ts-idx"))); });
          });
        }
        input.addEventListener("input", renderResults);
        input.addEventListener("focus", function () { if (input.value.trim().length >= 2) renderResults(); });
        input.addEventListener("keydown", function (e) {
          if (e.key === "Escape") { input.value = ""; hideResults(); input.blur(); }
          else if (e.key === "Enter") { e.preventDefault(); if (current.length) openTopSearchResult(activeIdx < 0 ? 0 : activeIdx); }
          else if (e.key === "ArrowDown" && current.length) { e.preventDefault(); setActive((activeIdx + 1) % current.length); }
          else if (e.key === "ArrowUp" && current.length) { e.preventDefault(); setActive((activeIdx - 1 + current.length) % current.length); }
        });
        document.addEventListener("click", function (e) { if (!host.contains(e.target)) hideResults(); });
      }
      /* SIDEBAR CONSOLIDATION: the entity switcher lives at the top of
         the sidebar (renderEntitySwitcher above). The top-bar copy was
         removed, so there is no second switcher to keep in sync. */
      /* Combined P&L and balance sheet: one column per entity + total,
         computed server-side (see src/lib/entity-reports.ts) and shipped
         in the boot payload. Intercompany balances are NOT eliminated. */
      function renderCombinedReports() {
        var rep = ENTITY_REPORTS;
        var ents = rep ? rep.entities : entityList();
        var head = '<div class="page-head"><span class="page-icon">' + (ICONS.pie || ICONS.table) + '</span><div><h1>Combined P&amp;L and balance sheet</h1>' +
          '<p class="page-sub">One column per entity, plus a total. Intercompany balances are <strong>not eliminated</strong>: a sale from one entity to another counts in both entities, so the total double-counts internal trade. Consolidation assumes the same fiscal calendar in all entities (v1).</p></div></div>';
        if (!rep) {
          $("pageInner").innerHTML = head + '<div class="placeholder-box"><h2>No accounting data yet</h2><p>The combined report needs a chart of accounts and journal lines. Reseed the database to restore them.</p></div>';
          return;
        }
        function moneyCell(v) { return '<td class="money">' + money(v) + "</td>"; }
        function plRow(label, get) {
          var h = "<tr><th>" + esc(label) + "</th>";
          ents.forEach(function (e) { h += moneyCell(get(rep.profitAndLoss[e.tag])); });
          h += moneyCell(get(rep.profitAndLoss.total)) + "</tr>";
          return h;
        }
        function bsRow(label, get) {
          var h = "<tr><th>" + esc(label) + "</th>";
          ents.forEach(function (e) { h += moneyCell(get(rep.balanceSheet[e.tag])); });
          h += moneyCell(get(rep.balanceSheet.total)) + "</tr>";
          return h;
        }
        var cols = "<tr><th></th>" + ents.map(function (e) { return "<th>" + esc(e.tag) + "<br><span class=\"tbl-sub\">" + esc(e.legalName) + "</span></th>"; }).join("") + "<th>Total</th></tr>";
        var entSummary = '<table class="report-table"><thead><tr><th>Entity</th><th>Legal name</th><th>Base currency</th><th>Fiscal year-end</th><th>Invoice prefix</th></tr></thead><tbody>' +
          ents.map(function (e) {
            return "<tr><td>" + esc(e.tag) + "</td><td>" + esc(e.legalName) + "</td><td>" + esc(e.currency) + "</td><td>" + esc(e.fiscalYearEnd) + "</td><td>" + esc(e.invoicePrefix) + "</td></tr>";
          }).join("") + "</tbody></table>";
        var pl = '<h2 class="report-h">Profit &amp; loss (year to date)</h2><table class="report-table"><thead>' + cols + "</thead><tbody>" +
          plRow("Income", function (p) { return p.income; }) +
          plRow("Expenses", function (p) { return p.expenses; }) +
          plRow("Net income", function (p) { return p.net; }) + "</tbody></table>";
        var bs = '<h2 class="report-h">Balance sheet (opening balances + journal lines)</h2><table class="report-table"><thead>' + cols + "</thead><tbody>" +
          bsRow("Assets", function (b) { return b.assets; }) +
          bsRow("Liabilities", function (b) { return b.liabilities; }) +
          bsRow("Equity", function (b) { return b.equity; }) +
          bsRow("Net income (year to date)", function (b) { return b.netIncome; }) +
          bsRow("Total liabilities + equity", function (b) { return b.totalLiabEquity; }) +
          bsRow("Difference (assets minus liabilities + equity)", function (b) { return b.difference; }) + "</tbody></table>";
        var balanceNote = ents.map(function (e) {
          var b = rep.balanceSheet[e.tag];
          return esc(e.tag) + ": " + (b.balanced ? "balances." : "out of balance by " + money(b.difference) + ". The sample opening balances are incomplete (no opening equity to match the assets), so the difference is shown instead of forced to zero.");
        }).join(" ");
        var notes = '<div class="result-note"><p><strong>Balance check.</strong> ' + balanceNote + "</p>" +
          rep.notes.map(function (n) { return "<p>" + esc(n) + "</p>"; }).join("") +
          (rep.unmappedLines ? "<p><strong>" + rep.unmappedLines + " journal line(s)</strong> point at an unknown account and were left out of the figures.</p>" : "") + "</div>";
        $("pageInner").innerHTML = head + entSummary + pl + bs + notes;
      }
      /* ================= End multi-entity (Part 3) ================= */

      /* ============ Live project profitability (feature f22) ============
         Per-job revenue, cost, profit and margin, computed LIVE from the
         jobs, time entries, expenses and invoices in state on every
         render (the same pattern as the native accounting reports, which
         compute from seed rows rather than storing figures). The server
         mirror is src/lib/profitability.ts; the CSV export of the two
         reporting pages uses it, so the numbers must agree.
         Rules:
         - Revenue per job = sum of linked invoice Amounts. The link is
           the Job relation column on invoices and expenses, written as a
           marker like "@sb:projects:jobs:j1".
         - Time cost = sum over the job's time entries of hours x the
           person's Cost rate (users:users). A person with no rate uses
           $60 an hour.
         - Expense cost = sum of linked expense Amounts.
         - Total cost = time cost + expense cost. Profit = revenue minus
           total cost. Margin = profit / revenue, blank ("—") when the
           job has no revenue yet.
         - A job's entity comes from its company; an invoice counts when
           its company belongs to the entity being reported. Time entries
           inherit their job's entity. Invoices and expenses with no job
           link are unattributed: they still count toward their client's
           revenue (invoices) but never toward a job's cost (expenses),
           and the reporting pages say so instead of silently dropping
           them.
         - The reporting pages are scoped to the active entity. The
           Revenue/Cost/Profit/Margin columns on the jobs and companies
           tables show a row's own numbers (its company's entity), because
           those tables are shared across entities by design.
         - With the thin sample data the margins run high (recorded costs
           are small next to invoice values); the numbers tie to the data
           and the mechanism is what matters. Do not pad the seed with
           extra time or expenses to make margins look realistic: extra
           expenses would need balanced journal entries and would move
           the accounting anchors. */
      var PROFIT_DEFAULT_RATE = 60;
      var PROFIT_JOB_COLS = [
        { id: "profit-revenue", label: "Revenue", type: "money", profitKey: "revenue", computed: true },
        { id: "profit-cost", label: "Cost", type: "money", profitKey: "cost", computed: true },
        { id: "profit-profit", label: "Profit", type: "money", profitKey: "profit", computed: true },
        { id: "profit-margin", label: "Margin", type: "text", profitKey: "margin", computed: true },
      ];
      /* A seed row is a plain array: cell 0 is the id, cell i+1 is column
         i. Find a column by label so appended columns never shift the
         read, the way check-accounting finds the Journal entry column. */
      function profitCell(dbKey, row, label) {
        var sd = SEED[dbKey];
        if (!sd) return null;
        for (var i = 0; i < sd.cols.length; i++) if (sd.cols[i][0] === label) return row[i + 1];
        return null;
      }
      /* seedRowVisible for a chosen entity instead of the active one:
         the reporting pages use the active entity, the table columns use
         the row's own entity. */
      function profitRowVisible(dbKey, row, entity) {
        var tag = entityTagOf(dbKey, row);
        if (!tag) return true;
        return canAccessEntity(tag) && tag === entity;
      }
      function profitCompanyEntity(companyId) {
        var c = crmCompanyById(companyId);
        return c ? (c.entity == null || c.entity === "" ? "Entity 1" : String(c.entity)) : "Entity 1";
      }
      function profitCompanyName(companyId) {
        var c = crmCompanyById(companyId);
        return c ? c.name : companyId;
      }
      function profitCompanyInEntity(companyId, entity) {
        var tag = profitCompanyEntity(companyId);
        return canAccessEntity(tag) && tag === entity;
      }
      function profitRateFor(person) {
        var users = seedDb("users", "users");
        if (!users) return PROFIT_DEFAULT_RATE;
        for (var i = 0; i < users.rows.length; i++) {
          if (String(users.rows[i][1] || "") === String(person || "")) {
            var rate = Number(profitCell("users:users", users.rows[i], "Cost rate"));
            return Number.isFinite(rate) && rate > 0 ? rate : PROFIT_DEFAULT_RATE;
          }
        }
        return PROFIT_DEFAULT_RATE;
      }
      function profitJobId(cell) {
        var rel = parseRel(cell);
        return rel && rel.sub && rel.module === "projects" && rel.key === "jobs" ? rel.id : null;
      }
      function profitCompanyId(cell) {
        var rel = parseRel(cell);
        return rel && !rel.sub && rel.db === "companies" ? rel.id : null;
      }
      /* Every job of one entity with its live numbers, most profitable
         first. Called with no entity for the active entity (the reporting
         pages); the table columns pass the row's own entity. */
      function profitJobs(entity) {
        entity = entity || state.activeEntity;
        var jobsDb = seedDb("projects", "jobs");
        var timeDb = seedDb("projects", "time-tracking");
        var expDb = seedDb("accounting", "expenses-and-receipts");
        var invDb = seedDb("accounting", "invoices-and-payments");
        if (!jobsDb) return [];
        var timeByJob = {};
        (timeDb ? timeDb.rows : []).forEach(function (t) {
          var jobId = profitJobId(profitCell("projects:time-tracking", t, "Job"));
          if (!jobId) return;
          var hours = Number(profitCell("projects:time-tracking", t, "Hours")) || 0;
          var person = String(profitCell("projects:time-tracking", t, "Person") || "");
          var rate = profitRateFor(person);
          (timeByJob[jobId] = timeByJob[jobId] || []).push({ id: t[0], person: person, hours: hours, rate: rate, cost: hours * rate });
        });
        var expByJob = {};
        (expDb ? expDb.rows : []).forEach(function (e) {
          if (!profitRowVisible("accounting:expenses-and-receipts", e, entity)) return;
          var jobId = profitJobId(profitCell("accounting:expenses-and-receipts", e, "Job"));
          if (!jobId) return;
          (expByJob[jobId] = expByJob[jobId] || []).push({ id: e[0], title: String(profitCell("accounting:expenses-and-receipts", e, "Expense") || ""), amount: Number(profitCell("accounting:expenses-and-receipts", e, "Amount")) || 0 });
        });
        var invByJob = {};
        (invDb ? invDb.rows : []).forEach(function (v) {
          var companyId = profitCompanyId(profitCell("accounting:invoices-and-payments", v, "Company"));
          if (!profitCompanyInEntity(companyId, entity)) return;
          var jobId = profitJobId(profitCell("accounting:invoices-and-payments", v, "Job"));
          if (!jobId) return;
          (invByJob[jobId] = invByJob[jobId] || []).push({ id: v[0], title: String(profitCell("accounting:invoices-and-payments", v, "Invoice") || ""), amount: Number(profitCell("accounting:invoices-and-payments", v, "Amount")) || 0, status: String(profitCell("accounting:invoices-and-payments", v, "Status") || "") });
        });
        var out = [];
        jobsDb.rows.forEach(function (j) {
          var companyId = profitCompanyId(profitCell("projects:jobs", j, "Company")) || "";
          if (!profitCompanyInEntity(companyId, entity)) return;
          var time = timeByJob[j[0]] || [];
          var expenses = expByJob[j[0]] || [];
          var invoices = invByJob[j[0]] || [];
          var revenue = invoices.reduce(function (s, l) { return s + l.amount; }, 0);
          var timeHours = time.reduce(function (s, l) { return s + l.hours; }, 0);
          var timeCost = time.reduce(function (s, l) { return s + l.cost; }, 0);
          var expenseCost = expenses.reduce(function (s, l) { return s + l.amount; }, 0);
          var totalCost = timeCost + expenseCost;
          var profit = revenue - totalCost;
          out.push({ id: j[0], title: String(profitCell("projects:jobs", j, "Job") || ""), companyId: companyId, companyName: profitCompanyName(companyId), status: String(profitCell("projects:jobs", j, "Status") || ""), revenue: revenue, timeHours: timeHours, timeCost: timeCost, expenseCost: expenseCost, totalCost: totalCost, profit: profit, margin: revenue > 0 ? profit / revenue : null, invoices: invoices, time: time, expenses: expenses });
        });
        out.sort(function (a, b) { return b.profit - a.profit; });
        return out;
      }
      /* Per-client rollup for one entity: a client's revenue is every
         invoice for that company in the entity, including invoices with
         no job link; its cost is the time plus expenses on that client's
         jobs only. Most profitable first. */
      function profitClients(entity) {
        entity = entity || state.activeEntity;
        var invDb = seedDb("accounting", "invoices-and-payments");
        var jobs = profitJobs(entity);
        var revenueByCompany = {};
        (invDb ? invDb.rows : []).forEach(function (v) {
          var companyId = profitCompanyId(profitCell("accounting:invoices-and-payments", v, "Company")) || "";
          if (!companyId || !profitCompanyInEntity(companyId, entity)) return;
          revenueByCompany[companyId] = (revenueByCompany[companyId] || 0) + (Number(profitCell("accounting:invoices-and-payments", v, "Amount")) || 0);
        });
        var costByCompany = {};
        var jobsByCompany = {};
        jobs.forEach(function (j) {
          costByCompany[j.companyId] = (costByCompany[j.companyId] || 0) + j.totalCost;
          jobsByCompany[j.companyId] = (jobsByCompany[j.companyId] || 0) + 1;
        });
        var ids = {};
        Object.keys(revenueByCompany).forEach(function (id) { ids[id] = true; });
        Object.keys(costByCompany).forEach(function (id) { ids[id] = true; });
        var out = Object.keys(ids).map(function (id) {
          var revenue = revenueByCompany[id] || 0;
          var cost = costByCompany[id] || 0;
          var profit = revenue - cost;
          return { id: id, name: profitCompanyName(id), jobs: jobsByCompany[id] || 0, revenue: revenue, cost: cost, profit: profit, margin: revenue > 0 ? profit / revenue : null };
        });
        out.sort(function (a, b) { return b.profit - a.profit; });
        return out;
      }
      /* Invoices and expenses with no job link, in one entity: shown on
         the reporting pages so nothing is silently dropped. */
      function profitUnattributed(entity) {
        entity = entity || state.activeEntity;
        var out = { invoices: { count: 0, amount: 0 }, expenses: { count: 0, amount: 0 } };
        var invDb = seedDb("accounting", "invoices-and-payments");
        var expDb = seedDb("accounting", "expenses-and-receipts");
        (invDb ? invDb.rows : []).forEach(function (v) {
          var companyId = profitCompanyId(profitCell("accounting:invoices-and-payments", v, "Company")) || "";
          if (!profitCompanyInEntity(companyId, entity)) return;
          if (profitJobId(profitCell("accounting:invoices-and-payments", v, "Job"))) return;
          out.invoices.count += 1;
          out.invoices.amount += Number(profitCell("accounting:invoices-and-payments", v, "Amount")) || 0;
        });
        (expDb ? expDb.rows : []).forEach(function (e) {
          if (!profitRowVisible("accounting:expenses-and-receipts", e, entity)) return;
          if (profitJobId(profitCell("accounting:expenses-and-receipts", e, "Job"))) return;
          out.expenses.count += 1;
          out.expenses.amount += Number(profitCell("accounting:expenses-and-receipts", e, "Amount")) || 0;
        });
        return out;
      }
      function profitMarginText(margin) {
        if (margin == null) return "—";
        return Math.round(margin * 100) + "%";
      }
      /* One computed value for a table cell: the jobs and companies tables
         read their Revenue/Cost/Profit/Margin columns through here, in
         the row's own entity. */
      function profitJobValue(jobId, profitKey) {
        var row = seedRow("projects", "jobs", jobId);
        if (!row) return profitKey === "margin" ? "—" : 0;
        var companyId = profitCompanyId(profitCell("projects:jobs", row, "Company")) || "";
        var entity = profitCompanyEntity(companyId);
        if (!canAccessEntity(entity)) return profitKey === "margin" ? "—" : 0;
        var jobs = profitJobs(entity);
        for (var i = 0; i < jobs.length; i++) {
          if (jobs[i].id !== jobId) continue;
          if (profitKey === "margin") return profitMarginText(jobs[i].margin);
          return profitKey === "revenue" ? jobs[i].revenue : profitKey === "cost" ? jobs[i].totalCost : jobs[i].profit;
        }
        return profitKey === "margin" ? "—" : 0;
      }
      function profitClientValue(companyId, profitKey) {
        var entity = profitCompanyEntity(companyId);
        if (!canAccessEntity(entity)) return profitKey === "margin" ? "—" : 0;
        var clients = profitClients(entity);
        for (var i = 0; i < clients.length; i++) {
          if (clients[i].id !== companyId) continue;
          if (profitKey === "margin") return profitMarginText(clients[i].margin);
          return profitKey === "revenue" ? clients[i].revenue : profitKey === "cost" ? clients[i].cost : clients[i].profit;
        }
        return profitKey === "margin" ? "—" : 0;
      }
      /* The per-job reporting page: one row per job of the active entity,
         revenue against time cost plus expenses, most profitable first. */
      function renderJobProfitabilityPage() {
        var dbKey = "reporting:job-costing-and-profitability";
        var sub = findSub("reporting", "job-costing-and-profitability");
        var head = '<div class="page-head"><span class="page-icon">' + (ICONS.accounting || ICONS.table) + '</span><div><h1>' + esc(sub ? sub.label : "Job costing and profitability") + '</h1>' +
          '<p class="page-sub">What each job actually cost against what it was sold for. Revenue is the job\u2019s linked invoices; cost is time at each person\u2019s cost rate plus linked expenses. Computed live from the jobs, time, expenses, and invoices in ' + esc(state.activeEntity) + '.</p></div></div>';
        var jobs = profitJobs();
        var unattributed = profitUnattributed();
        var totals = jobs.reduce(function (a, j) { return { revenue: a.revenue + j.revenue, timeCost: a.timeCost + j.timeCost, expenseCost: a.expenseCost + j.expenseCost, cost: a.cost + j.totalCost, profit: a.profit + j.profit }; }, { revenue: 0, timeCost: 0, expenseCost: 0, cost: 0, profit: 0 });
        var summary = '<div class="result-note"><strong>' + jobs.length + ' job' + (jobs.length === 1 ? "" : "s") + ' in ' + esc(state.activeEntity) + '.</strong> Revenue ' + moneyFmt(totals.revenue) + ' · Cost ' + moneyFmt(totals.cost) + ' · Profit ' + moneyFmt(totals.profit) + (totals.revenue > 0 ? ' · Margin ' + profitMarginText(totals.profit / totals.revenue) : "") + '.</div>';
        var body;
        if (!jobs.length) {
          body = '<div class="empty-state"><p>No jobs in ' + esc(state.activeEntity) + ' yet.</p></div>';
        } else {
          var rowsHtml = jobs.map(function (j) {
            return '<tr><td data-lbl="Job"><button type="button" class="linklike" data-profit-job="' + esc(j.id) + '">' + esc(j.title) + '</button></td>' +
              '<td data-lbl="Company">' + esc(j.companyName) + '</td>' +
              '<td data-lbl="Status">' + esc(j.status) + '</td>' +
              '<td data-lbl="Revenue" class="num">' + moneyFmt(j.revenue) + '</td>' +
              '<td data-lbl="Time cost" class="num">' + moneyFmt(j.timeCost) + ' <span class="muted">(' + j.timeHours + 'h)</span></td>' +
              '<td data-lbl="Expenses" class="num">' + moneyFmt(j.expenseCost) + '</td>' +
              '<td data-lbl="Total cost" class="num">' + moneyFmt(j.totalCost) + '</td>' +
              '<td data-lbl="Profit" class="num"><strong>' + moneyFmt(j.profit) + '</strong></td>' +
              '<td data-lbl="Margin" class="num">' + profitMarginText(j.margin) + '</td></tr>';
          }).join("");
          var totalRow = '<tr class="report-total"><td data-lbl="Job">Total</td><td data-lbl="Company"></td><td data-lbl="Status"></td>' +
            '<td data-lbl="Revenue" class="num">' + moneyFmt(totals.revenue) + '</td>' +
            '<td data-lbl="Time cost" class="num">' + moneyFmt(totals.timeCost) + '</td>' +
            '<td data-lbl="Expenses" class="num">' + moneyFmt(totals.expenseCost) + '</td>' +
            '<td data-lbl="Total cost" class="num">' + moneyFmt(totals.cost) + '</td>' +
            '<td data-lbl="Profit" class="num"><strong>' + moneyFmt(totals.profit) + '</strong></td>' +
            '<td data-lbl="Margin" class="num">' + (totals.revenue > 0 ? profitMarginText(totals.profit / totals.revenue) : "—") + '</td></tr>';
          body = '<div class="table-wrap"><table class="db report-table"><thead><tr><th>Job</th><th>Company</th><th>Status</th><th>Revenue</th><th>Time cost</th><th>Expenses</th><th>Total cost</th><th>Profit</th><th>Margin</th></tr></thead><tbody>' + rowsHtml + totalRow + '</tbody></table></div>';
        }
        var note = '<div class="result-note"><p>Not in the totals above: ' + unattributed.invoices.count + ' invoice' + (unattributed.invoices.count === 1 ? "" : "s") + ' (' + moneyFmt(unattributed.invoices.amount) + ') and ' + unattributed.expenses.count + ' expense' + (unattributed.expenses.count === 1 ? "" : "s") + ' (' + moneyFmt(unattributed.expenses.amount) + ') with no job linked. Link them to a job from the invoice or expense record and they join that job\u2019s numbers. Invoice revenue with no job still counts toward its client on the Client profitability page.</p></div>';
        $("pageInner").innerHTML = viewBar(null) + head + summary + body + note;
        bindViewControls(dbKey);
        Array.prototype.forEach.call($("pageInner").querySelectorAll("[data-profit-job]"), function (btn) {
          btn.addEventListener("click", function () { openSeedRecord("projects:jobs", btn.getAttribute("data-profit-job")); });
        });
      }
      /* The per-client reporting page: one row per client of the active
         entity, revenue against the cost of that client's jobs. */
      function renderClientProfitabilityPage() {
        var dbKey = "reporting:client-profitability";
        var sub = findSub("reporting", "client-profitability");
        var head = '<div class="page-head"><span class="page-icon">' + (ICONS.dollar || ICONS.table) + '</span><div><h1>' + esc(sub ? sub.label : "Client profitability") + '</h1>' +
          '<p class="page-sub">Revenue and cost by client, so the best customers stand out. Revenue is every invoice for the client in ' + esc(state.activeEntity) + ', including invoices with no job linked; cost is the time plus expenses on that client\u2019s jobs. Computed live.</p></div></div>';
        var clients = profitClients();
        var totals = clients.reduce(function (a, c) { return { revenue: a.revenue + c.revenue, cost: a.cost + c.cost, profit: a.profit + c.profit }; }, { revenue: 0, cost: 0, profit: 0 });
        var summary = '<div class="result-note"><strong>' + clients.length + ' client' + (clients.length === 1 ? "" : "s") + ' in ' + esc(state.activeEntity) + '.</strong> Revenue ' + moneyFmt(totals.revenue) + ' · Cost ' + moneyFmt(totals.cost) + ' · Profit ' + moneyFmt(totals.profit) + (totals.revenue > 0 ? ' · Margin ' + profitMarginText(totals.profit / totals.revenue) : "") + '.</div>';
        var body;
        if (!clients.length) {
          body = '<div class="empty-state"><p>No client revenue in ' + esc(state.activeEntity) + ' yet.</p></div>';
        } else {
          var rowsHtml = clients.map(function (c) {
            return '<tr><td data-lbl="Client"><button type="button" class="linklike" data-profit-client="' + esc(c.id) + '">' + esc(c.name) + '</button></td>' +
              '<td data-lbl="Jobs" class="num">' + c.jobs + '</td>' +
              '<td data-lbl="Revenue" class="num">' + moneyFmt(c.revenue) + '</td>' +
              '<td data-lbl="Cost" class="num">' + moneyFmt(c.cost) + '</td>' +
              '<td data-lbl="Profit" class="num"><strong>' + moneyFmt(c.profit) + '</strong></td>' +
              '<td data-lbl="Margin" class="num">' + profitMarginText(c.margin) + '</td></tr>';
          }).join("");
          var totalRow = '<tr class="report-total"><td data-lbl="Client">Total</td><td data-lbl="Jobs" class="num">' + clients.reduce(function (s, c) { return s + c.jobs; }, 0) + '</td>' +
            '<td data-lbl="Revenue" class="num">' + moneyFmt(totals.revenue) + '</td>' +
            '<td data-lbl="Cost" class="num">' + moneyFmt(totals.cost) + '</td>' +
            '<td data-lbl="Profit" class="num"><strong>' + moneyFmt(totals.profit) + '</strong></td>' +
            '<td data-lbl="Margin" class="num">' + (totals.revenue > 0 ? profitMarginText(totals.profit / totals.revenue) : "—") + '</td></tr>';
          body = '<div class="table-wrap"><table class="db report-table"><thead><tr><th>Client</th><th>Jobs</th><th>Revenue</th><th>Cost</th><th>Profit</th><th>Margin</th></tr></thead><tbody>' + rowsHtml + totalRow + '</tbody></table></div>';
        }
        var unattributed = profitUnattributed();
        var note = '<div class="result-note"><p>Expenses with no job linked (' + unattributed.expenses.count + ', ' + moneyFmt(unattributed.expenses.amount) + ') are not attributed to any client: an expense belongs to a client only through its job. Link it to a job from the expense record and it joins that job\u2019s cost.</p></div>';
        $("pageInner").innerHTML = viewBar(null) + head + summary + body + note;
        bindViewControls(dbKey);
        Array.prototype.forEach.call($("pageInner").querySelectorAll("[data-profit-client]"), function (btn) {
          btn.addEventListener("click", function () { openRecordIn("companies", btn.getAttribute("data-profit-client")); });
        });
      }
      /* The profitability section of a job record panel: the same live
         numbers, itemized so the total can be checked line by line. */
      function profitJobPanelHtml(jobId) {
        var row = seedRow("projects", "jobs", jobId);
        var job = null;
        if (row) {
          var entity = profitCompanyEntity(profitCompanyId(profitCell("projects:jobs", row, "Company")) || "");
          profitJobs(entity).forEach(function (j) { if (j.id === jobId) job = j; });
        }
        if (!job) return "";
        var invRows = job.invoices.map(function (l) { return '<tr><td>' + esc(l.title) + '</td><td>' + esc(l.status) + '</td><td class="num">' + moneyFmt(l.amount) + '</td></tr>'; }).join("") || '<tr><td colspan="3" class="muted">No invoices linked to this job yet.</td></tr>';
        var timeRows = job.time.map(function (l) { return '<tr><td>' + esc(l.person) + '</td><td class="num">' + l.hours + 'h × ' + moneyFmt(l.rate) + '/hr</td><td class="num">' + moneyFmt(l.cost) + '</td></tr>'; }).join("") || '<tr><td colspan="3" class="muted">No time logged on this job yet.</td></tr>';
        var expRows = job.expenses.map(function (l) { return '<tr><td>' + esc(l.title) + '</td><td></td><td class="num">' + moneyFmt(l.amount) + '</td></tr>'; }).join("") || '<tr><td colspan="3" class="muted">No expenses linked to this job yet.</td></tr>';
        return '<div class="panel-section"><h3>Profitability (live)</h3>' +
          '<div class="result-note" style="margin-bottom:10px">Revenue ' + moneyFmt(job.revenue) + ' · Time cost ' + moneyFmt(job.timeCost) + ' · Expenses ' + moneyFmt(job.expenseCost) + ' · <strong>Profit ' + moneyFmt(job.profit) + '</strong>' + (job.margin == null ? "" : ' · Margin ' + profitMarginText(job.margin)) + '. Recomputed from the linked invoices, time, and expenses every time this record opens.</div>' +
          '<h4 class="panel-sub">Invoices</h4><table class="db report-table"><thead><tr><th>Invoice</th><th>Status</th><th>Amount</th></tr></thead><tbody>' + invRows + '</tbody></table>' +
          '<h4 class="panel-sub">Time</h4><table class="db report-table"><thead><tr><th>Person</th><th>Hours</th><th>Cost</th></tr></thead><tbody>' + timeRows + '</tbody></table>' +
          '<h4 class="panel-sub">Expenses</h4><table class="db report-table"><thead><tr><th>Expense</th><th></th><th>Amount</th></tr></thead><tbody>' + expRows + '</tbody></table>' +
          '<button type="button" class="btn" data-profit-goto="reporting:job-costing-and-profitability" style="margin-top:10px">View in Job costing</button></div>';
      }
      /* The profitability section of a company record panel: the client
         rollup plus a per-job breakdown. */
      function profitClientPanelHtml(companyId) {
        var clients = profitClients(profitCompanyEntity(companyId));
        var client = null;
        clients.forEach(function (c) { if (c.id === companyId) client = c; });
        if (!client) return "";
        var jobs = profitJobs(profitCompanyEntity(companyId)).filter(function (j) { return j.companyId === companyId; });
        var jobRows = jobs.map(function (j) {
          return '<tr><td><button type="button" class="linklike" data-profit-job="' + esc(j.id) + '">' + esc(j.title) + '</button></td>' +
            '<td class="num">' + moneyFmt(j.revenue) + '</td><td class="num">' + moneyFmt(j.totalCost) + '</td>' +
            '<td class="num"><strong>' + moneyFmt(j.profit) + '</strong></td><td class="num">' + profitMarginText(j.margin) + '</td></tr>';
        }).join("") || '<tr><td colspan="5" class="muted">No jobs for this client yet. Invoices with no job still count toward the revenue above.</td></tr>';
        return '<div class="panel-section"><h3>Profitability (live)</h3>' +
          '<div class="result-note" style="margin-bottom:10px">Revenue ' + moneyFmt(client.revenue) + ' · Cost ' + moneyFmt(client.cost) + ' · <strong>Profit ' + moneyFmt(client.profit) + '</strong>' + (client.margin == null ? "" : ' · Margin ' + profitMarginText(client.margin)) + '. Revenue is every invoice for this client, including invoices with no job linked; cost is the time plus expenses on its jobs.</div>' +
          '<table class="db report-table"><thead><tr><th>Job</th><th>Revenue</th><th>Cost</th><th>Profit</th><th>Margin</th></tr></thead><tbody>' + jobRows + '</tbody></table>' +
          '<button type="button" class="btn" data-profit-goto="reporting:client-profitability" style="margin-top:10px">View in Client profitability</button></div>';
      }
      /* Wire the buttons inside a profitability panel section: "View in
         ..." jumps to the reporting page, a job name opens that job. */
      function bindProfitPanelButtons(root) {
        Array.prototype.forEach.call(root.querySelectorAll("[data-profit-goto]"), function (btn) {
          btn.addEventListener("click", function () {
            var target = btn.getAttribute("data-profit-goto");
            closePanel();
            state.module = "reporting"; state.selected = "reporting"; state.sub = target.split(":")[1];
            renderPage();
          });
        });
        Array.prototype.forEach.call(root.querySelectorAll("[data-profit-job]"), function (btn) {
          btn.addEventListener("click", function () { openSeedRecord("projects:jobs", btn.getAttribute("data-profit-job")); });
        });
      }
      /* HR basics (feature f74): the employee record panel shows the
         process steps their role owns. Roles own steps, not people: a
         workflow row carries its Role in workflows:workflows, and a step
         on a saved process tree carries its role in step.role, so both
         are matched here by role name. The manager link is a
         self-relation on hr:employees, so direct reports are the rows
         whose Manager points back at this employee. */
      function employeePanelHtml(empId) {
        var row = seedRow("hr", "employees", empId);
        if (!row) return "";
        var roleName = "";
        var roleRel = parseRel(seedCustomValue("hr:employees", "accessrole", empId));
        if (roleRel && roleRel.sub) {
          var roleRow = seedRow(roleRel.module, roleRel.key, roleRel.id);
          if (roleRow) roleName = cellText(roleRow[1]);
        }
        if (!roleName) {
          var userRel = parseRel(seedCustomValue("hr:employees", "userlogin", empId));
          if (userRel && userRel.sub) {
            var userRow = seedRow(userRel.module, userRel.key, userRel.id);
            if (userRow) roleName = String(userRow[2] || "");
          }
        }
        var h = '<div class="rel-section" id="empRoleSteps"><h3>Process steps for this role' + (roleName ? " (" + esc(roleName) + ")" : "") + "</h3>";
        if (!roleName) {
          h += '<p class="result-note">No access role linked yet. Link an access role (or a user login) above to see the process steps this person owns.</p>';
        } else {
          var flows = SEED["workflows:workflows"] ? SEED["workflows:workflows"].rows : [];
          var owned = flows.filter(function (r) { return String(r[6] || "") === roleName && String(r[4] || "") === "Active"; });
          var stepItems = [];
          for (var mapId in MAPS) {
            var mp = MAPS[mapId];
            var steps = mp && mp.current && Array.isArray(mp.current.steps) ? mp.current.steps : [];
            steps.forEach(function (s) {
              if (String(s.role || "") === roleName) stepItems.push({ mapId: mapId, mapTitle: mp.title, step: s.title });
            });
          }
          if (!owned.length && !stepItems.length) {
            h += '<p class="result-note">No active workflows or saved process-map steps are assigned to the ' + esc(roleName) + " role yet.</p>";
          } else {
            if (owned.length) {
              h += '<p class="result-note">Active workflows assigned to this role:</p><span class="rel-chips">' +
                owned.map(function (r) { return subRelChip("workflows", "workflows", r[0]); }).join("") + "</span>";
            }
            if (stepItems.length) {
              h += '<p class="result-note">Steps on saved process trees assigned to this role:</p><ul class="report-list-items">' +
                stepItems.map(function (it) {
                  return '<li><button type="button" class="linklike" data-map-open="' + esc(it.mapId) + '">' + esc(it.step) + "</button> · " + esc(it.mapTitle) + "</li>";
                }).join("") + "</ul>";
            }
          }
        }
        h += "</div>";
        /* Direct reports: same-database backlinks are not in
           seedBacklinksHtml (it skips the record's own database), so the
           reporting line is listed here from the Manager relation. */
        var reports = (SEED["hr:employees"] ? SEED["hr:employees"].rows : []).filter(function (r) {
          return r[0] !== empId && String(seedCustomValue("hr:employees", "manager", r[0]) || "") === "@sb:hr:employees:" + empId;
        });
        if (reports.length) {
          h += '<div class="rel-section"><h3>Direct reports</h3><span class="rel-chips">' +
            reports.map(function (r) { return subRelChip("hr", "employees", r[0]); }).join("") + "</span></div>";
        }
        /* Time off and leave (module 38): this employee's balances, by
           leave type, and their requests. Balances store the plain
           employee name, so the match is by name, like the seed rows. */
        var empName = cellText(row[1]);
        var empBals = leaveBalancesFor(empName);
        h += '<div class="rel-section"><h3>Leave balances</h3>';
        if (!empBals.length) {
          h += '<p class="result-note">No leave balances for ' + esc(empName) + ' yet.</p>';
        } else {
          var bAllow = q2cColIdx(LEAVE_BAL_DB, "Allowance");
          var bUsed = q2cColIdx(LEAVE_BAL_DB, "Used");
          var bRem = q2cColIdx(LEAVE_BAL_DB, "Remaining");
          var bType = q2cColIdx(LEAVE_BAL_DB, "Leave type");
          h += '<ul class="report-list-items">' + empBals.map(function (b) {
            return "<li>" + esc(b[bType + 1]) + ": " + esc(b[bAllow + 1]) + " days a year · " + esc(b[bUsed + 1]) + " used · <strong>" + esc(b[bRem + 1]) + " left</strong></li>";
          }).join("") + "</ul>";
          var empReqs = (SEED[LEAVE_DB] ? SEED[LEAVE_DB].rows : []).filter(function (r) {
            var ri = q2cColIdx(LEAVE_DB, "Employee");
            return String(r[ri + 1] || "") === empName;
          });
          if (empReqs.length) {
            var rType = q2cColIdx(LEAVE_DB, "Leave type");
            var rStart = q2cColIdx(LEAVE_DB, "Start");
            var rEnd = q2cColIdx(LEAVE_DB, "End");
            var rStatus = q2cColIdx(LEAVE_DB, "Status");
            h += '<p class="result-note">Leave requests:</p><span class="rel-chips">' +
              empReqs.map(function (r) { return subRelChip("hr", "time-off-and-leave", r[0]); }).join("") + "</span>" +
              '<ul class="report-list-items">' + empReqs.map(function (r) {
                return "<li>" + esc(r[rType + 1]) + " · " + fmtDate(r[rStart + 1]) + " to " + fmtDate(r[rEnd + 1]) + " · " + esc(r[rStatus + 1]) + "</li>";
              }).join("") + "</ul>";
          }
        }
        h += '<p class="result-note">Leave does not change pay. Time off never adjusts a pay run; payroll is separate.</p></div>';
        /* Performance reviews (module 37): this employee's review
           history, newest due date first. */
        var empReviews = (SEED[REVIEWS_DB] ? SEED[REVIEWS_DB].rows : []).filter(function (r) {
          var vi = q2cColIdx(REVIEWS_DB, "Employee");
          return String(r[vi + 1] || "") === empName;
        }).sort(function (a, b) {
          var da = q2cColIdx(REVIEWS_DB, "Due");
          return String(b[da + 1] || "") < String(a[da + 1] || "") ? -1 : 1;
        });
        h += '<div class="rel-section"><h3>Review history</h3>';
        if (!empReviews.length) {
          h += '<p class="result-note">No performance reviews for ' + esc(empName) + ' yet.</p>';
        } else {
          var vPeriod = q2cColIdx(REVIEWS_DB, "Review period");
          var vReviewer = q2cColIdx(REVIEWS_DB, "Reviewer");
          var vOverall = q2cColIdx(REVIEWS_DB, "Overall rating");
          var vStatus = q2cColIdx(REVIEWS_DB, "Status");
          var vDue = q2cColIdx(REVIEWS_DB, "Due");
          h += '<span class="rel-chips">' +
            empReviews.map(function (r) { return subRelChip("hr", "performance-reviews", r[0]); }).join("") + "</span>" +
            '<ul class="report-list-items">' + empReviews.map(function (r) {
              return "<li>" + esc(r[vPeriod + 1] || "") + " · reviewed by " + esc(r[vReviewer + 1]) + " · due " + fmtDate(r[vDue + 1]) + " · " + esc(r[vStatus + 1]) + (r[vOverall + 1] ? " · <strong>" + esc(r[vOverall + 1]) + "</strong>" : "") + "</li>";
            }).join("") + "</ul>";
        }
        h += "</div>";
        return h;
      }
      /* The map-open buttons inside the employee panel section are added
         after bindSeedPanelEvents ran, so they get their own binding. */
      function bindEmployeePanelButtons() {
        var sec = $("empRoleSteps");
        if (!sec) return;
        Array.prototype.forEach.call(sec.querySelectorAll("[data-map-open]"), function (el) {
          el.addEventListener("click", function () { openMap(el.getAttribute("data-map-open")); });
        });
      }

      /* ============ Notion-style columns, views and filters ============
         Per-database stores, keyed by dbKey ("crm:deals", "crm:contacts",
         "crm:companies", or "module:subkey" for seeded databases).
         Column labels live here so renaming never touches record data.
         Views remember which status column they board by and which date
         column they calendar by, so adding a date or status column makes
         a matching view available right away. */
      var COL_LABELS = data.labels || {};   /* dbKey -> { colId: label } */
      var CUSTOM_COLS = data.customCols || {};  /* dbKey -> [{id,label,type,options}] appended columns, for CRM and seeded databases alike */
      var SEED_CUSTOM_VALUES = data.customValues || {}; /* dbKey -> { colId: { rowId: value } } values for custom columns on seeded databases, whose rows are plain arrays */
      var HIDDEN_COLS = data.hiddenCols || {};  /* dbKey -> [colId] */
      var VIEW_STORE = data.views || {};   /* dbKey -> [{id,name,type,groupBy,dateBy}] */
      var ACTIVE_VIEW = data.activeViews || {};  /* dbKey -> viewId */
      var SAVED_SEARCHES = data.savedSearches || []; /* [{id,kind,name,def,schedule,lastRun}] — the one definition behind charts and reports */
      var DASH_LAYOUTS = data.dashboards || []; /* [{id,name,owner,chartIds}] — ordered chart widgets per dashboard */
      var REPORT_RUNS = {}; /* reportId -> client run result, this session only */
      /* The current user comes from the sign-in session (AUTH_SESSION,
         set by the React gate before the app opens). The localStorage
         pick and first-Admin fallback below only apply when no session
         was passed in (no backend yet): the app opens to a login
         screen before this code ever runs, so a signed-in user always
         has a session. */
      function usersList() { var u = SEED["users:users"]; return u ? u.rows : []; }
      function currentUserName() {
        if (AUTH_SESSION && AUTH_SESSION.name) return AUTH_SESSION.name;
        var stored = null;
        try { stored = window.localStorage.getItem("actus-current-user"); } catch (e) { /* private mode: fall through */ }
        var users = usersList();
        var i;
        if (stored) for (i = 0; i < users.length; i++) if (users[i][1] === stored) return stored;
        for (i = 0; i < users.length; i++) if (users[i][2] === "Admin") return users[i][1];
        return users.length ? users[0][1] : "Ron Burgundy";
      }
      function currentUserRole(name) {
        var users = usersList();
        for (var i = 0; i < users.length; i++) if (users[i][1] === name) return users[i][2] || "";
        return "";
      }
      /* ================= View as (admin preview, feature f73) =================
         The admin can preview the whole app as another user, from the
         Roles and permissions page or the Account Customization tab, to
         verify role and customization changes took effect. The preview is
         separate state from the signed-in user: localStorage
         "actus-view-as" holds the previewed user's name, and
         effectiveUserName() is what every permission and visibility
         check renders with. The signed-in user never changes (the
         Account page still shows the admin), and the preview is always
         read-only: canEditDb returns false while previewing, the api
         backstop refuses writes, and the banner above the page says so.
         Switching the signed-in user on the Account page clears the
         preview. A stored name that is no longer a user is ignored. */
      var PREVIEW_KEY = "actus-view-as";
      function previewUserName() {
        var stored = null;
        try { stored = window.localStorage.getItem(PREVIEW_KEY); } catch (e) { /* private mode */ }
        if (!stored) return null;
        var users = usersList();
        for (var i = 0; i < users.length; i++) if (users[i][1] === stored) return stored;
        return null;
      }
      function isPreviewing() { return !!previewUserName(); }
      function effectiveUserName() { var p = previewUserName(); return p || currentUserName(); }
      function signedInIsAdmin() { return currentUserRole(currentUserName()) === "Admin"; }
      function editBlockedToast() {
        if (isPreviewing()) toast("You are previewing as " + previewUserName() + ". Exit the preview to make changes.");
        else toast("Read-only for your role.");
      }
      function clearPreviewSilent() { try { window.localStorage.removeItem(PREVIEW_KEY); } catch (e) { /* private mode */ } }
      function setPreviewUser(name) {
        try { if (name) window.localStorage.setItem(PREVIEW_KEY, name); else window.localStorage.removeItem(PREVIEW_KEY); } catch (e) { /* private mode */ }
        if (name) {
          var acc = entityAccessFor(name);
          if (acc.allowed.indexOf(state.activeEntity) === -1) state.activeEntity = acc.def;
        }
        renderPage();
      }
      function exitPreview() { setPreviewUser(null); toast("Back to your admin view."); }
      /* ================= Auth (login preview) =================
         The session cookie is the sign-in: the React gate checks it
         before the app opens, and these calls end it or move it to
         another user. Switching users and signing out both reload the
         page, so the gate re-runs against the new cookie and the app
         restarts with the right user and data. The machine login
         remains the real protection for the local build; this preview
         is about the flow, not a security boundary. */
      function authPost(path, body) {
        return fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
          .then(function (res) { return res.json().catch(function () { return {}; }).then(function (json) { return { ok: res.ok, status: res.status, json: json }; }); });
      }
      function signOut() {
        /* POST /api/auth/logout ends the session. The reload happens
           even if the call fails, so a dead server cannot trap the
           user inside the app. */
        authPost("/api/auth/logout", {}).catch(function () { return { ok: false }; }).then(function () {
          try { window.localStorage.removeItem("actus-current-user"); window.localStorage.removeItem(PREVIEW_KEY); } catch (e) { /* private mode */ }
          location.reload();
        });
      }
      /* Password-gated user switch (Account page and My Day): the
         picker names the target, this modal asks for that person's
         password, and POST /api/auth/switch moves the session. A
         wrong password keeps the current user: the modal stays open
         with the error and nothing else changes. */
      function switchUserFlow(targetName) {
        var target = null;
        var users = usersList();
        for (var i = 0; i < users.length; i++) if (users[i][1] === targetName) { target = users[i]; break; }
        if (!target || targetName === currentUserName()) return;
        openModal("Switch to " + targetName, "Enter " + targetName + "'s password to switch. The switch only happens when the password matches.",
          '<div class="m-field"><label for="mSwitchPw">Password for ' + esc(targetName) + '</label><input id="mSwitchPw" type="password" autocomplete="current-password"></div>' +
          '<p class="m-sub auth-modal-error" id="switchPwErr" role="alert" style="display:none;color:var(--danger)"></p>',
          "Switch user", function () {
            var pw = $("mSwitchPw").value;
            var err = $("switchPwErr");
            if (!pw) { if (err) { err.textContent = "Enter the password first."; err.style.display = "block"; } return; }
            authPost("/api/auth/switch", { userId: target[0], password: pw }).then(function (out) {
              if (!out.ok) {
                if (err) { err.textContent = "That password didn't match. Still signed in as " + currentUserName() + "."; err.style.display = "block"; }
                return;
              }
              clearPreviewSilent(); /* switching the signed-in user ends a preview */
              location.reload();
            }).catch(function () {
              if (err) { err.textContent = "Could not reach the server. Still signed in as " + currentUserName() + "."; err.style.display = "block"; }
            });
          });
      }
      var FILTERS = {};      /* dbKey -> [{colId, op, value}] */
      var FILTER_OPEN = {};  /* dbKey -> bool */
      var PROPS_OPEN = {};   /* dbKey -> bool */
      var PROPS_DRAFTS = {}; /* dbKey -> staged option renames [{colId, idx, origLabel, newLabel}]; applied on Done, discarded on close */
      var TYPE_LABELS = { title: "Title", text: "Text", number: "Number", money: "Money", select: "Select", tags: "Multi-select", status: "Status", date: "Date", person: "Person", file: "Files & media", checkbox: "Checkbox", url: "URL", email: "Email", phone: "Phone", relation: "Relation", created_time: "Created time", created_by: "Created by", updated_time: "Last edited time", updated_by: "Last edited by", place: "Place" };
      var AUTO_TYPES = ["created_time", "created_by", "updated_time", "updated_by"]; /* values come from record_meta, never typed in */
      var GROUPABLE_TYPES = ["status", "select", "tags", "person"]; /* types the group-by picker offers */
      var DEADLINE_WORDS = ["due", "deadline", "renew", "expir", "next", "follow", "overdue", "target", "planned", "scheduled", "review", "end", "valid"];
      /* "sent" is deliberately not a done word: a sent quote or invoice
         with a passed validity or due date is expired or overdue, not done. */
      var DONE_WORDS = ["complete", "completed", "done", "closed", "paid", "delivered", "won", "lost", "resolved", "cancelled", "canceled", "accepted", "declined", "expired"];
      /* Select/Status/Multi-select options are stored as {label, color} (older
         plain-string options normalize to an auto color). */
      function optList(options) {
        if (!options || !options.length) return [];
        return options.map(function (o) {
          if (typeof o === "string") return { label: o, color: null };
          return { label: o.label || "", color: o.color || null };
        });
      }
      function optLabels(options) { return optList(options).map(function (o) { return o.label; }); }
      function optColor(options, label) {
        var list = optList(options);
        for (var i = 0; i < list.length; i++) if (list[i].label === label && list[i].color) return list[i].color;
        return null;
      }
      /* Extra per-view options (board card size and layout, calendar
         month/week and weekends, load limit, open-pages mode, board
         column order) live in view.settings, persisted as JSON by the
         views API. Views saved before settings existed have none. */
      function viewSettings(view) { return (view && view.settings && typeof view.settings === "object") ? view.settings : {}; }
      function saveViewSettings(dbKey, view, patch) {
        view.settings = Object.assign({}, viewSettings(view), patch);
        api.updateView(dbKey, view.id, { settings: view.settings });
      }
      /* Resizable columns: per-column pixel widths for a table view live
         in view.settings.colWidths, keyed by column id. They are empty
         until the user drags a header edge. The floor (140px, 200px for
         the first, title column) matches the table CSS, so a dragged
         width never goes below what the layout already guarantees. */
      var COL_WIDTH_MIN = 140, COL_WIDTH_MIN_FIRST = 200, COL_WIDTH_MAX = 640;
      function colWidths(view) { var w = viewSettings(view).colWidths; return (w && typeof w === "object") ? w : {}; }
      function colWidthFloor(idx) { return idx === 0 ? COL_WIDTH_MIN_FIRST : COL_WIDTH_MIN; }
      function clampColWidth(w, idx) {
        var n = Number(w);
        if (!isFinite(n)) return colWidthFloor(idx);
        return Math.max(colWidthFloor(idx), Math.min(COL_WIDTH_MAX, Math.round(n)));
      }
      /* <colgroup> for a table whose view has saved widths, plus the
         table's total width in pixels (data columns plus the 96px
         add-column / row-actions column). Columns without a saved width
         use the floor, so a column added after widths were saved still
         renders at the layout minimum. Returns null when the view has
         no saved widths: the table keeps its auto layout. */
      function tableColgroup(colIds, view) {
        var widths = colWidths(view);
        if (!Object.keys(widths).length) return null;
        var total = 96;
        var html = colIds.map(function (id, i) {
          var w = widths[id] != null ? clampColWidth(widths[id], i) : colWidthFloor(i);
          total += w;
          return '<col data-col="' + esc(id) + '" style="width:' + w + 'px">';
        }).join("");
        return { html: "<colgroup>" + html + '<col style="width:96px"></colgroup>', total: total };
      }
      /* Options for a choice column: the column's own options when it has
         them, else the distinct values actually in the records (seeded
         Status and Select columns carry no option list of their own).
         Every option gets its color, from the option or the stable hash. */
      function choiceOptionsFor(dbKey, col) {
        var fromOpts = optList(col.options).filter(function (o) { return o.label !== ""; });
        if (fromOpts.length) return fromOpts.map(function (o) { return { label: o.label, color: o.color || statusColorFor(o.label).bg }; });
        var seen = [];
        rowsForDb(dbKey).forEach(function (row) {
          var v = isCrm(dbKey) ? recordValueForCol(dbKey, row, col) : seedValueForCol(row, col);
          var parts = col.type === "tags" ? tagList(v) : [String(v == null ? "" : v)];
          parts.forEach(function (p) { if (p !== "" && seen.indexOf(p) === -1) seen.push(p); });
        });
        return seen.slice(0, 50).map(function (label) { return { label: label, color: statusColorFor(label).bg }; });
      }
      /* Options the editor can change: the column's own options when it
         has them, else the distinct values in the records, the same
         source the pickers use. Editing a seeded column this way
         materializes its derived options into the option store on save,
         so renames, recolors, and deletes persist like a CRM column. */
      function editableOptions(dbKey, col) {
        var opts = optList(col.options).filter(function (o) { return o.label !== ""; });
        if (opts.length) return opts;
        return choiceOptionsFor(dbKey, col);
      }
      /* Current value of one cell, for the inline picker. */
      function cellValueForRow(dbKey, col, rowId) {
        if (isCrm(dbKey)) {
          var rec = findRec(dbKey.split(":")[1], rowId);
          return rec ? recordValueForCol(dbKey, rec, col) : "";
        }
        var parts = dbKey.split(":");
        var sd = seedDb(parts[0], parts[1]);
        if (!sd) return "";
        var row = sd.rows.filter(function (r) { return r[0] === rowId; })[0];
        return row ? seedValueForCol(row, col) : "";
      }
      /* Write one cell value to memory and to the server, for the inline
         picker and board drag. */
      function persistCellValue(dbKey, col, rowId, val) {
        applyValueInMemory(dbKey, col, rowId, val);
        if (isCrm(dbKey)) {
          var rec = findRec(dbKey.split(":")[1], rowId);
          if (rec) api.saveCrmRecords([{ db: dbKey.split(":")[1], rec: rec }]);
        } else if (col.custom) {
          api.saveSeedCustomValue(dbKey, col.id, rowId, val);
        } else {
          api.saveSeedCell(dbKey, rowId, col.seedIdx, val);
        }
      }
      /* Display name of the database behind a dbKey, for the New view
         panel source line. */
      function dbLabelFor(dbKey) {
        if (isCrm(dbKey)) { var d = DBS[dbKey.split(":")[1]]; return d ? d.label : dbKey; }
        var p = dbKey.split(":");
        var s = findSub(p[0], p[1]);
        return s ? s.label : dbKey;
      }
      /* Cap the rows a view shows when it has a load limit. */
      function applyViewLimit(rows, view) {
        var lim = Number(viewSettings(view).loadLimit);
        if (lim > 0) return rows.slice(0, lim);
        return rows;
      }
      /* Order board groups by the view's saved column order, with any new
         groups appended at the end. */
      function orderGroups(groups, view) {
        var order = viewSettings(view).groupOrder;
        if (!order || !order.length) return groups;
        var ordered = order.filter(function (g) { return groups.indexOf(g) !== -1; });
        groups.forEach(function (g) { if (ordered.indexOf(g) === -1) ordered.push(g); });
        return ordered;
      }
      /* Drag a board column by its header handle to reorder the groups
         left to right. The order saves into the view settings, so it
         survives a reload. Card dragging uses the same columns; the two
         drags are kept apart by their own drag state. */
      function bindBoardColumnDrag(dbKey, view) {
        if (!view || view.type !== "board") return;
        var colDrag = null;
        Array.prototype.forEach.call(document.querySelectorAll("[data-col-drag]"), function (handle) {
          handle.addEventListener("dragstart", function (e) {
            colDrag = handle.getAttribute("data-col-drag");
            if (e.dataTransfer) { e.dataTransfer.effectAllowed = "move"; try { e.dataTransfer.setData("text/plain", colDrag); } catch (err) { /* older browsers */ } }
            var col = handle.closest(".board-col");
            if (col) col.classList.add("col-dragging");
            e.stopPropagation();
          });
          handle.addEventListener("dragend", function () {
            colDrag = null;
            Array.prototype.forEach.call(document.querySelectorAll(".board-col"), function (c) { c.classList.remove("col-dragging", "col-drop-target"); });
          });
        });
        Array.prototype.forEach.call(document.querySelectorAll(".board-col"), function (colEl) {
          colEl.addEventListener("dragover", function (e) { if (!colDrag) return; e.preventDefault(); colEl.classList.add("col-drop-target"); });
          colEl.addEventListener("dragleave", function () { colEl.classList.remove("col-drop-target"); });
          colEl.addEventListener("drop", function (e) {
            if (!colDrag) return;
            if (isPreviewing()) { editBlockedToast(); colDrag = null; return; }
            e.preventDefault();
            colEl.classList.remove("col-drop-target");
            var order = Array.prototype.map.call(document.querySelectorAll(".board-col"), function (c) { return c.getAttribute("data-col") || c.getAttribute("data-seed-col"); });
            var target = colEl.getAttribute("data-col") || colEl.getAttribute("data-seed-col");
            var from = order.indexOf(colDrag);
            var to = order.indexOf(target);
            if (from === -1 || to === -1 || from === to) { colDrag = null; return; }
            order.splice(from, 1);
            order.splice(to, 0, colDrag);
            colDrag = null;
            saveViewSettings(dbKey, view, { groupOrder: order });
            renderPage();
            toast("Column order saved.");
          });
        });
      }
      /* Drag a table column's right edge to resize it. Widths save into
         view.settings.colWidths on mouseup (one save per drag), so they
         survive a reload. A drag starts only after 3px of movement, so
         a plain click does nothing and a double-click resets the
         column. The first drag on a table measures the current rendered
         widths and switches it to fixed layout, so no column moves
         when the drag starts. */
      function bindColumnResize(dbKey, view) {
        var tables = [];
        Array.prototype.forEach.call(document.querySelectorAll("[data-col-resize]"), function (h) {
          var t = h.closest ? h.closest("table.db") : null;
          if (t && tables.indexOf(t) === -1) tables.push(t);
        });
        tables.forEach(function (table) {
          Array.prototype.forEach.call(table.querySelectorAll("[data-col-resize]"), function (handle) {
            handle.addEventListener("mousedown", function (e) { colResizeStart(e, dbKey, view, handle, table); });
            handle.addEventListener("dblclick", function (e) { colResizeReset(e, dbKey, view, handle); });
          });
        });
      }
      function colResizeColEl(table, colId) {
        var found = null;
        Array.prototype.forEach.call(table.querySelectorAll("colgroup col[data-col]"), function (col) {
          if (col.getAttribute("data-col") === colId) found = col;
        });
        return found;
      }
      function colResizeTotalWidth(table) {
        var total = 0;
        Array.prototype.forEach.call(table.querySelectorAll("colgroup col"), function (col) {
          total += parseInt(col.style.width, 10) || 0;
        });
        return total;
      }
      function colResizeEnsureColgroup(table, view) {
        /* Switch an auto-layout table to fixed layout using its current
           rendered widths, so starting a drag does not move any column.
           Returns the widths map the drag works on. */
        if (table.querySelector("colgroup")) return colWidths(view);
        var widths = Object.assign({}, colWidths(view));
        var ths = Array.prototype.slice.call(table.querySelectorAll("thead th")).filter(function (th) { return !th.classList.contains("th-add"); });
        var total = 96;
        var html = ths.map(function (th, i) {
          var handle = th.querySelector("[data-col-resize]");
          var id = handle ? handle.getAttribute("data-col-resize") : "";
          var w = widths[id] != null ? clampColWidth(widths[id], i) : Math.max(colWidthFloor(i), th.offsetWidth || colWidthFloor(i));
          widths[id] = w;
          total += w;
          return '<col data-col="' + esc(id) + '" style="width:' + w + 'px">';
        }).join("");
        var cg = document.createElement("colgroup");
        cg.innerHTML = html + '<col style="width:96px">';
        table.insertBefore(cg, table.firstChild);
        table.classList.add("db-resized");
        table.style.width = total + "px";
        return widths;
      }
      function colResizeStart(e, dbKey, view, handle, table) {
        if (e.button !== 0) return;
        e.preventDefault();
        e.stopPropagation();
        var colId = handle.getAttribute("data-col-resize");
        var th = handle.closest ? handle.closest("th") : null;
        var minW = th && th.cellIndex === 0 ? COL_WIDTH_MIN_FIRST : COL_WIDTH_MIN;
        var startX = e.clientX;
        var engaged = false, widths = null, colEl = null, startW = 0;
        function onMove(ev) {
          var dx = ev.clientX - startX;
          if (!engaged) {
            if (Math.abs(dx) < 3) return;
            engaged = true;
            handle.classList.add("dragging");
            document.body.style.userSelect = "none";
            document.body.style.cursor = "col-resize";
            widths = colResizeEnsureColgroup(table, view);
            colEl = colResizeColEl(table, colId);
            startW = widths[colId] != null ? widths[colId] : (th ? th.offsetWidth : minW);
          }
          var w = Math.max(minW, Math.min(COL_WIDTH_MAX, startW + dx));
          widths[colId] = w;
          if (colEl) colEl.style.width = w + "px";
          table.style.width = colResizeTotalWidth(table) + "px";
        }
        function onUp() {
          document.removeEventListener("mousemove", onMove);
          document.removeEventListener("mouseup", onUp);
          handle.classList.remove("dragging");
          document.body.style.userSelect = "";
          document.body.style.cursor = "";
          if (!engaged) return;
          saveViewSettings(dbKey, view, { colWidths: widths });
          toast("Column width saved.");
        }
        document.addEventListener("mousemove", onMove);
        document.addEventListener("mouseup", onUp);
      }
      function colResizeReset(e, dbKey, view, handle) {
        e.preventDefault();
        e.stopPropagation();
        var colId = handle.getAttribute("data-col-resize");
        var widths = colWidths(view);
        if (widths[colId] == null) return;
        delete widths[colId];
        saveViewSettings(dbKey, view, { colWidths: widths });
        toast("Column width reset.");
        renderPage();
      }
      function isAutoType(t) { return AUTO_TYPES.indexOf(t) !== -1; }
      function metaFor(dbKey, rowId) { var byDb = META[dbKey]; return byDb ? byDb[rowId] || null : null; }
      function autoValue(dbKey, col, rowId) {
        var m = metaFor(dbKey, rowId);
        if (!m) return "";
        if (col.type === "created_time") return m.createdAt || "";
        if (col.type === "created_by") return m.createdBy || "";
        if (col.type === "updated_time") return m.updatedAt || "";
        if (col.type === "updated_by") return m.updatedBy || "";
        return "";
      }
      /* Number/Money format and Date format live in the column options as
         "fmt:0" / "fmt:2" / "fmt:short" / "fmt:long". */
      function colFormat(col) {
        if (!col || !col.options) return null;
        for (var i = 0; i < col.options.length; i++) {
          var o = col.options[i];
          if (typeof o === "string" && o.indexOf("fmt:") === 0) return o.slice(4);
        }
        return null;
      }
      function fileNameOf(url) {
        var u = String(url || "").split("/").pop().split("?")[0];
        try { u = decodeURIComponent(u); } catch (e) { /* keep raw */ }
        return u || String(url || "");
      }
      function normalizeUrl(v) {
        var u = String(v || "").trim();
        if (!u) return "";
        if (/^[a-z][a-z0-9+.-]*:/i.test(u)) return u;
        return "https://" + u;
      }
      function personChip(name) {
        if (!name) return '<span class="rel-empty">No person</span>';
        var o = null;
        for (var i = 0; i < OWNERS.length; i++) if (OWNERS[i].name === name) { o = OWNERS[i]; break; }
        var color = o ? o.color : "#5a6068";
        return '<span class="person" title="' + esc(name) + '"><span class="avatar" style="background:' + color + '">' + initials(name) + '</span><span class="person-name">' + esc(name) + "</span></span>";
      }
      function tagList(value) {
        return String(value == null ? "" : value).split(",").map(function (t) { return t.trim(); }).filter(Boolean);
      }
      function tagChips(value) {
        var tags = tagList(value);
        if (!tags.length) return "";
        return '<span class="rel-chips">' + tags.map(function (t) {
          var c = statusColorFor(t);
          return '<span class="chip" style="background:' + c.bg + ";color:" + c.fg + '"><span class="dot"></span>' + esc(t) + "</span>";
        }).join("") + "</span>";
      }
      function fileThumb(value) {
        var first = String(value || "").split(",").map(function (x) { return x.trim(); }).filter(Boolean)[0];
        if (!first) return '<span class="rel-empty">No file</span>';
        var isImg = /\.(png|jpe?g|gif|webp|svg)(\?|$)/i.test(first);
        if (isImg) return '<span class="file-cell"><img class="file-thumb" src="' + esc(first) + '" alt="' + esc(fileNameOf(first)) + '"><span class="file-name" title="' + esc(fileNameOf(first)) + '">' + esc(fileNameOf(first)) + "</span></span>";
        return '<span class="file-cell"><span class="file-name" title="' + esc(fileNameOf(first)) + '">' + esc(fileNameOf(first)) + "</span></span>";
      }
      /* Group values for a record: one value for most types, one per tag for
         Multi-select (a record appears under each of its tags). */
      function groupValuesFor(value, col) {
        if (col && col.type === "tags") { var t = tagList(value); return t.length ? t : ["(No value)"]; }
        var v = value == null ? "" : String(value);
        return [v === "" ? "(No value)" : v];
      }
      var STATUS_PALETTE = ["#eef0f2|#5a6068", "#e3ecf5|#33597e", "#e6e0f2|#54448a", "#fdf0da|#8a6116", "#fbe3d3|#93501f", "#e0f0e4|#2e6b4f", "#f7e3e1|#9c3830", "#e4efe8|#2e6b4f"];
      function statusColorFor(value) {
        if (STAGE_COLORS[value]) return STAGE_COLORS[value];
        var h = 0; var s = String(value || "");
        for (var i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
        var p = STATUS_PALETTE[h % STATUS_PALETTE.length].split("|");
        return { bg: p[0], fg: p[1] };
      }
      function currentDbKey() {
        if (state.sub) return resolveDbKey(state.module, state.sub);
        if (state.module === "crm") return "crm:" + state.db;
        return state.module;
      }
      /* ---- Hash routing: #/module/page so pages are bookmarkable and
         the browser Back/Forward buttons work. Page level only; record
         panels do not get their own hash. ---- */
      var lastHash = "";
      var suppressHashChange = false;
      var hashPrimed = false;
      function hashForState() {
        if (state.page) return "#/" + state.page;
        if (state.websitePageId) return "#/website/editor/" + state.websitePageId;
        if (state.mapId) return "#/workflows/process-maps/" + state.mapId;
        if (state.workflowId) return "#/workflows/workflows/" + state.workflowId;
        if (state.module === "crm") return "#/crm/" + (state.sub || state.db);
        return state.sub ? "#/" + state.module + "/" + state.sub : "#/" + state.module;
      }
      function applyHash() {
        if (state.notFound) return; /* keep the bad hash visible so the user sees what failed */
        var h = hashForState();
        if (h === lastHash) return;
        lastHash = h;
        if (!hashPrimed) { hashPrimed = true; history.replaceState(null, "", h); return; }
        if (location.hash !== h) { suppressHashChange = true; location.hash = h; }
      }
      function stateFromHash() {
        var raw = (location.hash || "").replace(/^#\/?/, "");
        if (!raw) return false;
        var parts = raw.split("/");
        /* Utility pages have no module: #/account, #/settings, #/help,
           #/whats-new. */
        if (UTILITY_PAGES[parts[0]] && !parts[1]) {
          state.page = parts[0]; state.mapId = null; state.workflowId = null; state.websitePageId = null; state.notFound = null;
          return true;
        }
        state.page = null;
        state.workflowId = null;
        var m = moduleById(parts[0]);
        if (!m) { state.notFound = { hash: raw }; return true; }
        var mod = parts[0], page = parts[1];
        state.mapId = null;
        state.websitePageId = null;
        if (mod === "crm") {
          state.module = "crm"; state.selected = "crm"; state.sub = null;
          if (page === "deals" || page === "contacts" || page === "companies") { state.db = page; state.notFound = null; return true; }
          if (page) {
            var s = findSub("crm", page);
            if (s) { if (s.db) state.db = s.db; else state.sub = page; state.notFound = null; return true; }
            /* A page that exists but is switched off is not a dead link:
               keep the address and let renderPage fall back to the first
               page that is on. */
            var raw = rawSub("crm", page);
            if (raw && !subpageVisible(raw, "crm")) { state.sub = page; state.notFound = null; return true; }
          }
          if (!page) { state.db = "deals"; state.notFound = null; return true; }
          state.notFound = { hash: raw }; return true;
        }
        state.module = mod; state.selected = mod; state.sub = null;
        /* Website editor: #/website/editor/:pageId opens the Puck editor
           for one website:pages row. "editor" is not a sub-page, so this
           runs before the generic sub-page match below. */
        if (mod === "website" && page === "editor" && parts[2]) { state.websitePageId = parts[2]; state.notFound = null; return true; }
        if (page) {
          var s2 = findSub(mod, page);
          if (s2 && !s2.db) { state.sub = page; state.notFound = null; }
          else {
            var raw2 = rawSub(mod, page);
            if (raw2 && !subpageVisible(raw2, mod)) { state.sub = page; state.notFound = null; }
            else { state.notFound = { hash: raw }; return true; }
          }
        } else {
          state.notFound = null;
        }
        if (mod === "workflows" && page === "process-maps" && parts[2]) state.mapId = parts[2];
        /* Full-page workflow builder: #/workflows/workflows/:id opens
           the workflow itself, not the table and not its tree. */
        if (mod === "workflows" && page === "workflows" && parts[2]) state.workflowId = parts[2];
        return true;
      }
      /* Base column metadata for the three live CRM databases. */
      function crmColMeta(dbKey) {
        if (dbKey === "crm:deals") return [
          { id: "name", label: "Deal", type: "title" },
          { id: "company", label: "Company", type: "relation", target: "crm:companies" },
          { id: "contact", label: "Contact", type: "relation", target: "crm:contacts" },
          { id: "stage", label: "Stage", type: "status", options: STAGES.slice() },
          { id: "value", label: "Value", type: "money" },
          { id: "next", label: "Next step", type: "date" },
          { id: "cover", label: "Cover", type: "file" },
          { id: "owner", label: "Owner", type: "person" },
          /* MULTI-ENTITY (Part 3): Entity is the hard boundary; Location,
             Department and Project are tags inside the entity. */
          { id: "entity", label: "Entity", type: "status", options: ["Entity 1", "Entity 2", "Entity 5"] },
          { id: "location", label: "Location", type: "status", options: ["Fort Mill", "Remote"] },
          { id: "department", label: "Department", type: "status", options: ["Sales", "Delivery/Operations", "Admin"] },
          { id: "project", label: "Project", type: "text" }
        ];
        if (dbKey === "crm:contacts") return [
          { id: "name", label: "Name", type: "title" },
          { id: "company", label: "Company", type: "relation", target: "crm:companies" },
          { id: "dealsRel", label: "Deals", type: "relation", target: "crm:deals" },
          { id: "status", label: "Status", type: "status", options: ["Lead", "Active", "Customer", "Dormant"] },
          { id: "email", label: "Email", type: "email" },
          { id: "follow", label: "Follow up", type: "date" },
          { id: "owner", label: "Owner", type: "person" },
          /* MULTI-ENTITY (Part 3) */
          { id: "entity", label: "Entity", type: "status", options: ["Entity 1", "Entity 2", "Entity 5"] },
          { id: "location", label: "Location", type: "status", options: ["Fort Mill", "Remote"] },
          { id: "department", label: "Department", type: "status", options: ["Sales", "Delivery/Operations", "Admin"] }
        ];
        return [
          { id: "name", label: "Company", type: "title" },
          { id: "contactsRel", label: "Contacts", type: "relation", target: "crm:contacts" },
          { id: "dealsRel", label: "Deals", type: "relation", target: "crm:deals" },
          { id: "industry", label: "Industry", type: "text" },
          { id: "type", label: "Type", type: "status", options: ["Client", "Prospect", "Supplier", "Partner", "Own business"] },
          { id: "review", label: "Review on", type: "date" },
          { id: "address", label: "Address", type: "place" },
          { id: "owner", label: "Owner", type: "person" },
          /* MULTI-ENTITY (Part 3) */
          { id: "entity", label: "Entity", type: "status", options: ["Entity 1", "Entity 2", "Entity 5"] },
          { id: "location", label: "Location", type: "status", options: ["Fort Mill", "Remote"] },
          { id: "department", label: "Department", type: "status", options: ["Sales", "Delivery/Operations", "Admin"] }
        ];
      }
      function schemaFor(dbKey) {
        if (dbKey === "crm:deals" || dbKey === "crm:contacts" || dbKey === "crm:companies") {
          var base = crmColMeta(dbKey);
          var customs = CUSTOM_COLS[dbKey] || [];
          var overrides = {};
          var extra = [];
          customs.forEach(function (c) {
            var isBase = base.some(function (b) { return b.id === c.id; });
            if (isBase) overrides[c.id] = c;
            else extra.push({ id: c.id, label: c.label, type: c.type, options: c.options, target: c.target, multi: c.multi, custom: true });
          });
          var all = base.concat(extra);
          /* Live profitability columns (feature f22) on the companies
             table: computed from jobs, time, expenses and invoices on
             every read, never stored. */
          if (dbKey === "crm:companies") all = all.concat(PROFIT_JOB_COLS);
          var labels = COL_LABELS[dbKey] || {};
          return all.map(function (c) {
            var ov = overrides[c.id];
            var n = { id: c.id, label: labels[c.id] || (ov ? ov.label : c.label), type: ov ? ov.type : c.type, options: ov ? ov.options : c.options, custom: !!c.custom };
            if (c.computed) { n.computed = true; n.profitKey = c.profitKey; }
            if (c.multi || (ov && ov.multi)) n.multi = true;
            if (n.type === "relation") {
              var tgt = (ov && ov.target) || c.target || (ov && ov.options && ov.options[0]) || (c.options && c.options[0]);
              if (tgt) n.target = tgt;
            }
            return n;
          });
        }
        var parts = dbKey.split(":");
        var sd = seedDb(parts[0], parts[1]);
        if (!sd) return [];
        var slabels = COL_LABELS[dbKey] || {};
        var customs = CUSTOM_COLS[dbKey] || [];
        var overrides = {};
        var extraCols = [];
        customs.forEach(function (c) {
          var isBase = /^c\d+$/.test(c.id) && Number(c.id.slice(1)) < sd.cols.length;
          if (isBase) overrides[c.id] = c;
          else extraCols.push(c);
        });
        function seedTypeFor(t) {
          if (t === "status" || t === "select") return "chip";
          if (t === "money") return "money";
          if (t === "number") return "number";
          if (t === "date") return "date";
          if (t === "file") return "file";
          if (t === "place") return "place";
          return "";
        }
        var sbase = sd.cols.map(function (c, i) {
          var t = c[1] === "chip" ? "status" : (c[1] === "select" ? "select" : (c[1] === "tags" ? "tags" : (c[1] === "money" ? "money" : (c[1] === "number" ? "number" : (c[1] === "date" ? "date" : (c[1] === "file" ? "file" : (c[1] === "place" ? "place" : (c[1] === "checkbox" ? "checkbox" : "text"))))))));
          var ov = overrides["c" + i];
          var type = i === 0 ? "title" : (ov ? ov.type : t);
          var n = { id: "c" + i, label: slabels["c" + i] || (ov ? ov.label : c[0]), type: type, seedIdx: i, dbKey: dbKey, seedType: i === 0 ? "" : (ov ? seedTypeFor(ov.type) : (c[1] || "")) };
          if (ov && ov.options) n.options = ov.options;
          if (type === "relation") {
            var rt = (ov && ov.target) || (n.options && n.options[0]);
            if (rt) n.target = rt;
          }
          return n;
        });
        var sextra = extraCols.map(function (c) {
          var n = { id: c.id, label: slabels[c.id] || c.label, type: c.type, options: c.options, custom: true, dbKey: dbKey, seedType: seedTypeFor(c.type) };
          if (c.type === "relation") { var rt2 = c.target || (c.options && c.options[0]); if (rt2) n.target = rt2; }
          if (c.multi) n.multi = true;
          return n;
        });
        /* Live profitability columns (feature f22) on the jobs table:
           computed from jobs, time, expenses and invoices on every read,
           never stored. */
        return dbKey === "projects:jobs" ? sbase.concat(sextra, PROFIT_JOB_COLS) : sbase.concat(sextra);
      }
      function colById(dbKey, colId) {
        var s = schemaFor(dbKey);
        for (var i = 0; i < s.length; i++) if (s[i].id === colId) return s[i];
        return null;
      }
      function visibleSchema(dbKey) {
        var hidden = HIDDEN_COLS[dbKey] || [];
        return schemaFor(dbKey).filter(function (c) { return hidden.indexOf(c.id) === -1; });
      }
      function ensureViews(dbKey) {
        if (VIEW_STORE[dbKey]) return VIEW_STORE[dbKey];
        var schema = schemaFor(dbKey);
        var views = [{ id: "v-table", name: "Table", type: "table" }];
        var st = schema.filter(function (c) { return c.type === "status"; })[0];
        var dt = schema.filter(function (c) { return c.type === "date"; })[0];
        if (st) views.push({ id: "v-board", name: "Board", type: "board", groupBy: st.id });
        if (dt) views.push({ id: "v-cal", name: "Calendar", type: "calendar", dateBy: dt.id });
        VIEW_STORE[dbKey] = views;
        ACTIVE_VIEW[dbKey] = "v-table";
        return views;
      }
      function activeView(dbKey) {
        var views = ensureViews(dbKey);
        var id = ACTIVE_VIEW[dbKey];
        for (var i = 0; i < views.length; i++) if (views[i].id === id) return views[i];
        ACTIVE_VIEW[dbKey] = views[0].id;
        return views[0];
      }
      function recordValueForCol(dbKey, rec, col) {
        /* Live profitability column (feature f22): computed from jobs,
           time, expenses and invoices, in the company's own entity. */
        if (col.computed) return String(profitClientValue(rec.id, col.profitKey));
        /* CRM record object */
        if (col.id === "company") return rec.company || "";
        if (col.id === "contact") return rec.contact || "";
        if (col.id === "dealsRel" || col.id === "contactsRel") return "";
        if (col.id === "owner") { var o = OWNERS[rec.owner]; return o ? o.name : ""; }
        if (isAutoType(col.type)) return autoValue(dbKey, col, rec.id);
        if (col.type === "checkbox") return rec[col.id] === true || rec[col.id] === "true" ? "Yes" : "No";
        if (col.type === "file") return fileNameOf(rec[col.id]);
        var v = rec[col.id];
        return v == null ? "" : String(v);
      }
      function seedCellRaw(row, col) { return row[(col.seedIdx || 0) + 1]; }
      function seedCustomValue(dbKey, colId, rowId) {
        var byCol = SEED_CUSTOM_VALUES[dbKey]; if (!byCol) return "";
        var byRow = byCol[colId]; if (!byRow) return "";
        var v = byRow[rowId];
        return v == null ? "" : v;
      }
      function setSeedCustomValue(dbKey, colId, rowId, value) {
        var byCol = (SEED_CUSTOM_VALUES[dbKey] = SEED_CUSTOM_VALUES[dbKey] || {});
        (byCol[colId] = byCol[colId] || {})[rowId] = value;
      }
      function seedValueForCol(row, col) {
        /* Live profitability column (feature f22): computed from jobs,
           time, expenses and invoices, in the job's own entity. */
        if (col.computed) return String(profitJobValue(row[0], col.profitKey));
        if (col.custom) {
          if (isAutoType(col.type)) return autoValue(col.dbKey, col, row[0]);
          if (col.type === "checkbox") { var cv = seedCustomValue(col.dbKey, col.id, row[0]); return cv === true || cv === "true" ? "Yes" : "No"; }
          if (col.type === "file") return fileNameOf(seedCustomValue(col.dbKey, col.id, row[0]));
          return String(seedCustomValue(col.dbKey, col.id, row[0]));
        }
        var cell = seedCellRaw(row, col);
        if (cell == null) return "";
        var derived = q2cDerivedStatusFor(col.dbKey, row, col);
        if (derived != null) return derived;
        var rel = parseRel(cell);
        if (rel) return cellText(cell);
        if (col.seedType === "file") return fileNameOf(cell);
        return String(cell);
      }
      function renderSeedCellForCol(sd, col, row) {
        /* Live profitability column (feature f22): computed, never stored. */
        if (col.computed) {
          var pv = profitJobValue(row[0], col.profitKey);
          if (col.type === "money") return '<span class="money">' + moneyFmt(pv) + "</span>";
          return esc(String(pv));
        }
        if (col.custom) return renderSeedCustomCell(sd, col, row);
        var cell = row[col.seedIdx + 1];
        /* Base checkbox column (onboarding task Done, rank 20): a real
           checkbox that saves the cell itself, not a custom value. The
           seed index rides along so the change handler knows the column. */
        if (sd.cols[col.seedIdx][1] === "checkbox") return checkboxCell(col.dbKey, col, row[0], cell === true || cell === "true", col.seedIdx);
        /* Quotes and invoices show Expired / Overdue once their date has
           passed while they are still open. */
        var derived = q2cDerivedStatusFor(col.dbKey, row, col);
        if (derived != null) cell = derived;
        return renderSeedCell(sd.cols[col.seedIdx], cell, rowIsDone(sd, row));
      }
      function renderSeedCustomCell(sd, col, row) {
        var dbKey = col.dbKey;
        var v = seedCustomValue(dbKey, col.id, row[0]);
        if (isAutoType(col.type)) return esc(autoValue(dbKey, col, row[0]));
        if (col.type === "tags") return tagChips(v);
        if (col.type === "select" || col.type === "status") {
          if (v === "" || v == null) return '<span class="rel-empty">No value</span>';
          return chipFor(null, String(v), optColor(col.options, String(v)));
        }
        if (col.type === "relation") return renderSeedCell([col.label, ""], v, false);
        if (col.type === "map") {
          if (!v) return '<span class="rel-empty">No process tree</span>';
          /* The name rides in .rel-name like every other relation chip: a
             long map title ellipsizes inside the chip instead of overflowing
             its box and covering the row buttons beside it. */
          return '<button type="button" class="rel-chip" data-map-open="' + esc(String(v)) + '" title="' + esc(mapTitle(String(v))) + '"><span class="rel-name">' + esc(mapTitle(String(v))) + "</span></button>";
        }
        if (col.type === "file") return fileThumb(v);
        if (col.type === "checkbox") return checkboxCell(dbKey, col, row[0], v === true || v === "true");
        if (col.type === "url") return v ? '<a class="cell-link" href="' + esc(normalizeUrl(v)) + '" target="_blank" rel="noopener">' + esc(v) + "</a>" : "";
        if (col.type === "email") return v ? '<a class="cell-link" href="mailto:' + esc(v) + '">' + esc(v) + "</a>" : "";
        if (col.type === "phone") return v ? '<a class="cell-link" href="tel:' + esc(String(v).replace(/[^0-9+]/g, "")) + '">' + esc(v) + "</a>" : "";
        if (col.type === "person") return personChip(String(v || ""));
        if (col.type === "date") return dateCell(String(v || ""), { deadline: isDeadlineLabel(col.label), done: rowIsDone(sd, row), format: colFormat(col) });
        if (col.type === "money") return '<span class="money">' + moneyFmt(v, colFormat(col)) + "</span>";
        if (col.type === "number") return numberFmt(v, colFormat(col));
        if (col.type === "place") return esc(v == null ? "" : String(v));
        return esc(v == null ? "" : String(v));
      }
      function checkboxCell(dbKey, col, rowId, checked, seedIdx) {
        return '<input type="checkbox" class="cell-check" data-check-db="' + esc(dbKey) + '" data-check-col="' + esc(col.id) + '" data-check-row="' + esc(rowId) + '"' + (seedIdx != null ? ' data-check-seed-idx="' + seedIdx + '"' : "") + (checked ? " checked" : "") + (canEditDb(dbKey) ? "" : " disabled") + ' aria-label="Toggle ' + esc(col.label) + '">';
      }
      function matchFilter(value, op, fv) {
        var v = String(value == null ? "" : value).toLowerCase();
        var f = String(fv == null ? "" : fv).toLowerCase();
        if (op === "is") return v === f;
        if (op === "is_not") return v !== f;
        if (op === "contains") return v.indexOf(f) !== -1;
        if (op === "not_contains") return v.indexOf(f) === -1;
        if (op === "is_empty") return v === "";
        if (op === "is_not_empty") return v !== "";
        if (op === "before") return String(value) < String(fv);
        if (op === "after") return String(value) > String(fv);
        return true;
      }
      function applyFilters(dbKey, items, valueFn) {
        var fs = FILTERS[dbKey] || [];
        if (!fs.length) return items;
        return items.filter(function (item) {
          return fs.every(function (f) {
            var col = colById(dbKey, f.colId);
            if (!col) return true;
            return matchFilter(valueFn(item, col), f.op, f.value);
          });
        });
      }

      /* ================= Helpers ================= */
      function $(id) { return document.getElementById(id); }
      function esc(s) {
        return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
          return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
        });
      }
      function money(n) { return "$" + Number(n || 0).toLocaleString("en-US"); }
      function initials(name) {
        return name.replace(/^(Dr\.)\s+/, "").split(/\s+/).slice(0, 2).map(function (w) { return w[0]; }).join("").toUpperCase();
      }
      function fmtDate(iso, format) {
        if (!iso) return "No date";
        var p = String(iso).split("-");
        if (p.length < 3 || isNaN(Number(p[0]))) return String(iso);
        var d = new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]));
        if (format === "long") return d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
        return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
      }
      function moneyFmt(n, fmt) {
        var v = Number(n || 0);
        var dec = fmt === "2" ? 2 : 0;
        return "$" + v.toLocaleString("en-US", { minimumFractionDigits: dec, maximumFractionDigits: dec });
      }
      function numberFmt(v, fmt) {
        var n = Number(v);
        if (v == null || v === "" || isNaN(n)) return esc(v == null ? "" : String(v));
        var dec = fmt === "2" ? 2 : 0;
        return n.toLocaleString("en-US", { minimumFractionDigits: dec, maximumFractionDigits: dec });
      }
      function textOn(hex) {
        var h = String(hex || "").replace("#", "");
        if (h.length !== 6) return "#37352f";
        var r = parseInt(h.slice(0, 2), 16), g = parseInt(h.slice(2, 4), 16), b = parseInt(h.slice(4, 6), 16);
        var lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
        return lum < 0.6 ? "#ffffff" : "#37352f";
      }
      function isDeadlineLabel(label) {
        var l = String(label || "").toLowerCase();
        for (var i = 0; i < DEADLINE_WORDS.length; i++) if (l.indexOf(DEADLINE_WORDS[i]) !== -1) return true;
        return false;
      }
      function isDoneValue(v) { return DONE_WORDS.indexOf(String(v || "").toLowerCase()) !== -1; }
      function chipFor(db, value, colorOverride) {
        /* An empty value renders no pill at all: a chip with no text is
           just a bare dot. Every caller that wants a "No value" label
           renders that text itself instead of calling chipFor. */
        if (value == null || String(value).trim() === "") return "";
        var c = statusColorFor(value);
        var bg = c ? c.bg : "var(--chip-bg)", fg = c ? c.fg : "var(--text-soft)";
        if (colorOverride) { bg = colorOverride; fg = textOn(colorOverride); }
        if (window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches && c) {
          bg = "var(--chip-bg)"; fg = "var(--text)";
        }
        return '<span class="chip" style="background:' + bg + ';color:' + fg + '" title="' + esc(value) + '"><span class="dot"></span><span class="chip-text">' + esc(value) + "</span></span>";
      }
      /* Board column head for one group value. A group of records with no
         value gets a plain "No value" label, not a pill: the column still
         needs a readable head (and its count and drag handle), but a pill
         would imply a real value, and an empty pill would be a bare dot. */
      function boardGroupHead(db, g) {
        if (g === "(No value)") return '<span class="rel-empty">No value</span>';
        return chipFor(db, g);
      }
      function avatarFor(ownerIdx) {
        var o = OWNERS[ownerIdx] || OWNERS[0];
        return '<span class="person" title="' + esc(o.name) + '"><span class="avatar" style="background:' + o.color + '">' + initials(o.name) + '</span><span class="person-name">' + esc(o.name) + "</span></span>";
      }
      function toast(msg) {
        var t = $("toast"); t.textContent = msg; t.classList.add("show");
        clearTimeout(t._h); t._h = setTimeout(function () { t.classList.remove("show"); }, 2400);
      }
      function db() { var d = DBS[state.db]; d.id = state.db; return d; }
      /* ---------- Relation helpers: Notion-style links between databases ---------- */
      function findRec(dbKey, id) {
        if (!id || !DBS[dbKey]) return null;
        return DBS[dbKey].records.filter(function (x) { return x.id === id; })[0] || null;
      }
      function relIcon(dbKey) {
        var name = dbKey === "companies" ? "companies" : (dbKey === "contacts" ? "contacts" : "deals");
        return '<span class="rel-ic">' + (ICONS[name] || ICONS.table).replace('width="20" height="20"', 'width="13" height="13"') + "</span>";
      }
      function relChip(dbKey, rec, fallbackName) {
        /* Never crash on a missing target database: a relation column
           without a target, or a deleted record, shows "No link". */
        var d = DBS[dbKey];
        if (!d) {
          if (!fallbackName) return '<span class="rel-empty">No link</span>';
          return '<span class="rel-chip rel-chip-plain"><span class="rel-name">' + esc(fallbackName) + "</span></span>";
        }
        if (!rec) {
          if (!fallbackName) return '<span class="rel-empty">No link</span>';
          return '<span class="rel-chip rel-chip-plain">' + relIcon(dbKey) + '<span class="rel-name">' + esc(fallbackName) + "</span></span>";
        }
        return '<button type="button" class="rel-chip" data-rel="' + dbKey + ":" + rec.id + '" title="Open ' + esc(d.kind) + ": " + esc(rec.name) + '">' + relIcon(dbKey) + '<span class="rel-name">' + esc(rec.name) + "</span></button>";
      }
      function relChipList(dbKey, list) {
        if (!list || !list.length) return '<span class="rel-empty">None linked yet</span>';
        return '<span class="rel-chips">' + list.map(function (r) { return relChip(dbKey, r); }).join("") + "</span>";
      }
      function dealsForCompany(companyId) { return DBS.deals.records.filter(function (r) { return r.companyId === companyId; }); }
      function contactsForCompany(companyId) { return DBS.contacts.records.filter(function (r) { return r.companyId === companyId; }); }
      function dealsForContact(contactId) { return DBS.deals.records.filter(function (r) { return r.contactId === contactId; }); }
      /* Relation chips navigate: switch the main view to the linked record's
         own database page, then open that record's detail panel on it. */
      function openLinked(dbKey, id) {
        if (!findRec(dbKey, id)) return;
        state.notFound = null;
        state.page = null;
        state.module = "crm";
        state.selected = "crm";
        state.sub = null;
        if (state.db !== dbKey) {
          state.db = dbKey;
          state.groupFilter = "all";
          state.query = "";
        }
        closeSidebarMobile();
        renderPage();
        openRecordIn(dbKey, id);
      }
      function bindRelChips(root) {
        Array.prototype.forEach.call(root.querySelectorAll("[data-rel]"), function (el) {
          el.addEventListener("click", function (e) {
            e.stopPropagation();
            var parts = el.getAttribute("data-rel").split(":");
            openLinked(parts[0], parts[1]);
          });
        });
      }
      function visibleRecords() {
        var d = db(), q = state.query.trim().toLowerCase();
        var dbKey = currentDbKey();
        var rows = d.records.filter(function (r) {
          /* MULTI-ENTITY (Part 3): CRM lists show only the active
             entity's records (see crmRecordVisible). */
          if (!crmRecordVisible(d.id, r)) return false;
          if (state.groupFilter !== "all" && r[d.groupProp] !== state.groupFilter) return false;
          if (!q) return true;
          return Object.keys(r).some(function (k) {
            return typeof r[k] === "string" && r[k].toLowerCase().indexOf(q) !== -1;
          }) || (r.value && String(r.value).indexOf(q) !== -1);
        });
        rows = applyFilters(dbKey, rows, function (r, col) { return recordValueForCol(dbKey, r, col); });
        rows.sort(function (a, b) {
          if (state.sort === "name") return a.name.localeCompare(b.name);
          if (state.sort === "value" && d.id === "deals") return (b.value || 0) - (a.value || 0);
          var da = a[d.dateProp] || "9999", dbv = b[d.dateProp] || "9999";
          return da < dbv ? -1 : da > dbv ? 1 : 0;
        });
        return rows;
      }

      /* ================= Sidebar ================= */
      function moduleById(id) { return MODULES.filter(function (x) { return x.id === id; })[0] || VIRTUAL_MODULES[id] || null; }
      /* SIDEBAR CONSOLIDATION: Research, BPIC and Meetings are no longer
         top-level modules in seed-data/modules.json (12 remain), but their
         pages still live in subpages.json under those keys, so every
         existing hash route (#/bpic/companies, #/research/features,
         #/meetings/meetings) and deep link keeps working. They surface
         as virtual groups instead: BPIC (with Research nested under it)
         appears in the rail only while Entity 2 is active, and Meetings
         nests under Library at the bottom of the sidebar. moduleById
         falls back to these definitions so crumbs, overviews and the
         hidden-page guard keep working for them. */
      var VIRTUAL_MODULES = {
        bpic: { id: "bpic", icon: "target", label: "BPIC", desc: "Business Process Improvement Consultant, the example business: prospects, outreach, content, and offers migrated from Notion." },
        mbp: { id: "mbp", icon: "target", label: "MBP", desc: "Murphy Bed Plans, the $100 DIY Murphy bed plan business: plans, orders, affiliates, content, inspiration rooms, and blog." },
        research: { id: "research", icon: "search", label: "Research", desc: "Competitor research and the Actus module list, kept in the same databases as everything else." },
        meetings: { id: "meetings", icon: "mic", label: "Meetings", desc: "Meeting notes and transcription, recorded in the browser and saved to the meeting record." },
        library: { id: "library", icon: "folder", label: "Library", desc: "Meetings, recordings, and transcripts, saved to the meeting record." }
      };
      function slugify(label) { return label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, ""); }
      /* Sidebar counts show the active entity's records, not the whole
         database: a CRM count filters by crmRecordVisible, a seeded
         count by seedRowVisible. The all-databases count is a count of
         databases, not records, so it never changes with the entity. */
      function crmVisibleCount(dbName) {
        var d = DBS[dbName];
        if (!d) return 0;
        return d.records.filter(function (r) { return crmRecordVisible(dbName, r); }).length;
      }
      function seedVisibleCount(moduleId, key) {
        var s = seedDb(moduleId, key);
        if (!s) return 0;
        var dbKey = resolveDbKey(moduleId, key);
        return s.rows.filter(function (row) { return seedRowVisible(dbKey, row); }).length;
      }
      /* ================= Admin Modules tab (feature f18) =================
         Which modules are on is data, not code. research:modules carries a
         Category column (the sidebar category id) and an Enabled column
         ("On" / "Off", default On). subpages.json tags every page in the
         12 sidebar modules with the research module that owns it
         ("module": "mXX"); the Research pages have no tag and follow the
         BPIC workspace switch, and the BPIC pages have no tag either and
         are governed by that same switch (researchModuleEnabled("bpic")),
         nested under the BPIC group while Entity 2 is active. A page
         shows only when its research module is on; a
         sidebar module shows only while at least one of its pages is on.
         Turning a module off hides its pages from the sidebar and from All
         databases. Its data stays in the database untouched and comes back
         the moment the module is switched on again. The one module whose
         category is the old "meetings" group (m97, Meetings) is shown in
         the Modules tab under Library, where its pages now live. */
      var MODULE_CATEGORIES = ["crm", "sales", "accounting", "purchasing", "reporting", "users", "projects", "hr", "workflows", "databases", "integrations", "marketing"];
      function researchModulesDb() { return SEED["research:modules"] || null; }
      /* Column indexes in research:modules, found by label so a column
         reorder does not break the tab. */
      function researchModuleCols() {
        var sd = researchModulesDb();
        var out = { category: -1, enabled: -1 };
        if (!sd) return out;
        sd.cols.forEach(function (c, i) {
          if (c[0] === "Category") out.category = i;
          if (c[0] === "Enabled") out.enabled = i;
        });
        return out;
      }
      function researchModuleById(id) {
        var sd = researchModulesDb();
        if (!sd) return null;
        return sd.rows.filter(function (r) { return r[0] === id; })[0] || null;
      }
      /* On unless the Enabled cell says Off. A missing row or column means
         on, so a module that has no row yet is never hidden by accident. */
      function researchModuleEnabled(id) {
        var row = researchModuleById(id);
        if (!row) return true;
        var idx = researchModuleCols().enabled;
        if (idx < 0) return true;
        var v = row[idx + 1];
        return v == null || v === "" ? true : String(v) !== "Off";
      }
      function researchModuleCategory(id) {
        var row = researchModuleById(id);
        if (!row) return "";
        var idx = researchModuleCols().category;
        if (idx < 0) return "";
        return String(row[idx + 1] || "");
      }
      /* The research modules that own at least one page, from
         subpages.json. The rest (NPS, plugin system, accessibility tools)
         have no page yet; their toggle records a preference for when the
         page exists. */
      function modulesWithPages() {
        var set = {};
        Object.keys(SUBPAGES).forEach(function (modId) {
          (SUBPAGES[modId] || []).forEach(function (s) { if (s.module) set[s.module] = true; });
        });
        return set;
      }
      /* ================= Sidebar customization (feature f71) ================
         A second visibility layer on top of the Admin Modules tab, per
         user AND per entity. users:sidebar-customization carries User,
         Entity, Tab and Visible ("On" / "Off") columns; a tab with no row
         for this user and entity is shown, so the default is all on and a
         reseed (which wipes the rows) restores every tab. Tab keys use the
         same shape as the sidebar itself: "module:<id>" for a whole
         module, "<module>:<sub-key>" for a sub-tab (the dbKey shape the
         sidebar renders from), and "side:library" / "side:mytasks" for
         the bottom items. "side:account" is never listed and never
         hidden: the toggles live on the Account page. A tab hidden here
         stays hidden even when its module is on globally, and a module
         switched off in Settings, Modules stays hidden no matter what
         this layer says: subpageVisible still runs first. */
      var SIDEBAR_CUSTOM_DB = "users:sidebar-customization";
      function customizationDb() { return SEED[SIDEBAR_CUSTOM_DB] || null; }
      /* Column indexes in users:sidebar-customization, found by label so
         a column reorder does not break the tab. */
      function customizationCols() {
        var sd = customizationDb();
        var out = { user: -1, entity: -1, tab: -1, visible: -1 };
        if (!sd) return out;
        sd.cols.forEach(function (c, i) {
          if (c[0] === "User") out.user = i;
          if (c[0] === "Entity") out.entity = i;
          if (c[0] === "Tab") out.tab = i;
          if (c[0] === "Visible") out.visible = i;
        });
        return out;
      }
      function customizationRow(user, entity, tabKey) {
        var sd = customizationDb();
        if (!sd) return null;
        var cols = customizationCols();
        if (cols.user < 0 || cols.entity < 0 || cols.tab < 0) return null;
        return sd.rows.filter(function (r) {
          return r[cols.user + 1] === user && r[cols.entity + 1] === entity && r[cols.tab + 1] === tabKey;
        })[0] || null;
      }
      /* On unless a row for this user and entity says Off. A missing row
         or database means on, so a tab is never hidden by accident. */
      function sidebarTabVisible(tabKey) {
        var row = customizationRow(effectiveUserName(), state.activeEntity, tabKey);
        if (!row) return true;
        var idx = customizationCols().visible;
        if (idx < 0) return true;
        var v = row[idx + 1];
        return v == null || v === "" ? true : String(v) !== "Off";
      }
      /* The stable key for one sub-page entry from subpages.json, the
         same key subList derives when it renders the sidebar. */
      function customizationSubKey(moduleId, s) {
        return moduleId + ":" + (s.db || s.key || slugify(s.label));
      }
      function setSidebarTabVisible(tabKey, on) {
        if (isPreviewing()) return; /* VIEW AS (f73): a preview never writes */
        var user = currentUserName();
        var entity = state.activeEntity;
        var sd = customizationDb();
        if (!sd) return;
        var cols = customizationCols();
        if (cols.visible < 0) return;
        var row = customizationRow(user, entity, tabKey);
        var value = on ? "On" : "Off";
        if (row) {
          row[cols.visible + 1] = value;
          api.saveSeedCell(SIDEBAR_CUSTOM_DB, row[0], cols.visible, value);
        } else {
          var id = "sc-" + slugify(user) + "-" + slugify(entity) + "-" + slugify(tabKey);
          var cells = [id, user, entity, tabKey, value];
          sd.rows.push(cells);
          api.createSeedRowWith(SIDEBAR_CUSTOM_DB, id, cells);
        }
        renderPage();
      }
      /* The full customization list, built from the same sources the
         sidebar renders from (MODULES for the rail order, SUBPAGES for
         the pages under each module, DBS for the CRM page labels), so it
         stays in sync with the sidebar structure instead of a hardcoded
         copy. User-added databases join SUBPAGES at load and appear here
         like any other page. */
      function customizationList() {
        var groups = MODULES.map(function (m) {
          var subs = (SUBPAGES[m.id] || []).map(function (s) {
            var label = s.db && DBS[s.db] ? DBS[s.db].label : s.label;
            return { key: customizationSubKey(m.id, s), label: label, globalOn: subpageVisible(s) };
          });
          return { moduleId: m.id, label: m.label, key: "module:" + m.id, subs: subs };
        });
        return {
          groups: groups,
          bottom: [
            { key: "side:library", label: "Library" },
            { key: "side:mytasks", label: "My Tasks" }
          ]
        };
      }
      /* A page shows only when its research module is on (global layer)
         AND the current role may view it (role layer). A page with no
         research module (Research, BPIC) is governed by the role layer
         alone. moduleId is the sidebar category the entry sits under;
         when a caller does not know it, it is found from SUBPAGES. */
      function subpageVisible(sub, moduleId) {
        if (!sub) return false;
        var mid = moduleId;
        if (!mid) {
          Object.keys(SUBPAGES).forEach(function (m) {
            (SUBPAGES[m] || []).forEach(function (e) { if (e === sub) mid = m; });
          });
        }
        /* BPIC WORKSPACE SWITCH (Stream B): the BPIC group, and Research
           which nests under it, follow the BPIC switch in Settings,
           Modules. A missing research:modules row means On
           (researchModuleEnabled defaults it), so the workspace shows
           until an admin switches it off. MBP WORKSPACE SWITCH: the MBP
           group follows its own switch the same way. */
        if ((mid === "bpic" || mid === "research") && !researchModuleEnabled("bpic")) return false;
        if (mid === "mbp" && !researchModuleEnabled("mbp")) return false;
        if (sub.module && !researchModuleEnabled(sub.module)) return false;
        if (!mid) return true;
        var subKey = sub.db || sub.key || slugify(sub.label || "");
        return roleCanView(currentUserRole(effectiveUserName()), mid + ":" + subKey);
      }
      /* The raw subpage entry, including hidden pages. Used to tell a
         hidden page (redirect to its module) apart from a page that never
         existed (the "does not exist" page). */
      function rawSub(moduleId, key) {
        var entries = SUBPAGES[moduleId] || [];
        for (var i = 0; i < entries.length; i++) {
          var s = entries[i];
          var k = s.db || s.key || slugify(s.label);
          if (k === key) return s;
        }
        return null;
      }
      /* Whether a seeded database belongs to a page that is currently
         shown. A database with no page in subpages.json (one the user
         added) is always shown. */
      function seedDbVisible(moduleId, key) {
        var raw = rawSub(moduleId, key);
        if (!raw) return true;
        return subpageVisible(raw, moduleId);
      }
      /* ================= Role permissions (feature f72) =================
         Per-role View / Edit per tab and sub-tab, stored in the seeded
         database users:role-tab-permissions as one compact JSON row per
         role (Role, Permissions JSON, Notes). The tab list is derived
         from SUBPAGES, the same source the sidebar renders from, so the
         matrix stays in sync with the sidebar. Layering: role
         permissions are the CEILING for a role; the global Admin Modules
         layer (researchModuleEnabled) still hides a module regardless of
         role, and the per-user-per-entity customization layer (built
         separately) hides tabs within this ceiling for one user's menu.
         Defaults match today's Access column: Admin and Finance full
         view+edit everywhere; Manager and Field lead view+edit on all
         modules; Staff and Showroom view+edit only on their assigned
         modules (CRM, Projects, Workflows, Meetings, Databases) and
         view-only elsewhere; Viewer and Contractor view-only everywhere.
         A role with no stored row, or a tab missing from its JSON, falls
         back to these defaults, so a new role or a new tab is never
         hidden or editable by accident. */
      var ROLE_PERMS_DB = "users:role-tab-permissions";
      var ROLE_ASSIGNED_EDIT = ["crm", "projects", "workflows", "meetings", "databases"];
      var ROLE_PERMS_CACHE = {};
      var ROLE_TAB_KEYS = null;
      function roleTabKeys() {
        if (ROLE_TAB_KEYS) return ROLE_TAB_KEYS;
        var keys = [];
        Object.keys(SUBPAGES).forEach(function (modId) {
          keys.push({ module: modId, key: modId, label: (moduleById(modId) || {}).label || modId, isModule: true });
          (SUBPAGES[modId] || []).forEach(function (e) {
            var k = e.db || e.key || slugify(e.label || "");
            keys.push({ module: modId, key: modId + ":" + k, label: e.label || k, isModule: false });
          });
        });
        ROLE_TAB_KEYS = keys;
        return keys;
      }
      function roleDefaultPerms(role) {
        var out = {};
        roleTabKeys().forEach(function (t) {
          if (role === "Admin" || role === "Finance" || role === "Manager" || role === "Field lead") out[t.key] = { view: true, edit: true };
          else if (role === "Staff" || role === "Showroom") out[t.key] = { view: true, edit: ROLE_ASSIGNED_EDIT.indexOf(t.module) !== -1 };
          else out[t.key] = { view: true, edit: false };
        });
        return out;
      }
      function rolePermsRow(role) {
        var sd = SEED[ROLE_PERMS_DB];
        if (!sd) return null;
        return sd.rows.filter(function (r) { return r[1] === role; })[0] || null;
      }
      function rolePermsFor(role) {
        if (ROLE_PERMS_CACHE[role]) return ROLE_PERMS_CACHE[role];
        var def = roleDefaultPerms(role);
        var row = rolePermsRow(role);
        var out = def;
        if (row && row[2]) {
          try {
            var stored = JSON.parse(row[2]);
            Object.keys(def).forEach(function (k) { if (stored[k]) out[k] = { view: !!stored[k].view, edit: !!stored[k].edit }; });
          } catch (e) { /* corrupt JSON: keep defaults */ }
        }
        ROLE_PERMS_CACHE[role] = out;
        return out;
      }
      function rolePerm(role, key) {
        var perms = rolePermsFor(role);
        if (perms[key]) return perms[key];
        /* Website builder: a database key (website:posts) resolves to
           its sidebar tab (website:wb-posts), whose stored permission
           is the one that applies. Without this every website record
           panel would fall through to view-only. */
        var tabKey = WB_TABKEY[key];
        if (tabKey && perms[tabKey]) return perms[tabKey];
        var mod = String(key).split(":")[0];
        if (perms[mod]) return perms[mod];
        return { view: true, edit: false };
      }
      function roleCanView(role, key) { return !!rolePerm(role, key).view; }
      function roleCanEdit(role, key) { var p = rolePerm(role, key); return !!p.view && !!p.edit; }
      function currentTabKey() {
        if (state.page) return "utility:" + state.page;
        if (state.mapId) return "workflows:process-maps";
        if (state.sub) return state.module + ":" + state.sub;
        if (state.module === "crm") return "crm:" + state.db;
        return state.module;
      }
      /* Edit permission for a database key ("module:sub" or "crm:deals").
         A bare module id ("crm") is the module-level permission, used by
         module overviews and the + New database button. */
      function canEditDb(dbKey) {
        if (!dbKey) return true;
        /* VIEW AS (f73): a preview is always read-only, whatever the
           previewed user's role allows. */
        if (isPreviewing()) return false;
        return roleCanEdit(currentUserRole(effectiveUserName()), dbKey);
      }
      function canEditCurrentPage() {
        if (state.page) return true; /* utility pages: Modules is Admin-gated separately */
        return canEditDb(currentTabKey());
      }
      function saveRolePerms(role, perms) {
        var row = rolePermsRow(role);
        if (!row) return;
        row[2] = JSON.stringify(perms);
        ROLE_PERMS_CACHE[role] = perms;
        api.saveSeedCell(ROLE_PERMS_DB, row[0], 1, row[2]);
      }
      /* VIEW AS (f73): the short read-only label used where a New button
         would be. In a preview it says previewing, not the role. */
      function readOnlyTagHtml() {
        return isPreviewing()
          ? '<span class="result-note role-readonly-note">Previewing: editing is disabled</span>'
          : '<span class="result-note role-readonly-note">Read-only for your role</span>';
      }
      function applyPanelReadOnly(dbKey) {
        if (canEditDb(dbKey)) return;
        var body = $("panelBody");
        if (!body) return;
        var role = currentUserRole(effectiveUserName());
        var note = isPreviewing()
          ? "You are previewing as " + esc(previewUserName()) + " (" + esc(role || "no role") + "). Editing is disabled while previewing; exit the preview to make changes."
          : "Read-only for your role (" + esc(role || "no role") + "). You can view this record but not change it.";
        body.insertAdjacentHTML("afterbegin", '<p class="result-note role-readonly-note">' + note + "</p>");
        Array.prototype.forEach.call(body.querySelectorAll("input, select, textarea"), function (el) { el.disabled = true; });
        Array.prototype.forEach.call(body.querySelectorAll("[data-file-upload], [data-file-remove], [data-q2c-convert], [data-q2c-invoice], [data-q2c-pay], [data-q2c-payfull], [data-q2c-stripe], [data-stripe-verify], [data-recur-run], [data-q2c-newquote], [data-exp-action], [data-leave-action], [data-review-complete], [data-wb-publish], [data-wb-unpublish], [data-wb-token]"), function (el) { el.disabled = true; el.style.display = "none"; });
      }
      /* How many databases the All databases page lists: the three CRM
         databases while the CRM module is on, plus every seeded database
         whose page is on. */
      function visibleDatabaseCount() {
        var role = currentUserRole(effectiveUserName());
        var n = 0;
        if (researchModuleEnabled("m1")) ["deals", "contacts", "companies"].forEach(function (dbName) { if (roleCanView(role, "crm:" + dbName)) n++; });
        Object.keys(SEED).forEach(function (k) {
          var p = k.split(":");
          if (seedDbVisible(p[0], p[1])) n++;
        });
        return n;
      }
      function moduleVisible(m) {
        if (!m) return false;
        /* CUSTOMIZATION (f71): a module the user hid for this entity
           leaves the rail even when its pages are on globally. */
        if (!sidebarTabVisible("module:" + m.id)) return false;
        /* SIDEBAR CONSOLIDATION: BPIC and its nested Research pages exist
           only while Entity 2 (BPIC) is the active entity; under Entity 1
           there is no BPIC group and no Research. A hidden BPIC page
           reached by bookmark or Back is caught by the guard in
           renderPage, which falls back to the first page that is on.
           BPIC WORKSPACE SWITCH (Stream B): the group also leaves the
           rail while the BPIC switch in Settings, Modules is off. */
        if (m.id === "bpic" || m.id === "research") return state.activeEntity === "Entity 2" && canAccessEntity("Entity 2") && researchModuleEnabled("bpic");
        /* MBP WORKSPACE: the MBP group exists only while Entity 5
           (Murphy Bed Plans) is the active entity, and while the MBP
           switch in Settings, Modules is on. */
        if (m.id === "mbp") return state.activeEntity === "Entity 5" && canAccessEntity("Entity 5") && researchModuleEnabled("mbp");
        return subList(m.id).length > 0;
      }
      /* Which second-sidebar group is on screen. A page's real module
         (state.module) is not always its group: Research pages belong to
         the BPIC group, Meetings pages belong to Library. Centralised
         here so every navigation path (rail, hash, Settings links,
         record links) shows the same group. ONE HOME (Stream 3): the
         SOP library lives under Processes only. It used to remap to
         Library here, which jumped the user to a different sidebar
         and took 3-4 clicks to get back; that remap is gone. */
      function sidebarGroupFor() {
        if (state.page) return null;
        var sel = state.selected;
        if (sel === "bpic" || sel === "research") return "bpic";
        if (sel === "mbp") return "mbp";
        if (sel === "library" || sel === "meetings") return "library";
        if (state.module === "research") return "bpic";
        if (state.module === "mbp") return "mbp";
        if (state.module === "meetings") return "library";
        return sel;
      }
      /* Databases whose rows are computed, not stored: their seed tables
         are empty by design, but the pages show live content (trial
         balance lines, profit rows). A nav count of 0 would say the
         page is empty, so these pages show no count at all. */
      var COMPUTED_COUNT_DBKEYS = {
        "accounting:general-ledger": true,
        "accounting:profit-and-loss": true,
        "accounting:balance-sheet": true,
        "reporting:job-costing-and-profitability": true,
        "reporting:client-profitability": true
      };
      function subList(moduleId) {
        return (SUBPAGES[moduleId] || []).map(function (s) {
          if (s.db) {
            var d = DBS[s.db];
            return { key: s.db, label: d.label, icon: d.icon, desc: s.desc, db: s.db, count: crmVisibleCount(s.db), module: s.module || null };
          }
          var key = s.key || slugify(s.label);
          /* No count where no row count exists: a page with no database
             (a custom page, the editor) has no rows to count, and a
             computed view's stored table is empty by design. */
          var dbKey = resolveDbKey(moduleId, key);
          var count = (seedDb(moduleId, key) && !COMPUTED_COUNT_DBKEYS[dbKey]) ? seedVisibleCount(moduleId, key) : null;
          if (moduleId === "databases" && key === "all-databases") count = visibleDatabaseCount();
          return { key: key, label: s.label, icon: s.icon, desc: s.desc, db: null, count: count, module: s.module || null };
        }).filter(function (s) {
          if (!subpageVisible(s, moduleId) || !sidebarTabVisible(moduleId + ":" + s.key)) return false;
          /* CONSTRAINT FINDER (Dec 10, 2026): the owner can hide this
             tab per role or per user in the visibility settings. The
             fetched CONSTRAINTS_VISIBLE is the server-side answer; the
             page itself enforces it too. */
          if (moduleId === "reporting" && s.key === "constraint-finder" && !CONSTRAINTS_VISIBLE) return false;
          return true;
        });
      }
      function findSub(moduleId, key) {
        var list = subList(moduleId);
        for (var i = 0; i < list.length; i++) if (list[i].key === key) return list[i];
        return null;
      }
      /* Utility pages outside the module tree (Account, Settings, Help,
         What's new). They have a hash route (#/account, ...) and a crumb,
         but no module and no second sidebar. */
      var UTILITY_PAGES = {
        account: { label: "Account", icon: "target" },
        settings: { label: "Settings", icon: "sliders" },
        help: { label: "Help", icon: "book" },
        "whats-new": { label: "What's new", icon: "sparkles" },
        modules: { label: "Modules", icon: "layers" }
      };
      function renderSidebar() {
        /* Left rail: the 12 modules that are on. Sub-pages live in the
           second sidebar. A module with every page switched off leaves the
           rail; its data stays in the database (see the Admin Modules tab).
           SIDEBAR CONSOLIDATION: BPIC is not a standing rail tab. It
           appears here, after the 12 modules, only while Entity 2 is the
           active entity (BPIC is Entity 2 in the top-bar switcher, which
           is the only way to reach its databases); under Entity 1 there
           is no BPIC group and no Research tab. */
        var group = sidebarGroupFor();
        $("moduleNav").innerHTML = MODULES.filter(moduleVisible).map(function (m) {
          var isActive = !state.page && group !== "bpic" && group !== "mbp" && group !== "library" && state.selected === m.id;
          return '<button type="button" class="side-item' + (isActive ? " active" : "") + '" data-module="' + m.id + '" title="' + esc(m.label) + '" aria-label="' + esc(m.label) + '" aria-pressed="' + (isActive ? "true" : "false") + '">' +
            '<span class="ic">' + smallIcon(m.icon) + '</span><span class="lbl">' + esc(m.label) + "</span></button>";
        }).join("") + (moduleVisible(VIRTUAL_MODULES.bpic) ?
          '<div class="side-sep" aria-hidden="true"></div>' +
          '<button type="button" class="side-item' + (!state.page && group === "bpic" ? " active" : "") + '" data-module="bpic" title="BPIC" aria-label="BPIC" aria-pressed="' + (!state.page && group === "bpic" ? "true" : "false") + '">' +
          '<span class="ic">' + smallIcon("target") + '</span><span class="lbl">BPIC</span></button>' : "") +
        (moduleVisible(VIRTUAL_MODULES.mbp) ?
          '<div class="side-sep" aria-hidden="true"></div>' +
          '<button type="button" class="side-item' + (!state.page && group === "mbp" ? " active" : "") + '" data-module="mbp" title="MBP" aria-label="MBP" aria-pressed="' + (!state.page && group === "mbp" ? "true" : "false") + '">' +
          '<span class="ic">' + smallIcon("target") + '</span><span class="lbl">MBP</span></button>' : "");
        renderSideBottom();
        renderSubSidebar();
      }
      /* The bottom of the sidebar, Notion-style: Library (with Meetings
         nested under it), My Tasks, and the account button. Rendered here
         (not in React) so it can show the current user, and so it
         re-renders with the rest of the sidebar on every page change.
         SIDEBAR CONSOLIDATION: the entity switcher lives in the top bar
         ONLY (the duplicate bottom-left switcher is gone), and Settings,
         Help and What's new are no longer rail items: they live in the
         account menu that opens from the account button below.
         Left out on purpose: Trash (deletes here are permanent, there is
         no trash to open), Documentation (no user docs exist in the app;
         the how-to lives on the Help page), Get support (no support
         channel exists yet), Customize sidebar (no such feature), and
         Invite members / Add account / Upgrade (all need
         multi-account support, which has not landed yet). Sign out
         is in the menu: it ends the session and returns to the
         sign-in screen. */
      function renderSideBottom() {
        var host = $("sideBottom");
        if (!host) return;
        var user = currentUserName();
        function item(key, icon, label, title, forceActive) {
          var active = state.page === key || !!forceActive;
          return '<button type="button" class="side-item' + (active ? " active" : "") + '" data-side="' + key + '" title="' + esc(title) + '" aria-label="' + esc(label) + '" aria-pressed="' + (active ? "true" : "false") + '">' +
            '<span class="ic">' + smallIcon(icon) + '</span><span class="lbl">' + esc(label) + "</span></button>";
        }
        host.innerHTML =
          (sidebarTabVisible("side:library") ? item("library", "folder", "Library", "Meetings, recordings, and transcripts", sidebarGroupFor() === "library") : "") +
          (sidebarTabVisible("side:mytasks") ? item("mytasks", "checksq", "My Tasks", "Your tasks for today (My Day)") : "") +
          '<div class="side-sep" aria-hidden="true"></div>' +
          /* The account button is a circle with the person's initials,
             first and last (RB for Ron Burgundy). Clicking it opens the
             account menu (Account, Settings, Help, What's new) instead
             of navigating straight to the Account page. The account item
             is never hidden by Customization, so the page the toggles
             live on is always reachable. */
          '<button type="button" class="side-item' + (state.page === "account" ? " active" : "") + '" id="sideAccountBtn" data-side="account" title="Account — signed in as ' + esc(user) + '" aria-label="Account menu, signed in as ' + esc(user) + '" aria-haspopup="menu" aria-pressed="' + (state.page === "account" ? "true" : "false") + '">' +
            '<span class="acct-avatar" aria-hidden="true">' + esc(initials(user)) + '</span><span class="lbl">' + esc(user) + "</span></button>";
      }
      /* ChatGPT-style account menu under the bottom-left account button:
         the Account page itself, plus Settings, Help and What's new,
         which moved off the sidebar into this menu. */
      function openAccountMenu(anchorEl) {
        var user = currentUserName();
        popHandlers.acctGo = function (b) { openUtilityPage(b.getAttribute("data-page")); };
        /* Usage is a standalone page (/usage), not an in-app utility
           page, so it navigates away instead of opening in the app. */
        popHandlers.acctUsage = function () { window.location.href = "/usage"; };
        /* AI is a standalone page (/ai) too, for the same reason. */
        popHandlers.acctAi = function () { window.location.href = "/ai"; };
        /* Constraints is a standalone page (/constraints) too, for the
           same reason: the Constraint finder tab in the dashboards
           section opens it instead of a database table. */
        popHandlers.acctConstraints = function () { window.location.href = "/constraints"; };
        popHandlers.acctSignOut = function () { signOut(); };
        openPopover(anchorEl,
          '<div class="pop-title">' + esc(user) + '</div>' +
          '<button type="button" class="pop-item" data-pop="acctGo" data-page="account">Account</button>' +
          '<button type="button" class="pop-item" data-pop="acctGo" data-page="settings">Settings</button>' +
          '<button type="button" class="pop-item" data-pop="acctGo" data-page="help">Help</button>' +
          '<button type="button" class="pop-item" data-pop="acctGo" data-page="whats-new">What\u2019s new</button>' +
          '<button type="button" class="pop-item" data-pop="acctUsage">Usage</button>' +
          '<button type="button" class="pop-item" data-pop="acctAi">AI</button>' +
          '<button type="button" class="pop-item" data-pop="acctConstraints">Constraints</button>' +
          '<button type="button" class="pop-item" data-pop="acctSignOut">Sign out</button>');
      }

      function renderSubSidebar() {
        var el = $("subSidebar");
        /* A utility page has no module: the second sidebar stays closed. */
        var group = sidebarGroupFor();
        if (!group) {
          $("app").classList.remove("sub-open");
          el.classList.remove("open");
          el.innerHTML = "";
          return;
        }
        $("app").classList.add("sub-open");
        /* One item list per group, each item carrying its real module so
           a click navigates to the real page: regular modules list their
           own subpages; BPIC lists its 11 databases with Research nested
           under them as a section; MBP lists its pages as one flat list;
           Library lists the SOP library page
           with Meetings nested under it as a section. */
        var m = moduleById(group);
        var sections = null;
        var newDbModule = group;
        function toItems(moduleId) {
          return subList(moduleId).map(function (s) {
            return { module: moduleId, key: s.key, label: s.label, icon: s.icon, desc: s.desc, db: s.db, count: s.count };
          });
        }
        if (group === "bpic") {
          /* CONTENT SECTION (Stream B): the content-planning pages and
             the shared content calendar sit under their own heading, so
             the workspace reads as BPIC pages, then Content, then
             Research. The calendar is the shared
             marketing:content-calendar database, not a copy: its bpic
             entry carries dbKey, so it opens the same rows. A titled
             section with no visible page (role-hidden, or switched off)
             is dropped instead of rendering an empty heading. */
          var BPIC_CONTENT_KEYS = { "content-calendar": true, "linkedin-posts": true, "monday-motivation": true, "youtube-videos": true, "90-day-launch-plan": true };
          var bpicItems = toItems("bpic");
          sections = [
            { title: null, items: bpicItems.filter(function (s) { return !BPIC_CONTENT_KEYS[s.key]; }) },
            { title: "Content", items: bpicItems.filter(function (s) { return BPIC_CONTENT_KEYS[s.key]; }) },
            { title: "Research", items: toItems("research") }
          ].filter(function (sec) { return !sec.title || sec.items.length; });
        } else if (group === "mbp") {
          /* MBP WORKSPACE (Stream B): one flat list, in subpages.json
             order (database pages, then the Sales dashboard and
             Invoicing custom pages). No Content/Research sub-sections:
             Murphy content lives in its own mbp:content database, and
             Research stays nested under BPIC only. */
          sections = [{ title: null, items: toItems("mbp") }];
        } else if (group === "library") {
          /* ONE HOME (Stream 3): Library holds Meetings only. The SOP
             library lives under Processes now; it is no longer listed
             here, so opening it never jumps the sidebar. */
          sections = [
            { title: "Meetings", items: toItems("meetings") }
          ];
          newDbModule = null; /* Library pages live in other modules; a new database has no single home here. */
        } else {
          sections = [{ title: null, items: toItems(group) }];
        }
        function itemHtml(s) {
          var active = state.module === s.module && (s.db ? (!state.sub && state.db === s.db) : state.sub === s.key);
          /* CRM databases keep data-db: the CRM home renders from
             state.db with state.sub null, not from a sub-page slug. */
          var attrs = s.db ? ' data-db="' + s.db + '"' : ' data-sub="' + s.module + ":" + s.key + '"';
          return '<button type="button" class="side-item' + (active ? " active" : "") + '"' + attrs + ' title="' + esc(s.label) + '" aria-label="' + esc(s.label) + '">' +
            '<span class="ic">' + smallIcon(s.icon) + '</span><span class="lbl">' + esc(s.label) + '</span>' +
            (s.count == null ? "" : '<span class="count">' + s.count + "</span>") + "</button>";
        }
        var items = sections.map(function (sec) {
          return (sec.title ? '<div class="sub-section">' + esc(sec.title) + "</div>" : "") + sec.items.map(itemHtml).join("");
        }).join("");
        el.innerHTML =
          '<button type="button" class="sub-back" id="subBack" aria-label="Back to module list">' +
            '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg>All modules</button>' +
          '<div class="sub-title"><span class="ic">' + smallIcon(m.icon) + "</span>" + esc(m.label) + "</div>" +
          '<nav class="sub-nav" aria-label="' + esc(m.label) + ' pages">' + items + "</nav>" +
          (newDbModule ? '<button type="button" class="btn sub-new-db" id="subNewDbBtn">+ New database</button>' : "");
        var sndb = $("subNewDbBtn");
        if (sndb) sndb.addEventListener("click", function () { newDatabaseFlow(newDbModule); });
        var back = $("subBack");
        if (back) back.addEventListener("click", function () { el.classList.remove("open"); });
      }

      /* ================= Page shell ================= */
      function renderCrumb() {
        var m = moduleById(state.module);
        var sep = '<span class="sep" aria-hidden="true">/</span>';
        var home = '<button type="button" class="crumb-link" data-crumb="home" title="Go to the Actus home page">Actus</button>';
        if (state.page) {
          var up = UTILITY_PAGES[state.page];
          $("crumb").innerHTML = home + sep +
            '<button type="button" class="crumb-link current" data-crumb="current" aria-current="page" title="Back to the ' + esc(up.label) + ' page">' + esc(up.label) + "</button>";
          return;
        }
        if (state.websitePageId) {
          $("crumb").innerHTML = home + sep +
            '<button type="button" class="crumb-link" data-crumb="module" title="Go to the ' + esc(m.label) + ' module overview">' + esc(m.label) + '</button>' + sep +
            '<button type="button" class="crumb-link current" data-crumb="current" aria-current="page" title="Back to the ' + esc(websitePageTitle(state.websitePageId)) + ' page">' + esc(websitePageTitle(state.websitePageId)) + '</button>';
        } else if (state.mapId) {
          $("crumb").innerHTML = home + sep +
            '<button type="button" class="crumb-link" data-crumb="module" title="Go to the ' + esc(m.label) + ' module overview">' + esc(m.label) + "</button>" + sep +
            '<button type="button" class="crumb-link current" data-crumb="current" aria-current="page" title="Back to the ' + esc(mapTitle(state.mapId)) + ' process tree">' + esc(mapTitle(state.mapId)) + "</button>";
        } else if (state.workflowId) {
          var wfRow = seedRow("workflows", "workflows", state.workflowId);
          $("crumb").innerHTML = home + sep +
            '<button type="button" class="crumb-link" data-crumb="module" title="Go to the ' + esc(m.label) + ' module overview">' + esc(m.label) + "</button>" + sep +
            '<button type="button" class="crumb-link current" data-crumb="current" aria-current="page" title="Back to the ' + esc(wfRow ? cellText(wfRow[1]) : "workflow") + ' workflow">' + esc(wfRow ? cellText(wfRow[1]) : "Workflow") + "</button>";
        } else if (state.module === "crm" && !state.sub) {
          $("crumb").innerHTML = home + sep +
            '<button type="button" class="crumb-link" data-crumb="module" title="Go to the CRM module home">CRM</button>' + sep +
            '<button type="button" class="crumb-link current" data-crumb="current" aria-current="page" title="Back to the ' + esc(db().label) + ' list">' + esc(db().label) + "</button>";
        } else if (state.sub) {
          var s = findSub(state.module, state.sub);
          $("crumb").innerHTML = home + sep +
            '<button type="button" class="crumb-link" data-crumb="module" title="Go to the ' + esc(m.label) + ' module overview">' + esc(m.label) + "</button>" + sep +
            '<button type="button" class="crumb-link current" data-crumb="current" aria-current="page" title="Back to the ' + esc(s ? s.label : "") + ' list">' + esc(s ? s.label : "") + "</button>";
        } else {
          $("crumb").innerHTML = home + sep +
            '<button type="button" class="crumb-link current" data-crumb="current" aria-current="page" title="Back to the ' + esc(m.label) + ' overview">' + esc(m.label) + "</button>";
        }
      }

      /* The panel eyebrow always names the record actually on screen. It is
         re-synced on every page render, so no navigation path can leave a
         stale eyebrow behind. */
      function syncPanelKind() {
        if (!$("panel") || !$("panel").classList.contains("open")) return;
        if (state.seedOpen) {
          var sub = findSub(state.seedOpen.module, state.seedOpen.key);
          $("panelKind").textContent = sub ? sub.label : "Record";
        } else if (state.panelDb && DBS[state.panelDb]) {
          $("panelKind").textContent = DBS[state.panelDb].kind;
        }
      }

      var lastPageKey = "";
      /* PAGE BACK (Stream 3): an in-app history stack of view
         snapshots, so the Back button in the top bar returns to the
         previous view in one click. The app already keeps hash
         history (Back/forward in the browser works), but it had no
         page-level back control. A snapshot is pushed only when the
         view itself changes (not on re-renders from typing or
         editing), never for a navigation that came from the browser
         Back/forward buttons or from this Back button itself. */
      var PAGE_HISTORY = [];
      var lastPageSnapshot = null;
      var pageNavFromHash = false;
      var pageNavFromHistory = false;
      function pageSnapshot() {
        return { page: state.page, module: state.module, selected: state.selected, sub: state.sub, db: state.db, mapId: state.mapId, workflowId: state.workflowId, websitePageId: state.websitePageId };
      }
      function updatePageBackBtn() {
        var b = $("pageBackBtn");
        if (b) b.disabled = PAGE_HISTORY.length === 0;
      }
      function goPageBack() {
        var prev = PAGE_HISTORY.pop();
        if (!prev) return;
        closePanel();
        pageNavFromHistory = true;
        state.page = prev.page; state.module = prev.module; state.selected = prev.selected; state.sub = prev.sub; state.db = prev.db;
        state.mapId = prev.mapId; state.workflowId = prev.workflowId; state.websitePageId = prev.websitePageId;
        state.notFound = null;
        renderPage();
        pageNavFromHistory = false;
        updatePageBackBtn();
      }
      /* VIEW AS (f73): the banner above the page, visible on every
         screen while an admin previews as another user. The host lives
         in the shell (CrmApp.tsx #previewBanner); it is empty and
         hidden otherwise. */
      function renderPreviewBanner() {
        var host = $("previewBanner");
        if (!host) return;
        if (!isPreviewing()) { host.style.display = "none"; host.innerHTML = ""; return; }
        var name = previewUserName();
        var role = currentUserRole(name);
        host.style.display = "flex";
        host.innerHTML =
          '<span>Viewing as <strong>' + esc(name) + '</strong>' + (role ? ' (' + esc(role) + ')' : '') + ' — previewing: editing is disabled.</span>' +
          '<button type="button" class="btn preview-exit-btn" id="previewExitBtn">Exit view</button>';
        var btn = $("previewExitBtn");
        if (btn) btn.addEventListener("click", function () { exitPreview(); });
      }
      function renderPage() {
        /* WEBSITE EDITOR (V1): the Puck editor is a separate React root
           mounted into #pageInner. Leaving the editor unmounts it, so no
           stale editor (and no stale Puck store) survives navigation. */
        if (!state.websitePageId && typeof window.__actusUnmountWebsiteEditor === "function") { window.__actusUnmountWebsiteEditor(); websiteEditorMountedId = null; }
        /* The editor needs the full width: while it is open the second
           sidebar is hidden and the page padding shrinks (see .app.editor-open
           in crm.css), so Puck's docked sidebars leave a wide enough frame
           for the 1280px desktop viewport instead of squeezing it to ~47%. */
        $("app").classList.toggle("editor-open", !!state.websitePageId);
        /* ADMIN MODULES (f18): if the module or page on screen was switched
           off, fall back to the first page that is on instead of showing an
           empty overview or a hidden database. Utility pages and the
           "does not exist" page are left alone. This runs before applyHash
           so the address bar shows the page actually on screen.
           ALL-DATABASES ROWS (audit item 1): a real seeded database stays
           on its own page even when its module is hidden from the rail
           (Research on Entity 1, or a module a sidebar customization
           switched off). The registry lists these databases by the weaker
           seedDbVisible predicate, so the guard must use the same
           reachability: a seeded database is never redirected to the
           first visible module (Accounting, Chart of accounts). A page
           with no seeded database still falls back as before. */
        if (!state.page && !state.notFound && state.module) {
          var isSeedDbPage = !!(state.sub && seedDb(state.module, state.sub));
          var curMod = moduleById(state.module);
          if (!isSeedDbPage && curMod && !moduleVisible(curMod)) {
            var firstMod = MODULES.filter(moduleVisible)[0];
            if (firstMod) {
              state.module = firstMod.id; state.selected = firstMod.id; state.mapId = null; state.workflowId = null; state.websitePageId = null;
              var firstSubs = subList(firstMod.id);
              if (firstSubs.length) {
                if (firstSubs[0].db) { state.sub = null; state.db = firstSubs[0].db; }
                else { state.sub = firstSubs[0].key; state.db = null; }
              } else { state.sub = null; state.db = null; }
            }
          } else if (!isSeedDbPage && state.sub && !findSub(state.module, state.sub)) {
            var subs = subList(state.module);
            if (subs.length) {
              if (subs[0].db) { state.sub = null; state.db = subs[0].db; }
              else { state.sub = subs[0].key; state.db = null; }
            } else { state.sub = null; }
          } else if (state.module === "crm" && !state.sub && state.db && !findSub("crm", state.db)) {
            var crmSubs = subList("crm");
            if (crmSubs.length) {
              if (crmSubs[0].db) { state.db = crmSubs[0].db; }
              else { state.sub = crmSubs[0].key; state.db = null; }
            }
          }
        }
        applyHash();
        renderCrumb();
        renderEntitySwitcher(); /* MULTI-ENTITY (Part 3) */
        renderSidebar();
        renderPreviewBanner(); /* VIEW AS (f73): the banner rides above the page, every screen */
        syncPanelKind();
        var pageKey = (state.page ? "page:" + state.page : (state.websitePageId ? "website-editor:" + state.websitePageId : (state.mapId ? "map:" + state.mapId : (state.workflowId ? "workflow:" + state.workflowId : state.module + ":" + (state.sub || "") + ":" + state.db))));
        if (pageKey !== lastPageKey) {
          /* PAGE BACK (Stream 3): remember the view being left, so
             Back returns to it. Not pushed for browser Back/forward
             or for Back itself: those move along history, they do
             not add to it. */
          if (lastPageSnapshot && !pageNavFromHash && !pageNavFromHistory) {
            PAGE_HISTORY.push(lastPageSnapshot);
            if (PAGE_HISTORY.length > 50) PAGE_HISTORY.shift();
          }
          lastPageKey = pageKey;
          lastPageSnapshot = pageSnapshot();
          updatePageBackBtn();
          var pageEl = document.querySelector(".page");
          if (pageEl) pageEl.scrollTop = 0;
        }
        if (state.notFound) {
          $("pageInner").innerHTML =
            '<div class="placeholder-box notfound"><span class="ph-ic">' + ICONS.search + '</span><h2>That page does not exist</h2>' +
            "<p>There is no page at <strong>#/" + esc(state.notFound.hash) + "</strong> in Actus. Check the address, or pick a page from the sidebar.</p>" +
            '<p><button type="button" class="btn btn-primary" id="notFoundHome">Back to the dashboard</button></p></div>';
          var nh = $("notFoundHome");
          if (nh) nh.addEventListener("click", function () {
            state.notFound = null; state.page = null; state.module = "crm"; state.selected = "crm"; state.sub = null; state.db = "deals"; state.mapId = null; state.workflowId = null; state.websitePageId = null;
            renderPage();
          });
          return;
        }
        if (state.websitePageId) { renderWebsiteEditor(); return; }
        if (state.mapId) { renderMapBuilder(); return; }
        if (state.workflowId) { renderWorkflowBuilder(); return; }
        if (state.page) { renderUtilityPage(); return; }
        if (state.sub) { renderSubPage(); return; }
        if (state.module !== "crm") { renderModuleOverview(); return; }
        var d = db();
        var avNow = activeView(currentDbKey());
        var rows = applyViewLimit(visibleRecords(), avNow);
        var html = "";
        html += viewBar(d);
        html += toolbar(d, rows.length);
        state.view = avNow.type;
        if (avNow.type === "table") html += tableView(d, rows);
        else if (avNow.type === "board") html += boardView(d, rows);
        else if (avNow.type === "gallery") html += galleryView(d, rows);
        else if (avNow.type === "timeline") html += timelineView(d, rows);
        else if (avNow.type === "map") html += mapViewHtmlCrm(d, rows);
        else html += calendarView(d, rows);
        $("pageInner").innerHTML = html;
        bindPageEvents();
        if (avNow.type === "map") initCrmMap(d, rows);
      }


      function viewIcon(type) {
        if (type === "board") return ICONS.board;
        if (type === "calendar") return ICONS.calendar;
        if (type === "gallery") return ICONS.image;
        if (type === "timeline") return ICONS.list;
        if (type === "map") return ICONS.map;
        return ICONS.table;
      }
      function viewBar(d) {
        var dbKey = currentDbKey();
        var views = ensureViews(dbKey);
        var av = activeView(dbKey);
        var editable = canEditDb(dbKey);
        var tabs = views.map(function (v) {
          return '<span class="view-tab-wrap"><button type="button" class="view-tab' + (av.id === v.id ? " active" : "") + '" data-viewid="' + v.id + '">' + viewIcon(v.type) + esc(v.name) + '</button>' +
            (editable ? '<button type="button" class="view-tab-menu-btn" data-viewmenu="' + v.id + '" aria-label="Options for view ' + esc(v.name) + '" title="Rename or edit this view">▾</button>' : "") + '</span>';
        }).join("");
        return '<div class="viewbar">' + tabs +
          (editable ? '<button type="button" class="view-add-btn" id="addViewBtn" aria-label="Add a view">+ Add view</button>' : "") + '</div>' +
          filterPanelHtml(dbKey) + propsPanelHtml(dbKey);
      }
      function filterPanelHtml(dbKey) {
        if (!FILTER_OPEN[dbKey]) return "";
        var schema = schemaFor(dbKey);
        var fs = FILTERS[dbKey] || [];
        var rows = fs.map(function (f, idx) {
          var col = colById(dbKey, f.colId);
          var colOpts = schema.map(function (c) { return '<option value="' + c.id + '"' + (f.colId === c.id ? " selected" : "") + ">" + esc(c.label) + "</option>"; }).join("");
          var ops = [["is", "is"], ["is_not", "is not"], ["contains", "contains"], ["not_contains", "does not contain"], ["is_empty", "is empty"], ["is_not_empty", "is not empty"]];
          if (col && col.type === "date") ops = ops.concat([["before", "is before"], ["after", "is after"]]);
          var opOpts = ops.map(function (o) { return '<option value="' + o[0] + '"' + (f.op === o[0] ? " selected" : "") + ">" + o[1] + "</option>"; }).join("");
          var valHtml = "";
          var needsVal = f.op !== "is_empty" && f.op !== "is_not_empty";
          if (needsVal) {
            if (col && (col.type === "status" || col.type === "select" || col.type === "tags")) {
              /* Notion-style value picker: a button showing the picked
                 option as a colored chip, opening a dropdown with every
                 existing option in its color. A plain select cannot show
                 colors, and a text input hides the options entirely. */
              var curOpt = f.value ? { label: f.value, color: optColor(col.options, f.value) || statusColorFor(f.value).bg } : null;
              valHtml = '<button type="button" class="filter-val-btn" data-filter-pick="' + idx + '" aria-label="Filter value">' +
                (curOpt ? chipFor(null, curOpt.label, curOpt.color) : '<span class="rel-empty">Pick a value</span>') + " ▾</button>";
            } else if (col && col.type === "person") {
              valHtml = '<select data-filter-val="' + idx + '" aria-label="Filter value">' + OWNERS.map(function (o) { return '<option value="' + esc(o.name) + '"' + (f.value === o.name ? " selected" : "") + ">" + esc(o.name) + "</option>"; }).join("") + "</select>";
            } else if (col && col.type === "checkbox") {
              valHtml = '<select data-filter-val="' + idx + '" aria-label="Filter value"><option value="Yes"' + (f.value === "Yes" ? " selected" : "") + ">Checked</option><option value=\"No\"" + (f.value === "No" ? " selected" : "") + ">Unchecked</option></select>";
            } else if (col && col.type === "date") {
              valHtml = '<input data-filter-val="' + idx + '" type="date" value="' + esc(f.value || "") + '" aria-label="Filter value">';
            } else {
              valHtml = '<input data-filter-val="' + idx + '" type="text" value="' + esc(f.value || "") + '" placeholder="Value" aria-label="Filter value">';
            }
          }
          return '<div class="filter-row"><span class="result-note">Where</span><select data-filter-col="' + idx + '" aria-label="Filter column">' + colOpts + '</select><select data-filter-op="' + idx + '" aria-label="Filter condition">' + opOpts + "</select>" + valHtml +
            '<button type="button" class="filter-remove" data-filter-remove="' + idx + '" aria-label="Remove this filter">✕</button></div>';
        }).join("");
        return '<div class="filter-panel"><h3>Filter</h3><p class="fp-note">Show only records that match. Pick any column, including ones you added. All filters must match.</p>' + rows +
          '<button type="button" class="btn" id="addFilterBtn">+ Add filter</button>' +
          (fs.length ? ' <button type="button" class="btn" id="clearFiltersBtn">Clear all</button>' : "") + "</div>";
      }
      /* The filter value dropdown for a Status, Select, or Multi-select
         column: every existing option as a colored chip, plus No value.
         Picking one sets the filter and re-renders, so the table filters
         by that option at once. */
      var FILTER_PICK = null; /* { dbKey, idx } while the picker is open */
      function openFilterValuePicker(dbKey, idx, anchorEl) {
        var f = (FILTERS[dbKey] || [])[idx];
        if (!f) return;
        var col = colById(dbKey, f.colId);
        if (!col) return;
        var opts = choiceOptionsFor(dbKey, col);
        FILTER_PICK = { dbKey: dbKey, idx: idx };
        popHandlers.filterPickVal = function (b) {
          var pick = FILTER_PICK; FILTER_PICK = null;
          if (!pick) return;
          var ff = (FILTERS[pick.dbKey] || [])[pick.idx];
          if (!ff) return;
          var cc = colById(pick.dbKey, ff.colId);
          ff.value = b.getAttribute("data-filter-opt") || "";
          if (cc && cc.type === "tags" && ff.op === "is") ff.op = "contains";
          renderPage();
        };
        var items = opts.map(function (o) {
          var sel = f.value === o.label;
          return '<button type="button" class="pop-item" data-pop="filterPickVal" data-filter-opt="' + esc(o.label) + '">' +
            chipFor(null, o.label, o.color) + (sel ? '<span class="pop-check">✓</span>' : "") + "</button>";
        }).join("");
        openPopover(anchorEl,
          (opts.length ? items : '<div class="pop-note">No options yet. Add options from Properties.</div>') +
          '<div class="pop-sep"></div><button type="button" class="pop-item" data-pop="filterPickVal" data-filter-opt="">No value</button>');
      }
      /* The inline cell picker for a Status, Select, or Multi-select cell:
         clicking the pill opens a small dropdown of the options in their
         colors, instead of opening the record panel. Picking one updates
         the record in place. Multi-select toggles the picked tag. */
      var CELL_PICK = null; /* { dbKey, colId, rowId } while the picker is open */
      function openCellPicker(dbKey, colId, rowId, anchorEl) {
        if (!canEditDb(dbKey)) return;
        var col = colById(dbKey, colId);
        if (!col) return;
        var cur = cellValueForRow(dbKey, col, rowId);
        var curTags = col.type === "tags" ? tagList(cur) : [];
        var opts = choiceOptionsFor(dbKey, col);
        CELL_PICK = { dbKey: dbKey, colId: colId, rowId: rowId };
        popHandlers.cellPickOpt = function (b) {
          var pick = CELL_PICK; CELL_PICK = null;
          if (!pick) return;
          var cc = colById(pick.dbKey, pick.colId);
          if (!cc) return;
          var label = b.getAttribute("data-cell-opt") || "";
          var val;
          if (cc.type === "tags") {
            var tags = tagList(cellValueForRow(pick.dbKey, cc, pick.rowId));
            if (label === "") tags = [];
            else if (tags.indexOf(label) !== -1) tags = tags.filter(function (t) { return t !== label; });
            else tags.push(label);
            val = tags.join(",");
          } else {
            val = label;
          }
          persistCellValue(pick.dbKey, cc, pick.rowId, val);
          renderPage();
          toast(cc.type === "tags" ? "Tags updated." : "Set to " + (val === "" ? "no value" : val) + ".");
        };
        popHandlers.cellEditProp = function () { CELL_PICK = null; openEditProperty(dbKey, colId); };
        var items = opts.map(function (o) {
          var sel = col.type === "tags" ? curTags.indexOf(o.label) !== -1 : cur === o.label;
          return '<button type="button" class="pop-item" data-pop="cellPickOpt" data-cell-opt="' + esc(o.label) + '">' +
            chipFor(null, o.label, o.color) + (sel ? '<span class="pop-check">✓</span>' : "") + "</button>";
        }).join("");
        openPopover(anchorEl,
          (opts.length ? items : '<div class="pop-note">No options yet. Add options from Edit property below.</div>') +
          '<div class="pop-sep"></div><button type="button" class="pop-item" data-pop="cellPickOpt" data-cell-opt="">No value</button>' +
          '<div class="pop-sep"></div><button type="button" class="pop-item" data-pop="cellEditProp">Edit property</button>');
      }
      function bindCellPickers() {
        Array.prototype.forEach.call(document.querySelectorAll("[data-cellpick-db]"), function (el) {
          el.addEventListener("click", function (e) {
            e.stopPropagation();
            openCellPicker(el.getAttribute("data-cellpick-db"), el.getAttribute("data-cellpick-col"), el.getAttribute("data-cellpick-row"), el);
          });
        });
      }
      /* Wrap a choice cell in the picker button. Other cell types render
         unchanged. The button stops its click from reaching the row, so
         the record panel stays closed. */
      function choiceCellButton(dbKey, colId, colType, label, rowId, inner) {
        if (!canEditDb(dbKey)) return inner;
        if (colType !== "status" && colType !== "select" && colType !== "tags") return inner;
        return '<button type="button" class="cell-pick" data-cellpick-db="' + esc(dbKey) + '" data-cellpick-col="' + esc(colId) + '" data-cellpick-row="' + esc(rowId) + '" aria-label="Change ' + esc(label) + '">' + inner + "</button>";
      }
      /* Edit property modal, opened from the inline cell picker's "Edit
         property" entry: rename the property, add/rename/delete/recolor
         its options, duplicate it, or delete it (with confirmation). */
      function editPropertyBodyHtml(dbKey, col, draftOpts) {
        var opts = "";
        if (col.type === "status" || col.type === "select" || col.type === "tags") {
          var rows = draftOpts.map(function (o) {
            return '<div class="prop-opt-row"><input type="color" class="prop-opt-color" data-ep-opt-color="' + col.id + '" data-opt-key="' + esc(o.key) + '" value="' + esc(o.color) + '" aria-label="Color for ' + esc(o.label) + '">' +
              '<input type="text" class="prop-opt-label" data-ep-opt-label="' + col.id + '" data-opt-key="' + esc(o.key) + '" value="' + esc(o.label) + '" aria-label="Option name">' +
              '<button type="button" class="btn btn-small" data-ep-opt-del="' + col.id + '" data-opt-key="' + esc(o.key) + '">Remove</button></div>';
          }).join("");
          opts = '<div class="m-field"><label>Options</label><div class="prop-opts" id="epOpts">' + rows + '</div>' +
            '<button type="button" class="btn btn-small" id="epAddOpt" style="margin-top:8px">+ Add option</button></div>';
        } else {
          opts = '<p class="m-sub">This property has no options to edit.</p>';
        }
        return '<div class="m-field"><label for="mPropName">Property name</label><input id="mPropName" type="text" value="' + esc(col.label) + '"></div>' +
          '<p class="m-sub">Type: ' + esc(TYPE_LABELS[col.type] || col.type) + '</p>' + opts +
          '<div class="ep-actions"><button type="button" class="btn" id="epDup">Duplicate property</button>' +
          '<button type="button" class="btn btn-danger" id="epDel">Delete property</button></div>';
      }
      function openEditProperty(dbKey, colId) {
        var col = colById(dbKey, colId);
        if (!col) return;
        /* Staged draft: every edit in this modal mutates the draft only.
           Nothing is written until Done. Cancel, the scrim click, and
           Escape just close the modal, so the draft is discarded untouched. */
        var isChoice = col.type === "status" || col.type === "select" || col.type === "tags";
        var origOpts = isChoice ? editableOptions(dbKey, col).map(function (o) {
          return { label: o.label, color: o.color || statusColorFor(o.label).bg };
        }) : [];
        var draft = origOpts.map(function (o, i) {
          return { key: "opt:" + i + ":" + o.label, label: o.label, color: o.color };
        });
        var draftState = { nextNew: 0 };
        openModal("Edit property", "Rename the property, edit its options, or duplicate or delete it.",
          editPropertyBodyHtml(dbKey, col, draft), "Done", function () {
            var v = $("mPropName").value.trim();
            if (!v) { toast("Give the property a name first."); return false; }
            /* Added rows that were never named are dropped, not saved. */
            var kept = draft.filter(function (o) { return !(o.key.indexOf("new:") === 0 && !o.label); });
            var seen = {};
            for (var i = 0; i < kept.length; i++) {
              if (!kept[i].label) { toast("Option names cannot be empty."); return false; }
              if (seen[kept[i].label]) { toast("That option already exists."); return false; }
              seen[kept[i].label] = true;
            }
            var finalOpts = kept.map(function (o) { return { label: o.label, color: o.color }; });
            var changed = JSON.stringify(finalOpts) !== JSON.stringify(origOpts);
            if (v !== col.label) applyColumnRename(dbKey, colId, v);
            if (changed) {
              var valueMap = optionValueRemap(dbKey, col, origOpts, kept);
              updateColumnOptions(dbKey, colId, finalOpts, valueMap);
            }
            closeModal(); renderPage();
            toast("Property updated.");
          });
        bindEditProperty(dbKey, colId, draft, draftState);
      }
      function bindEditProperty(dbKey, colId, draft, draftState) {
        var byKey = function (key) {
          for (var i = 0; i < draft.length; i++) if (draft[i].key === key) return draft[i];
          return null;
        };
        var dropDraft = function (key) {
          for (var i = 0; i < draft.length; i++) if (draft[i].key === key) { draft.splice(i, 1); return; }
        };
        var bindOptRow = function (row, key) {
          var labelInput = row.querySelector("input[type=text]");
          var colorInput = row.querySelector("input[type=color]");
          var delBtn = row.querySelector("button");
          if (labelInput) labelInput.addEventListener("change", function () {
            var entry = byKey(key);
            if (!entry) return;
            var v = labelInput.value.trim();
            if (entry.key.indexOf("new:") === 0) {
              /* A brand-new row: left empty it means "never mind", and a
                 duplicate means "already there". Either way the row just
                 goes away, with no write. */
              if (!v) { dropDraft(key); row.remove(); return; }
              var dup = draft.some(function (o) { return o.key !== key && o.label === v; });
              if (dup) { toast("That option already exists."); dropDraft(key); row.remove(); return; }
            }
            entry.label = v;
          });
          if (colorInput) colorInput.addEventListener("change", function () {
            var entry = byKey(key);
            if (entry) entry.color = colorInput.value;
          });
          if (delBtn) delBtn.addEventListener("click", function () {
            dropDraft(key);
            row.remove();
          });
        };
        Array.prototype.forEach.call($("modalBody").querySelectorAll(".prop-opt-row"), function (row) {
          var keyEl = row.querySelector("[data-opt-key]");
          if (keyEl) bindOptRow(row, keyEl.getAttribute("data-opt-key"));
        });
        var add = $("epAddOpt");
        if (add) add.addEventListener("click", function () {
          var wrap = $("epOpts");
          var key = "new:" + (++draftState.nextNew);
          draft.push({ key: key, label: "", color: "#eef0f2" });
          var row = document.createElement("div");
          row.className = "prop-opt-row";
          row.innerHTML = '<input type="color" class="prop-opt-color" data-opt-key="' + esc(key) + '" value="#eef0f2" aria-label="Color for the new option">' +
            '<input type="text" class="prop-opt-label" data-opt-key="' + esc(key) + '" placeholder="New option" aria-label="New option name">' +
            '<button type="button" class="btn btn-small" data-opt-key="' + esc(key) + '">Remove</button>';
          wrap.appendChild(row);
          bindOptRow(row, key);
          var input = row.querySelector("input[type=text]");
          input.focus();
        });
        var dup = $("epDup");
        if (dup) dup.addEventListener("click", function () { duplicateProperty(dbKey, colId); closeModal(); renderPage(); });
        var del = $("epDel");
        if (del) del.addEventListener("click", function () { var col = colById(dbKey, colId); closeModal(); if (col) deleteColumnFlow(dbKey, col); });
      }
      /* Duplicate a property with its options and its values on every
         record. The copy is a custom column, so the original is untouched. */
      function duplicateProperty(dbKey, colId) {
        var col = colById(dbKey, colId);
        if (!col) return;
        var opts = col.options ? col.options.slice() : [];
        var newId = addColumnToDb(dbKey, col.label + " copy", col.type, opts, col.target || null);
        if (!newId) { toast("Could not duplicate the property."); return; }
        if (!isAutoType(col.type)) {
          if (isCrm(dbKey)) {
            var dbName = dbKey.split(":")[1];
            var touched = [];
            DBS[dbName].records.forEach(function (r) {
              if (r[col.id] !== undefined && r[col.id] !== null) { r[newId] = r[col.id]; touched.push({ db: dbName, rec: r }); }
            });
            if (touched.length) api.saveCrmRecords(touched);
          } else {
            rowsForDb(dbKey).forEach(function (row) {
              var v = rawValueForRow(dbKey, row, col);
              var rid = rowIdOf(dbKey, row);
              if (v !== "" && v != null) { setSeedCustomValue(dbKey, newId, rid, v); api.saveSeedCustomValue(dbKey, newId, rid, v); }
            });
          }
        }
        toast("Property \u201C" + col.label + "\u201D duplicated.");
      }
      /* Notion-style property editor: rename, change type, and edit
         type-specific options per column. Changing a type converts existing
         values where that is safe (text to number keeps numbers, dates parse
         to ISO, single values become tags) and warns before clearing values
         that cannot convert (anything to a Relation, Person, file, or
         automatic column, and text that is not a listed option). */
      var PROP_TYPE_OPTIONS = [
        ["text", "Text"], ["number", "Number"], ["money", "Money"], ["select", "Select"], ["tags", "Multi-select"],
        ["status", "Status (board-ready)"], ["date", "Date"], ["person", "Person"], ["file", "Files & media"],
        ["checkbox", "Checkbox"], ["url", "URL"], ["email", "Email"], ["phone", "Phone"], ["relation", "Relation"],
        ["created_time", "Created time"], ["created_by", "Created by"], ["updated_time", "Last edited time"],
        ["updated_by", "Last edited by"], ["place", "Place"], ["map", "Process tree"]
      ];
      function convertValue(value, toType, col) {
        if (value == null || value === "") return { value: "", lost: false };
        var s = String(value);
        if (toType === "text" || toType === "url" || toType === "email" || toType === "phone" || toType === "place") return { value: s, lost: false };
        if (toType === "number" || toType === "money") {
          var n = Number(s.replace(/[^0-9.\-]/g, ""));
          return isNaN(n) ? { value: "", lost: true } : { value: String(n), lost: false };
        }
        if (toType === "date") {
          var d = new Date(s);
          if (isNaN(d.getTime())) return { value: "", lost: true };
          return { value: d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"), lost: false };
        }
        if (toType === "checkbox") return { value: (s === "true" || s === "Yes" || s === "yes" || s === "1") ? "true" : "false", lost: false };
        if (toType === "select" || toType === "status") {
          var labels = optLabels(col.options);
          return labels.indexOf(s) !== -1 ? { value: s, lost: false } : { value: "", lost: true };
        }
        if (toType === "tags") {
          var parts = s.split(",").map(function (x) { return x.trim(); }).filter(Boolean);
          return { value: parts.join(","), lost: false };
        }
        return { value: "", lost: true };
      }
      function isCrm(dbKey) { return typeof dbKey === "string" && dbKey.indexOf("crm:") === 0; }
      function rowsForDb(dbKey) {
        if (isCrm(dbKey)) return db().records;
        var sd = seedDb(state.module, state.sub);
        return sd ? sd.rows : [];
      }
      function rawValueForRow(dbKey, row, col) {
        if (isCrm(dbKey)) return row[col.id];
        return col.custom ? seedCustomValue(dbKey, col.id, row[0]) : seedCellRaw(row, col);
      }
      function rowIdOf(dbKey, row) { return isCrm(dbKey) ? row.id : row[0]; }
      function changeColumnType(dbKey, colId, newType) {
        var col = colById(dbKey, colId);
        if (!col || col.type === newType) { renderPage(); return; }
        var rows = rowsForDb(dbKey);
        var converted = {};
        var lost = 0, filled = 0;
        var patch = { type: newType };
        if (newType === "select" || newType === "status" || newType === "tags") {
          /* Existing values become options, so nothing is lost on the way in. */
          var distinct = [];
          rows.forEach(function (row) {
            var v = rawValueForRow(dbKey, row, col);
            if (v == null || v === "") return;
            String(v).split(",").forEach(function (x) { x = x.trim(); if (x && distinct.indexOf(x) === -1) distinct.push(x); });
          });
          patch.options = distinct.map(function (label, i) { return { label: label, color: statusColorFor(label).bg }; });
        }
        if (!isAutoType(newType)) {
          /* Convert against the new options when the new type is a choice
             list, since the old options no longer apply. */
          var convCol = (newType === "select" || newType === "status" || newType === "tags") ? { options: patch.options } : col;
          rows.forEach(function (row) {
            var raw = rawValueForRow(dbKey, row, col);
            var res = convertValue(raw, newType, convCol);
            if (raw != null && raw !== "") { filled++; if (res.lost) lost++; }
            converted[rowIdOf(dbKey, row)] = res.value;
          });
        }
        var doChange = function () {
          /* Auto columns display record meta, so the stored values are left
             alone when a column becomes one. */
          if (!isAutoType(newType)) patch.values = converted;
          api.updateColumn(dbKey, colId, patch);
          closeModal(); renderPage();
          toast("Column type changed to " + TYPE_LABELS[newType] + (lost ? ". " + lost + " value" + (lost === 1 ? "" : "s") + " could not be converted and were cleared." : "."));
        };
        if (lost > 0) {
          openModal("Change column type?", "Changing \u201C" + col.label + "\u201D from " + (TYPE_LABELS[col.type] || col.type) + " to " + (TYPE_LABELS[newType] || newType) + " will clear " + lost + " value" + (lost === 1 ? "" : "s") + " that cannot be converted." + (filled - lost > 0 ? " " + (filled - lost) + " value" + ((filled - lost) === 1 ? "" : "s") + " will convert." : ""),
            '<p class="m-sub" style="margin:0">You can undo this only by changing the type back; cleared values do not come back.</p>', "Change type", doChange);
        } else {
          doChange();
        }
      }
      function setColOptionsInMemory(dbKey, colId, newOptions) {
        var list = CUSTOM_COLS[dbKey] = CUSTOM_COLS[dbKey] || [];
        for (var i = 0; i < list.length; i++) {
          if (list[i].id === colId) { list[i].options = newOptions; return; }
        }
        /* No stored entry yet (a base column whose options were never edited):
           create an override row so the in-memory schema matches the server. */
        var col = colById(dbKey, colId);
        if (col) list.push({ id: colId, label: col.label, type: col.type, options: newOptions, custom: !!col.custom });
      }
      function updateColumnOptions(dbKey, colId, newOptions, valueMap) {
        var col = colById(dbKey, colId);
        setColOptionsInMemory(dbKey, colId, newOptions);
        if (valueMap) {
          Object.keys(valueMap).forEach(function (rowId) { applyValueInMemory(dbKey, col, rowId, valueMap[rowId]); });
        }
        var patch = { options: newOptions };
        if (valueMap) patch.values = valueMap;
        api.updateColumn(dbKey, colId, patch);
        renderPage();
      }
      /* Mirror a value change into the in-memory store (seeded row cell,
         custom value, or CRM record field) so the table shows it at once. */
      function applyValueInMemory(dbKey, col, rowId, val) {
        if (!col) return;
        if (isCrm(dbKey)) {
          var d = DBS[dbKey.split(":")[1]];
          var rec = d && d.records.filter(function (r) { return r.id === rowId; })[0];
          if (rec) rec[col.id] = val;
          return;
        }
        if (col.custom) { setSeedCustomValue(dbKey, col.id, rowId, val); return; }
        var parts = dbKey.split(":");
        var sd = seedDb(parts[0], parts[1]);
        if (sd) {
          var row = sd.rows.filter(function (r) { return r[0] === rowId; })[0];
          if (row) row[col.seedIdx + 1] = val;
        }
      }
      /* Value remap for a staged option edit: given the options as they
         were when the editor opened and the draft as Done sees it, work
         out which record values must move. Renames follow the new label,
         deletes clear the value (or drop that tag), and a label that was
         deleted but re-added as a new option keeps its values. Returns
         the {rowId: value} map, or null when no record value changes. */
      function optionValueRemap(dbKey, col, origOpts, draftOpts) {
        var byKey = {};
        var addedLabels = {};
        draftOpts.forEach(function (o) {
          byKey[o.key] = o;
          if (o.key.indexOf("new:") === 0 && o.label) addedLabels[o.label] = true;
        });
        var remap = {};
        origOpts.forEach(function (o, i) {
          var d = byKey["opt:" + i + ":" + o.label];
          if (!d) { if (!addedLabels[o.label]) remap[o.label] = ""; }
          else if (d.label !== o.label) remap[o.label] = d.label;
        });
        if (!Object.keys(remap).length) return null;
        var values = {};
        var changed = false;
        rowsForDb(dbKey).forEach(function (row) {
          var raw = rawValueForRow(dbKey, row, col);
          if (raw == null || raw === "") return;
          if (col.type === "tags") {
            var parts = String(raw).split(",").map(function (x) { return x.trim(); });
            var hit = false;
            var next = parts.map(function (p) {
              if (Object.prototype.hasOwnProperty.call(remap, p)) { hit = true; return remap[p]; }
              return p;
            }).filter(function (p) { return p !== ""; });
            if (hit) { values[rowIdOf(dbKey, row)] = next.join(","); changed = true; }
          } else if (Object.prototype.hasOwnProperty.call(remap, String(raw))) {
            values[rowIdOf(dbKey, row)] = remap[String(raw)];
            changed = true;
          }
        });
        return changed ? values : null;
      }
      function renameOption(dbKey, colId, idx, newLabel, quiet) {
        var col = colById(dbKey, colId);
        var opts = editableOptions(dbKey, col);
        if (!opts[idx]) { renderPage(); return; }
        var oldLabel = opts[idx].label;
        if (!newLabel || newLabel === oldLabel) { renderPage(); return; }
        opts[idx].label = newLabel;
        var values = {};
        rowsForDb(dbKey).forEach(function (row) {
          var raw = rawValueForRow(dbKey, row, col);
          if (raw == null || raw === "") return;
          if (col.type === "tags") {
            var parts = String(raw).split(",").map(function (x) { return x.trim(); });
            if (parts.indexOf(oldLabel) !== -1) values[rowIdOf(dbKey, row)] = parts.map(function (x) { return x === oldLabel ? newLabel : x; }).join(",");
          } else if (String(raw) === oldLabel) {
            values[rowIdOf(dbKey, row)] = newLabel;
          }
        });
        updateColumnOptions(dbKey, colId, opts, values);
        if (!quiet) toast("Option renamed to \u201C" + newLabel + "\u201D.");
      }
      /* Properties panel option renames are staged in a draft until Done,
         like the Edit property dialog: typing a new name writes nothing.
         Done applies every staged rename (resolved by the original label,
         so renames in the same column do not shift each other); closing
         the panel, or any other edit that re-renders it, discards the
         draft. */
      function stagePropRename(dbKey, colId, idx, newLabel) {
        var col = colById(dbKey, colId);
        var opts = col ? editableOptions(dbKey, col) : [];
        var origLabel = opts[idx] ? opts[idx].label : "";
        var list = (PROPS_DRAFTS[dbKey] = PROPS_DRAFTS[dbKey] || []);
        for (var i = 0; i < list.length; i++) {
          if (list[i].colId === colId && list[i].idx === idx) {
            if (!newLabel || newLabel === origLabel) list.splice(i, 1);
            else list[i].newLabel = newLabel;
            return;
          }
        }
        if (newLabel && newLabel !== origLabel) list.push({ colId: colId, idx: idx, origLabel: origLabel, newLabel: newLabel });
      }
      function applyPropRenames(dbKey) {
        var list = PROPS_DRAFTS[dbKey] || [];
        PROPS_DRAFTS[dbKey] = [];
        var applied = 0;
        list.forEach(function (staged) {
          var col = colById(dbKey, staged.colId);
          if (!col) return;
          var opts = editableOptions(dbKey, col);
          var idx = -1;
          for (var i = 0; i < opts.length; i++) if (opts[i].label === staged.origLabel) { idx = i; break; }
          if (idx === -1) idx = staged.idx;
          if (opts[idx] && opts[idx].label !== staged.newLabel) { renameOption(dbKey, staged.colId, idx, staged.newLabel, true); applied++; }
        });
        return applied;
      }
      function recolorOption(dbKey, colId, idx, color) {
        var col = colById(dbKey, colId);
        var opts = editableOptions(dbKey, col);
        opts[idx].color = color;
        setColOptionsInMemory(dbKey, colId, opts);
        api.updateColumn(dbKey, colId, { options: opts });
        renderPage();
      }
      function deleteOption(dbKey, colId, idx) {
        var col = colById(dbKey, colId);
        var opts = editableOptions(dbKey, col);
        var oldLabel = opts[idx].label;
        opts.splice(idx, 1);
        var values = {};
        rowsForDb(dbKey).forEach(function (row) {
          var raw = rawValueForRow(dbKey, row, col);
          if (raw == null || raw === "") return;
          if (col.type === "tags") {
            var parts = String(raw).split(",").map(function (x) { return x.trim(); }).filter(function (x) { return x !== oldLabel; });
            if (parts.length !== String(raw).split(",").length) values[rowIdOf(dbKey, row)] = parts.join(",");
          } else if (String(raw) === oldLabel) {
            values[rowIdOf(dbKey, row)] = "";
          }
        });
        updateColumnOptions(dbKey, colId, opts, values);
        toast("Option removed.");
      }
      function addOptionFlow(dbKey, colId) {
        var col = colById(dbKey, colId);
        openModal("Add option", "A new choice for \u201C" + col.label + "\u201D.",
          '<div class="m-field"><label for="mOpt">Option label</label><input id="mOpt" type="text" placeholder="e.g. In review"></div>',
          "Add option", function () {
            var v = $("mOpt").value.trim(); if (!v) { toast("Give the option a label first."); return false; }
            var opts = editableOptions(dbKey, col);
            if (opts.some(function (o) { return o.label === v; })) { toast("That option already exists."); return false; }
            opts.push({ label: v, color: statusColorFor(v).bg });
            setColOptionsInMemory(dbKey, colId, opts);
            api.updateColumn(dbKey, colId, { options: opts });
            closeModal(); renderPage(); toast("Option \u201C" + v + "\u201D added.");
          });
      }
      function setColumnFormat(dbKey, colId, fmt) {
        var col = colById(dbKey, colId);
        var opts = (col.options || []).filter(function (o) { return !(typeof o === "string" && o.indexOf("fmt:") === 0); });
        opts.push("fmt:" + fmt);
        api.updateColumn(dbKey, colId, { options: opts });
        renderPage();
        toast("Format updated.");
      }
      function propOptionsHtml(dbKey, col) {
        if (col.type === "select" || col.type === "status" || col.type === "tags") {
          var opts = editableOptions(dbKey, col);
          var rows = opts.map(function (o, i) {
            var color = o.color || statusColorFor(o.label).bg;
            return '<div class="prop-opt-row"><input type="color" class="prop-opt-color" data-opt-color="' + col.id + '" data-opt-index="' + i + '" value="' + esc(color) + '" aria-label="Color for ' + esc(o.label) + '">' +
              '<input type="text" class="prop-opt-label" data-opt-label="' + col.id + '" data-opt-index="' + i + '" value="' + esc(o.label) + '" aria-label="Option name">' +
              '<button type="button" class="btn btn-small" data-opt-del="' + col.id + '" data-opt-index="' + i + '">Remove</button></div>';
          }).join("");
          return '<div class="prop-opts">' + rows + '<button type="button" class="btn btn-small" data-opt-add="' + col.id + '">+ Add option</button></div>';
        }
        if (col.type === "number" || col.type === "money") {
          var dec = colFormat(col);
          return '<div class="prop-opts"><label class="prop-fmt">Decimals <select data-prop-fmt="' + col.id + '" data-prop-fmt-kind="number"><option value="0"' + (dec !== "2" ? " selected" : "") + '>0</option><option value="2"' + (dec === "2" ? " selected" : "") + '>2</option></select></label></div>';
        }
        if (col.type === "date") {
          var dfmt = colFormat(col);
          return '<div class="prop-opts"><label class="prop-fmt">Date format <select data-prop-fmt="' + col.id + '" data-prop-fmt-kind="date"><option value="short"' + (dfmt !== "long" ? " selected" : "") + '>Short (Dec 5, 2026)</option><option value="long"' + (dfmt === "long" ? " selected" : "") + '>Long (December 5, 2026)</option></select></label></div>';
        }
        if (col.type === "relation") {
          var target = col.target ? (allDatabases().filter(function (d) { return d.dbKey === col.target; })[0] || null) : null;
          return '<div class="prop-opts"><p class="prop-note">Links to: <strong>' + esc(target ? target.label : (col.target || "unknown database")) + '</strong>. The target is set when the column is added.</p></div>';
        }
        if (isAutoType(col.type)) {
          return '<div class="prop-opts"><p class="prop-note">Automatic. Filled in when a record is created or edited; not typed in.</p></div>';
        }
        return "";
      }
      function propsPanelHtml(dbKey) {
        if (!PROPS_OPEN[dbKey]) return "";
        if (!canEditDb(dbKey)) return "";
        var schema = schemaFor(dbKey);
        var hidden = HIDDEN_COLS[dbKey] || [];
        var rows = schema.map(function (c) {
          var isHidden = hidden.indexOf(c.id) !== -1;
          var locked = isCrm(dbKey) && (c.id === "name" || c.type === "relation" || c.id === "owner");
          /* A Process tree column links a workflow to its canvas; its type
             is part of that wiring, so it cannot be changed here. */
          var typeLocked = locked || c.type === "map" || !!c.computed;
          var typeSel = '<select class="prop-type" data-prop-type="' + c.id + '"' + (typeLocked ? " disabled" : "") + ">" +
            PROP_TYPE_OPTIONS.map(function (t) { return '<option value="' + t[0] + '"' + (c.type === t[0] ? " selected" : "") + ">" + esc(t[1]) + "</option>"; }).join("") + "</select>";
          return '<div class="prop-row"><div class="prop-head">' +
            '<input class="prop-name" type="text" data-prop-name="' + c.id + '" value="' + esc(c.label) + '" aria-label="Column name"' + (c.computed ? " disabled" : "") + '>' +
            typeSel +
            '<button type="button" class="eye-btn' + (isHidden ? " off" : "") + '" data-toggle-col="' + c.id + '" aria-label="Toggle column ' + esc(c.label) + '">' + (isHidden ? "Hidden" : "Shown") + "</button></div>" +
            (locked ? '<p class="prop-note">Built-in column. Its name can change, but its type is part of how this database works.</p>' : "") +
            (c.computed ? '<p class="prop-note">Computed live from jobs, time, expenses, and invoices. Not typed in.</p>' : "") +
            (c.type === "map" ? '<p class="prop-note">Links a workflow to its process tree. Set it on the workflow record.</p>' : "") +
            (c.computed ? "" : propOptionsHtml(dbKey, c)) + "</div>";
        }).join("");
        /* DELETE DATABASE: a danger zone at the bottom of Properties, where
           a user shaping a database would look for it. The core CRM
           databases are not deletable, so they get no button here. */
        var delParts = dbKey.split(":");
        var delSub = findSub(delParts[0], delParts[1]);
        var delLabel = delSub ? delSub.label : dbKey;
        var danger = (!isCoreCrmDb(dbKey) && SEED[dbKey])
          ? '<div class="props-danger" style="margin-top:16px;border-top:1px solid var(--line);padding-top:12px"><h4 style="margin:0 0 4px">Delete this database</h4>' +
            '<p class="prop-note">Removes “' + esc(delLabel) + '” and everything in it: records, views, columns, and saved searches. This cannot be undone.</p>' +
            '<button type="button" class="btn btn-danger" id="propsDeleteDbBtn">Delete this database</button></div>'
          : "";
        return '<div class="props-panel"><h3>Properties</h3><p class="fp-note">Edit each column: rename it, change its type, and set its options. Hiding a column never deletes its data. Option renames apply when you press Done; closing the panel first discards them.</p>' + rows +
          '<button type="button" class="btn" id="propsAddColBtn" style="margin-top:10px">+ Add a column</button>' +
          '<button type="button" class="btn btn-primary" id="propsDoneBtn" style="margin-top:10px;margin-left:8px">Done</button>' + danger + '</div>';
      }

      function toolbar(d, shown) {
        var dbKey = currentDbKey();
        var editable = canEditDb(dbKey);
        var av = activeView(dbKey);
        var fCount = (FILTERS[dbKey] || []).length;
        var gl = d.groupLabel.toLowerCase();
        var groupPlural = gl.slice(-1) === "s" ? gl + "es" : gl + "s";
        var groupOpts = '<option value="all">All ' + groupPlural + "</option>" + d.groups.map(function (g) {
          return '<option value="' + esc(g) + '"' + (state.groupFilter === g ? " selected" : "") + ">" + esc(g) + "</option>";
        }).join("");
        var sortOpts = '<option value="date"' + (state.sort === "date" ? " selected" : "") + ">Sort: " + d.dateLabel + "</option>" +
          '<option value="name"' + (state.sort === "name" ? " selected" : "") + ">Sort: Name</option>" +
          (d.id === "deals" ? '<option value="value"' + (state.sort === "value" ? " selected" : "") + ">Sort: Value</option>" : "");
        return '<div class="toolbar">' +
          '<label class="search-box">' + ICONS.search + '<input id="q" type="search" placeholder="Search ' + d.label.toLowerCase() + '…" value="' + esc(state.query) + '" aria-label="Search records"></label>' +
          (av.type === "table" ? '<select id="groupFilter" aria-label="Filter by ' + d.groupLabel + '">' + groupOpts + "</select>" : "") +
          "<select id=\"sortSel\" aria-label=\"Sort records\">" + sortOpts + "</select>" +
          '<button type="button" class="btn" id="filterBtn">Filter' + (fCount ? ' <span class="btn-badge">' + fCount + "</span>" : "") + "</button>" +
          (editable ? '<button type="button" class="btn" id="propsBtn">Properties</button>' : "") +
          (editable ? '<button type="button" class="btn" id="addColBtn">+ Column</button>' : "") +
          countsBtnHtml(dbKey) +
          '<span class="spacer"></span>' +
          (editable ? '<button type="button" class="btn btn-primary" id="newBtn">+ New ' + d.kind.toLowerCase() + "</button>" : readOnlyTagHtml()) +
          "</div>";
      }
      function seedToolbarHtml(dbKey, shown, total, labelSingular) {
        var fCount = (FILTERS[dbKey] || []).length;
        var editable = canEditDb(dbKey);
        return '<div class="toolbar">' +
          '<label class="search-box">' + ICONS.search + '<input id="seedQ" type="search" placeholder="Search records…" value="' + esc(state.query) + '" aria-label="Search records"></label>' +
          '<button type="button" class="btn" id="filterBtn">Filter' + (fCount ? ' <span class="btn-badge">' + fCount + "</span>" : "") + "</button>" +
          (editable ? '<button type="button" class="btn" id="propsBtn">Properties</button>' : "") +
          (editable ? '<button type="button" class="btn" id="addColBtn">+ Column</button>' : "") +
          countsBtnHtml(dbKey) +
          (editable && dbKey === "workflows:process-maps" ? '<button type="button" class="btn btn-primary" id="newMapBtn">+ New process tree</button>' : "") +
          (editable && dbKey === RECUR_DB ? '<button type="button" class="btn btn-primary" id="recurRunBtn">Run billing now · ' + recurDueRetainers().length + ' due</button>' : "") +
          (editable ? '<button type="button" class="btn btn-primary" id="newSeedBtn">+ New record</button>' : readOnlyTagHtml()) +
          '<span class="spacer"></span></div>';
      }

      /* Count/sum footer at the bottom of table views, Notion-style:
         record count ("4 records", or "4 of 4 records" when filtered) plus
         sums for Number/Money columns. Toggled by the Counts button in the
         toolbar; on by default. */
      function tableFooter(dbKey, shownRows, totalRows, schema, valueFn) {
        if (FOOTER_ON[dbKey] === false) return "";
        var countText = shownRows.length === totalRows
          ? shownRows.length + " record" + (shownRows.length === 1 ? "" : "s")
          : shownRows.length + " of " + totalRows + " records";
        var sums = [];
        schema.forEach(function (col) {
          if (col.type !== "money" && col.type !== "number") return;
          /* A percent column is a rate, not an amount: summing the rates
             (six 7% tax rates into "Tax rate %: 42") is nonsense. The %
             lives in the label, so skip the sum for any column labelled
             as a percent. */
          if (/%\s*$/.test(col.label || "")) return;
          var sum = 0, any = false;
          shownRows.forEach(function (item) {
            var raw = valueFn(item, col);
            if (raw == null || raw === "") return;
            var n = Number(raw);
            if (!isNaN(n)) { sum += n; any = true; }
          });
          if (any) sums.push(esc(col.label) + ": " + (col.type === "money" ? moneyFmt(sum, colFormat(col)) : numberFmt(sum, colFormat(col))));
        });
        return '<div class="table-footer"><span class="tf-count">' + countText + "</span>" +
          (sums.length ? '<span class="tf-sums">' + sums.join(" · ") + "</span>" : "") + "</div>";
      }
      function countsBtnHtml(dbKey) {
        var on = FOOTER_ON[dbKey] !== false;
        return '<button type="button" class="btn" id="countsBtn" aria-pressed="' + (on ? "true" : "false") + '" title="Show or hide the count and sums at the bottom of the table">Counts: ' + (on ? "On" : "Off") + "</button>";
      }

      /* Visible Edit and Delete actions on every table row. Edit opens the
         record panel; Delete asks first, then removes the record. On the
         automations table each row also gets Run, which runs that rule
         now for testing. */
      function rowActionsHtml(id, isSeed, dbKey) {
        var key = dbKey || currentDbKey();
        var editable = canEditDb(key);
        var run = editable && key === "workflows:automations"
          ? '<button type="button" class="row-act" data-automation-run="' + id + '" title="Run this automation now">Run</button>'
          : "";
        /* SOCIAL PUBLISHING (v1): Publish now on a Draft or Scheduled
           row, Retry on a Failed row. Publishing and Published rows get
           no button: one is already going out, the other is done. */
        var social = "";
        if (editable && isSeed && key === SOCIAL_DB_KEY) {
          var ssd = SEED[key];
          var srow = ssd && ssd.rows.filter(function (x) { return x[0] === id; })[0];
          var stIdx = ssd ? ssd.cols.findIndex(function (c) { return c[0] === "Status"; }) : -1;
          var st = srow && stIdx >= 0 ? String(srow[stIdx + 1] || "") : "";
          if (st === "Failed") social = '<button type="button" class="row-act" data-social-publish="' + id + '" title="Retry publishing this post">Retry</button>';
          else if (st === "Draft" || st === "Scheduled") social = '<button type="button" class="row-act" data-social-publish="' + id + '" title="Publish this post now">Publish now</button>';
        }
        return social + run +
          '<button type="button" class="row-act" data-' + (isSeed ? "seed" : "crm") + '-row-edit="' + id + '" title="Edit this record">Edit</button>' +
          (editable ? '<button type="button" class="row-act row-act-del" data-' + (isSeed ? "seed" : "crm") + '-row-del="' + id + '" title="Delete this record">Delete</button>' : "");
      }
      function confirmDeleteSeedRecord(dbKey, id) {
        var parts = dbKey.split(":");
        var sd = seedDb(parts[0], parts[1]);
        var row = sd ? sd.rows.filter(function (x) { return x[0] === id; })[0] : null;
        openModal("Delete record?", "This removes “" + (row ? cellText(row[1]) : id) + "” from this database. This cannot be undone.",
          '<p class="m-sub" style="margin:0">The record is gone from every view.</p>', "Delete record", function () {
            if (sd) sd.rows = sd.rows.filter(function (x) { return x[0] !== id; });
            api.deleteSeedRow(dbKey, id);
            q2cSeedRowDeleted(dbKey, row);
            closeModal(); closePanel(); renderPage(); toast("Record deleted from the database.");
          });
        $("modalSave").classList.add("btn-danger");
        setTimeout(function () { $("modalSave").classList.remove("btn-danger"); }, 0);
      }
      function confirmDeleteCrmRecord(id) {
        var d = db();
        var r = d.records.filter(function (x) { return x.id === id; })[0];
        openModal("Delete " + d.kind.toLowerCase() + "?", "This removes “" + (r ? r.name : id) + "” from the database. This cannot be undone.",
          '<p class="m-sub" style="margin:0">Linked records keep their other fields; the link to this record is cleared.</p>', "Delete", function () {
            d.records = d.records.filter(function (x) { return x.id !== id; });
            if (d.id === "companies") DBS.deals.records.concat(DBS.contacts.records).forEach(function (x) { if (x.companyId === id) x.companyId = null; });
            if (d.id === "contacts") DBS.deals.records.forEach(function (x) { if (x.contactId === id) x.contactId = null; });
            api.deleteCrmRecord(d.id, id);
            closeModal(); renderPage(); toast(d.kind + " deleted from the database.");
          });
        $("modalSave").classList.add("btn-danger");
        setTimeout(function () { $("modalSave").classList.remove("btn-danger"); }, 0);
      }
      /* DELETE DATABASE: the whole database goes, not one record: its rows,
         views, columns, labels, hidden-column settings, active view, record
         metadata, and saved searches that query it, in one server
         transaction. The three core CRM databases cannot be deleted (the
         CRM pages and relations hard-code them); every other database can.
         After the delete the app lands on All databases, where the row is
         gone; a user-created database also leaves the sidebar, and a seeded
         one is hidden there by the deleted marker the server leaves. */
      function isCoreCrmDb(dbKey) { return dbKey === "crm:deals" || dbKey === "crm:contacts" || dbKey === "crm:companies"; }
      function confirmDeleteDatabase(dbKey, label) {
        if (isCoreCrmDb(dbKey)) { toast("The core CRM databases cannot be deleted."); return; }
        var parts = dbKey.split(":");
        var sd = seedDb(parts[0], parts[1]);
        var count = sd ? sd.rows.length : 0;
        openModal("Delete database?", "This removes “" + label + "” and its " + count + " record" + (count === 1 ? "" : "s") + ", its views, columns, and saved searches. This cannot be undone.",
          '<p class="m-sub" style="margin:0">The database is gone from every view, the sidebar, and All databases.</p>', "Delete database", function () {
            api.deleteDatabase(dbKey).then(function (res) {
              if (!res || !res.ok) { toast("Could not delete the database."); return; }
              delete SEED[dbKey];
              delete META[dbKey];
              var subs = SUBPAGES[parts[0]] || [];
              SUBPAGES[parts[0]] = subs.filter(function (s) { return (s.key || slugify(s.label)) !== parts[1]; });
              PROPS_OPEN[dbKey] = false;
              closeModal();
              state.module = "databases"; state.selected = "databases"; state.sub = "all-databases"; state.page = null; state.query = ""; state.groupFilter = "all";
              renderPage();
              toast("Database “" + label + "” deleted.");
            });
          });
        $("modalSave").classList.add("btn-danger");
        setTimeout(function () { $("modalSave").classList.remove("btn-danger"); }, 0);
      }
      function addSeedRecord(dbKey) {
        api.createSeedRow(dbKey).then(function (res) {
          if (!res || !res.ok || !res.id) { toast("Could not add a record."); return; }
          var parts = dbKey.split(":");
          var sd = seedDb(parts[0], parts[1]); if (!sd) return;
          sd.rows.push(res.cells);
          /* MULTI-ENTITY (Part 3): a new record defaults to the active
             entity, so it lands in the books the user is working in. */
          var entIdx = -1;
          for (var i = 0; i < sd.cols.length; i++) if (sd.cols[i][0] === "Entity") { entIdx = i; break; }
          if (entIdx !== -1 && dbKey !== "users:entities" && dbKey !== "users:entity-access" && !res.cells[entIdx + 1]) {
            res.cells[entIdx + 1] = state.activeEntity;
            api.saveSeedCell(dbKey, res.id, entIdx, state.activeEntity);
          }
          (META[dbKey] = META[dbKey] || {})[res.id] = { createdAt: TODAY, createdBy: "Ron Burgundy", updatedAt: TODAY, updatedBy: "Ron Burgundy" };
          renderPage();
          /* A new workflow opens in the full-page builder, not the
             record side panel (Stream 3). */
          if (dbKey === "workflows:workflows") { openWorkflow(res.id); toast("New workflow added. Fill in the details."); return; }
          openSeedRecord(parts[0], parts[1], res.id);
          toast("New record added. Fill in the details on the right.");
        });
      }

      /* Table grouping, Notion-style: collapsible sections, one per value
         of the view's group column. A record with several tags appears under
         each of its tags. */
      function groupedTableBody(dbKey, view, items, valueFn, rowHtmlFn, colCount) {
        var gCol = colById(dbKey, view.groupBy);
        if (!gCol) return null;
        var groups = [];
        var byGroup = {};
        items.forEach(function (item) {
          var vals = groupValuesFor(valueFn(item, gCol), gCol);
          vals.forEach(function (v) {
            if (!byGroup[v]) { byGroup[v] = []; groups.push(v); }
            byGroup[v].push(item);
          });
        });
        if (!groups.length) return null;
        var key = dbKey + ":" + view.id;
        return groups.map(function (g) {
          var collapsed = !!GROUP_COLLAPSED[key + ":" + g];
          var head = '<tr class="group-head" data-group-toggle="' + esc(key + ":" + g) + '"><td colspan="' + colCount + '"><span class="group-caret">' + (collapsed ? "▸" : "▾") + "</span> " + esc(gCol.label) + ": <strong>" + esc(g) + '</strong> <span class="group-count">' + byGroup[g].length + "</span></td></tr>";
          if (collapsed) return head;
          return head + byGroup[g].map(rowHtmlFn).join("");
        }).join("");
      }

      /* ================= Table view ================= */
      function crmCellHtml(d, col, r) {
        var id = col.id;
        /* Live profitability column (feature f22): computed from jobs,
           time, expenses and invoices, in the company's own entity. */
        if (col.computed) {
          var pv = profitClientValue(r.id, col.profitKey);
          if (col.type === "money") return '<span class="money">' + moneyFmt(pv) + "</span>";
          return esc(String(pv));
        }
        if (id === "name") {
          if (d.id === "contacts") return '<span class="cell-title">' + esc(r.name) + '</span><div class="cell-sub">' + esc(r.role || "") + "</div>";
          return '<span class="cell-title">' + esc(r.name) + "</span>";
        }
        if (id === "company") return '<span class="rel-chips">' + relChip("companies", findRec("companies", r.companyId)) + "</span>";
        if (id === "contact") return '<span class="rel-chips">' + relChip("contacts", findRec("contacts", r.contactId)) + "</span>";
        if (id === "dealsRel") return d.id === "contacts" ? relChipList("deals", dealsForContact(r.id)) : relChipList("deals", dealsForCompany(r.id));
        if (id === "contactsRel") return relChipList("contacts", contactsForCompany(r.id));
        if (id === "owner") return avatarFor(r.owner);
        if (isAutoType(col.type)) return esc(autoValue(currentDbKey(), col, r.id));
        if (col.type === "relation") return '<span class="rel-chips">' + markerChip(r[id]) + "</span>";
        if (col.type === "tags") return tagChips(r[id]);
        if (col.type === "select") return (r[id] === "" || r[id] == null) ? '<span class="rel-empty">No value</span>' : chipFor(d, String(r[id]), optColor(col.options, String(r[id])));
        if (col.type === "status") return chipFor(d, r[id] || "", optColor(col.options, String(r[id] || "")));
        if (col.type === "file") return fileThumb(r[id]);
        if (col.type === "checkbox") return checkboxCell(currentDbKey(), col, r.id, r[id] === true || r[id] === "true");
        if (col.type === "url") return r[id] ? '<a class="cell-link" href="' + esc(normalizeUrl(r[id])) + '" target="_blank" rel="noopener">' + esc(r[id]) + "</a>" : "";
        if (col.type === "email") return r[id] ? '<a class="cell-link" href="mailto:' + esc(r[id]) + '">' + esc(r[id]) + "</a>" : "";
        if (col.type === "phone") return r[id] ? '<a class="cell-link" href="tel:' + esc(String(r[id]).replace(/[^0-9+]/g, "")) + '">' + esc(r[id]) + "</a>" : "";
        if (col.type === "person") return personChip(String(r[id] || ""));
        if (col.type === "place") return clampText(r[id] == null ? "" : String(r[id]));
        if (col.type === "money") return '<span class="money">' + moneyFmt(r[id], colFormat(col)) + "</span>";
        if (col.type === "date") return r[id] ? dateCell(r[id], { deadline: id === d.dateProp, done: d.id === "deals" && (r.stage === "Won" || r.stage === "Lost"), format: colFormat(col) }) : '<span class="rel-empty">No date</span>';
        if (col.type === "number") return numberFmt(r[id], colFormat(col));
        return clampText(r[id] == null ? "" : String(r[id]));
      }
      function columnsFor(d) {
        var dbKey = currentDbKey();
        return visibleSchema(dbKey).map(function (col) {
          return { id: col.id, lbl: col.label, type: col.type, main: col.type === "title", computed: col.computed, profitKey: col.profitKey, get: function (r) { return crmCellHtml(d, col, r); } };
        });
      }
      function thHtml(col) {
        return '<th><span class="th-inner"><span class="th-label">' + esc(col.lbl || col.label) + '</span><span class="th-type">' + esc(TYPE_LABELS[col.type] || col.type) + '</span>' +
          '<button type="button" class="col-menu-btn" data-colmenu="' + col.id + '" aria-label="Options for column ' + esc(col.lbl || col.label) + '" title="Rename, filter, or make a view from this column">▾</button></span>' +
          '<span class="col-resize" data-col-resize="' + esc(col.id) + '" title="Drag to resize this column. Double-click to reset."></span></th>';
      }
      /* "overdue" is only for deadline-type dates (due dates, renewals,
         next steps). Start dates, log timestamps, completed items, and
         last-sync dates never show it. */
      function dateCell(iso, opts) {
        opts = opts || {};
        var late = !!opts.deadline && !opts.done && iso && iso < TODAY;
        return '<span class="date-cell' + (late ? " overdue" : "") + '"><span class="date-nowrap">' + fmtDate(iso, opts.format) + "</span>" + (late ? ' <span class="date-overdue">· overdue</span>' : "") + "</span>";
      }
      function rowIsDone(sd, row) {
        for (var i = 0; i < sd.cols.length; i++) {
          var t = sd.cols[i][1];
          if (t === "chip" && isDoneValue(row[i + 1])) return true;
        }
        return false;
      }
      function tableView(d, rows) {
        var dbKey = currentDbKey();
        var cols = columnsFor(d);
        if (!rows.length) return emptyState(d) + '<p class="result-note" style="margin-top:10px">Use Filter above to loosen the filters, or add a column with + Column.</p>';
        var av = activeView(currentDbKey());
        var cg = tableColgroup(cols.map(function (c) { return c.id; }), av);
        var head = cols.map(function (c) { return thHtml(c); }).join("") + (canEditDb(dbKey) ? '<th class="th-add"><button type="button" class="add-col-btn" data-addcol="1" aria-label="Add a column" title="Add a column">+</button></th>' : '<th class="th-add"></th>');
        var rowHtml = function (r) {
          return '<tr data-open="' + r.id + '">' + cols.map(function (c) {
            return '<td data-lbl="' + esc(c.lbl) + '"' + (c.main ? ' class="cell-main"' : "") + ">" + choiceCellButton(dbKey, c.id, c.type, c.lbl, r.id, c.get(r)) + "</td>";
          }).join("") + '<td class="row-actions">' + rowActionsHtml(r.id, false) + "</td></tr>";
        };
        var grouped = av.groupBy ? groupedTableBody(currentDbKey(), av, rows, function (r, col) { return recordValueForCol(currentDbKey(), r, col); }, rowHtml, cols.length + 2) : null;
        var body = grouped !== null ? grouped : rows.map(rowHtml).join("");
        var groupNote = grouped !== null ? '<p class="result-note" style="margin:0 0 10px">Table grouped by <strong>' + esc((colById(currentDbKey(), av.groupBy) || {}).label || "") + '</strong>. Change the grouping from this view\u2019s ▾ menu.</p>' : "";
        return groupNote + '<div class="table-wrap"><table class="db' + (cg ? " db-resized" : "") + '"' + (cg ? ' style="width:' + cg.total + 'px"' : "") + ">" + (cg ? cg.html : "") + "<thead><tr>" + head + "</tr></thead><tbody>" + body + "</tbody></table></div>" +
          /* The footer total counts only entity-visible records: the old
             d.records.length counted rows the active entity cannot see,
             so the footer read one more than the table showed. */
          tableFooter(currentDbKey(), rows, d.records.filter(function (r) { return crmRecordVisible(d.id, r); }).length, cols.map(function (c) { return { id: c.id, label: c.lbl, type: c.type }; }), function (r, col) { var fc = colById(currentDbKey(), col.id); if (fc && fc.computed) return profitClientValue(r.id, fc.profitKey); return r[col.id]; }) +
          '<p class="result-note" style="margin-top:10px">Tip: open a column menu (▾) to rename it, filter by it, or turn a Date column into a calendar view and a Status, Select, Multi-select, or Person column into a board view. Drag a column\u2019s right edge to resize it; double-click the edge to reset it.</p>';
      }

      /* ================= Board view ================= */
      function boardGroupsFor(dbKey, view, rows) {
        var col = colById(dbKey, view.groupBy);
        var groups = [];
        if (col && (col.type === "status" || col.type === "select") && col.options && col.options.length) groups = optLabels(col.options);
        if (!groups.length) {
          rows.forEach(function (r) {
            groupValuesFor(recordValueForCol(dbKey, r, col || { id: "" }), col).forEach(function (v) { if (v && groups.indexOf(v) === -1) groups.push(v); });
          });
          var d = db();
          if (col && col.id === d.groupProp) d.groups.forEach(function (g) { if (groups.indexOf(g) === -1) groups.push(g); });
        }
        if (!groups.length) groups = ["(No value)"];
        return orderGroups(groups, view);
      }
      function boardView(d, rows) {
        var dbKey = currentDbKey();
        var view = activeView(dbKey);
        var gCol = colById(dbKey, view.groupBy) || colById(dbKey, d.groupProp);
        var groups = boardGroupsFor(dbKey, view, d.records);
        var settings = viewSettings(view);
        var cardSize = settings.cardSize || "medium";
        var compact = settings.cardLayout === "compact";
        var cols = groups.map(function (g) {
          var inCol = rows.filter(function (r) { return groupValuesFor(recordValueForCol(dbKey, r, gCol), gCol).indexOf(g) !== -1; });
          var sum = d.id === "deals" ? inCol.reduce(function (s, r) { return s + (r.value || 0); }, 0) : null;
          var cards = inCol.map(function (r) { return boardCard(d, r, compact); }).join("");
          return '<section class="board-col" data-col="' + esc(g) + '">' +
            '<div class="board-col-head"><span class="board-drag" draggable="true" data-col-drag="' + esc(g) + '" title="Drag to reorder this column">⋮⋮</span>' + boardGroupHead(d, g) +
            '<span class="n">' + inCol.length + "</span>" +
            (sum !== null ? '<span class="sum">' + money(sum) + "</span>" : "") + "</div>" +
            (cards || '<div class="board-empty">Nothing here</div>') + "</section>";
        }).join("");
        return '<p class="result-note" style="margin:0 0 10px">Board grouped by <strong>' + esc(gCol ? gCol.label : "") + '</strong>. Change the grouping from this view\u2019s ▾ menu, or create another board from any Status, Select, Multi-select, or Person column.</p><div class="board board-cards-' + esc(cardSize) + '">' + cols + "</div>" +
          '<p class="result-note" style="margin-top:10px">Drag a card to another column to change its ' + esc(gCol ? gCol.label.toLowerCase() : "status") + ". Drag a column by its ⋮⋮ handle to reorder the columns. Every view updates at once, because it is the same record.</p>";
      }
      function boardCard(d, r, compact) {
        var sub = d.id === "deals" ? r.company : (d.id === "contacts" ? r.company : r.industry);
        var meta = "";
        if (!compact) {
          if (d.id === "deals") meta = '<span class="dc-value">' + money(r.value) + "</span><span>" + fmtDate(r.next) + "</span>";
          else meta = "<span>" + d.dateLabel + " " + fmtDate(r[d.dateProp]) + "</span>";
        }
        return '<article class="deal-card" draggable="true" role="button" tabindex="0" aria-label="' + esc(r.name) + '" data-open="' + r.id + '" data-drag="' + r.id + '">' +
          '<div class="dc-title">' + esc(r.name) + '</div><div class="dc-co">' + esc(sub) + '</div>' +
          (compact ? "" : '<div class="dc-meta">' + meta + "</div>") + "</article>";
      }

      /* Calendar view options from the New view panel: week mode shows
         one week instead of the month, and weekends can be hidden. */
      function calWeekAnchorIso() { return state.calWeekAnchor || TODAY; }
      /* The month cursor (calCursor) and the week anchor (calWeekAnchor)
         are one position in two forms. Paging either one moves the
         other, and switching into a week view anchors the week to the
         month on screen (switching into a month view jumps the month
         to the week on screen), so the grid and its title can never
         disagree about which month this is. */
      function syncCalCursors(weekMode) {
        var a = calWeekAnchorIso().split("-");
        if (weekMode) {
          if (Number(a[0]) !== state.calCursor.y || Number(a[1]) - 1 !== state.calCursor.m) {
            state.calWeekAnchor = isoOf(state.calCursor.y, state.calCursor.m, 1);
          }
        } else {
          state.calCursor = { y: Number(a[0]), m: Number(a[1]) - 1 };
        }
      }
      function calWeekStart(anchorIso) {
        var p = anchorIso.split("-");
        var dt = new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]));
        dt.setDate(dt.getDate() - dt.getDay());
        return dt;
      }
      function calDowNames(showWeekends) {
        var names = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
        if (showWeekends === false) names = names.slice(1, 6);
        return names.map(function (x) { return "<div>" + x + "</div>"; }).join("");
      }
      function shiftCal(delta) {
        var view = activeView(currentDbKey());
        if (view && view.type === "calendar" && viewSettings(view).calView === "week") {
          var anchor = calWeekAnchorIso().split("-");
          var dt = new Date(Number(anchor[0]), Number(anchor[1]) - 1, Number(anchor[2]));
          dt.setDate(dt.getDate() + delta * 7);
          state.calWeekAnchor = isoOf(dt.getFullYear(), dt.getMonth(), dt.getDate());
          /* Paging the week moves the month cursor with it, so the title
             and a later switch to the month view follow the week. */
          state.calCursor = { y: dt.getFullYear(), m: dt.getMonth() };
          renderPage();
        } else {
          shiftMonth(delta);
        }
      }
      /* ================= Calendar view ================= */
      function calendarView(d, rows) {
        var dbKey = currentDbKey();
        var view = activeView(dbKey);
        var dateColId = view.dateBy || d.dateProp;
        var dateCol = colById(dbKey, dateColId);
        var y = state.calCursor.y, m = state.calCursor.m;
        var first = new Date(y, m, 1);
        var startDay = first.getDay();
        var daysInMonth = new Date(y, m + 1, 0).getDate();
        var daysInPrev = new Date(y, m, 0).getDate();
        var monthName = first.toLocaleDateString("en-US", { month: "long", year: "numeric" });
        var byDate = {};
        rows.forEach(function (r) { var dv = r[dateColId]; if (dv) (byDate[dv] = byDate[dv] || []).push(r); });
        var settings = viewSettings(view);
        var weekMode = settings.calView === "week";
        var showWeekends = settings.showWeekends !== false;
        /* Heal any drift between the month cursor and the week anchor
           before deriving the month: a view switch can leave them
           pointing at different months. */
        syncCalCursors(weekMode);
        y = state.calCursor.y; m = state.calCursor.m;
        first = new Date(y, m, 1); startDay = first.getDay();
        daysInMonth = new Date(y, m + 1, 0).getDate();
        daysInPrev = new Date(y, m, 0).getDate();
        monthName = first.toLocaleDateString("en-US", { month: "long", year: "numeric" });
        var title = monthName;
        var cells = [];
        if (weekMode) {
          var start = calWeekStart(calWeekAnchorIso());
          title = "Week of " + fmtDate(isoOf(start.getFullYear(), start.getMonth(), start.getDate()), "long");
          for (var wi = 0; wi < 7; wi++) {
            var wdt = new Date(start.getFullYear(), start.getMonth(), start.getDate() + wi);
            if (!showWeekends && (wdt.getDay() === 0 || wdt.getDay() === 6)) continue;
            var wiso = isoOf(wdt.getFullYear(), wdt.getMonth(), wdt.getDate());
            var wevs = (byDate[wiso] || []).map(function (r) {
              var done = d.id === "deals" && (r.stage === "Won" || r.stage === "Lost");
              var late = !done && dateColId === d.dateProp && wiso < TODAY;
              return '<button type="button" class="cal-ev' + (late ? " ev-overdue" : "") + '" data-open="' + r.id + '" title="' + esc((late ? "Overdue: " : "") + r.name) + '">' + esc(r.name) +
                (d.id === "deals" ? ' <span class="ev-val">· ' + money(r.value) + "</span>" : "") + (late ? ' <span class="ev-overdue-tag">overdue</span>' : "") + "</button>";
            }).join("");
            cells.push('<div class="cal-day' + (wdt.getMonth() !== m ? " outside" : "") + (wiso === TODAY ? " today" : "") + '"><span class="dnum">' + wdt.getDate() + "</span>" + wevs + "</div>");
          }
        } else {
          for (var i = 0; i < 42; i++) {
            var dayNum, iso, outside = false;
            if (i < startDay) { dayNum = daysInPrev - startDay + 1 + i; outside = true; iso = isoOf(y, m - 1, dayNum); }
            else if (i >= startDay + daysInMonth) { dayNum = i - startDay - daysInMonth + 1; outside = true; iso = isoOf(y, m + 1, dayNum); }
            else { dayNum = i - startDay + 1; iso = isoOf(y, m, dayNum); }
            var evs = (byDate[iso] || []).map(function (r) {
              var done = d.id === "deals" && (r.stage === "Won" || r.stage === "Lost");
              var late = !done && dateColId === d.dateProp && iso < TODAY;
              return '<button type="button" class="cal-ev' + (late ? " ev-overdue" : "") + '" data-open="' + r.id + '" title="' + esc((late ? "Overdue: " : "") + r.name) + '">' + esc(r.name) +
                (d.id === "deals" ? ' <span class="ev-val">· ' + money(r.value) + "</span>" : "") + (late ? ' <span class="ev-overdue-tag">overdue</span>' : "") + "</button>";
            }).join("");
            cells.push('<div class="cal-day' + (outside ? " outside" : "") + (iso === TODAY ? " today" : "") + '"><span class="dnum">' + dayNum + "</span>" + evs + "</div>");
            if (i >= startDay + daysInMonth && (i + 1) % 7 === 0) break;
          }
        }
        var weeks = "";
        if (weekMode) weeks = '<div class="cal-week' + (showWeekends ? "" : " cal-week-5") + '">' + cells.join("") + "</div>";
        else for (var w = 0; w < cells.length; w += 7) weeks += '<div class="cal-week">' + cells.slice(w, w + 7).join("") + "</div>";
        var dows = calDowNames(showWeekends);
        return '<div class="cal-head"><h2>' + title + '</h2>' +
          '<span class="cal-nav"><button type="button" id="calPrev" aria-label="Previous ' + (weekMode ? "week" : "month") + '">‹</button><button type="button" id="calNext" aria-label="Next ' + (weekMode ? "week" : "month") + '">›</button></span>' +
          '<button type="button" class="btn" id="calToday">Today</button>' +
          '<span class="result-note">Placed by ' + esc(dateCol ? dateCol.label : d.dateLabel) + '. Change the date column from this view\u2019s ▾ menu, or create another calendar from any Date column.</span></div>' +
          '<div class="cal-grid' + (weekMode || showWeekends ? "" : " cal-no-weekends") + '"><div class="cal-dow' + (weekMode && !showWeekends ? " cal-dow-5" : "") + '">' + dows + "</div>" + weeks + "</div>";
      }
      function isoOf(y, m, day) {
        var dt = new Date(y, m, day);
        function p(n) { return (n < 10 ? "0" : "") + n; }
        return dt.getFullYear() + "-" + p(dt.getMonth() + 1) + "-" + p(dt.getDate());
      }

      function emptyState(d) {
        return '<div class="empty-state"><p><strong>No records match.</strong></p><p>Try a different search or filter, or add a new ' + d.kind.toLowerCase() + ".</p></div>";
      }

      function newDatabaseFlow(moduleId) {
        var m = moduleById(moduleId);
        openModal("New database", "A blank database under " + (m ? m.label : moduleId) + ", with one Title column and no rows. It appears in the sidebar, the module overview, and All databases.",
          '<div class="m-field"><label for="mName">Database name</label><input id="mName" type="text" placeholder="e.g. Vendor notes"></div>',
          "Create database", function () {
            var name = $("mName").value.trim(); if (!name) { toast("Give the database a name first."); return false; }
            closeModal();
            api.createDatabase(moduleId, name).then(function (res) {
              if (!res || !res.ok || !res.key) { toast("Could not create the database."); return; }
              SEED[res.key] = { cols: [["Title"]], rows: [] };
              (SUBPAGES[moduleId] = SUBPAGES[moduleId] || []).push({ label: res.label, icon: "databases", desc: "Created in Actus", key: res.subKey });
              state.notFound = null;
              state.module = moduleId; state.selected = moduleId; state.sub = res.subKey; state.query = ""; state.groupFilter = "all";
              renderPage();
              toast("Database \u201C" + res.label + "\u201D created.");
            });
          });
      }
      function renderModuleOverview() {
        var m = moduleById(state.module);
        var subs = subList(m.id);
        var rows = subs.map(function (s) {
          var attrs = s.db ? ' data-goto-db="' + s.db + '"' : ' data-goto-sub="' + m.id + ":" + s.key + '"';
          return '<button type="button" class="sub-row"' + attrs + '>' +
            '<span class="sr-ic">' + smallIcon(s.icon) + '</span>' +
            '<span class="sr-main"><span class="sr-name">' + esc(s.label) + '</span><div class="sr-desc">' + esc(s.desc) + '</div></span>' +
            (s.count == null ? "" : '<span class="count">' + s.count + '</span>') +
            '<span class="sr-chev" aria-hidden="true">›</span></button>';
        }).join("");
        $("pageInner").innerHTML =
          '<div class="summary-strip"><div class="stat"><div class="stat-num">' + subs.length + '</div><div class="stat-lbl">sub-pages and databases planned</div></div>' +
          '<div class="stat"><div class="stat-num">' + subs.reduce(function (t, x) { return t + (x.count || 0); }, 0) + '</div><div class="stat-lbl">sample records across these pages</div></div></div>' +
          '<div class="sub-list">' + rows + "</div>" +
          (canEditDb(m.id) ? '<button type="button" class="btn" id="newDbBtn" style="margin-top:12px">+ New database</button>' : (isPreviewing() ? '<p class="result-note role-readonly-note">Previewing: editing is disabled</p>' : '<p class="result-note role-readonly-note">Read-only for your role</p>')) +
          '<p class="result-note" style="margin-top:12px">The full set planned for the end of the 100-day build. Every page starts empty in a fresh workspace.</p>';
        var ndb = $("newDbBtn");
        if (ndb) ndb.addEventListener("click", function () { newDatabaseFlow(m.id); });
      }

      function seedVisibleRows(dbKey, sd) {
        var q = state.query.trim().toLowerCase();
        var rows = sd.rows.filter(function (row) {
          /* MULTI-ENTITY (Part 3): a user with no access to a row's entity
             never sees it, and lists show the active entity's rows. */
          if (!seedRowVisible(dbKey, row)) return false;
          if (!q) return true;
          return row.slice(1).some(function (cell) { return cellText(cell).toLowerCase().indexOf(q) !== -1 || String(cell == null ? "" : cell).toLowerCase().indexOf(q) !== -1; });
        });
        rows = applyFilters(dbKey, rows, function (row, col) { return seedValueForCol(row, col); });
        return rows;
      }
      function seedTableView(dbKey, sd, rows) {
        var schema = visibleSchema(dbKey);
        if (!rows.length) return '<div class="empty-state"><p><strong>No records match.</strong></p><p>Try a different search or filter.</p></div>';
        var av = activeView(dbKey);
        var cg = tableColgroup(schema.map(function (c) { return c.id; }), av);
        var head = schema.map(function (c) { return thHtml({ id: c.id, lbl: c.label, type: c.type }); }).join("") + (canEditDb(dbKey) ? '<th class="th-add"><button type="button" class="add-col-btn" data-addcol="1" aria-label="Add a column" title="Add a column">+</button></th>' : '<th class="th-add"></th>');
        var rowHtml = function (row) {
          return '<tr data-seed-open="' + row[0] + '">' + schema.map(function (col) {
            var val = renderSeedCellForCol(sd, col, row);
            if (dbKey === "workflows:process-maps" && col.seedIdx === 1 && MAPS[row[0]]) val = String(mapTaskCount(MAPS[row[0]].current));
            var cellInner = col.seedIdx === 0 ? '<span class="cell-title">' + val + "</span>" : choiceCellButton(dbKey, col.id, col.type, col.label, row[0], val);
            return '<td data-lbl="' + esc(col.label) + '"' + (col.seedIdx === 0 ? ' class="cell-main">' + cellInner : ">" + cellInner) + "</td>";
          }).join("") + '<td class="row-actions">' + rowActionsHtml(row[0], true, dbKey) + "</td></tr>";
        };
        var grouped = av.groupBy ? groupedTableBody(dbKey, av, rows, function (row, col) { return seedValueForCol(row, col); }, rowHtml, schema.length + 2) : null;
        var tbody = grouped !== null ? grouped : rows.map(rowHtml).join("");
        var groupNote = grouped !== null ? '<p class="result-note" style="margin:0 0 10px">Table grouped by <strong>' + esc((colById(dbKey, av.groupBy) || {}).label || "") + '</strong>. Change the grouping from this view\u2019s ▾ menu.</p>' : "";
        return groupNote + '<div class="table-wrap"><table class="db' + (cg ? " db-resized" : "") + '"' + (cg ? ' style="width:' + cg.total + 'px"' : "") + ">" + (cg ? cg.html : "") + "<thead><tr>" + head + "</tr></thead><tbody>" + tbody + "</tbody></table></div>" +
          /* The footer total counts only entity-visible rows: the old
             sd.rows.length counted rows the active entity cannot see,
             so the footer read more than the table showed. */
          tableFooter(dbKey, rows, sd.rows.filter(function (row) { return seedRowVisible(dbKey, row); }).length, schema, function (row, col) { if (col.computed) return profitJobValue(row[0], col.profitKey); return col.custom ? seedCustomValue(dbKey, col.id, row[0]) : seedCellRaw(row, col); }) +
          '<p class="result-note" style="margin-top:10px">Sample records. Click a row to open the record; relation chips jump to the linked record. Open a column menu (▾) to rename it, filter by it, or turn a Date column into a calendar view and a Status, Select, Multi-select, or Person column into a board view. Drag a column\u2019s right edge to resize it; double-click the edge to reset it.</p>';
      }
      function seedBoardView(dbKey, sd, rows, view) {
        var gCol = colById(dbKey, view.groupBy);
        if (!gCol) return seedTableView(dbKey, sd, rows);
        var groups = [];
        if ((gCol.type === "status" || gCol.type === "select") && gCol.options && gCol.options.length) groups = optLabels(gCol.options).slice();
        if (!groups.length) {
          sd.rows.forEach(function (row) {
            groupValuesFor(seedValueForCol(row, gCol), gCol).forEach(function (v) { if (v && groups.indexOf(v) === -1) groups.push(v); });
          });
        }
        if (!groups.length) groups = ["(No value)"];
        groups = orderGroups(groups, view);
        var settings = viewSettings(view);
        var cardSize = settings.cardSize || "medium";
        var compact = settings.cardLayout === "compact";
        var schema = schemaFor(dbKey);
        var titleCol = schema[0];
        var html = '<p class="result-note" style="margin:0 0 10px">Board grouped by <strong>' + esc(gCol.label) + '</strong>. Change the grouping from this view\u2019s ▾ menu, or create another board from any Status, Select, Multi-select, or Person column.</p><div class="board board-cards-' + esc(cardSize) + '">';
        html += groups.map(function (g) {
          var inCol = rows.filter(function (row) { return groupValuesFor(seedValueForCol(row, gCol), gCol).indexOf(g) !== -1; });
          var cards = inCol.map(function (row) {
            var meta = compact ? "" : schema.slice(1, 4).map(function (c) { return esc(c.label) + ": " + esc(seedValueForCol(row, c)); }).join(" · ");
            return '<article class="deal-card" draggable="true" role="button" tabindex="0" data-seed-open="' + row[0] + '" data-seed-drag="' + row[0] + '"><div class="dc-title">' + esc(cellText(row[1])) + '</div><div class="dc-co">' + meta + "</div></article>";
          }).join("");
          return '<section class="board-col" data-seed-col="' + esc(g) + '"><div class="board-col-head"><span class="board-drag" draggable="true" data-col-drag="' + esc(g) + '" title="Drag to reorder this column">⋮⋮</span>' + boardGroupHead(null, g) + '<span class="n">' + inCol.length + "</span></div>" + (cards || '<div class="board-empty">Nothing here</div>') + "</section>";
        }).join("");
        return html + '</div><p class="result-note" style="margin-top:10px">Drag a card to another column to change its ' + esc(gCol.label.toLowerCase()) + ". Drag a column by its ⋮⋮ handle to reorder the columns.</p>";
      }
      function seedCalendarView(dbKey, sd, rows, view) {
        var dCol = colById(dbKey, view.dateBy);
        if (!dCol) return seedTableView(dbKey, sd, rows);
        var y = state.calCursor.y, m = state.calCursor.m;
        var first = new Date(y, m, 1);
        var startDay = first.getDay();
        var daysInMonth = new Date(y, m + 1, 0).getDate();
        var daysInPrev = new Date(y, m, 0).getDate();
        var monthName = first.toLocaleDateString("en-US", { month: "long", year: "numeric" });
        var byDate = {};
        /* CALENDAR PLACEMENT (audit item 3): bucket on the date part
           only. A Due stored as a datetime (2026-12-15T...), with
           trailing whitespace, or in any non-ISO form never equals the
           grid ISO and was silently dropped, while the table still
           showed a date because fmtDate parses the leading year, month
           and day. Only exact YYYY-MM-DD values are placed; anything
           else is listed below the calendar instead of vanishing. */
        var unplaced = [];
        rows.forEach(function (row) {
          var raw = seedValueForCol(row, dCol);
          var dv = String(raw == null ? "" : raw).slice(0, 10);
          if (/^\d{4}-\d{2}-\d{2}$/.test(dv)) (byDate[dv] = byDate[dv] || []).push(row);
          else unplaced.push({ title: cellText(row[1]), value: String(raw == null ? "" : raw) });
        });
        var settings = viewSettings(view);
        var weekMode = settings.calView === "week";
        var showWeekends = settings.showWeekends !== false;
        /* Heal any drift between the month cursor and the week anchor
           before deriving the month: a view switch can leave them
           pointing at different months. */
        syncCalCursors(weekMode);
        y = state.calCursor.y; m = state.calCursor.m;
        first = new Date(y, m, 1); startDay = first.getDay();
        daysInMonth = new Date(y, m + 1, 0).getDate();
        daysInPrev = new Date(y, m, 0).getDate();
        monthName = first.toLocaleDateString("en-US", { month: "long", year: "numeric" });
        var title = monthName;
        var cells = [];
        if (weekMode) {
          var start = calWeekStart(calWeekAnchorIso());
          title = "Week of " + fmtDate(isoOf(start.getFullYear(), start.getMonth(), start.getDate()), "long");
          for (var wi = 0; wi < 7; wi++) {
            var wdt = new Date(start.getFullYear(), start.getMonth(), start.getDate() + wi);
            if (!showWeekends && (wdt.getDay() === 0 || wdt.getDay() === 6)) continue;
            var wiso = isoOf(wdt.getFullYear(), wdt.getMonth(), wdt.getDate());
            var wevs = (byDate[wiso] || []).map(function (row) {
              var late = isDeadlineLabel(dCol.label) && !rowIsDone(sd, row) && wiso < TODAY;
              return '<button type="button" class="cal-ev' + (late ? " ev-overdue" : "") + '" data-seed-open="' + row[0] + '" title="' + esc((late ? "Overdue: " : "") + cellText(row[1])) + '">' + esc(cellText(row[1])) + (late ? ' <span class="ev-overdue-tag">overdue</span>' : "") + "</button>";
            }).join("");
            cells.push('<div class="cal-day' + (wdt.getMonth() !== m ? " outside" : "") + (wiso === TODAY ? " today" : "") + '"><span class="dnum">' + wdt.getDate() + "</span>" + wevs + "</div>");
          }
        } else {
          for (var i = 0; i < 42; i++) {
            var dayNum, iso, outside = false;
            if (i < startDay) { dayNum = daysInPrev - startDay + 1 + i; outside = true; iso = isoOf(y, m - 1, dayNum); }
            else if (i >= startDay + daysInMonth) { dayNum = i - startDay - daysInMonth + 1; outside = true; iso = isoOf(y, m + 1, dayNum); }
            else { dayNum = i - startDay + 1; iso = isoOf(y, m, dayNum); }
            var evs = (byDate[iso] || []).map(function (row) {
              var late = isDeadlineLabel(dCol.label) && !rowIsDone(sd, row) && iso < TODAY;
              return '<button type="button" class="cal-ev' + (late ? " ev-overdue" : "") + '" data-seed-open="' + row[0] + '" title="' + esc((late ? "Overdue: " : "") + cellText(row[1])) + '">' + esc(cellText(row[1])) + (late ? ' <span class="ev-overdue-tag">overdue</span>' : "") + "</button>";
            }).join("");
            cells.push('<div class="cal-day' + (outside ? " outside" : "") + (iso === TODAY ? " today" : "") + '"><span class="dnum">' + dayNum + "</span>" + evs + "</div>");
            if (i >= startDay + daysInMonth && (i + 1) % 7 === 0) break;
          }
        }
        var weeks = "";
        if (weekMode) weeks = '<div class="cal-week' + (showWeekends ? "" : " cal-week-5") + '">' + cells.join("") + "</div>";
        else for (var w = 0; w < cells.length; w += 7) weeks += '<div class="cal-week">' + cells.slice(w, w + 7).join("") + "</div>";
        var dows = calDowNames(showWeekends);
        /* Records whose date could not be placed, same pattern as the
           Map view unplaced list: never silently dropped. A blank value
           reads as no date; anything else shows the stored value so the
           bad value can be found and fixed. */
        var unplacedHtml = unplaced.length ? '<p class="result-note">Not on the calendar: ' + unplaced.map(function (u) {
          return esc(u.title || "Untitled record") + " (" + (u.value ? esc(u.value) : "no " + esc(dCol.label) + " date") + ")";
        }).join(" · ") + "</p>" : "";
        return '<div class="cal-head"><h2>' + title + '</h2>' +
          '<span class="cal-nav"><button type="button" id="calPrev" aria-label="Previous ' + (weekMode ? "week" : "month") + '">‹</button><button type="button" id="calNext" aria-label="Next ' + (weekMode ? "week" : "month") + '">›</button></span>' +
          '<button type="button" class="btn" id="calToday">Today</button>' +
          '<span class="result-note">Placed by ' + esc(dCol.label) + '. Change the date column from this view\u2019s ▾ menu.</span></div>' +
          '<div class="cal-grid' + (weekMode || showWeekends ? "" : " cal-no-weekends") + '"><div class="cal-dow' + (weekMode && !showWeekends ? " cal-dow-5" : "") + '">' + dows + "</div>" + weeks + "</div>" + unplacedHtml;
      }
      /* ================= Gallery, Timeline, Map views =================
         Gallery shows a card per record with its cover from a Files & media
         column (gradient fallback when a record has no file). Timeline draws
         a bar per record from its start date to its end date. Map plots
         records with a Place address using Leaflet and OpenStreetMap tiles
         (loaded lazily, only when a Map view opens) with Nominatim
         geocoding, cached per session; a record with no usable location is
         listed below the map instead of being silently dropped. */
      function galleryCardHtml(coverUrl, title, meta, openAttrs) {
        var cover;
        if (coverUrl) cover = '<div class="gal-cover"><img src="' + esc(coverUrl) + '" alt=""></div>';
        else {
          var hue = 0; for (var i = 0; i < title.length; i++) hue = (hue * 31 + title.charCodeAt(i)) % 360;
          cover = '<div class="gal-cover gal-cover-fallback" style="background:hsl(' + hue + ', 45%, 82%)"><span>' + esc(initials(title)) + "</span></div>";
        }
        return '<article class="gal-card" ' + openAttrs + ' role="button" tabindex="0">' + cover +
          '<div class="gal-body"><div class="gal-title">' + esc(title) + "</div>" + (meta ? '<div class="gal-meta">' + meta + "</div>" : "") + "</div></article>";
      }
      function galleryView(d, rows) {
        var dbKey = currentDbKey();
        var view = activeView(dbKey);
        var coverCol = colById(dbKey, view.coverBy);
        var metaCols = visibleSchema(dbKey).filter(function (c) { return c.id !== "name"; }).slice(0, 3);
        var cards = rows.map(function (r) {
          var cover = coverCol ? String(r[coverCol.id] || "").split(",")[0] : "";
          var meta = metaCols.map(function (c) { return esc(c.label) + ": " + esc(recordValueForCol(dbKey, r, c)); }).join(" · ");
          return galleryCardHtml(cover, r.name, meta, 'data-open="' + r.id + '"');
        }).join("");
        return '<p class="result-note" style="margin:0 0 10px">Gallery' + (coverCol ? " · covers from <strong>" + esc(coverCol.label) + "</strong>" : "") + '. Change the cover column from this view\u2019s ▾ menu.</p>' +
          '<div class="gallery-grid">' + (cards || '<div class="empty-state"><p><strong>No records match.</strong></p></div>') + "</div>";
      }
      function seedGalleryView(dbKey, sd, rows, view) {
        var coverCol = colById(dbKey, view.coverBy);
        var metaCols = visibleSchema(dbKey).slice(1, 4);
        var cards = rows.map(function (row) {
          var cover = coverCol ? String(seedColValue(dbKey, row, coverCol) || "").split(",")[0] : "";
          var meta = metaCols.map(function (c) { return esc(c.label) + ": " + esc(seedValueForCol(row, c)); }).join(" · ");
          return galleryCardHtml(cover, cellText(row[1]), meta, 'data-seed-open="' + row[0] + '"');
        }).join("");
        return '<p class="result-note" style="margin:0 0 10px">Gallery' + (coverCol ? " · covers from <strong>" + esc(coverCol.label) + "</strong>" : "") + '. Change the cover column from this view\u2019s ▾ menu.</p>' +
          '<div class="gallery-grid">' + (cards || '<div class="empty-state"><p><strong>No records match.</strong></p></div>') + "</div>";
      }
      function timelineBars(items, startFn, endFn, titleFn, openAttrsFn) {
        var defaulted = 0;
        var dated = items.map(function (item) {
          var st = startFn(item); var en = endFn(item) || st;
          /* One date for both ends used to render a one-day pill. Without a
             distinct end date, the bar spans a 7-day default instead, and
             the note below says so. */
          if (en === st) {
            var d0 = new Date(st + "T00:00:00");
            d0.setDate(d0.getDate() + 6);
            en = d0.getFullYear() + "-" + ((d0.getMonth() + 1 < 10 ? "0" : "") + (d0.getMonth() + 1)) + "-" + ((d0.getDate() < 10 ? "0" : "") + d0.getDate());
            defaulted++;
          }
          return { item: item, start: st, end: en };
        }).filter(function (x) { return x.start; });
        if (!dated.length) return '<div class="empty-state"><p><strong>No dated records.</strong></p><p>Add a date to a record to see it on the timeline.</p></div>';
        var min = dated.reduce(function (m, x) { return x.start < m ? x.start : m; }, dated[0].start);
        var max = dated.reduce(function (m, x) { return x.end > m ? x.end : m; }, dated[0].end);
        var minD = new Date(min + "T00:00:00"), maxD = new Date(max + "T00:00:00");
        var span = Math.max(1, (maxD - minD) / 86400000);
        var ticks = [];
        var cur = new Date(minD.getFullYear(), minD.getMonth(), 1);
        while (cur <= maxD) {
          var pct = ((cur - minD) / 86400000) / span * 100;
          ticks.push('<span class="tl-tick" style="left:' + pct + '%">' + cur.toLocaleDateString("en-US", { month: "short", year: "numeric" }) + "</span>");
          cur = new Date(cur.getFullYear(), cur.getMonth() + 1, 1);
        }
        var rowsHtml = dated.map(function (x) {
          var sd = new Date(x.start + "T00:00:00"), ed = new Date(x.end + "T00:00:00");
          var left = ((sd - minD) / 86400000) / span * 100;
          var width = Math.max(1.5, ((ed - sd) / 86400000 + 1) / span * 100);
          return '<div class="tl-row"><div class="tl-label">' + esc(titleFn(x.item)) + '</div><div class="tl-track"><div class="tl-bar" ' + openAttrsFn(x.item) +
            ' style="left:' + left.toFixed(2) + '%;width:' + width.toFixed(2) + '%" title="' + esc(titleFn(x.item)) + " · " + fmtDate(x.start) + (x.end !== x.start ? " to " + fmtDate(x.end) : "") + '"></div></div></div>';
        }).join("");
        var undated = items.length - dated.length;
        return '<div class="tl-wrap"><div class="tl-scale">' + ticks.join("") + "</div>" + rowsHtml + "</div>" +
          (defaulted ? '<p class="result-note" style="margin-top:10px">Bars without an end date span 7 days from their start date. Pick an end date column from this view\u2019s ▾ menu for exact spans.</p>' : "") +
          (undated ? '<p class="result-note" style="margin-top:10px">' + undated + " record" + (undated === 1 ? "" : "s") + " have no date and are not shown.</p>" : "");
      }
      function timelineView(d, rows) {
        var dbKey = currentDbKey();
        var view = activeView(dbKey);
        var startCol = colById(dbKey, view.dateBy) || colById(dbKey, d.dateProp);
        var endCol = colById(dbKey, view.endBy);
        return '<p class="result-note" style="margin:0 0 10px">Timeline · ' + esc(startCol ? startCol.label : "") + (endCol ? " to " + esc(endCol.label) : "") + '. Change the dates from this view\u2019s ▾ menu.</p>' +
          timelineBars(rows,
            function (r) { return startCol ? String(r[startCol.id] || "") : ""; },
            function (r) { return endCol ? String(r[endCol.id] || "") : ""; },
            function (r) { return r.name; },
            function (r) { return 'data-open="' + r.id + '"'; });
      }
      function seedTimelineView(dbKey, sd, rows, view) {
        var startCol = colById(dbKey, view.dateBy);
        var endCol = colById(dbKey, view.endBy);
        if (!startCol) return seedTableView(dbKey, sd, rows);
        return '<p class="result-note" style="margin:0 0 10px">Timeline · ' + esc(startCol.label) + (endCol ? " to " + esc(endCol.label) : "") + '. Change the dates from this view\u2019s ▾ menu.</p>' +
          timelineBars(rows,
            function (row) { return String(seedColValue(dbKey, row, startCol) || ""); },
            function (row) { return endCol ? String(seedColValue(dbKey, row, endCol) || "") : ""; },
            function (row) { return cellText(row[1]); },
            function (row) { return 'data-seed-open="' + row[0] + '"'; });
      }
      function geocodeAddress(addr) {
        if (GEO_CACHE[addr] !== undefined) return Promise.resolve(GEO_CACHE[addr]);
        /* Ask for several matches and keep the one with the right house
           number: limit=1 returned the first match for the street name,
           so different house numbers on the same street all landed on
           one pin. Without a house-number match the first result still
           wins, and the coordinates are never jittered. */
        var houseNo = (String(addr).match(/^\s*(\d+)/) || [])[1] || null;
        return fetch("https://nominatim.openstreetmap.org/search?format=json&limit=5&addressdetails=1&q=" + encodeURIComponent(addr))
          .then(function (res) { return res.json(); })
          .then(function (json) {
            var list = (json && json.slice) ? json : [];
            var hit = null;
            if (houseNo) {
              for (var i = 0; i < list.length; i++) {
                var hn = list[i] && list[i].address && list[i].address.house_number;
                if (hn && String(hn) === houseNo) { hit = list[i]; break; }
              }
            }
            if (!hit) hit = list[0];
            var out = hit ? { lat: Number(hit.lat), lng: Number(hit.lon) } : null;
            GEO_CACHE[addr] = out;
            return out;
          })
          .catch(function () { GEO_CACHE[addr] = null; return null; });
      }
      function loadLeaflet() {
        if (window.L) return Promise.resolve();
        if (loadLeaflet._p) return loadLeaflet._p;
        loadLeaflet._p = new Promise(function (resolve, reject) {
          var link = document.createElement("link");
          link.rel = "stylesheet";
          link.href = "https://unpkg.com/leaflet@1.9.4/dist/leaflet.css";
          document.head.appendChild(link);
          var script = document.createElement("script");
          script.src = "https://unpkg.com/leaflet@1.9.4/dist/leaflet.js";
          script.onload = function () { resolve(); };
          script.onerror = function () { reject(new Error("leaflet failed")); };
          document.head.appendChild(script);
        });
        return loadLeaflet._p;
      }
      function initMapView(dbKey, view, items, addrFn, coordFn, titleFn) {
        var el = $("mapViewEl");
        if (!el) return;
        var jobs = items.map(function (item) {
          var coord = coordFn ? coordFn(item) : null;
          return { item: item, addr: addrFn(item), coord: coord };
        });
        var chain = Promise.resolve();
        var placed = [], unplaced = [];
        jobs.forEach(function (job, i) {
          chain = chain.then(function () {
            if (job.coord) { placed.push({ title: titleFn(job.item), addr: job.addr, lat: job.coord.lat, lng: job.coord.lng }); return; }
            if (!job.addr) { unplaced.push({ title: titleFn(job.item), reason: "No address" }); return; }
            return geocodeAddress(job.addr).then(function (g) {
              if (g) placed.push({ title: titleFn(job.item), addr: job.addr, lat: g.lat, lng: g.lng });
              else unplaced.push({ title: titleFn(job.item), reason: "Could not place \u201C" + job.addr + "\u201D" });
            });
          });
          chain = chain.then(function () { return new Promise(function (res) { setTimeout(res, i === jobs.length - 1 ? 0 : 350); }); });
        });
        chain.then(function () { renderMapPins(el, placed, unplaced); });
      }
      function renderMapPins(el, placed, unplaced) {
        var noLoc = $("mapNoLoc");
        if (noLoc) {
          noLoc.innerHTML = unplaced.length ? '<p class="result-note">Not on the map: ' + unplaced.map(function (u) { return esc(u.title) + " (" + esc(u.reason) + ")"; }).join(" · ") + "</p>" : "";
        }
        if (!placed.length) {
          el.innerHTML = '<div class="empty-state"><p><strong>No records have a usable location.</strong></p><p>Add an address to a record to see it on the map.</p></div>';
          return;
        }
        loadLeaflet().then(function () {
          if (el._leafletMap) el._leafletMap.remove();
          var map = window.L.map(el).setView([placed[0].lat, placed[0].lng], 5);
          el._leafletMap = map;
          window.L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { attribution: "© OpenStreetMap contributors", maxZoom: 18 }).addTo(map);
          var bounds = [];
          placed.forEach(function (p) {
            window.L.marker([p.lat, p.lng]).addTo(map).bindPopup("<strong>" + esc(p.title) + "</strong><br>" + esc(p.addr || ""));
            bounds.push([p.lat, p.lng]);
          });
          map.fitBounds(bounds, { padding: [30, 30] });
          setTimeout(function () { map.invalidateSize(); }, 50);
        }).catch(function () {
          el.innerHTML = '<div class="empty-state"><p><strong>The map could not load.</strong></p><p>Map tiles need an internet connection. The addresses are listed below.</p><p>' + placed.map(function (p) { return esc(p.title) + " · " + esc(p.addr || ""); }).join("<br>") + "</p></div>";
        });
      }
      function latLngCols(dbKey) {
        var schema = schemaFor(dbKey);
        var latCol = null, lngCol = null;
        schema.forEach(function (c) {
          var l = c.label.toLowerCase();
          if (c.type === "number" && l.indexOf("lat") !== -1) latCol = c;
          if (c.type === "number" && (l.indexOf("lng") !== -1 || l.indexOf("lon") !== -1)) lngCol = c;
        });
        return { lat: latCol, lng: lngCol };
      }
      function mapViewHtmlCrm(d, rows) {
        var dbKey = currentDbKey();
        var view = activeView(dbKey);
        var addrCol = colById(dbKey, view.addressBy);
        return '<p class="result-note" style="margin:0 0 10px">Map · pins from <strong>' + esc(addrCol ? addrCol.label : "") + '</strong>. Change the address column from this view\u2019s ▾ menu.</p>' +
          '<div class="map-view"><div class="map-view-el" id="mapViewEl" style="height:420px"></div></div><div class="map-noloc" id="mapNoLoc"></div>';
      }
      function initCrmMap(d, rows) {
        var dbKey = currentDbKey();
        var view = activeView(dbKey);
        var addrCol = colById(dbKey, view.addressBy);
        var ll = latLngCols(dbKey);
        initMapView(dbKey, view, rows,
          function (r) { return addrCol ? String(recordValueForCol(dbKey, r, addrCol) || "") : ""; },
          function (r) { if (!ll.lat || !ll.lng) return null; var la = Number(r[ll.lat.id]), ln = Number(r[ll.lng.id]); return (isNaN(la) || isNaN(ln)) ? null : { lat: la, lng: ln }; },
          function (r) { return r.name; });
      }
      function seedMapViewHtml(dbKey, sd, rows, view) {
        var addrCol = colById(dbKey, view.addressBy);
        return '<p class="result-note" style="margin:0 0 10px">Map · pins from <strong>' + esc(addrCol ? addrCol.label : "") + '</strong>. Change the address column from this view\u2019s ▾ menu.</p>' +
          '<div class="map-view"><div class="map-view-el" id="mapViewEl" style="height:420px"></div></div><div class="map-noloc" id="mapNoLoc"></div>';
      }
      function initSeedMap(dbKey, sd, rows, view) {
        var addrCol = colById(dbKey, view.addressBy);
        var ll = latLngCols(dbKey);
        initMapView(dbKey, view, rows,
          function (row) { return addrCol ? String(seedColValue(dbKey, row, addrCol) || "") : ""; },
          function (row) { if (!ll.lat || !ll.lng) return null; var la = Number(seedColValue(dbKey, row, ll.lat)), ln = Number(seedColValue(dbKey, row, ll.lng)); return (isNaN(la) || isNaN(ln)) ? null : { lat: la, lng: ln }; },
          function (row) { return cellText(row[1]); });
      }
      function seedColValue(dbKey, row, col) {
        return col.custom ? seedCustomValue(dbKey, col.id, row[0]) : seedCellRaw(row, col);
      }
      /* ================= Purpose-built pages =================
         Three sub-pages are not databases, so they get their own layouts
         instead of the generic table and board views. They read the same
         seeded rows the tables read; no seed data changes. */
      var LANGUAGE_OPTIONS = ["English (US)", "English (UK)", "Spanish", "French", "German", "Italian", "Portuguese"];
      var TEXT_SIZE_OPTIONS = ["Default", "Small", "Large", "Extra large"];
      function settingOptions(list, current) {
        var opts = list.slice();
        if (current && opts.indexOf(current) === -1) opts.push(current);
        return opts.map(function (o) { return '<option value="' + esc(o) + '"' + (o === current ? " selected" : "") + ">" + esc(o) + "</option>"; }).join("");
      }
      function toggleHtml(on, label, dataAttr, disabled) {
        return '<span class="toggle-wrap"><button type="button" class="toggle" role="switch" aria-checked="' + (on ? "true" : "false") + '" aria-label="' + esc(label) + '" ' + dataAttr + (disabled ? " disabled" : "") + '><span class="toggle-knob"></span></button><span class="toggle-state">' + (on ? "On" : "Off") + "</span></span>";
      }
      function renderLanguageSettings(sd) {
        var dbKey = "users:language-and-accessibility";
        var html = sd.rows.map(function (row) {
          var label = row[1], value = row[2], applies = row[3];
          var control;
          if (label === "Language") control = '<select data-setting="' + row[0] + '" aria-label="Language">' + settingOptions(LANGUAGE_OPTIONS, value) + "</select>";
          else if (label === "Text size") control = '<select data-setting="' + row[0] + '" aria-label="Text size">' + settingOptions(TEXT_SIZE_OPTIONS, value) + "</select>";
          else control = toggleHtml(value === "On", label, 'data-setting="' + row[0] + '"');
          return '<div class="setting-row"><div class="setting-label"><div class="setting-name">' + esc(label) + '</div><div class="setting-applies">Applies to ' + esc(applies) + "</div></div>" + control + "</div>";
        }).join("");
        $("pageInner").innerHTML = '<div class="settings-list">' + html + "</div>" +
          '<p class="result-note" style="margin-top:14px">Changes save as you make them.</p>';
        Array.prototype.forEach.call($("pageInner").querySelectorAll("select[data-setting]"), function (sel) {
          sel.addEventListener("change", function () {
            var row = seedRow("users", "language-and-accessibility", sel.getAttribute("data-setting"));
            if (!row) return;
            row[2] = sel.value;
            api.saveSeedCell(dbKey, row[0], 1, sel.value);
            toast("Setting saved.");
          });
        });
        Array.prototype.forEach.call($("pageInner").querySelectorAll(".toggle[data-setting]"), function (btn) {
          btn.addEventListener("click", function () {
            var row = seedRow("users", "language-and-accessibility", btn.getAttribute("data-setting"));
            if (!row) return;
            var on = row[2] !== "On";
            row[2] = on ? "On" : "Off";
            btn.setAttribute("aria-checked", on ? "true" : "false");
            var st = btn.parentElement.querySelector(".toggle-state"); if (st) st.textContent = on ? "On" : "Off";
            api.saveSeedCell(dbKey, row[0], 1, row[2]);
            toast("Setting saved.");
          });
        });
      }
      /* ================= Meetings and transcription =================
         Meetings is a real database (meetings:meetings) with a purpose-built
         header: record in the browser, upload audio, transcribe. Transcription
         runs AFTER the meeting, never live. Mode is Automatic local-first
         with a Groq fallback, Local only, or Groq only. The local engine
         (whisper.cpp) is not bundled in this build, so Local only shows the
         setup steps; Groq transcription is real and uses the user's own key,
         stored in this computer's database, never in the code. A browser app
         cannot join a Meet or Teams call as a bot, so a live call is recorded
         by sharing the meeting tab audio. */
      var MT_DB = "meetings:meetings";
      var MT_SETTINGS = "meetings:transcription-settings";
      var MT_MODELS = {
        Base: { file: "ggml-base.en.bin", size: "~150 MB" },
        Small: { file: "ggml-small.en.bin", size: "~500 MB" },
        Medium: { file: "ggml-medium.en.bin", size: "~1.5 GB" },
        Large: { file: "ggml-large-v3-turbo.bin", size: "~1.6 GB" }
      };
      function mtSettingsRow(id) {
        var sd = seedDb("meetings", "transcription-settings");
        if (!sd) return null;
        return sd.rows.filter(function (r) { return r[0] === id; })[0] || null;
      }
      function mtSetting(id) {
        var row = mtSettingsRow(id);
        return row ? String(row[2] || "") : "";
      }
      function mtSaveSetting(id, value) {
        var row = mtSettingsRow(id);
        if (!row) return;
        row[2] = value;
        api.saveSeedCell(MT_SETTINGS, id, 1, value);
      }
      /* Configured means transcription can actually run: a Groq key is set,
         or the local model has been downloaded and the mode is not Groq only.
         Local only also needs the whisper.cpp engine, which this build does
         not bundle, so it is never configured on its own yet. */
      function mtConfigured() {
        var mode = mtSetting("ts1");
        var key = mtSetting("ts5");
        var modelReady = mtSetting("ts4").indexOf("– downloaded") !== -1;
        if (mode === "Groq only") return !!key;
        if (mode === "Local only") return false;
        return !!key || modelReady;
      }
      function mtStatusLine() {
        var mode = mtSetting("ts1");
        var key = mtSetting("ts5");
        var model = mtSetting("ts2");
        var modelFile = mtSetting("ts4");
        if (mode === "Groq only") return key ? "Transcription ready: Groq only." : "Transcription not set up: add your Groq API key.";
        if (mode === "Local only") return "Local only: the whisper.cpp engine is not installed yet, so transcription cannot run. Switch to Automatic and add a Groq key, or install the engine.";
        if (key) return "Transcription ready: local first, Groq fallback. Local model: " + model + " (" + modelFile.toLowerCase() + ").";
        if (modelFile.indexOf("– downloaded") !== -1) return "Local model " + model + " downloaded. Add a Groq API key for the fallback, or install the local engine.";
        return "Transcription not set up yet.";
      }
      function mtColIdx(label) {
        var sd = seedDb("meetings", "meetings");
        if (!sd) return -1;
        for (var i = 0; i < sd.cols.length; i++) if (sd.cols[i][0] === label) return i;
        return -1;
      }
      function mtLatestRecordable() {
        var sd = seedDb("meetings", "meetings");
        if (!sd) return null;
        for (var i = sd.rows.length - 1; i >= 0; i--) {
          var row = sd.rows[i];
          var audio = row[mtColIdx("Audio") + 1];
          var transcript = row[mtColIdx("Transcript") + 1];
          if (audio && !transcript) return row;
        }
        return null;
      }
      function mtTranscribeRow(row) {
        var audioIdx = mtColIdx("Audio"), textIdx = mtColIdx("Transcript"), statusIdx = mtColIdx("Status");
        var audio = row[audioIdx + 1];
        var key = mtSetting("ts5");
        if (!audio) { toast("That meeting has no audio to transcribe."); return; }
        if (!key) { toast("Add your Groq API key in Transcription settings first."); return; }
        var statusEl = document.querySelector("[data-mt-status]");
        if (statusEl) statusEl.textContent = "Transcribing “" + cellText(row[1]) + "”…";
        toast("Transcribing…");
        fetch(audio).then(function (res) {
          if (!res.ok) throw new Error("Could not read the audio file.");
          return res.blob();
        }).then(function (blob) {
          var fd = new FormData();
          fd.append("file", blob, "meeting.webm");
          fd.append("model", "whisper-large-v3-turbo");
          fd.append("response_format", "json");
          return fetch("https://api.groq.com/openai/v1/audio/transcriptions", {
            method: "POST",
            headers: { Authorization: "Bearer " + key },
            body: fd
          });
        }).then(function (res) {
          return res.json().then(function (json) {
            if (!res.ok) throw new Error((json && json.error && json.error.message) || ("Groq returned " + res.status + "."));
            return json;
          });
        }).then(function (json) {
          var text = (json && json.text) || "";
          if (!text) throw new Error("Groq returned no transcript text.");
          row[textIdx + 1] = text;
          row[statusIdx + 1] = "Transcribed";
          api.saveSeedCell(MT_DB, row[0], textIdx, text);
          api.saveSeedCell(MT_DB, row[0], statusIdx, "Transcribed");
          if (statusEl) statusEl.textContent = "Transcript saved to “" + cellText(row[1]) + "”.";
          toast("Transcript saved to " + cellText(row[1]) + ".");
          renderPage();
        }).catch(function (err) {
          if (statusEl) statusEl.textContent = "Transcription failed: " + err.message;
          toast("Transcription failed: " + err.message);
        });
      }
      function mtSaveRecording(blob, title) {
        var fd = new FormData();
        fd.append("file", blob, (title || "meeting") + ".webm");
        toast("Uploading recording…");
        fetch("/api/uploads", { method: "POST", body: fd }).then(function (res) { return res.json(); }).then(function (json) {
          if (!json || !json.ok || !json.url) { toast("Upload failed."); return; }
          var id = q2cNextRowId(MT_DB, "mt");
          var cells = [id, title || ("Meeting on " + TODAY), TODAY, "", "", "", "Recorded", "", "", json.url];
          q2cCreateRow(MT_DB, id, cells).then(function () {
            renderPage();
            toast("Recording saved to " + cells[1] + ".");
            var sd = seedDb("meetings", "meetings");
            var row = sd ? sd.rows.filter(function (r) { return r[0] === id; })[0] : null;
            if (row) openSeedRecord("meetings", "meetings", id);
          });
        }).catch(function () { toast("Upload failed."); });
      }
      function mtRecordFlow() {
        var rec = { recorder: null, chunks: [], stream: null, timer: null, startedAt: 0 };
        var body = '<div class="m-field"><label for="mtSource">Audio source</label><select id="mtSource">' +
          '<option value="mic">Microphone (in the room)</option>' +
          '<option value="tab">Meeting tab audio (share the Meet or Teams tab)</option>' +
          "</select></div>" +
          '<p class="result-note">Actus cannot join a call as a bot. For a live Meet or Teams call, pick meeting tab audio and share that tab when the browser asks.</p>' +
          '<div class="mt-timer" id="mtTimer">00:00</div>' +
          '<div class="mt-rec-row"><button type="button" class="btn btn-primary" id="mtStartBtn">Start recording</button>' +
          '<button type="button" class="btn" id="mtStopBtn" disabled>Stop and save</button></div>' +
          '<p class="result-note" id="mtRecNote">The recording is saved to a new meeting record on this computer.</p>';
        var stopAll = function () {
          if (rec.timer) { clearInterval(rec.timer); rec.timer = null; }
          if (rec.recorder && rec.recorder.state !== "inactive") { try { rec.recorder.stop(); } catch (e) { /* already stopped */ } }
          if (rec.stream) { rec.stream.getTracks().forEach(function (t) { t.stop(); }); rec.stream = null; }
        };
        openModal("Record a meeting", "Record straight in the browser. Transcription runs after the meeting, not live.", body, "Done", function () { stopAll(); closeModal(); });
        var startBtn = $("mtStartBtn"), stopBtn = $("mtStopBtn"), timerEl = $("mtTimer"), noteEl = $("mtRecNote");
        var fmt = function (ms) { var s = Math.floor(ms / 1000); return String(Math.floor(s / 60)).padStart(2, "0") + ":" + String(s % 60).padStart(2, "0"); };
        startBtn.addEventListener("click", function () {
          if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { toast("This browser cannot record audio."); return; }
          var source = $("mtSource").value;
          var p = source === "tab"
            ? navigator.mediaDevices.getDisplayMedia({ video: true, audio: true })
            : navigator.mediaDevices.getUserMedia({ audio: true });
          p.then(function (stream) {
            var audioTracks = stream.getAudioTracks();
            if (!audioTracks.length) { stream.getTracks().forEach(function (t) { t.stop(); }); toast("No audio in that share. Share the tab with its audio."); return; }
            rec.stream = stream;
            rec.chunks = [];
            var mr;
            try { mr = new MediaRecorder(stream); } catch (e) { toast("Recording is not supported in this browser."); return; }
            rec.recorder = mr;
            mr.ondataavailable = function (e) { if (e.data && e.data.size) rec.chunks.push(e.data); };
            mr.onstop = function () {
              stopAll();
              var blob = new Blob(rec.chunks, { type: mr.mimeType || "audio/webm" });
              if (!blob.size) { toast("Nothing was recorded."); return; }
              noteEl.textContent = "Recording saved. Transcribe it from the Meetings page when you are ready.";
              mtSaveRecording(blob, "Meeting on " + TODAY);
            };
            mr.start(1000);
            rec.startedAt = Date.now();
            rec.timer = setInterval(function () { timerEl.textContent = fmt(Date.now() - rec.startedAt); }, 500);
            startBtn.disabled = true; stopBtn.disabled = false;
            noteEl.textContent = "Recording…";
          }).catch(function () { toast(source === "tab" ? "Tab sharing was cancelled." : "Microphone access was denied."); });
        });
        stopBtn.addEventListener("click", function () { if (rec.recorder) rec.recorder.stop(); stopBtn.disabled = true; });
      }
      /* ================= Social publishing (v1, Dec 8, 2026) =================
         LinkedIn + Facebook only. The Social media page is the generic
         database page plus this header: connected accounts, a composer
         that writes a row through the generic seed-rows API, and per-row
         Publish now / Retry buttons (rowActionsHtml below, handler in
         bindSeedPageEvents). Publishing itself and the scheduler live
         in /api/social (Stream B). */
      var SOCIAL_DB_KEY = "marketing:social-media";
      var SOCIAL_LINKEDIN_LIMIT = 3000;
      var SOCIAL_FACEBOOK_LIMIT = 63206;
      /* The composer draft survives re-renders (typing in search,
         switching views) because it lives here, not only in the form
         fields. Cleared when a post saves. */
      var SOCIAL_DRAFT = { title: "", linkedin: "", facebook: "", imageUrl: "", uploadedUrl: "", platform: "LinkedIn", scheduled: "" };
      function socialCountText(n, limit) { return n + " / " + limit.toLocaleString("en-US"); }
      function socialHeaderHtml() {
        var editable = canEditDb(SOCIAL_DB_KEY);
        var d = SOCIAL_DRAFT;
        var plat = function (value, label) {
          return '<label class="social-plat"><input type="radio" name="socialPlatform" value="' + value + '"' + (d.platform === value ? " checked" : "") + "> " + label + "</label>";
        };
        var composer = editable ?
          '<div class="social-composer"><h3>New post</h3>' +
          '<div class="m-field"><label for="socialTitle">Title</label><input id="socialTitle" value="' + esc(d.title) + '" placeholder="A short title for this post" aria-label="Post title"></div>' +
          '<div class="m-field"><label for="socialLinkedIn">LinkedIn text</label><textarea id="socialLinkedIn" rows="4" aria-label="LinkedIn text">' + esc(d.linkedin) + '</textarea><p class="result-note"><span id="socialLinkedInCount">' + socialCountText(d.linkedin.length, SOCIAL_LINKEDIN_LIMIT) + '</span></p></div>' +
          '<div class="m-field"><label for="socialFacebook">Facebook text</label><textarea id="socialFacebook" rows="4" aria-label="Facebook text">' + esc(d.facebook) + '</textarea><p class="result-note"><span id="socialFacebookCount">' + socialCountText(d.facebook.length, SOCIAL_FACEBOOK_LIMIT) + '</span></p></div>' +
          '<div class="m-field"><label>Image (optional)</label><div class="social-image-row"><label class="file-upload-btn">Upload an image<input type="file" id="socialImageFile" accept="image/*" style="display:none"></label><span class="result-note" id="socialImageName">' + esc(d.uploadedUrl ? "Uploaded image ready" : "No image chosen") + '</span></div>' +
          '<input id="socialImageUrl" value="' + esc(d.imageUrl) + '" placeholder="Or paste a public image URL" aria-label="Public image URL" style="margin-top:8px">' +
          (d.uploadedUrl || d.imageUrl ? '<div class="social-image-preview"><img src="' + esc(d.imageUrl || d.uploadedUrl) + '" alt=""></div>' : "") + "</div>" +
          '<div class="m-field"><label>Platform</label><div class="social-platform-row">' + plat("LinkedIn", "LinkedIn") + plat("Facebook", "Facebook") + plat("LinkedIn + Facebook", "Both") + "</div></div>" +
          '<div class="m-field"><label for="socialScheduled">Scheduled date</label><input id="socialScheduled" type="date" value="' + esc(d.scheduled) + '" aria-label="Scheduled date"></div>' +
          '<div class="social-composer-actions"><button type="button" class="btn btn-primary" id="socialSaveDraft">Save as Draft</button><button type="button" class="btn" id="socialSchedule">Schedule</button></div>' +
          '<p class="result-note">Save as Draft keeps the post here until you publish it. Schedule files it for the date above.</p></div>' : "";
        return '<div class="social-head">' +
          '<p class="result-note social-banner">Posts only go out while Actus is running. Keep the app open until a scheduled post shows Published.</p>' +
          '<div class="social-connect"><h3>Connect accounts</h3>' +
          '<p class="result-note">Connect a LinkedIn profile or page, or a Facebook Page, to publish from Actus.</p>' +
          '<div data-social-connections><p class="result-note">Loading connected accounts…</p></div>' +
          '<div class="social-auth-list">' +
          '<div class="social-auth-row"><a class="btn btn-primary" href="/api/social/auth/linkedin?author=personal">Connect LinkedIn profile</a><span class="result-note">Works now, no review needed</span></div>' +
          '<div class="social-auth-row"><a class="btn" href="/api/social/auth/linkedin?author=organization">Connect LinkedIn company page</a><span class="result-note">Needs its review first, apply Jan 1, 2027 when the challenge starts</span></div>' +
          '<div class="social-auth-row"><a class="btn" href="/api/social/auth/facebook">Connect Facebook Page</a><span class="result-note">Needs its review first, apply Jan 1, 2027 when the challenge starts</span></div>' +
          "</div></div>" + composer + "</div>";
      }
      function bindSocialHeader() {
        var listEl = document.querySelector("[data-social-connections]");
        if (listEl) {
          fetch("/api/social/connections").then(function (res) { return res.json().catch(function () { return null; }); }).then(function (json) {
            var items = (json && json.connections) || [];
            if (!items.length) { listEl.innerHTML = '<p class="result-note">No accounts connected yet.</p>'; return; }
            listEl.innerHTML = '<ul class="social-conn-list">' + items.map(function (c) {
              var who = c.network === "facebook" ? "Facebook Page" : (c.authorType === "organization" ? "LinkedIn company page" : "LinkedIn profile");
              var state = c.status === "expired" ? "Token expired, connect again" : "Connected";
              return "<li><strong>" + esc(who) + "</strong> · " + esc(c.label || "") + " · " + esc(state) + "</li>";
            }).join("") + "</ul>";
          }).catch(function () { listEl.innerHTML = '<p class="result-note">No accounts connected yet.</p>'; });
        }
        var liEl = $("socialLinkedIn"), fbEl = $("socialFacebook");
        var updateCounts = function () {
          var lc = $("socialLinkedInCount"), fc = $("socialFacebookCount");
          if (liEl && lc) { lc.textContent = socialCountText(liEl.value.length, SOCIAL_LINKEDIN_LIMIT); lc.classList.toggle("social-over", liEl.value.length > SOCIAL_LINKEDIN_LIMIT); }
          if (fbEl && fc) { fc.textContent = socialCountText(fbEl.value.length, SOCIAL_FACEBOOK_LIMIT); fc.classList.toggle("social-over", fbEl.value.length > SOCIAL_FACEBOOK_LIMIT); }
        };
        if (liEl) liEl.addEventListener("input", function () { SOCIAL_DRAFT.linkedin = liEl.value; updateCounts(); });
        if (fbEl) fbEl.addEventListener("input", function () { SOCIAL_DRAFT.facebook = fbEl.value; updateCounts(); });
        var titleEl = $("socialTitle");
        if (titleEl) titleEl.addEventListener("input", function () { SOCIAL_DRAFT.title = titleEl.value; });
        var schedEl = $("socialScheduled");
        if (schedEl) schedEl.addEventListener("change", function () { SOCIAL_DRAFT.scheduled = schedEl.value; });
        var urlEl = $("socialImageUrl");
        if (urlEl) urlEl.addEventListener("input", function () { SOCIAL_DRAFT.imageUrl = urlEl.value; });
        Array.prototype.forEach.call(document.querySelectorAll('input[name="socialPlatform"]'), function (r) {
          r.addEventListener("change", function () { SOCIAL_DRAFT.platform = r.value; });
        });
        var fileEl = $("socialImageFile");
        if (fileEl) fileEl.addEventListener("change", function () {
          var file = fileEl.files && fileEl.files[0];
          if (!file) return;
          var nameEl = $("socialImageName");
          if (nameEl) nameEl.textContent = "Uploading…";
          var fd = new FormData();
          fd.append("file", file);
          fetch("/api/uploads", { method: "POST", body: fd }).then(function (res) { return res.json(); }).then(function (json) {
            if (!json || !json.ok || !json.url) { if (nameEl) nameEl.textContent = "Upload failed."; toast("Image upload failed."); return; }
            SOCIAL_DRAFT.uploadedUrl = json.url;
            renderPage();
            toast("Image uploaded.");
          }).catch(function () { if (nameEl) nameEl.textContent = "Upload failed."; toast("Image upload failed."); });
          fileEl.value = "";
        });
        var save = function (status) {
          if (!SOCIAL_DRAFT.title.trim()) { toast("Give the post a title first."); return; }
          if (SOCIAL_DRAFT.linkedin.length > SOCIAL_LINKEDIN_LIMIT) { toast("LinkedIn text is over the 3,000 character limit."); return; }
          if (SOCIAL_DRAFT.facebook.length > SOCIAL_FACEBOOK_LIMIT) { toast("Facebook text is over the 63,206 character limit."); return; }
          var wantsLi = SOCIAL_DRAFT.platform.indexOf("LinkedIn") !== -1;
          var wantsFb = SOCIAL_DRAFT.platform.indexOf("Facebook") !== -1;
          if (wantsLi && !SOCIAL_DRAFT.linkedin.trim()) { toast("Write the LinkedIn text first."); return; }
          if (wantsFb && !SOCIAL_DRAFT.facebook.trim()) { toast("Write the Facebook text first."); return; }
          if (status === "Scheduled" && !SOCIAL_DRAFT.scheduled) { toast("Pick a scheduled date first."); return; }
          var id = q2cNextRowId(SOCIAL_DB_KEY, "sm");
          var image = SOCIAL_DRAFT.imageUrl.trim() || SOCIAL_DRAFT.uploadedUrl || "";
          var cells = [id, SOCIAL_DRAFT.title.trim(), SOCIAL_DRAFT.linkedin, SOCIAL_DRAFT.facebook, image, SOCIAL_DRAFT.platform, SOCIAL_DRAFT.scheduled, status, "", "", state.activeEntity];
          q2cCreateRow(SOCIAL_DB_KEY, id, cells).then(function (created) {
            if (!created) { toast("Could not save the post."); return; }
            SOCIAL_DRAFT = { title: "", linkedin: "", facebook: "", imageUrl: "", uploadedUrl: "", platform: "LinkedIn", scheduled: "" };
            renderPage();
            toast(status === "Scheduled" ? "Post scheduled." : "Draft saved.");
          });
        };
        var draftBtn = $("socialSaveDraft");
        if (draftBtn) draftBtn.addEventListener("click", function () { save("Draft"); });
        var schedBtn = $("socialSchedule");
        if (schedBtn) schedBtn.addEventListener("click", function () { save("Scheduled"); });
      }
      function meetingsHeaderHtml() {
        var configured = mtConfigured();
        var card = configured ? "" :
          '<div class="placeholder-box" style="margin-top:0"><span class="ph-ic">' + (ICONS.mic || ICONS.table) + '</span><h2>Set up transcription</h2>' +
          "<p>Transcription is not set up yet. In Automatic mode Actus tries the local engine first and falls back to Groq. Add your Groq API key in Transcription settings, or download the local model.</p>" +
          '<p><button type="button" class="btn btn-primary" data-mt-settings>Open Transcription settings</button></p></div>';
        return '<div class="meetings-head">' + card +
          '<div class="meetings-actions">' +
          '<button type="button" class="btn btn-primary" data-mt-record>Record a meeting</button>' +
          '<label class="btn">Upload audio<input type="file" data-mt-upload accept="audio/*,.mp3,.wav,.webm,.m4a,.ogg" style="display:none"></label>' +
          '<button type="button" class="btn" data-mt-transcribe>Transcribe latest recording</button>' +
          "</div>" +
          '<p class="result-note">' + esc(mtStatusLine()) + " Recordings stay on this computer. In Groq mode the audio is sent to Groq for transcription only. Actus cannot join a Meet or Teams call as a bot, so for a live call share the meeting tab audio when you record.</p>" +
          '<p class="result-note" data-mt-status></p></div>';
      }
      function bindMeetingsHeader() {
        var settingsBtn = document.querySelector("[data-mt-settings]");
        if (settingsBtn) settingsBtn.addEventListener("click", function () {
          state.module = "meetings"; state.selected = "meetings"; state.sub = "transcription-settings"; renderPage();
        });
        var recBtn = document.querySelector("[data-mt-record]");
        if (recBtn) recBtn.addEventListener("click", mtRecordFlow);
        var up = document.querySelector("[data-mt-upload]");
        if (up) up.addEventListener("change", function () {
          var file = up.files && up.files[0];
          if (!file) return;
          var title = file.name.replace(/\.[^.]+$/, "").replace(/[-_]+/g, " ") || "Meeting";
          mtSaveRecording(file, title);
          up.value = "";
        });
        var trBtn = document.querySelector("[data-mt-transcribe]");
        if (trBtn) trBtn.addEventListener("click", function () {
          if (!mtConfigured()) { toast("Transcription is not set up yet. Open Transcription settings and add a Groq API key."); return; }
          if (mtSetting("ts1") === "Local only") { toast("Local only mode needs the whisper.cpp engine, which is not installed yet."); return; }
          var row = mtLatestRecordable();
          if (!row) { toast("No recording is waiting to be transcribed."); return; }
          mtTranscribeRow(row);
        });
      }
      /* Transcription settings: a purpose-built settings page, like the
         Language settings page. The Groq key is stored as a cell in this
         computer's Actus database, never in the code, and is only sent to
         Groq when a transcription runs in Groq mode. */
      /* ================= Website builder V3: SEO, Menus, Redirects =================
         Features f96-f100. Seed databases (website:seo-settings,
         website:post-seo, website:redirects, website:menus) are read from
         SEED and written back through the existing seed-rows API, exactly
         like the transcription settings above. The per-post SEO panel and
         the visibility rules editor also exist as standalone React
         components for the visual editor (builder B mounts them):
         src/components/website/PostSeoPanel.tsx (post editor sidebar) and
         src/components/website/VisibilityRuleEditor.tsx (block properties
         panel). The screens below are the admin side of the same data. */
      var WD_SEO_SETTINGS_DB = "website:seo-settings";
      var WD_POST_SEO_DB = "website:post-seo";
      var WD_REDIRECTS_DB = "website:redirects";
      var WD_MENUS_DB = "website:menus";
      var WD_SITEMAP_TYPES = ["pages", "posts", "jobs", "projects", "team", "products", "testimonials", "faqs", "categories", "tags"];
      var WD_SCHEMA_TYPES = ["Article", "JobPosting", "WebPage", "LocalBusiness", "Product", "FAQPage", "Person"];
      function wdSeedDb(key) { return SEED[key] || null; }
      function wdSeoRow(id) {
        var sd = wdSeedDb(WD_SEO_SETTINGS_DB);
        if (!sd) return null;
        return sd.rows.filter(function (r) { return r[0] === id; })[0] || null;
      }
      function wdSeoSetting(id) {
        var row = wdSeoRow(id);
        return row ? String(row[2] || "") : "";
      }
      function wdSaveSeoSetting(id, value) {
        var row = wdSeoRow(id);
        if (!row) return;
        row[2] = value;
        api.saveSeedCell(WD_SEO_SETTINGS_DB, id, 1, value);
      }
      function wdSiteOrigin() {
        var set = wdSeoSetting("wd-seo-site-url");
        if (set) return set.replace(/\/$/, "");
        return window.location.origin;
      }
      function wdPostSeoRows() {
        var sd = wdSeedDb(WD_POST_SEO_DB);
        return sd ? sd.rows : [];
      }
      function wdPostSeoRow(targetId) {
        return wdPostSeoRows().filter(function (r) { return String(r[1] || "") === targetId; })[0] || null;
      }
      function wdTargetLabel(targetId) {
        var pages = wdSeedDb("marketing:website-pages");
        if (pages) {
          var p = pages.rows.filter(function (r) { return r[0] === targetId; })[0];
          if (p) return String(p[1] || targetId) + " (page)";
        }
        var jobs = wdSeedDb("hr:job-postings");
        if (jobs) {
          var j = jobs.rows.filter(function (r) { return r[0] === targetId; })[0];
          if (j) return String(j[1] || targetId) + " (job)";
        }
        return targetId;
      }
      /* Plain-language SEO analysis, mirroring src/lib/website/seo-analysis.ts.
         The React panel runs the same checks server-side with headings and
         image alt text from the editor; this screen checks what it has:
         keyphrase, titles, meta description and the pasted page text. */
      function wdAnalyzeSeo(input) {
        var checks = [];
        var kp = (input.keyphrase || "").trim();
        var title = (input.seoTitle || input.title || "").trim();
        var desc = (input.metaDescription || "").trim();
        var body = (input.bodyText || "").trim();
        var first = body.split(/\n\s*\n/)[0] || body;
        var strict = !!input.cornerstone;
        var has = function (text, phrase) { return phrase !== "" && text.toLowerCase().indexOf(phrase.toLowerCase()) !== -1; };
        if (!kp) checks.push({ label: "Focus keyphrase", status: "warn", detail: "No focus keyphrase set yet. Pick the phrase people search for." });
        else if (has(title, kp)) checks.push({ label: "Keyphrase in title", status: "pass", detail: "The SEO title contains \"" + kp + "\"." });
        else checks.push({ label: "Keyphrase in title", status: "fail", detail: "The SEO title does not contain \"" + kp + "\". Put it near the start of the title." });
        if (!kp) checks.push({ label: "Keyphrase in first paragraph", status: "warn", detail: "Set a focus keyphrase to check this." });
        else if (has(first, kp)) checks.push({ label: "Keyphrase in first paragraph", status: "pass", detail: "The first paragraph mentions the keyphrase." });
        else checks.push({ label: "Keyphrase in first paragraph", status: strict ? "fail" : "warn", detail: "The first paragraph does not mention \"" + kp + "\". Say what the page is about in the first sentences." });
        if (!title) checks.push({ label: "SEO title length", status: "fail", detail: "There is no title for Google to show." });
        else if (title.length >= 30 && title.length <= 60) checks.push({ label: "SEO title length", status: "pass", detail: "Title is " + title.length + " characters, inside the 30 to 60 range Google shows fully." });
        else if (title.length < 30) checks.push({ label: "SEO title length", status: "warn", detail: "Title is " + title.length + " characters, shorter than the 30 to 60 range." });
        else checks.push({ label: "SEO title length", status: "warn", detail: "Title is " + title.length + " characters, longer than the 60 Google shows. The end will be cut off." });
        if (!desc) checks.push({ label: "Meta description length", status: strict ? "fail" : "warn", detail: "No meta description set. Google will pick text from the page instead." });
        else if (desc.length >= 120 && desc.length <= 160) checks.push({ label: "Meta description length", status: "pass", detail: "Meta description is " + desc.length + " characters, inside the 120 to 160 range Google shows fully." });
        else if (desc.length < 120) checks.push({ label: "Meta description length", status: "warn", detail: "Meta description is " + desc.length + " characters, shorter than the 120 to 160 range." });
        else checks.push({ label: "Meta description length", status: "warn", detail: "Meta description is " + desc.length + " characters, longer than the 160 Google shows. The end will be cut off." });
        if (kp && desc) checks.push(has(desc, kp)
          ? { label: "Keyphrase in meta description", status: "pass", detail: "The meta description mentions the keyphrase." }
          : { label: "Keyphrase in meta description", status: "warn", detail: "The meta description does not mention \"" + kp + "\"." });
        var sents = body.split(/(?<=[.!?])\s+/).map(function (s) { return s.trim(); }).filter(Boolean);
        if (!sents.length) checks.push({ label: "Sentence length", status: "warn", detail: "No page text to check yet." });
        else {
          var long = sents.filter(function (s) { return s.split(/\s+/).length > 25; }).length;
          var pct = Math.round((long / sents.length) * 100);
          checks.push(pct <= 25
            ? { label: "Sentence length", status: "pass", detail: pct + "% of sentences are longer than 25 words. Short sentences read better." }
            : { label: "Sentence length", status: strict ? "fail" : "warn", detail: pct + "% of sentences are longer than 25 words. Break long sentences in two." });
        }
        var wc = body ? body.split(/\s+/).length : 0;
        if (!wc) checks.push({ label: "Page length", status: "warn", detail: "No page text yet." });
        else if (strict ? wc >= 600 : wc >= 300) checks.push({ label: "Page length", status: "pass", detail: "Page has about " + wc + " words" + (strict ? ", enough for a cornerstone page" : "") + "." });
        else checks.push({ label: "Page length", status: strict ? "fail" : "warn", detail: "Page has about " + wc + " words. " + (strict ? "Cornerstone pages should have at least 600 words." : "Aim for at least 300 words.") });
        var score = Math.round((checks.reduce(function (sum, c) { return sum + (c.status === "pass" ? 1 : c.status === "warn" ? 0.5 : 0); }, 0) / checks.length) * 100);
        return { score: score, checks: checks };
      }
      function wdSnippetHtml(title, url, description, siteName) {
        return '<div style="border:1px solid #d8dde3;border-radius:8px;padding:12px;background:#fff">' +
          '<div style="font-size:12px;font-weight:600;margin-bottom:6px">Google result</div>' +
          '<div style="font-size:12px;color:#5f6368">' + esc(siteName) + " &rsaquo; " + esc(url) + "</div>" +
          '<div style="font-size:18px;color:#1a0dab;line-height:1.3;margin:2px 0">' + esc(title || "Untitled page") + "</div>" +
          '<div style="font-size:13px;color:#4d5156;line-height:1.4">' + esc(description || "No meta description set yet. Google will pick text from the page instead.") + "</div></div>";
      }
      function renderWebsiteSeo() {
        var origin = wdSiteOrigin();
        var siteName = wdSeoSetting("wd-seo-site-name") || "Actus Demo Site";
        var sitemapUrl = origin + "/sitemap.xml";
        var toggles = WD_SITEMAP_TYPES.map(function (t) {
          var on = wdSeoSetting("wd-seo-sitemap-" + t) !== "Off";
          return '<div class="setting-row"><div class="setting-label"><div class="setting-name">Sitemap: ' + esc(t) + '</div><div class="setting-applies">' +
            (t === "posts" || t === "categories" || t === "tags" || t === "faqs"
              ? "Source database lands with the content model; the toggle and child sitemap are ready."
              : "Published items of this type appear in the sitemap.") + "</div></div>" +
            '<input type="checkbox" id="wdTgl-' + esc(t) + '"' + (on ? " checked" : "") + ' aria-label="Include ' + esc(t) + ' in sitemap"></div>';
        }).join("");
        var schemaRows = ["posts", "jobs", "pages", "homepage", "products", "faqs", "projects", "team"].map(function (t) {
          var cur = wdSeoSetting("wd-seo-schema-" + t) || "WebPage";
          var opts = WD_SCHEMA_TYPES.map(function (s) { return '<option value="' + esc(s) + '"' + (s === cur ? " selected" : "") + ">" + esc(s) + "</option>"; }).join("");
          return '<div class="setting-row"><div class="setting-label"><div class="setting-name">Schema: ' + esc(t) + '</div><div class="setting-applies">JSON-LD type applied to every ' + esc(t) + " item.</div></div>" +
            '<select id="wdSchema-' + esc(t) + '" aria-label="Schema for ' + esc(t) + '">' + opts + "</select></div>";
        }).join("");
        var rows = wdPostSeoRows().map(function (r) {
          var target = String(r[1] || "");
          return "<tr><td>" + esc(wdTargetLabel(target)) + "</td><td>" + esc(String(r[2] || "")) + "</td><td>" + esc(String(r[3] || "")) + "</td>" +
            "<td>" + esc(String(r[6] || "")) + "</td><td>" + esc(String(r[7] || "")) + "</td>" +
            '<td><button type="button" class="btn" data-wd-edit="' + esc(target) + '">Edit SEO</button></td></tr>';
        }).join("");
        $("pageInner").innerHTML =
          '<h2 class="page-title">SEO</h2>' +
          '<p class="result-note">Sitemap, per-post SEO and schema for the public site. The same data feeds the live snippet preview on the post editor (PostSeoPanel) and the sitemap at /sitemap.xml.</p>' +
          '<div class="settings-list">' +
          '<div class="setting-row"><div class="setting-label"><div class="setting-name">Sitemap</div><div class="setting-applies">' + esc(sitemapUrl) + '</div></div>' +
          '<span><a class="btn" href="' + esc(sitemapUrl) + '" target="_blank" rel="noreferrer">View sitemap</a> ' +
          '<button type="button" class="btn" id="wdCopySitemap">Copy sitemap URL</button></span></div>' +
          '<div class="setting-row"><div class="setting-label"><div class="setting-name">Site name</div><div class="setting-applies">Shown in the Google snippet preview.</div></div>' +
          '<input id="wdSiteName" value="' + esc(siteName) + '" aria-label="Site name" style="min-width:220px"></div>' +
          '<div class="setting-row"><div class="setting-label"><div class="setting-name">Site URL</div><div class="setting-applies">Blank means use the address the site is served from.</div></div>' +
          '<input id="wdSiteUrl" value="' + esc(wdSeoSetting("wd-seo-site-url")) + '" placeholder="https://example.com" aria-label="Site URL" style="min-width:220px"></div>' +
          toggles + schemaRows +
          "</div>" +
          '<h3 style="margin-top:20px">Per-post SEO</h3>' +
          '<table class="report-table"><thead><tr><th>Page / post</th><th>Focus keyphrase</th><th>SEO title</th><th>Robots</th><th>Cornerstone</th><th></th></tr></thead><tbody>' + rows + "</tbody></table>" +
          '<div id="wdSeoEditor" style="margin-top:16px"></div>';
        $("wdCopySitemap").addEventListener("click", function () {
          var done = function () { toast("Sitemap URL copied."); };
          if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(sitemapUrl).then(done, done);
          else toast("Sitemap URL: " + sitemapUrl);
        });
        $("wdSiteName").addEventListener("change", function () { wdSaveSeoSetting("wd-seo-site-name", $("wdSiteName").value.trim()); toast("Setting saved."); });
        $("wdSiteUrl").addEventListener("change", function () { wdSaveSeoSetting("wd-seo-site-url", $("wdSiteUrl").value.trim()); toast("Setting saved."); renderPage(); });
        WD_SITEMAP_TYPES.forEach(function (t) {
          var box = $("wdTgl-" + t);
          if (box) box.addEventListener("change", function () { wdSaveSeoSetting("wd-seo-sitemap-" + t, box.checked ? "On" : "Off"); toast("Sitemap setting saved."); });
        });
        ["posts", "jobs", "pages", "homepage", "products", "faqs", "projects", "team"].forEach(function (t) {
          var sel = $("wdSchema-" + t);
          if (sel) sel.addEventListener("change", function () { wdSaveSeoSetting("wd-seo-schema-" + t, sel.value); toast("Schema saved."); });
        });
        Array.prototype.forEach.call(document.querySelectorAll("[data-wd-edit]"), function (btn) {
          btn.addEventListener("click", function () { wdOpenPostSeoEditor(btn.getAttribute("data-wd-edit")); });
        });
      }
      /* The per-post SEO panel for the admin (same data as the editor
         sidebar panel in src/components/website/PostSeoPanel.tsx). */
      function wdOpenPostSeoEditor(targetId) {
        var row = wdPostSeoRow(targetId);
        if (!row) { toast("No SEO row for that target yet."); return; }
        var siteName = wdSeoSetting("wd-seo-site-name") || "Actus Demo Site";
        var displayUrl = wdSiteOrigin().replace(/^https?:\/\//, "");
        var ed = $("wdSeoEditor");
        ed.innerHTML =
          '<h3>SEO for ' + esc(wdTargetLabel(targetId)) + "</h3>" +
          '<div class="settings-list">' +
          '<div class="setting-row"><div class="setting-label"><div class="setting-name">Focus keyphrase</div></div><input id="wdEdKp" value="' + esc(String(row[2] || "")) + '" style="min-width:220px"></div>' +
          '<div class="setting-row"><div class="setting-label"><div class="setting-name">SEO title</div></div><input id="wdEdTitle" value="' + esc(String(row[3] || "")) + '" style="min-width:220px"></div>' +
          '<div class="setting-row"><div class="setting-label"><div class="setting-name">Meta description</div></div><textarea id="wdEdDesc" rows="3" style="min-width:280px">' + esc(String(row[4] || "")) + "</textarea></div>" +
          '<div class="setting-row"><div class="setting-label"><div class="setting-name">Canonical URL</div></div><input id="wdEdCanon" value="' + esc(String(row[5] || "")) + '" placeholder="Leave blank to use the page URL" style="min-width:220px"></div>' +
          '<div class="setting-row"><div class="setting-label"><div class="setting-name">Robots</div></div><select id="wdEdRobots">' +
          ["index, follow", "noindex, follow", "noindex, nofollow"].map(function (o) { return '<option value="' + esc(o) + '"' + (String(row[6] || "") === o ? " selected" : "") + ">" + esc(o) + "</option>"; }).join("") + "</select></div>" +
          '<div class="setting-row"><div class="setting-label"><div class="setting-name">Cornerstone content</div><div class="setting-applies">Checked more strictly.</div></div><input type="checkbox" id="wdEdCorner"' + (String(row[7] || "") === "Yes" ? " checked" : "") + "></div>" +
          '<div class="setting-row"><div class="setting-label"><div class="setting-name">Page text</div><div class="setting-applies">Pasted here for the readability check.</div></div><textarea id="wdEdBody" rows="4" style="min-width:280px" placeholder="Paste the page text here, first paragraph first."></textarea></div>' +
          "</div>" +
          '<p style="margin-top:10px"><button type="button" class="btn btn-primary" id="wdEdSave">Save SEO</button> ' +
          '<button type="button" class="btn" id="wdEdCheck">Run SEO check</button></p>' +
          '<div id="wdEdPreview">' + wdSnippetHtml(String(row[3] || ""), displayUrl, String(row[4] || ""), siteName) + "</div>" +
          '<div id="wdEdAnalysis" style="margin-top:12px"></div>';
        var refreshPreview = function () {
          $("wdEdPreview").innerHTML = wdSnippetHtml($("wdEdTitle").value.trim(), displayUrl, $("wdEdDesc").value.trim(), siteName);
        };
        $("wdEdTitle").addEventListener("input", refreshPreview);
        $("wdEdDesc").addEventListener("input", refreshPreview);
        $("wdEdSave").addEventListener("click", function () {
          row[2] = $("wdEdKp").value.trim(); row[3] = $("wdEdTitle").value.trim(); row[4] = $("wdEdDesc").value.trim();
          row[5] = $("wdEdCanon").value.trim(); row[6] = $("wdEdRobots").value; row[7] = $("wdEdCorner").checked ? "Yes" : "No";
          api.saveSeedCell(WD_POST_SEO_DB, row[0], 1, row[2]);
          api.saveSeedCell(WD_POST_SEO_DB, row[0], 2, row[3]);
          api.saveSeedCell(WD_POST_SEO_DB, row[0], 3, row[4]);
          api.saveSeedCell(WD_POST_SEO_DB, row[0], 4, row[5]);
          api.saveSeedCell(WD_POST_SEO_DB, row[0], 5, row[6]);
          api.saveSeedCell(WD_POST_SEO_DB, row[0], 6, row[7]);
          toast("SEO saved.");
          renderPage();
        });
        $("wdEdCheck").addEventListener("click", function () {
          var res = wdAnalyzeSeo({
            keyphrase: $("wdEdKp").value, seoTitle: $("wdEdTitle").value, metaDescription: $("wdEdDesc").value,
            bodyText: $("wdEdBody").value, cornerstone: $("wdEdCorner").checked
          });
          $("wdEdAnalysis").innerHTML = "<p><strong>SEO score: " + res.score + " / 100</strong></p><ul>" +
            res.checks.map(function (c) { return "<li><strong>" + (c.status === "pass" ? "✓" : c.status === "warn" ? "!" : "✗") + " " + esc(c.label) + ":</strong> " + esc(c.detail) + "</li>"; }).join("") + "</ul>";
        });
        ed.scrollIntoView();
      }
      function renderWebsiteMenus() {
        var sd = wdSeedDb(WD_MENUS_DB);
        var menus = sd ? sd.rows : [];
        var list = menus.map(function (r) {
          var items = [];
          try { items = JSON.parse(String(r[3] || "[]")); } catch (e) { items = []; }
          return "<tr><td>" + esc(String(r[1] || "")) + "</td><td>" + esc(String(r[2] || "")) + "</td><td>" + items.length + " items</td>" +
            '<td><button type="button" class="btn" data-wd-menu="' + esc(String(r[0])) + '">Edit menu</button></td></tr>';
        }).join("");
        $("pageInner").innerHTML =
          '<h2 class="page-title">Menus</h2>' +
          '<p class="result-note">Navigation menus for the public site. The menu block renders a menu by location (header, footer) on any page.</p>' +
          '<table class="report-table"><thead><tr><th>Menu</th><th>Location</th><th>Items</th><th></th></tr></thead><tbody>' + list + "</tbody></table>" +
          '<div id="wdMenuEditor" style="margin-top:16px"></div>';
        Array.prototype.forEach.call(document.querySelectorAll("[data-wd-menu]"), function (btn) {
          btn.addEventListener("click", function () { wdOpenMenuEditor(btn.getAttribute("data-wd-menu")); });
        });
      }
      function wdOpenMenuEditor(menuId) {
        var sd = wdSeedDb(WD_MENUS_DB);
        var row = sd ? sd.rows.filter(function (r) { return r[0] === menuId; })[0] : null;
        if (!row) { toast("Menu not found."); return; }
        var items = [];
        try { items = JSON.parse(String(row[3] || "[]")); } catch (e) { items = []; }
        var ed = $("wdMenuEditor");
        var rowsHtml = items.map(function (it, i) {
          return '<div class="setting-row"><div class="setting-label"><div class="setting-name">Item ' + (i + 1) + '</div></div>' +
            '<span><input data-wd-label="' + i + '" value="' + esc(it.label || "") + '" placeholder="Label" aria-label="Item label"> ' +
            '<input data-wd-url="' + i + '" value="' + esc(it.url || "") + '" placeholder="/path" aria-label="Item URL"> ' +
            '<button type="button" class="btn" data-wd-del="' + i + '">Remove</button></span></div>';
        }).join("");
        var preview = items.map(function (it) { return '<a href="' + esc(it.url || "#") + '">' + esc(it.label || "") + "</a>"; }).join(" · ");
        ed.innerHTML =
          "<h3>" + esc(String(row[1] || "")) + " (" + esc(String(row[2] || "")) + ")</h3>" +
          '<div class="settings-list">' + rowsHtml + "</div>" +
          '<p style="margin-top:10px"><button type="button" class="btn" id="wdMenuAdd">Add item</button> ' +
          '<button type="button" class="btn btn-primary" id="wdMenuSave">Save menu</button></p>' +
          '<p class="result-note">Preview: ' + preview + "</p>";
        var readItems = function () {
          return items.map(function (it, i) {
            var label = document.querySelector('[data-wd-label="' + i + '"]');
            var url = document.querySelector('[data-wd-url="' + i + '"]');
            return { label: label ? label.value.trim() : it.label, url: url ? url.value.trim() : it.url };
          }).filter(function (it) { return it.label && it.url; });
        };
        $("wdMenuAdd").addEventListener("click", function () { items = readItems(); items.push({ label: "", url: "/" }); wdOpenMenuEditor(menuId); });
        Array.prototype.forEach.call(document.querySelectorAll("[data-wd-del]"), function (btn) {
          btn.addEventListener("click", function () { items = readItems(); items.splice(Number(btn.getAttribute("data-wd-del")), 1); wdOpenMenuEditor(menuId); });
        });
        $("wdMenuSave").addEventListener("click", function () {
          var next = readItems();
          row[3] = JSON.stringify(next);
          api.saveSeedCell(WD_MENUS_DB, row[0], 2, row[3]);
          toast("Menu saved.");
          renderPage();
        });
      }
      function renderWebsiteRedirects() {
        var sd = wdSeedDb(WD_REDIRECTS_DB);
        var rows = sd ? sd.rows : [];
        var list = rows.map(function (r) {
          return "<tr><td>" + esc(String(r[1] || "")) + "</td><td>" + esc(String(r[2] || "")) + "</td><td>" + esc(String(r[3] || "")) + "</td><td>" + esc(String(r[4] || "")) + "</td>" +
            '<td><button type="button" class="btn" data-wd-rddel="' + esc(String(r[0])) + '">Delete</button></td></tr>';
        }).join("");
        $("pageInner").innerHTML =
          '<h2 class="page-title">Redirects</h2>' +
          '<p class="result-note">Old URLs redirect to new ones instead of 404ing. Only Active rows redirect. Builder B also writes rows here (wb-* ids); this screen manages the wd-* rows and any other row in the same table.</p>' +
          '<table class="report-table"><thead><tr><th>From</th><th>To</th><th>Type</th><th>Status</th><th></th></tr></thead><tbody>' + list + "</tbody></table>" +
          '<h3 style="margin-top:20px">Add a redirect</h3>' +
          '<div class="settings-list"><div class="setting-row"><div class="setting-label"><div class="setting-name">From / To</div><div class="setting-applies">Paths on this site, starting with /.</div></div>' +
          '<span><input id="wdRdFrom" placeholder="/old-page" aria-label="From path"> <input id="wdRdTo" placeholder="/new-page" aria-label="To path"> ' +
          '<select id="wdRdType" aria-label="Redirect type"><option value="301">301 (permanent)</option><option value="302">302 (temporary)</option></select> ' +
          '<button type="button" class="btn btn-primary" id="wdRdAdd">Add redirect</button></span></div></div>' +
          '<p class="result-note">Test it: after adding, open the old path in a new tab. A 301 goes straight to the new URL.</p>';
        Array.prototype.forEach.call(document.querySelectorAll("[data-wd-rddel]"), function (btn) {
          btn.addEventListener("click", function () {
            var id = btn.getAttribute("data-wd-rddel");
            api.deleteSeedRow(WD_REDIRECTS_DB, id);
            toast("Redirect deleted.");
            renderPage();
          });
        });
        $("wdRdAdd").addEventListener("click", function () {
          var from = $("wdRdFrom").value.trim();
          var to = $("wdRdTo").value.trim();
          var type = $("wdRdType").value;
          if (!from.startsWith("/") || !to) { toast("From and To must be paths starting with /."); return; }
          var id = "wd-rd-" + Date.now().toString(36);
          api.createSeedRowWith(WD_REDIRECTS_DB, id, [id, from, to, type, "Active"]);
          toast("Redirect added.");
          renderPage();
        });
      }
      function renderTranscriptionSettings(sd) {
        var mode = mtSetting("ts1") || "Automatic local-first";
        var model = mtSetting("ts2") || "Small";
        var engine = mtSetting("ts3") || "Not installed";
        var modelFile = mtSetting("ts4") || "Not downloaded";
        var key = mtSetting("ts5") || "";
        var modeOpts = ["Automatic local-first", "Local only", "Groq only"].map(function (o) {
          return '<option value="' + esc(o) + '"' + (o === mode ? " selected" : "") + ">" + esc(o) + "</option>";
        }).join("");
        var modelOpts = ["Base", "Small", "Medium", "Large"].map(function (o) {
          return '<option value="' + esc(o) + '"' + (o === model ? " selected" : "") + ">" + esc(o) + " (" + MT_MODELS[o].size + ")" + "</option>";
        }).join("");
        $("pageInner").innerHTML =
          '<h2 class="page-title">Transcription settings</h2>' +
          '<div class="settings-list">' +
          '<div class="setting-row"><div class="setting-label"><div class="setting-name">Transcription mode</div><div class="setting-applies">Automatic tries the local engine first and falls back to Groq</div></div>' +
          '<select id="tsMode" aria-label="Transcription mode">' + modeOpts + "</select></div>" +
          '<div class="setting-row"><div class="setting-label"><div class="setting-name">Local model</div><div class="setting-applies">Small is the suggested default</div></div>' +
          '<select id="tsModel" aria-label="Local model">' + modelOpts + "</select></div>" +
          '<div class="setting-row"><div class="setting-label"><div class="setting-name">Local engine</div><div class="setting-applies">Installed separately on this computer (whisper.cpp)</div></div>' +
          '<span class="toggle-state">' + esc(engine) + "</span></div>" +
          '<div class="setting-row"><div class="setting-label"><div class="setting-name">Local model file</div><div class="setting-applies">' + esc(modelFile) + '</div></div>' +
          '<button type="button" class="btn" id="tsDownload">Download model</button></div>' +
          '<div class="setting-row"><div class="setting-label"><div class="setting-name">Groq API key</div><div class="setting-applies">Saved on this computer only, sent to Groq only when transcribing</div></div>' +
          '<input id="tsKey" type="password" value="' + esc(key) + '" placeholder="gsk_…" autocomplete="off" aria-label="Groq API key" style="min-width:220px"></div>' +
          "</div>" +
          '<div class="meetings-actions" style="margin-top:14px"><button type="button" class="btn btn-primary" id="tsSaveKey">Save key</button>' +
          '<button type="button" class="btn" id="tsTestKey">Test key</button></div>' +
          '<p class="result-note" id="tsNote">Audio stays on this computer in local mode. In Groq mode the audio file is sent to Groq for transcription only. ' +
          "Groq Whisper costs $0.04 per hour of audio on large-v3-turbo and $0.111 on large-v3. You pay Groq directly, Actus adds nothing. " +
          "The local engine (whisper.cpp) is installed separately on this computer; until then Local only mode shows the setup steps instead of transcribing.</p>";
        $("tsMode").addEventListener("change", function () { mtSaveSetting("ts1", $("tsMode").value); toast("Setting saved."); renderPage(); });
        $("tsModel").addEventListener("change", function () { mtSaveSetting("ts2", $("tsModel").value); mtSaveSetting("ts4", "Not downloaded"); toast("Setting saved."); renderPage(); });
        $("tsSaveKey").addEventListener("click", function () {
          mtSaveSetting("ts5", $("tsKey").value.trim());
          $("tsNote").textContent = "Groq API key saved on this computer.";
          toast("Groq API key saved.");
        });
        $("tsTestKey").addEventListener("click", function () {
          var k = $("tsKey").value.trim();
          if (!k) { toast("Enter a Groq API key first."); return; }
          $("tsNote").textContent = "Testing key…";
          fetch("https://api.groq.com/openai/v1/models", { headers: { Authorization: "Bearer " + k } })
            .then(function (res) { return res.json().then(function (j) { return { ok: res.ok, j: j }; }); })
            .then(function (r) {
              if (r.ok) { $("tsNote").textContent = "Key works. Groq is ready for transcription."; toast("Groq key works."); }
              else { $("tsNote").textContent = "Groq did not accept that key: " + ((r.j && r.j.error && r.j.error.message) || "check the key and try again."); toast("Groq did not accept that key."); }
            })
            .catch(function () { $("tsNote").textContent = "Could not reach Groq. Check your connection and try again."; toast("Could not reach Groq."); });
        });
        $("tsDownload").addEventListener("click", function () {
          var m = mtSetting("ts2") || "Small";
          var info = MT_MODELS[m];
          var url = "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/" + info.file;
          var note = $("tsNote");
          note.textContent = "Downloading the " + m + " model (" + info.size + ")…";
          fetch(url).then(function (res) {
            if (!res.ok) throw new Error("Download failed (" + res.status + ").");
            var total = Number(res.headers.get("content-length") || 0);
            var loaded = 0;
            var reader = res.body.getReader();
            var chunks = [];
            var pump = function () {
              return reader.read().then(function (r) {
                if (r.done) return new Blob(chunks);
                chunks.push(r.value);
                loaded += r.value.length;
                if (total) note.textContent = "Downloading the " + m + " model… " + Math.round((loaded / total) * 100) + "%";
                return pump();
              });
            };
            return pump();
          }).then(function (blob) {
            var a = document.createElement("a");
            a.href = URL.createObjectURL(blob);
            a.download = info.file;
            document.body.appendChild(a);
            a.click();
            a.remove();
            mtSaveSetting("ts4", m + " – downloaded");
            note.textContent = "Model downloaded. Keep the file with your Actus install; the local engine (whisper.cpp) is still installed separately.";
            toast("Model downloaded.");
            renderPage();
          }).catch(function () {
            note.textContent = "Download failed. Check your connection and try again, or download " + info.file + " from huggingface.co/ggerganov/whisper.cpp yourself.";
            toast("Model download failed.");
          });
        });
      }
      /* ================= Stripe settings (module 13, part 1) ================
         Plumbing only: mode + keys, stored as cells in this computer's
         database (integrations:stripe-settings), never in the code, the
         same pattern as the Groq key in Transcription settings. No
         Checkout session, no webhook, and no invoice change in this part.
         Keys are shown masked after save (sk_test_...4242); the inputs
         stay empty unless you are replacing a key, so saving with an
         empty field keeps the saved key. A saved key whose prefix belongs
         to the other mode does not count as configured. */
      var ST_SETTINGS = "integrations:stripe-settings";
      function stSettingsRow(id) {
        var sd = seedDb("integrations", "stripe-settings");
        if (!sd) return null;
        return sd.rows.filter(function (r) { return r[0] === id; })[0] || null;
      }
      function stSetting(id) {
        var row = stSettingsRow(id);
        return row ? String(row[2] || "") : "";
      }
      function stSaveSetting(id, value) {
        var row = stSettingsRow(id);
        if (!row) return;
        row[2] = value;
        api.saveSeedCell(ST_SETTINGS, id, 1, value);
      }
      function stMaskKey(key) {
        var k = String(key || "").trim();
        if (!k) return "";
        if (k.length <= 12) return "••••";
        return k.slice(0, 8) + "..." + k.slice(-4);
      }
      function stKeyMode(key) {
        var k = String(key || "").trim();
        if (k.indexOf("sk_test_") === 0 || k.indexOf("rk_test_") === 0 || k.indexOf("pk_test_") === 0) return "test";
        if (k.indexOf("sk_live_") === 0 || k.indexOf("rk_live_") === 0 || k.indexOf("pk_live_") === 0) return "live";
        return null;
      }
      function stStatusLine() {
        var mode = stSetting("st1") || "test";
        var sec = stSetting("st3");
        if (!sec) return "Not configured: add a secret key to take Stripe payments.";
        var km = stKeyMode(sec);
        if (km && km !== mode) return "Not configured: the secret key is a " + km + " key but the mode is " + mode + ". Switch the mode, or paste the key for this mode.";
        if (mode === "live") return "Live mode ready: Stripe can charge real cards.";
        return "Test mode ready: Stripe can take test payments.";
      }
      function stKeyRow(id, label, applies, placeholder) {
        var saved = stSetting(id);
        var savedLine = saved
          ? '<div class="result-note">Saved: <strong>' + esc(stMaskKey(saved)) + '</strong></div>'
          : '<div class="result-note">Not set yet.</div>';
        return '<div class="setting-row"><div class="setting-label"><div class="setting-name">' + esc(label) + '</div><div class="setting-applies">' + esc(applies) + '</div>' + savedLine + '</div>' +
          '<span><input id="st-' + id + '" type="password" value="" placeholder="' + esc(placeholder) + '" autocomplete="off" aria-label="' + esc(label) + '" style="min-width:260px"> ' +
          '<button type="button" class="btn" data-show-key="st-' + id + '">Show</button></span></div>';
      }
      function renderStripeSettings(sd) {
        var mode = stSetting("st1") || "test";
        var modeOpts = ["test", "live"].map(function (o) {
          return '<option value="' + o + '"' + (o === mode ? " selected" : "") + ">" + (o === "test" ? "Test" : "Live") + "</option>";
        }).join("");
        var liveWarn = mode === "live"
          ? '<p class="result-note"><strong>Live mode charges real cards.</strong> Only switch to Live when you are ready to take real payments from customers.</p>'
          : "";
        var pubWarn = "";
        var pub = stSetting("st2");
        var pubMode = stKeyMode(pub);
        if (pub && pubMode && pubMode !== mode) pubWarn = '<p class="result-note">The publishable key is a ' + pubMode + ' key but the mode is ' + mode + '. Paste the matching publishable key.</p>';
        $("pageInner").innerHTML =
          '<h2 class="page-title">Stripe settings</h2>' +
          '<p class="result-note" id="stStatus">' + esc(stStatusLine()) + '</p>' +
          liveWarn + pubWarn +
          '<div class="settings-list">' +
          '<div class="setting-row"><div class="setting-label"><div class="setting-name">Mode</div><div class="setting-applies">Test uses Stripe test cards and never charges real money</div></div>' +
          '<select id="stMode" aria-label="Stripe mode">' + modeOpts + "</select></div>" +
          stKeyRow("st2", "Publishable key", "Public key, used by the payment page in the browser", "pk_test_…") +
          stKeyRow("st3", "Secret key", "Secret key, used by Actus on this computer to talk to Stripe", "sk_test_…") +
          stKeyRow("st4", "Webhook secret", "Signing secret from the Stripe webhook endpoint, used to verify Stripe events", "whsec_…") +
          "</div>" +
          '<div class="meetings-actions" style="margin-top:14px"><button type="button" class="btn btn-primary" id="stSave">Save Stripe settings</button></div>' +
          '<p class="result-note">Keys are saved on this computer only, in the local Actus database, and are never sent anywhere except to Stripe when a payment runs. Reseeding restores the sample data and clears saved keys, like the Groq key.</p>';
        $("stMode").addEventListener("change", function () {
          stSaveSetting("st1", $("stMode").value);
          toast("Setting saved.");
          renderPage();
        });
        Array.prototype.forEach.call($("pageInner").querySelectorAll("[data-show-key]"), function (btn) {
          btn.addEventListener("click", function () {
            var input = $(btn.getAttribute("data-show-key"));
            if (!input) return;
            var show = input.type === "password";
            input.type = show ? "text" : "password";
            btn.textContent = show ? "Hide" : "Show";
          });
        });
        $("stSave").addEventListener("click", function () {
          /* An empty field keeps the saved key; only a typed value replaces it. */
          ["st2", "st3", "st4"].forEach(function (id) {
            var input = $("st-" + id);
            if (!input) return;
            var v = input.value.trim();
            if (v) stSaveSetting(id, v);
          });
          toast("Stripe settings saved.");
          renderPage();
        });
      }
      /* MCP tokens (website write tools): create, list, and revoke the
         per-connection tokens an outside AI uses to edit the website over
         MCP or the REST API. The list is fetched fresh from
         /api/website/tokens on every visit (not from the loaded state),
         because a token created here must show up without a reload. The
         raw token is shown ONCE, right after creation: Actus stores only
         its SHA-256 hash and cannot show it again. Revoking deletes the
         row, so the token stops working immediately. */
      function renderMcpTokensPage() {
        var scopes = [
          ["pages", "Pages", "Create and update pages"],
          ["posts", "Posts", "Create and update posts"],
          ["media", "Media", "Upload files to the media library"],
          ["seo", "SEO", "Update SEO titles, descriptions, keyphrases, and schema"]
        ];
        function scopeRows() {
          return scopes.map(function (s) {
            return '<div class="setting-row"><div class="setting-label"><div class="setting-name">' + s[1] + '</div><div class="setting-applies">' + s[2] + '</div></div>' +
              '<label><input type="checkbox" data-mcp-scope="' + s[0] + '"' + (s[0] === "pages" ? " checked" : "") + '> Allow</label></div>';
          }).join("");
        }
        $("pageInner").innerHTML =
          '<h2 class="page-title">MCP tokens</h2>' +
          '<p class="result-note">Per-connection tokens that let an outside AI tool edit the website over MCP or the REST API. A token is shown once, when it is created: copy it into the AI tool and keep it safe, because Actus stores only its hash and cannot show it again. Draft-first: creates and updates always make drafts; only a token with publish permission can publish.</p>' +
          '<div class="settings-list">' +
          '<section><h2 class="section-title">Create a token</h2>' +
          '<div class="setting-row"><div class="setting-label"><div class="setting-name">Name</div><div class="setting-applies">The AI tool this token is for, e.g. Claude Desktop</div></div>' +
          '<input id="mcpTokName" type="text" placeholder="Claude Desktop" aria-label="Token name"></div>' +
          scopeRows() +
          '<div class="setting-row"><div class="setting-label"><div class="setting-name">Publish permission</div><div class="setting-applies">May publish pages and posts. Without it the token is draft-only.</div></div>' +
          '<label><input type="checkbox" id="mcpTokPublish"> Can publish</label></div>' +
          '<div class="meetings-actions" style="margin-top:14px"><button type="button" class="btn btn-primary" id="mcpTokCreate">Create token</button></div>' +
          '<div id="mcpTokNew" style="display:none;margin-top:14px"><p class="result-note"><strong>Copy this token now. It will not be shown again.</strong></p>' +
          '<p><input id="mcpTokValue" type="text" readonly style="width:100%" aria-label="New token, shown once"> <button type="button" class="btn" id="mcpTokCopy">Copy</button></p></div>' +
          '</section>' +
          '<section><h2 class="section-title">Tokens</h2><div id="mcpTokList"><p class="result-note">Loading…</p></div></section>' +
          '<section><h2 class="section-title">AI change log</h2>' +
          '<p><button type="button" class="btn" data-goto-sub="website:ai-change-log">View the AI change log</button> <span class="result-note">Every change an outside AI made to the website, with when and what.</span></p></section>' +
          '</div>';
        function loadTokens() {
          fetch("/api/website/tokens").then(function (res) { return res.json(); }).then(function (data) {
            var list = $("mcpTokList");
            if (!list) return;
            var tokens = (data && data.tokens) || [];
            if (!tokens.length) {
              list.innerHTML = '<p class="result-note">No tokens yet. Create one above to let an AI tool edit the website.</p>';
              return;
            }
            list.innerHTML = tokens.map(function (t) {
              return '<div class="setting-row"><div class="setting-label"><div class="setting-name">' + esc(t.name) + '</div>' +
                '<div class="setting-applies">Scopes: ' + esc((t.scopes || []).join(", ") || "none") + ' · Publish: ' + (t.canPublish ? "Yes" : "No") + ' · Created ' + esc(t.created || "") + '</div></div>' +
                '<button type="button" class="btn" data-mcp-revoke="' + esc(t.id) + '">Revoke</button></div>';
            }).join("");
            Array.prototype.forEach.call(list.querySelectorAll("[data-mcp-revoke]"), function (btn) {
              btn.addEventListener("click", function () {
                fetch("/api/website/tokens/" + encodeURIComponent(btn.getAttribute("data-mcp-revoke")), { method: "DELETE" })
                  .then(function (res) { return res.json(); })
                  .then(function (d) {
                    if (d && d.error) { toast(d.error); return; }
                    toast("Token revoked.");
                    loadTokens();
                  })
                  .catch(function () { toast("Could not revoke that token."); });
              });
            });
          }).catch(function () {
            var list = $("mcpTokList");
            if (list) list.innerHTML = '<p class="result-note">Could not load the tokens.</p>';
          });
        }
        $("mcpTokCreate").addEventListener("click", function () {
          var name = $("mcpTokName").value.trim();
          var chosen = [];
          Array.prototype.forEach.call($("pageInner").querySelectorAll("[data-mcp-scope]"), function (box) {
            if (box.checked) chosen.push(box.getAttribute("data-mcp-scope"));
          });
          fetch("/api/website/tokens", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ name: name, scopes: chosen, canPublish: $("mcpTokPublish").checked })
          }).then(function (res) { return res.json().then(function (d) { return { ok: res.ok, d: d }; }); }).then(function (r) {
            if (!r.ok || !r.d.token) { toast((r.d && r.d.error) || "Could not create that token."); return; }
            $("mcpTokNew").style.display = "";
            $("mcpTokValue").value = r.d.token.token;
            $("mcpTokName").value = "";
            toast("Token created. Copy it now: it will not be shown again.");
            loadTokens();
          }).catch(function () { toast("Could not create that token."); });
        });
        $("mcpTokCopy").addEventListener("click", function () {
          var input = $("mcpTokValue");
          input.select();
          try {
            if (navigator.clipboard) navigator.clipboard.writeText(input.value);
            else document.execCommand("copy");
            toast("Token copied.");
          } catch (e) { toast("Select the token and copy it."); }
        });
        loadTokens();
      }
      /* Open the record a @ marker points at, CRM or seeded. */
      function openMarkerRecord(marker) {
        var rel = parseRel(marker);
        if (!rel) return;
        if (!rel.sub) { openLinked(rel.db, rel.id); return; }
        state.notFound = null;
        state.module = rel.module; state.selected = rel.module; state.sub = rel.key; state.mapId = null; state.workflowId = null; state.websitePageId = null;
        closeSidebarMobile();
        renderPage();
        /* A @ marker pointing at a workflow opens the full-page
           builder, not the record side panel (Stream 3). */
        if (rel.module === "workflows" && rel.key === "workflows") { openWorkflow(rel.id); return; }
        openSeedRecord(rel.module, rel.key, rel.id);
      }
      /* Notifications is a real feed of events (from users:notification-feed),
         with the alert on/off toggles kept as a "Notification settings"
         section below. Clicking an event opens the record it is about and
         marks it Read. */
      function renderNotificationsFeed(sd) {
        var feed = seedDb("users", "notification-feed");
        var feedRows = feed ? feed.rows : [];
        var feedHtml = feedRows.map(function (row) {
          var unread = row[3] === "Unread";
          var marker = row[4] || "";
          var linked = marker ? cellText(marker) : "";
          return '<article class="feed-row' + (unread ? " unread" : "") + '" tabindex="0" data-feed-id="' + row[0] + '" data-feed-marker="' + esc(marker) + '">' +
            '<div class="feed-main"><div class="feed-title">' + esc(row[1]) + "</div>" +
            '<div class="feed-meta"><span class="feed-when">' + esc(fmtDate(row[2])) + "</span>" +
            '<span class="feed-status">' + esc(row[3]) + "</span>" + (linked ? '<span class="feed-link">Related: ' + esc(linked) + "</span>" : "") + "</div></div>" +
            (unread ? '<span class="feed-dot" aria-label="Unread"></span>' : "") +
            "</article>";
        }).join("");
        var settingsHtml = sd.rows.map(function (row) {
          /* Channel is a chip column: an empty channel renders no pill,
             not a bare dot. */
          var chanChip = row[2] ? '<span class="chip" style="background:var(--chip-bg);color:var(--text-soft)"><span class="dot"></span>' + esc(row[2]) + "</span>" : "";
          return '<article class="feed-row">' +
            '<div class="feed-main"><div class="feed-title">' + esc(row[1]) + "</div>" +
            '<div class="feed-meta">' + chanChip +
            '<span class="feed-recipients">' + esc(row[3]) + "</span></div></div>" +
            toggleHtml(row[4] === "On", row[1], 'data-notif="' + row[0] + '"') +
            "</article>";
        }).join("");
        $("pageInner").innerHTML =
          '<h2 class="page-title">Notifications</h2>' +
          '<div class="feed-list">' + (feedHtml || '<div class="empty-state"><p><strong>No notifications.</strong></p></div>') + "</div>" +
          '<h3 class="section-title" style="margin-top:24px">Notification settings</h3>' +
          '<p class="result-note">Turn an alert on or off. These are the alerts Actus can send; the feed above is what actually arrived. Click an event to open the record it is about.</p>' +
          '<div class="feed-list">' + settingsHtml + "</div>";
        Array.prototype.forEach.call($("pageInner").querySelectorAll("[data-feed-id]"), function (el) {
          var open = function () {
            var id = el.getAttribute("data-feed-id");
            var marker = el.getAttribute("data-feed-marker");
            var row = feed.rows.filter(function (x) { return x[0] === id; })[0];
            if (row && row[3] === "Unread") {
              row[3] = "Read";
              api.saveSeedCell("users:notification-feed", id, 2, "Read");
              el.classList.remove("unread");
              var dot = el.querySelector(".feed-dot"); if (dot) dot.remove();
              var st = el.querySelector(".feed-status"); if (st) st.textContent = "Read";
            }
            if (marker) openMarkerRecord(marker);
          };
          el.addEventListener("click", open);
          el.addEventListener("keydown", function (e) { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(); } });
        });
        Array.prototype.forEach.call($("pageInner").querySelectorAll(".toggle[data-notif]"), function (btn) {
          btn.addEventListener("click", function (e) {
            e.stopPropagation();
            var row = seedRow("users", "notifications", btn.getAttribute("data-notif"));
            if (!row) return;
            var on = row[4] !== "On";
            row[4] = on ? "On" : "Off";
            btn.setAttribute("aria-checked", on ? "true" : "false");
            var st = btn.parentElement.querySelector(".toggle-state"); if (st) st.textContent = on ? "On" : "Off";
            api.saveSeedCell("users:notifications", row[0], 3, row[4]);
            toast("Notification " + (on ? "turned on." : "turned off."));
          });
        });
      }
      function renderAuditReportsList(sd) {
        var html = sd.rows.map(function (row) {
          /* Status is a chip column: an empty status renders no pill,
             not a bare dot. */
          var c = statusColorFor(row[4]);
          var statusChip = row[4] ? '<span class="chip" style="background:' + c.bg + ";color:" + c.fg + '"><span class="dot"></span>' + esc(row[4]) + "</span>" : "";
          return '<article class="report-row" tabindex="0" data-seed-open="' + row[0] + '">' +
            '<div class="report-main"><div class="report-name">' + esc(row[1]) + "</div>" +
            '<div class="report-meta">Period: ' + esc(row[2]) + " · Prepared by " + esc(row[3]) + "</div></div>" +
            statusChip +
            "</article>";
        }).join("");
        $("pageInner").innerHTML = '<div class="report-list">' + html + "</div>" +
          '<p class="result-note" style="margin-top:14px">Click a report to open its details.</p>';
        Array.prototype.forEach.call($("pageInner").querySelectorAll(".report-row"), function (el) {
          el.addEventListener("click", function () { openSeedRecord("users", "audit-reports", el.getAttribute("data-seed-open")); });
          el.addEventListener("keydown", function (e) { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openSeedRecord("users", "audit-reports", el.getAttribute("data-seed-open")); } });
        });
      }
      /* All databases: a live registry of every database in the app,
         with live counts read from the database (including rows the user
         added) and the newest date in each one. Each row opens its database. */
      function registryRows() {
        var rows = [];
        var hidden = 0;
        /* ADMIN MODULES (f18): the three CRM databases hide with the CRM
           module (m1); their records stay in the database. */
        if (researchModuleEnabled("m1")) {
        ["deals", "contacts", "companies"].forEach(function (dbName) {
          if (!roleCanView(currentUserRole(currentUserName()), "crm:" + dbName)) { hidden++; return; }
          var d = DBS[dbName];
          var updated = "";
          /* MULTI-ENTITY (Part 3): the registry counts the active
             entity's records, like the sidebar does. */
          var visible = d.records.filter(function (r) { return crmRecordVisible(dbName, r); });
          visible.forEach(function (r) { var dv = r[d.dateProp]; if (dv && dv > updated) updated = dv; });
          rows.push({ label: d.label, module: "CRM", count: visible.length, updated: updated, crm: dbName });
        });
        } else { hidden += 3; }
        /* Human-readable names for seeded databases whose key is a raw slug. */
        var LABEL_OVERRIDES = { "notification-feed": "Notification feed" };
        Object.keys(SEED).forEach(function (key) {
          var parts = key.split(":");
          /* ADMIN MODULES (f18): a database whose page is switched off is
             hidden from the registry; its rows stay in the database. A
             database with no page counts as shown. */
          if (!seedDbVisible(parts[0], parts[1])) { hidden++; return; }
          var m = moduleById(parts[0]);
          var sub = findSub(parts[0], parts[1]);
          var sd = SEED[key];
          var updated = "";
          /* MULTI-ENTITY (Part 3): the registry counts the active
             entity's records, like the sidebar does. */
          var visibleRows = sd.rows.filter(function (row) { return seedRowVisible(key, row); });
          /* Updated is a last-edited date, so ignore dates in the future
             (due dates, renewals, publish dates): they made Updated read
             Dec 29 / Jan 4 / Feb 8. */
          var today = new Date();
          var todayStr = today.getFullYear() + "-" + String(today.getMonth() + 1).padStart(2, "0") + "-" + String(today.getDate()).padStart(2, "0");
          visibleRows.forEach(function (row) {
            row.slice(1).forEach(function (cell) {
              if (typeof cell === "string" && /^\d{4}-\d{2}-\d{2}$/.test(cell) && cell <= todayStr && cell > updated) updated = cell;
            });
          });
          /* Most seeded databases have no date column at all, so the scan
             above finds nothing. Fall back to the record metadata the seed
             writes (last-edited date per row), so Updated is a real date
             instead of a dash. */
          if (!updated) {
            var meta = META[key] || {};
            var visibleIds = {};
            visibleRows.forEach(function (row) { visibleIds[row[0]] = true; });
            Object.keys(meta).forEach(function (rowId) {
              if (!visibleIds[rowId]) return;
              var u = meta[rowId] && meta[rowId].updatedAt;
              if (u && u <= todayStr && u > updated) updated = u;
            });
          }
          rows.push({ label: LABEL_OVERRIDES[parts[1]] || (sub ? sub.label : parts[1]), module: m ? m.label : parts[0], count: visibleRows.length, updated: updated, mod: parts[0], key: parts[1] });
        });
        rows.sort(function (a, b) { return (a.module + " " + a.label).localeCompare(b.module + " " + b.label); });
        return { rows: rows, hidden: hidden };
      }
      function renderAllDatabases() {
        var reg = registryRows();
        var rows = reg.rows;
        var body = rows.map(function (r) {
          var attrs = r.crm ? ' data-goto-db="' + r.crm + '"' : ' data-goto-sub="' + r.mod + ":" + r.key + '"';
          var dbKey = r.crm ? "crm:" + r.crm : r.mod + ":" + r.key;
          /* The three core CRM databases cannot be deleted; every other
             database gets a Delete button here, next to where it is listed. */
          var del = (!r.crm && canEditDb(dbKey))
            ? '<button type="button" class="row-act row-act-del" data-db-del="' + esc(dbKey) + '" data-db-del-label="' + esc(r.label) + '" title="Delete this database">Delete</button>'
            : "";
          return '<tr class="reg-row"' + attrs + '><td class="cell-main"><span class="cell-title">' + esc(r.label) + '</span></td><td>' + esc(r.module) + "</td><td>" + r.count + '</td><td>' + (r.updated ? fmtDate(r.updated) : "—") + "</td><td>" + del + "</td></tr>";
        }).join("");
        var note = reg.hidden
          ? reg.hidden + " databases are hidden because their module is switched off. Their data is still in the database; switch the module back on in Settings, Modules to see them again."
          : "Every database in the workspace, with live counts. Click a row to open it.";
        $("pageInner").innerHTML =
          '<div class="table-wrap"><table class="db"><thead><tr><th>Database</th><th>Module</th><th>Records</th><th>Updated</th><th></th></tr></thead><tbody>' + body + "</tbody></table></div>" +
          '<div class="table-footer"><span class="tf-count">' + rows.length + " databases</span></div>" +
          '<p class="result-note" style="margin-top:10px">' + note + "</p>";
      }
      /* ================= Native accounting (module 8) =================
         Double-entry books for service businesses, computed live from the
         chart of accounts plus journal lines (src/lib/accounting.ts is the
         server-side mirror; keep the two in sync). No inventory or stock
         flows: invoices, payments, and expenses post to the ledger as
         balanced journal entries, and each of those records names its
         posting entry in its "Journal entry" column. */
      var ACCT = { period: "2026-12", glAccount: "ac1", recAccount: "Business checking", recPeriod: "2026-11" };
      var ACCT_REPORTS = { "general-ledger": 1, "trial-balance": 1, "profit-and-loss": 1, "balance-sheet": 1, "cash-flow": 1, "bank-reconciliation": 1, "bank-feeds": 1, "ap-aging": 1 };
      var ACCT_PERIODS = [["2026-11", "November 2026"], ["2026-12", "December 2026"], ["2026-Q4", "Q4 2026"], ["2026", "2026 (year to date)"]];
      var ACCT_BANK_TO_COA = { "Business checking": "ac1", "Savings reserve": "ac6", "Petty cash": "ac7" }; /* Payroll account has no CoA cash account in the template yet. Name-keyed, so it cannot leak across entities: an Entity 2 bank account name simply is not in the map, and its ledger side stays 0 while Entity 2 has no journal entries. */
      /* MULTI-ENTITY (Part 3, bug fix Dec 2026): the native accounting
         reports show the active entity's books only. A chart-of-accounts
         row belongs to the entity in its Entity column (blank means
         Entity 1); a journal line belongs to its entry's entity. Entity 2
         gets its own copy of the chart at seed time (see copyChartOfAccounts
         in src/lib/seed.ts), so without this filter every report listed
         each account twice, the second copy at $0. */
      function acctEntityOfCoa(c) { return c[5] == null || c[5] === "" ? "Entity 1" : String(c[5]); }
      function acctEntityOfEntry(e) { return e[4] == null || e[4] === "" ? "Entity 1" : String(e[4]); }
      function acctCoaForEntity() { return acctCoa().filter(function (c) { return acctEntityOfCoa(c) === state.activeEntity; }); }
      /* Cash accounts, receivables, and payables are found by CODE in the
         active entity's chart, not by Entity 1 ids: Entity 2's copies
         are "ac1-ent2" and friends, so a hardcoded id list would silently
         report $0 cash flow for every other entity once it has entries. */
      function acctCashIds() {
        var ids = [];
        acctCoaForEntity().forEach(function (c) { if (["1000", "1010", "1020", "1110"].indexOf(String(c[2])) !== -1) ids.push(c[0]); });
        return ids;
      }
      function acctCodeId(code) {
        var found = null;
        acctCoaForEntity().forEach(function (c) { if (String(c[2]) === code) found = c[0]; });
        return found;
      }
      function acctCoa() { var s = seedDb("accounting", "chart-of-accounts"); return s ? s.rows : []; }
      function acctEntries() { var s = seedDb("accounting", "journal-entries"); return s ? s.rows : []; }
      function acctLines() { var s = seedDb("accounting", "journal-lines"); return s ? s.rows : []; }
      function acctEntryById() { var m = {}; acctEntries().forEach(function (e) { m[e[0]] = e; }); return m; }
      function acctInPeriod(date, period) {
        if (!date) return false;
        if (/^\d{4}-\d{2}$/.test(period)) return String(date).slice(0, 7) === period;
        if (/^\d{4}$/.test(period)) return String(date).slice(0, 4) === period;
        var q = period.match(/^(\d{4})-Q([1-4])$/);
        return !!q && String(date).slice(0, 4) === q[1] && Math.ceil(Number(String(date).slice(5, 7)) / 3) === Number(q[2]);
      }
      function acctUpTo(date, period) {
        if (!date) return false;
        if (/^\d{4}-\d{2}$/.test(period)) return String(date).slice(0, 7) <= period;
        if (/^\d{4}$/.test(period)) return String(date).slice(0, 4) <= period;
        var q = period.match(/^(\d{4})-Q([1-4])$/);
        return !!q && (String(date).slice(0, 4) < q[1] || (String(date).slice(0, 4) === q[1] && Math.ceil(Number(String(date).slice(5, 7)) / 3) <= Number(q[2])));
      }
      function acctEntryTotals() {
        var t = {};
        acctLines().forEach(function (l) {
          var e = t[l[2]] || { debit: 0, credit: 0 };
          e.debit += Number(l[4]) || 0; e.credit += Number(l[5]) || 0; t[l[2]] = e;
        });
        return t;
      }
      function acctMovement(accountId, period, through) {
        var byId = acctEntryById(), net = 0;
        acctLines().forEach(function (l) {
          if (l[3] !== accountId) return;
          var e = byId[l[2]]; if (!e) return;
          if (acctEntityOfEntry(e) !== state.activeEntity) return;
          if (period && !acctInPeriod(e[2], period)) return;
          if (through && !acctUpTo(e[2], through)) return;
          net += (Number(l[4]) || 0) - (Number(l[5]) || 0);
        });
        return net;
      }
      function acctBalance(accountId, through) {
        var row = null;
        acctCoa().forEach(function (c) { if (c[0] === accountId) row = c; });
        if (!row) return 0;
        var opening = Number(row[4]) || 0, m = acctMovement(accountId, null, through);
        return (row[3] === "Asset" || row[3] === "Expense") ? opening + m : opening - m;
      }
      function acctPL(period) {
        var income = [], expenses = [], year = /^\d{4}$/.test(period);
        acctCoaForEntity().forEach(function (c) {
          var m = acctMovement(c[0], period);
          if (c[3] === "Income") { var a = -m + (year ? Number(c[4]) || 0 : 0); if (a !== 0) income.push({ id: c[0], label: c[1], amount: a }); }
          else if (c[3] === "Expense") { var b = m + (year ? Number(c[4]) || 0 : 0); if (b !== 0) expenses.push({ id: c[0], label: c[1], amount: b }); }
        });
        var it = income.reduce(function (s, x) { return s + x.amount; }, 0);
        var et = expenses.reduce(function (s, x) { return s + x.amount; }, 0);
        return { income: income, expenses: expenses, incomeTotal: it, expenseTotal: et, net: it - et };
      }
      function acctBS(period) {
        var assets = [], liab = [], equity = [], ytdNet = 0;
        acctCoaForEntity().forEach(function (c) {
          var bal = acctBalance(c[0], period);
          if (c[3] === "Asset") assets.push({ id: c[0], label: c[1], amount: bal });
          else if (c[3] === "Liability") liab.push({ id: c[0], label: c[1], amount: bal });
          else if (c[3] === "Equity") equity.push({ id: c[0], label: c[1], amount: bal, code: c[2] });
        });
        acctCoaForEntity().forEach(function (c) {
          var m = acctMovement(c[0], null, period);
          if (c[3] === "Income") ytdNet += (Number(c[4]) || 0) - m;
          else if (c[3] === "Expense") ytdNet -= (Number(c[4]) || 0) + m;
        });
        /* Retained earnings is code 3010 in every entity's chart, so the
           fold follows the active entity's copy, not Entity 1's id. */
        equity.forEach(function (x) { if (x.code === "3010") x.amount += ytdNet; });
        /* Only rows with data appear: a $0 row adds nothing to its
           total, so dropping it leaves every total unchanged. */
        var nonZero = function (rows) { return rows.filter(function (x) { return Math.abs(x.amount) >= 0.005; }); };
        assets = nonZero(assets); liab = nonZero(liab); equity = nonZero(equity);
        var at = assets.reduce(function (s, x) { return s + x.amount; }, 0);
        var lt = liab.reduce(function (s, x) { return s + x.amount; }, 0);
        var et2 = equity.reduce(function (s, x) { return s + x.amount; }, 0);
        return { assets: assets, liabilities: liab, equity: equity, assetTotal: at, liabilityTotal: lt, equityTotal: et2, ytdNet: ytdNet, balanced: Math.abs(at - lt - et2) < 0.01 };
      }
      function acctCashFlow(period) {
        var byId = acctEntryById(), typeById = {}, out = { operatingIn: 0, operatingOut: 0, financingIn: 0, financingOut: 0, otherIn: 0, otherOut: 0 };
        acctCoa().forEach(function (c) { typeById[c[0]] = c[3]; });
        var byEntry = {};
        acctLines().forEach(function (l) { (byEntry[l[2]] = byEntry[l[2]] || []).push(l); });
        acctLines().forEach(function (l) {
          if (acctCashIds().indexOf(l[3]) === -1) return;
          var e = byId[l[2]]; if (!e || !acctInPeriod(e[2], period)) return;
          if (acctEntityOfEntry(e) !== state.activeEntity) return;
          var dr = Number(l[4]) || 0, cr = Number(l[5]) || 0;
          if (!dr && !cr) return;
          var others = (byEntry[l[2]] || []).filter(function (x) { return x[3] !== l[3]; });
          var cp = others[0], ct = cp ? typeById[cp[3]] : undefined, bucket = "operating";
          if (ct === "Equity") bucket = "financing";
          else if (ct === "Asset" && cp && cp[3] !== acctCodeId("1100")) bucket = "other";
          else if (ct === "Liability" && cp && cp[3] !== acctCodeId("2000")) bucket = "other";
          if (dr) out[bucket + "In"] += dr;
          if (cr) out[bucket + "Out"] += cr;
        });
        out.net = out.operatingIn + out.financingIn + out.otherIn - out.operatingOut - out.financingOut - out.otherOut;
        return out;
      }
      function acctPeriodLabel(period) {
        var found = null;
        ACCT_PERIODS.forEach(function (p) { if (p[0] === period) found = p[1]; });
        return found || period;
      }
      function acctPeriodSelect(current) {
        return '<label class="acct-label">Period <select id="acctPeriod" aria-label="Period">' +
          ACCT_PERIODS.map(function (p) { return '<option value="' + p[0] + '"' + (p[0] === current ? " selected" : "") + ">" + esc(p[1]) + "</option>"; }).join("") + "</select></label>";
      }
      function acctMoney(n) { return '<span class="money">' + moneyFmt(n, "2") + "</span>"; }
      function renderAcctReport(kind) {
        var s = findSub("accounting", state.sub);
        var head = '<div class="acct-head"><h2>' + esc(s ? s.label : kind) + '</h2><p class="result-note">' + esc(s ? s.desc : "") + "</p></div>";
        var body = "";
        if (kind === "general-ledger") body = acctGLHtml();
        else if (kind === "trial-balance") body = acctTBHtml();
        else if (kind === "profit-and-loss") body = acctPLHtml();
        else if (kind === "balance-sheet") body = acctBSHtml();
        else if (kind === "cash-flow") body = acctCFHtml();
        else if (kind === "bank-reconciliation") body = acctRecHtml();
        else if (kind === "bank-feeds") body = acctFeedHtml();
        else if (kind === "ap-aging") body = apbAgingHtml();
        $("pageInner").innerHTML = viewBar(null) + head + body;
        if (kind === "bank-feeds") bindAcctFeed();
        var ps = $("acctPeriod");
        if (ps) ps.addEventListener("change", function () { ACCT.period = ps.value; renderPage(); });
        var ga = $("acctGlAccount");
        if (ga) ga.addEventListener("change", function () { ACCT.glAccount = ga.value; renderPage(); });
        var ra = $("acctRecAccount");
        if (ra) ra.addEventListener("change", function () { ACCT.recAccount = ra.value; renderPage(); });
        var rp = $("acctRecPeriod");
        if (rp) rp.addEventListener("change", function () { ACCT.recPeriod = rp.value; renderPage(); });
        bindViewControls("accounting:" + state.sub);
      }
      function acctGLHtml() {
        /* MULTI-ENTITY (Part 3): the picker lists the active entity's
           accounts only; a stale selection from the other entity falls
           back to that entity's first account. */
        var visibleCoa = acctCoaForEntity();
        if (!visibleCoa.length) return "<p>No chart of accounts for this entity yet.</p>";
        if (!visibleCoa.some(function (c) { return c[0] === ACCT.glAccount; })) ACCT.glAccount = visibleCoa[0][0];
        var opts = visibleCoa.map(function (c) {
          return '<option value="' + c[0] + '"' + (c[0] === ACCT.glAccount ? " selected" : "") + ">" + esc(c[1]) + " (" + esc(c[3]) + ")</option>";
        }).join("");
        var row = null;
        visibleCoa.forEach(function (c) { if (c[0] === ACCT.glAccount) row = c; });
        if (!row) return "<p>No account selected.</p>";
        var byId = acctEntryById(), opening = Number(row[4]) || 0;
        var debitNormal = row[3] === "Asset" || row[3] === "Expense";
        var run = opening, lines = [];
        acctLines().filter(function (l) {
          if (l[3] !== ACCT.glAccount) return false;
          var e = byId[l[2]];
          return !!e && acctEntityOfEntry(e) === state.activeEntity;
        }).sort(function (a, b) {
          var ea = byId[a[2]], eb = byId[b[2]];
          return String(ea ? ea[2] : "") < String(eb ? eb[2] : "") ? -1 : 1;
        }).forEach(function (l) {
          var e = byId[l[2]];
          run += debitNormal ? (Number(l[4]) || 0) - (Number(l[5]) || 0) : (Number(l[5]) || 0) - (Number(l[4]) || 0);
          lines.push({ date: e ? e[2] : "", entry: e ? e[1] : l[2], memo: l[6] || (e ? e[3] : ""), debit: Number(l[4]) || 0, credit: Number(l[5]) || 0, balance: run });
        });
        var rowsHtml = lines.length ? lines.map(function (x) {
          return "<tr><td>" + esc(fmtDate(x.date)) + "</td><td>" + esc(x.entry) + "</td><td>" + esc(x.memo) + "</td><td>" + (x.debit ? acctMoney(x.debit) : "—") + "</td><td>" + (x.credit ? acctMoney(x.credit) : "—") + "</td><td>" + acctMoney(x.balance) + "</td></tr>";
        }).join("") : '<tr><td colspan="6">No journal lines touch this account yet.</td></tr>';
        return '<div class="toolbar"><label class="acct-label">Account <select id="acctGlAccount" aria-label="Account">' + opts + '</select></label></div>' +
          '<p class="result-note">Type ' + esc(row[3]) + " · Opening balance " + acctMoney(opening) + " · Current balance " + acctMoney(run) + ' · Every line touching this account, with a running balance. Opening balances are the start of the year; income and expense openings are year-to-date activity.</p>' +
          '<div class="table-wrap"><table class="db"><thead><tr><th>Date</th><th>Entry</th><th>Memo</th><th>Debit</th><th>Credit</th><th>Balance</th></tr></thead><tbody>' + rowsHtml + "</tbody></table></div>";
      }
      /* Trial balance: every account in the active entity's chart, with
         its debits and credits shown GROSS (opening balance plus all
         journal lines, un-netted), exactly as scripts/check-accounting.mjs
         computes them. A per-account net balance would total $276,086:
         retained earnings opens at -$90,750 (the plug balancing the
         opening trial balance), and netting flips it to the debit side.
         Gross, the totals tie to the script: $241,998.50 = $241,998.50 on
         the seeded books, $0 = $0 for Entity 2. Runtime entries (a recorded
         payment, a generated invoice) post balanced, so the view stays
         balanced as the books grow. */
      function acctTBHtml() {
        var byId = acctEntryById();
        var totals = {};
        acctCoaForEntity().forEach(function (c) {
          var debitNormal = c[3] === "Asset" || c[3] === "Expense";
          totals[c[0]] = { debit: debitNormal ? (Number(c[4]) || 0) : 0, credit: debitNormal ? 0 : (Number(c[4]) || 0) };
        });
        acctLines().forEach(function (l) {
          var t = totals[l[3]]; if (!t) return;
          var e = byId[l[2]]; if (!e || acctEntityOfEntry(e) !== state.activeEntity) return;
          t.debit += Number(l[4]) || 0; t.credit += Number(l[5]) || 0;
        });
        var drTotal = 0, crTotal = 0;
        var rowsHtml = acctCoaForEntity().map(function (c) {
          var t = totals[c[0]] || { debit: 0, credit: 0 };
          drTotal += t.debit; crTotal += t.credit;
          return "<tr><td>" + esc(c[1]) + "</td><td>" + esc(String(c[2] || "")) + "</td><td>" + esc(c[3]) + "</td><td>" + (t.debit ? acctMoney(t.debit) : "—") + "</td><td>" + (t.credit ? acctMoney(t.credit) : "—") + "</td></tr>";
        }).join("");
        var balanced = Math.abs(drTotal - crTotal) < 0.01;
        return '<p class="result-note">Debits and credits are shown gross: an Asset or Expense account carries its opening balance in Debit plus every debit journal line; a Liability, Equity, or Income account carries its opening in Credit plus every credit line. Totals tie to the accounting checks. Retained earnings opens at -$90,750.00 (the plug that balances the opening trial balance), so it shows as a negative credit.</p>' +
          '<div class="table-wrap"><table class="db"><thead><tr><th>Account</th><th>Code</th><th>Type</th><th>Debit</th><th>Credit</th></tr></thead><tbody>' + rowsHtml +
          '<tr class="acct-total"><td>Totals (' + esc(state.activeEntity) + ')</td><td></td><td></td><td>' + acctMoney(drTotal) + "</td><td>" + acctMoney(crTotal) + "</td></tr></tbody></table></div>" +
          (balanced
            ? '<p class="acct-ok">Balanced: debits ' + moneyFmt(drTotal, "2") + " = credits " + moneyFmt(crTotal, "2") + ".</p>"
            : '<p class="acct-bad">Out of balance by ' + moneyFmt(drTotal - crTotal, "2") + ". Check the journal entries.</p>");
      }
      function acctPLHtml() {
        var pl = acctPL(ACCT.period), year = /^\d{4}$/.test(ACCT.period);
        var inc = pl.income.map(function (x) { return "<tr><td>" + esc(x.label) + "</td><td>" + acctMoney(x.amount) + "</td></tr>"; }).join("") || '<tr><td colspan="2">No income in this period.</td></tr>';
        var exp = pl.expenses.map(function (x) { return "<tr><td>" + esc(x.label) + "</td><td>" + acctMoney(x.amount) + "</td></tr>"; }).join("") || '<tr><td colspan="2">No expenses in this period.</td></tr>';
        return '<div class="toolbar">' + acctPeriodSelect(ACCT.period) + "</div>" +
          '<p class="result-note">Computed from journal lines for ' + esc(acctPeriodLabel(ACCT.period)) + ". Income is credits minus debits on Income accounts; expenses are debits minus credits on Expense accounts." + (year ? " The year-to-date view also includes the opening year-to-date activity on those accounts." : "") + "</p>" +
          '<div class="table-wrap"><table class="db"><thead><tr><th>Income</th><th>Amount</th></tr></thead><tbody>' + inc + '<tr class="acct-total"><td>Total income</td><td>' + acctMoney(pl.incomeTotal) + "</td></tr></tbody></table></div>" +
          '<div class="table-wrap"><table class="db"><thead><tr><th>Expenses</th><th>Amount</th></tr></thead><tbody>' + exp + '<tr class="acct-total"><td>Total expenses</td><td>' + acctMoney(pl.expenseTotal) + "</td></tr></tbody></table></div>" +
          '<p class="acct-net">Net ' + esc(acctPeriodLabel(ACCT.period)) + ": <strong>" + moneyFmt(pl.net, "2") + "</strong></p>";
      }
      function acctBSHtml() {
        var bs = acctBS(ACCT.period);
        var sec = function (title, rows, total) {
          return '<div class="table-wrap"><table class="db"><thead><tr><th>' + title + '</th><th>Balance</th></tr></thead><tbody>' +
            rows.map(function (x) { return "<tr><td>" + esc(x.label) + "</td><td>" + acctMoney(x.amount) + "</td></tr>"; }).join("") +
            '<tr class="acct-total"><td>Total ' + title.toLowerCase() + '</td><td>' + acctMoney(total) + "</td></tr></tbody></table></div>";
        };
        /* Retained earnings is the trial balance's opening figure plus
           the year-to-date profit and loss net, not the trial balance's
           figure on its own: the two pages show different numbers for
           the same account because they mean different things. */
        var re = null;
        bs.equity.forEach(function (x) { if (x.code === "3010") re = x; });
        var reNote = re ? " Retained earnings opens at " + moneyFmt(re.amount - bs.ytdNet, "2") + " and folds in the year-to-date net " + moneyFmt(bs.ytdNet, "2") + ", giving " + moneyFmt(re.amount, "2") + "." : "";
        return '<div class="toolbar">' + acctPeriodSelect(ACCT.period) + "</div>" +
          '<p class="result-note">Computed from the journal as of the end of ' + esc(acctPeriodLabel(ACCT.period)) + ". The year-to-date profit and loss net is folded into Retained earnings, so the sheet balances." + reNote + "</p>" +
          sec("Assets", bs.assets, bs.assetTotal) + sec("Liabilities", bs.liabilities, bs.liabilityTotal) + sec("Equity", bs.equity, bs.equityTotal) +
          (bs.balanced
            ? '<p class="acct-ok">Balanced: assets ' + moneyFmt(bs.assetTotal, "2") + " = liabilities " + moneyFmt(bs.liabilityTotal, "2") + " + equity " + moneyFmt(bs.equityTotal, "2") + ".</p>"
            : '<p class="acct-bad">Out of balance by ' + moneyFmt(bs.assetTotal - bs.liabilityTotal - bs.equityTotal, "2") + ". Check the journal entries.</p>");
      }
      /* Cash at the start of a period is the prior period's closing
         cash: the cash accounts' balances through the month before the
         period starts (the month before a quarter's first month, or
         December of the prior year for a full-year period), including
         chart-of-accounts opening balances. Closing is always opening
         plus the period's net, so the statement ties by construction. */
      function acctPeriodOpeningThrough(period) {
        var m = String(period).match(/^(\d{4})-(\d{2})$/);
        if (m) {
          var y = Number(m[1]), mo = Number(m[2]) - 1;
          if (mo === 0) { y -= 1; mo = 12; }
          return y + "-" + (mo < 10 ? "0" : "") + mo;
        }
        var q = String(period).match(/^(\d{4})-Q([1-4])$/);
        if (q) {
          var qm = (Number(q[2]) - 1) * 3, y2 = Number(q[1]);
          if (qm === 0) { y2 -= 1; qm = 12; }
          return y2 + "-" + (qm < 10 ? "0" : "") + qm;
        }
        if (/^\d{4}$/.test(String(period))) return (Number(period) - 1) + "-12";
        return null;
      }
      function acctCashOpening(period) {
        var through = acctPeriodOpeningThrough(period);
        var total = 0;
        var cashIds = acctCashIds();
        acctCoaForEntity().forEach(function (c) {
          if (cashIds.indexOf(c[0]) === -1) return;
          total += through ? acctBalance(c[0], through) : 0;
        });
        return total;
      }
      function acctCFHtml() {
        var cf = acctCashFlow(ACCT.period);
        var openingCash = acctCashOpening(ACCT.period);
        var closingCash = openingCash + cf.net;
        var row = function (label, amount) { return "<tr><td>" + label + "</td><td>" + acctMoney(amount) + "</td></tr>"; };
        return '<div class="toolbar">' + acctPeriodSelect(ACCT.period) + "</div>" +
          '<p class="result-note">Computed from journal lines touching cash and bank accounts (1000, 1010, 1020, 1110) in ' + esc(acctPeriodLabel(ACCT.period)) + ". Operating is income, expenses, receivables, and payables; financing is owner equity movements; the rest is other. Depreciation never touches cash, so it never appears here.</p>" +
          '<div class="table-wrap"><table class="db"><thead><tr><th>Cash flow</th><th>Amount</th></tr></thead><tbody>' +
          row("Operating cash in", cf.operatingIn) + row("Operating cash out", -cf.operatingOut) +
          row("Financing cash in", cf.financingIn) + row("Financing cash out", -cf.financingOut) +
          row("Other cash in", cf.otherIn) + row("Other cash out", -cf.otherOut) +
          '<tr class="acct-total"><td>Net cash flow</td><td>' + acctMoney(cf.net) + "</td></tr></tbody></table></div>" +
          '<p class="result-note">Opening cash (all cash accounts) ' + moneyFmt(openingCash, "2") + ". Closing cash at the end of " + esc(acctPeriodLabel(ACCT.period)) + " is " + moneyFmt(closingCash, "2") + ", which ties to the bank balances on the balance sheet. The saved Cash flow table holds the same monthly in, out, and net figures.</p>";
      }
      function acctRecHtml() {
        /* MULTI-ENTITY (Part 3): only the active entity's bank accounts
           are offered, so the statement lines are that entity's lines;
           a transaction's entity is its account's entity. A stale
           selection from the other entity falls back to the active
           entity's first account. */
        var banks = seedDb("accounting", "bank-accounts");
        var bankRows = banks ? banks.rows.filter(function (b) {
          var tag = b[5] == null || b[5] === "" ? "Entity 1" : String(b[5]);
          return tag === state.activeEntity;
        }) : [];
        var names = bankRows.map(function (b) { return b[1]; });
        if (!names.length) return '<p class="result-note">No bank accounts for ' + esc(state.activeEntity) + ' yet.</p>';
        if (names.indexOf(ACCT.recAccount) === -1) ACCT.recAccount = names[0];
        var acctOpts = names.map(function (n) { return '<option value="' + esc(n) + '"' + (n === ACCT.recAccount ? " selected" : "") + ">" + esc(n) + "</option>"; }).join("");
        var perOpts = [["2026-10", "October 2026"], ["2026-11", "November 2026"], ["2026-12", "December 2026"]].map(function (p) {
          return '<option value="' + p[0] + '"' + (p[0] === ACCT.recPeriod ? " selected" : "") + ">" + esc(p[1]) + "</option>";
        }).join("");
        var tx = seedDb("accounting", "bank-transactions");
        var stmts = tx ? tx.rows.filter(function (b) { return b[3] === ACCT.recAccount && names.indexOf(b[3]) !== -1 && acctInPeriod(b[2], ACCT.recPeriod); }) : [];
        var stmtTotal = stmts.reduce(function (s, b) { return s + (Number(b[5]) || 0); }, 0);
        var coaId = ACCT_BANK_TO_COA[ACCT.recAccount];
        var byId = acctEntryById(), ledger = 0, ledgerLines = [];
        if (coaId) acctLines().forEach(function (l) {
          if (l[3] !== coaId) return;
          var e = byId[l[2]]; if (!e || !acctInPeriod(e[2], ACCT.recPeriod)) return;
          if (acctEntityOfEntry(e) !== state.activeEntity) return;
          ledger += (Number(l[4]) || 0) - (Number(l[5]) || 0);
          ledgerLines.push({ date: e[2], entry: e[1], memo: l[6] || e[3], amount: (Number(l[4]) || 0) - (Number(l[5]) || 0), id: l[2] });
        });
        var matchedEntryIds = {};
        stmts.forEach(function (b) { if (b[8]) matchedEntryIds[b[8]] = true; });
        var outstandingLedger = ledgerLines.filter(function (x) { return !matchedEntryIds[x.id]; });
        var outstandingStmt = stmts.filter(function (b) { return b[7] !== "Matched"; });
        var diff = stmtTotal - ledger;
        var summary = seedDb("accounting", "bank-reconciliation");
        var periodLabel = ACCT.recPeriod === "2026-10" ? "October 2026" : ACCT.recPeriod === "2026-11" ? "November 2026" : "December 2026";
        var seeded = summary ? summary.rows.filter(function (r) { return r[1] === ACCT.recAccount && r[2] === periodLabel; })[0] : null;
        var stmtRows = stmts.length ? stmts.map(function (b) {
          return "<tr><td>" + esc(fmtDate(b[2])) + "</td><td>" + esc(b[4]) + "</td><td>" + acctMoney(b[5]) + "</td><td>" + esc(b[6]) + "</td><td>" + esc(b[7]) + "</td><td>" + (b[8] ? esc((byId[b[8]] || [])[1] || b[8]) : "—") + "</td></tr>";
        }).join("") : '<tr><td colspan="6">No statement lines for this account and period.</td></tr>';
        var outRows = outstandingStmt.map(function (b) { return "<tr><td>Statement</td><td>" + esc(b[4]) + "</td><td>" + acctMoney(b[5]) + "</td></tr>"; }).join("") +
          outstandingLedger.map(function (x) { return "<tr><td>Ledger</td><td>" + esc(x.memo) + " (" + esc(x.entry) + ")</td><td>" + acctMoney(x.amount) + "</td></tr>"; }).join("");
        return '<div class="toolbar"><label class="acct-label">Bank account <select id="acctRecAccount" aria-label="Bank account">' + acctOpts + '</select></label>' +
          '<label class="acct-label">Period <select id="acctRecPeriod" aria-label="Period">' + perOpts + "</select></label></div>" +
          '<p class="result-note">Statement lines are matched against ledger lines by journal entry. The difference must be zero to mark the period Reconciled. Smart matching for imported statements (amount, date, and payee against journal entries, invoices, and payments) lives on <button type="button" class="btn btn-small" data-goto-sub="accounting:bank-feeds">Bank feeds</button>.' +
          (coaId ? "" : " This bank account has no separate cash account in the chart of accounts yet, so its ledger side is empty for now; its statement lines still reconcile against the books through the checking account.") +
          (seeded ? " Seeded summary for this period: difference " + moneyFmt(seeded[3], "2") + ", " + esc(seeded[4]) + "." : "") + "</p>" +
          '<div class="table-wrap"><table class="db"><thead><tr><th>Date</th><th>Description</th><th>Amount</th><th>Type</th><th>Status</th><th>Journal entry</th></tr></thead><tbody>' + stmtRows + "</tbody></table></div>" +
          '<p class="result-note">Statement total ' + moneyFmt(stmtTotal, "2") + " · Ledger cash movement " + moneyFmt(ledger, "2") + ".</p>" +
          '<div class="table-wrap"><table class="db"><thead><tr><th>Outstanding item</th><th>Description</th><th>Amount</th></tr></thead><tbody>' +
          (outRows || '<tr><td colspan="3">Nothing outstanding: every statement line is matched and every ledger line is on the statement.</td></tr>') + "</tbody></table></div>" +
          (Math.abs(diff) < 0.01
            ? '<p class="acct-ok">Reconciled: difference ' + moneyFmt(0, "2") + '.</p>'
            : '<p class="acct-bad">Difference ' + moneyFmt(diff, "2") + ' remains. This period stays In review until the outstanding items above are matched or posted.</p>');
      }
      /* ================= Bank feeds (features f21, f24) =================
         v1 is a statement import, not a live Plaid feed: this local-first
         app has no API keys and no cloud connection, so a bank-statement
         CSV lands in the inbox with a categorization suggestion (keyword
         rule first, then learning from how the same payee was categorized
         before). The user accepts the suggestion or overrides it with
         another account. Smart matching suggests a journal entry, invoice,
         or payment for each inbox transaction by amount, date proximity,
         and payee; confirming links them, dismissing remembers the wrong
         suggestion so it never comes back for that transaction. Nothing
         here posts to the ledger: inbox rows stay unposted, so the books
         never move on import, accept, or match. */
      function feedCoaName(id) {
        var found = null;
        acctCoaForEntity().forEach(function (c) { if (c[0] === id) found = c[1]; });
        return found || id;
      }
      function feedDateDiffDays(a, b) {
        var pa = String(a || "").split("-"), pb = String(b || "").split("-");
        if (pa.length < 3 || pb.length < 3) return 9999;
        var da = Date.UTC(Number(pa[0]), Number(pa[1]) - 1, Number(pa[2]));
        var db = Date.UTC(Number(pb[0]), Number(pb[1]) - 1, Number(pb[2]));
        if (isNaN(da) || isNaN(db)) return 9999;
        return Math.abs(Math.round((da - db) / 86400000));
      }
      function feedWords(s) {
        return String(s || "").toLowerCase().split(/[^a-z0-9]+/).filter(function (w) { return w.length > 2; });
      }
      function feedMatchLabel(kind, id) {
        if (kind === "payment") {
          var pays = seedDb("accounting", "payments");
          var p = pays ? pays.rows.filter(function (x) { return x[0] === id; })[0] : null;
          return p ? p[1] : id;
        }
        if (kind === "invoice") {
          var invs = seedDb("accounting", "invoices-and-payments");
          var r = invs ? invs.rows.filter(function (x) { return x[0] === id; })[0] : null;
          return r ? r[1] : id;
        }
        var e = acctEntryById()[id];
        return e ? e[1] + " · " + (e[3] || "") : id;
      }
      /* Smart match (f24): a candidate must match the amount exactly and
         land within 7 days; date proximity and shared payee words rank the
         candidates that do. Payments rank above invoices above journal
         entries on a tie, and a candidate already matched to another feed
         transaction, or dismissed for this one, never comes back. */
      function feedMatchFor(txn) {
        if (!txn || txn.status === "Matched") return null;
        var dismissed = txn.dismissedMatch ? txn.dismissedMatch.split(",") : [];
        var taken = {};
        BANK_FEED.txns.forEach(function (t) { if (t.matchedEntry) taken[t.matchedEntry] = true; });
        var txnWords = feedWords(txn.payee + " " + txn.description);
        var best = null;
        var consider = function (id, kind, amount, date, text, label) {
          if (!id || dismissed.indexOf(id) !== -1 || taken[id]) return;
          if (Math.abs(Math.abs(amount) - Math.abs(txn.amount)) > 0.01) return;
          var d = feedDateDiffDays(txn.date, date);
          if (d > 7) return;
          var s = 50 + (d <= 3 ? 30 : 15);
          var tw = feedWords(text), shared = 0;
          txnWords.forEach(function (w) { if (tw.indexOf(w) !== -1) shared++; });
          s += Math.min(20, shared * 5);
          var rank = kind === "payment" ? 2 : kind === "invoice" ? 1 : 0;
          if (!best || s > best.score || (s === best.score && rank > best.rank)) {
            best = { id: id, kind: kind, label: label, score: s, rank: rank };
          }
        };
        var invs = seedDb("accounting", "invoices-and-payments");
        var invById = {};
        if (invs) invs.rows.forEach(function (r) { invById[r[0]] = r; });
        var coName = function (ref) {
          var m = String(ref || "").match(/^@co:(.+)$/);
          if (!m) return "";
          var c = null;
          (DBS.companies.records || []).forEach(function (x) { if (x.id === m[1]) c = x; });
          return c ? c.name : "";
        };
        var pays = seedDb("accounting", "payments");
        if (txn.amount > 0 && pays) pays.rows.forEach(function (p) {
          var inv = invById[String(p[2]).replace(/^@sb:accounting:invoices-and-payments:/, "")] || null;
          var label = p[1] + (inv ? " · " + inv[1] + " · " + coName(inv[2]) : "");
          consider(p[0], "payment", Number(p[3]) || 0, p[4], label, label);
        });
        if (txn.amount > 0 && invs) invs.rows.forEach(function (r) {
          consider(r[0], "invoice", Number(r[4]) || 0, r[7], r[1] + " " + coName(r[2]), r[1] + " · " + coName(r[2]));
        });
        var totals = acctEntryTotals();
        acctEntries().forEach(function (e) {
          if (acctEntityOfEntry(e) !== state.activeEntity) return;
          var t = totals[e[0]] || { debit: 0, credit: 0 };
          consider(e[0], "journal-entry", t.debit, e[2], e[1] + " " + (e[3] || ""), e[1] + " · " + (e[3] || ""));
        });
        return best;
      }
      function acctFeedHtml() {
        var banks = seedDb("accounting", "bank-accounts");
        var bankNames = banks ? banks.rows.filter(function (b) {
          var tag = b[5] == null || b[5] === "" ? "Entity 1" : String(b[5]);
          return tag === state.activeEntity;
        }).map(function (b) { return b[1]; }) : [];
        var bankOpts = bankNames.map(function (n) { return '<option value="' + esc(n) + '">' + esc(n) + "</option>"; }).join("");
        var coaOpts = function (sel) {
          return '<option value="">Choose account…</option>' + acctCoaForEntity().map(function (c) {
            return '<option value="' + c[0] + '"' + (c[0] === sel ? " selected" : "") + ">" + esc(c[1]) + " (" + esc(c[3]) + ")</option>";
          }).join("");
        };
        var inbox = BANK_FEED.txns.filter(function (t) { return t.status === "Inbox"; });
        var filed = BANK_FEED.txns.filter(function (t) { return t.status !== "Inbox"; });
        var ruleRows = BANK_FEED.rules.map(function (r) {
          return "<tr><td>" + esc(r.keyword) + "</td><td>" + esc(feedCoaName(r.accountId)) + '</td><td><button type="button" class="row-act row-act-del" data-feed-rule-del="' + esc(r.id) + '" title="Delete this rule">Delete</button></td></tr>';
        }).join("");
        var inboxRows = inbox.map(function (t) {
          var sugg = t.suggestedAccount
            ? esc(feedCoaName(t.suggestedAccount)) + " · " + (t.suggestedSource === "learned" ? "learned" : "rule") + " " + Math.round((t.suggestedConfidence || 0) * 100) + "%"
            : "—";
          var m = feedMatchFor(t);
          var matchCell = t.status === "Matched"
            ? "Matched: " + esc(feedMatchLabel(t.matchedKind, t.matchedEntry))
            : m
              ? "Suggested: " + esc(m.label) +
                ' <button type="button" class="row-act" data-feed-match-confirm="' + esc(t.id) + '" data-feed-match-id="' + esc(m.id) + '" data-feed-match-kind="' + esc(m.kind) + '" title="Confirm this match">Confirm</button>' +
                ' <button type="button" class="row-act row-act-del" data-feed-match-dismiss="' + esc(t.id) + '" data-feed-match-id="' + esc(m.id) + '" title="Dismiss this suggestion">Dismiss</button>'
              : "No match found";
          return "<tr><td>" + esc(fmtDate(t.date)) + "</td><td>" + esc(t.payee) + "</td><td>" + esc(t.description) + "</td><td>" + acctMoney(t.amount) + "</td><td>" + sugg + "</td><td>" + matchCell + "</td><td>" +
            '<select data-feed-acct="' + esc(t.id) + '" aria-label="Account for ' + esc(t.payee) + '">' + coaOpts(t.suggestedAccount) + "</select> " +
            '<button type="button" class="btn btn-small" data-feed-accept="' + esc(t.id) + '">Accept</button></td></tr>';
        }).join("");
        var filedRows = filed.map(function (t) {
          var filedAs = t.status === "Matched"
            ? "Matched: " + esc(feedMatchLabel(t.matchedKind, t.matchedEntry))
            : esc(feedCoaName(t.accountId));
          return "<tr><td>" + esc(fmtDate(t.date)) + "</td><td>" + esc(t.payee) + "</td><td>" + esc(t.description) + "</td><td>" + acctMoney(t.amount) + "</td><td>" + filedAs + "</td><td>" + esc(t.status) + "</td></tr>";
        }).join("");
        var sfStatus = SIMPLEFIN.connected
          ? (SIMPLEFIN.lastError ? "Connected, but the last sync failed: " + SIMPLEFIN.lastError : "Connected" + (SIMPLEFIN.lastSyncAt ? " · last synced " + fmtDate(String(SIMPLEFIN.lastSyncAt).slice(0, 10)) : " · never synced yet"))
          : "Not connected";
        var sfPanel = '<div class="rel-section"><h3>SimpleFIN live feed</h3><p>Status: <strong>' + esc(sfStatus) + '</strong></p>' +
          '<p class="result-note">SimpleFIN is the live feed for this local app: the Bridge holds your bank login, Actus never sees your bank password, and you pay the Bridge $15 a year. Actus pays nothing. Pulls are limited to 24 a day, at most 90 days per pull, and data refreshes about daily. Pending transactions show with (pending) on the description; coverage varies by bank.</p>' +
          (SIMPLEFIN.connected
            ? '<p><button type="button" class="btn btn-primary" id="sfSync">Sync now</button> <button type="button" class="btn" id="sfDisconnect">Disconnect</button></p><p class="result-note" id="sfNote">Sync pulls the last 30 days into the inbox below, with the same suggestions as a CSV import. Rows already imported are skipped.</p>'
            : '<p><label class="acct-label">SimpleFIN token <input type="text" id="sfToken" placeholder="Paste the token from bridge.simplefin.org" aria-label="SimpleFIN token" style="width:320px"></label> <button type="button" class="btn btn-primary" id="sfConnect">Connect SimpleFIN</button></p><p class="result-note">Create the token at <a href="https://bridge.simplefin.org/simplefin/create" target="_blank" rel="noreferrer">bridge.simplefin.org/simplefin/create</a>, then paste it here. Actus claims an Access URL from it and stores that URL encrypted on this computer.</p>') +
          '</div>';
        return sfPanel +
          '<p class="result-note">Or import a statement CSV instead; each row is suggested a category from your rules, or from how you categorized the same payee before. Imported rows stay unposted, so the books never move until you match them.</p>' +
          '<div class="toolbar"><label class="acct-label">Bank account <select id="feedBank" aria-label="Bank account">' + bankOpts + '</select></label>' +
          '<label class="acct-label">Import statement (CSV) <input type="file" id="feedCsv" accept=".csv,text/csv" aria-label="Import statement CSV"></label></div>' +
          '<p class="result-note">CSV columns: Date, Payee, Description, Amount. A parenthesised amount like (125.00) counts as a withdrawal.</p>' +
          '<h3>Categorization rules</h3>' +
          '<div class="table-wrap"><table class="db"><thead><tr><th>Keyword</th><th>Files under</th><th></th></tr></thead><tbody>' +
          (ruleRows || '<tr><td colspan="3">No rules yet. Add one below; it applies to future imports.</td></tr>') + "</tbody></table></div>" +
          '<p><label class="acct-label">Keyword <input type="text" id="feedRuleKw" placeholder="e.g. office depot" aria-label="Rule keyword"></label> ' +
          '<label class="acct-label">Account <select id="feedRuleAcct" aria-label="Rule account">' + coaOpts(null) + '</select></label> ' +
          '<button type="button" class="btn" id="feedRuleAdd">+ Add rule</button></p>' +
          "<h3>Inbox (" + inbox.length + ")</h3>" +
          '<div class="table-wrap"><table class="db"><thead><tr><th>Date</th><th>Payee</th><th>Description</th><th>Amount</th><th>Suggested category</th><th>Smart match</th><th>Categorize</th></tr></thead><tbody>' +
          (inboxRows || '<tr><td colspan="7">Inbox clear. Import a statement to see transactions here.</td></tr>') + "</tbody></table></div>" +
          "<h3>Filed (" + filed.length + ")</h3>" +
          '<div class="table-wrap"><table class="db"><thead><tr><th>Date</th><th>Payee</th><th>Description</th><th>Amount</th><th>Filed as</th><th>Status</th></tr></thead><tbody>' +
          (filedRows || '<tr><td colspan="6">Nothing filed yet.</td></tr>') + "</tbody></table></div>";
      }
      function bindAcctFeed() {
        var sfConnect = $("sfConnect");
        if (sfConnect) sfConnect.addEventListener("click", function () {
          var token = $("sfToken") ? $("sfToken").value.trim() : "";
          if (!token) { toast("Paste a SimpleFIN token first."); return; }
          api.simplefinConnect(token).then(function (res) {
            if (!res || !res.ok) { toast((res && res.error) || "Could not connect SimpleFIN."); return; }
            SIMPLEFIN = { connected: true, lastSyncAt: null, lastError: null, lastPullCount: 0 };
            renderPage();
            toast("SimpleFIN connected. Use Sync now to pull transactions.");
          });
        });
        var sfSync = $("sfSync");
        if (sfSync) sfSync.addEventListener("click", function () {
          var note = $("sfNote");
          if (note) note.textContent = "Syncing with SimpleFIN…";
          api.simplefinSync(false).then(function (res) {
            if (!res || !res.ok) {
              if (note) note.textContent = (res && res.error) || "Sync failed.";
              toast((res && res.error) || "SimpleFIN sync failed.");
              return;
            }
            (res.txns || []).forEach(function (t) { BANK_FEED.txns.push(t); });
            SIMPLEFIN.lastSyncAt = new Date().toISOString();
            SIMPLEFIN.lastError = null;
            renderPage();
            toast("SimpleFIN sync: " + res.imported + " new transaction" + (res.imported === 1 ? "" : "s") + (res.skipped ? " (" + res.skipped + " already imported)." : "."));
          });
        });
        var sfDisconnect = $("sfDisconnect");
        if (sfDisconnect) sfDisconnect.addEventListener("click", function () {
          api.simplefinDisconnect().then(function (res) {
            if (!res || !res.ok) { toast("Could not disconnect SimpleFIN."); return; }
            SIMPLEFIN = { connected: false, lastSyncAt: null, lastError: null, lastPullCount: 0 };
            renderPage();
            toast("SimpleFIN disconnected. Remember to revoke the Access URL at the Bridge too.");
          });
        });
        var fileInput = $("feedCsv");
        if (fileInput) fileInput.addEventListener("change", function () {
          var f = fileInput.files && fileInput.files[0];
          if (!f) return;
          var bank = $("feedBank") ? $("feedBank").value : "Business checking";
          var reader = new FileReader();
          reader.onload = function () {
            api.bankFeedImport(String(reader.result || ""), bank).then(function (res) {
              if (!res || !res.ok) { toast("Could not import that file."); return; }
              (res.txns || []).forEach(function (t) { BANK_FEED.txns.push(t); });
              renderPage();
              toast("Imported " + res.imported + " transaction" + (res.imported === 1 ? "" : "s") + (res.skipped ? " (" + res.skipped + " skipped)." : "."));
            });
          };
          reader.readAsText(f);
        });
        var ruleAdd = $("feedRuleAdd");
        if (ruleAdd) ruleAdd.addEventListener("click", function () {
          var kw = $("feedRuleKw") ? $("feedRuleKw").value.trim() : "";
          var acct = $("feedRuleAcct") ? $("feedRuleAcct").value : "";
          if (!kw) { toast("Give the rule a keyword first."); return; }
          if (!acct) { toast("Pick the account the keyword files under."); return; }
          api.bankFeedRuleAdd(kw, acct).then(function (res) {
            if (!res || !res.ok || !res.rule) { toast("Could not add that rule."); return; }
            BANK_FEED.rules.push(res.rule);
            renderPage();
            toast("Rule added: “" + kw + "” files under " + feedCoaName(acct) + ".");
          });
        });
        Array.prototype.forEach.call(document.querySelectorAll("[data-feed-rule-del]"), function (b) {
          b.addEventListener("click", function () {
            var id = b.getAttribute("data-feed-rule-del");
            api.bankFeedRuleDelete(id).then(function (res) {
              if (!res || !res.ok) { toast("Could not delete that rule."); return; }
              BANK_FEED.rules = BANK_FEED.rules.filter(function (r) { return r.id !== id; });
              renderPage();
              toast("Rule deleted.");
            });
          });
        });
        Array.prototype.forEach.call(document.querySelectorAll("[data-feed-accept]"), function (b) {
          b.addEventListener("click", function () {
            var id = b.getAttribute("data-feed-accept");
            var sel = document.querySelector('[data-feed-acct="' + id + '"]');
            var acct = sel ? sel.value : "";
            if (!acct) { toast("Pick an account first: this transaction has no suggested category."); return; }
            api.bankFeedAccept(id, acct).then(function (res) {
              if (!res || !res.ok || !res.txn) { toast("Could not file that transaction."); return; }
              BANK_FEED.txns = BANK_FEED.txns.map(function (t) { return t.id === id ? res.txn : t; });
              renderPage();
              toast("Filed under " + feedCoaName(acct) + ".");
            });
          });
        });
        Array.prototype.forEach.call(document.querySelectorAll("[data-feed-match-confirm]"), function (b) {
          b.addEventListener("click", function () {
            var id = b.getAttribute("data-feed-match-confirm");
            api.bankFeedMatch(id, b.getAttribute("data-feed-match-id"), b.getAttribute("data-feed-match-kind")).then(function (res) {
              if (!res || !res.ok || !res.txn) { toast("Could not confirm that match."); return; }
              BANK_FEED.txns = BANK_FEED.txns.map(function (t) { return t.id === id ? res.txn : t; });
              renderPage();
              toast("Matched to " + feedMatchLabel(res.txn.matchedKind, res.txn.matchedEntry) + ".");
            });
          });
        });
        Array.prototype.forEach.call(document.querySelectorAll("[data-feed-match-dismiss]"), function (b) {
          b.addEventListener("click", function () {
            var id = b.getAttribute("data-feed-match-dismiss");
            api.bankFeedDismissMatch(id, b.getAttribute("data-feed-match-id")).then(function (res) {
              if (!res || !res.ok || !res.txn) { toast("Could not dismiss that suggestion."); return; }
              BANK_FEED.txns = BANK_FEED.txns.map(function (t) { return t.id === id ? res.txn : t; });
              renderPage();
              toast("Suggestion dismissed. It will not be suggested again for this transaction.");
            });
          });
        });
      }
      /* Account detail, shown in the record panel for a chart-of-accounts row. */
      function acctDetailHtml(accountId) {
        var row = null;
        acctCoa().forEach(function (c) { if (c[0] === accountId) row = c; });
        if (!row) return "";
        var byId = acctEntryById(), opening = Number(row[4]) || 0;
        var debitNormal = row[3] === "Asset" || row[3] === "Expense";
        var run = opening, activity = 0, lines = [];
        acctLines().filter(function (l) {
          if (l[3] !== accountId) return false;
          var e = byId[l[2]];
          return !!e && acctEntityOfEntry(e) === state.activeEntity;
        }).sort(function (a, b) {
          var ea = byId[a[2]], eb = byId[b[2]];
          return String(ea ? ea[2] : "") < String(eb ? eb[2] : "") ? -1 : 1;
        }).forEach(function (l) {
          var e = byId[l[2]], d = (Number(l[4]) || 0) - (Number(l[5]) || 0);
          activity += d;
          run += debitNormal ? d : -d;
          lines.push({ date: e ? e[2] : "", entry: e ? e[1] : l[2], memo: l[6] || (e ? e[3] : ""), debit: Number(l[4]) || 0, credit: Number(l[5]) || 0, balance: run });
        });
        var rowsHtml = lines.length ? lines.map(function (x) {
          return "<tr><td>" + esc(fmtDate(x.date)) + "</td><td>" + esc(x.entry) + "</td><td>" + esc(x.memo) + "</td><td>" + (x.debit ? acctMoney(x.debit) : "—") + "</td><td>" + (x.credit ? acctMoney(x.credit) : "—") + "</td><td>" + acctMoney(x.balance) + "</td></tr>";
        }).join("") : '<tr><td colspan="6">No journal lines touch this account yet.</td></tr>';
        return '<div class="acct-detail"><h3>Account detail</h3>' +
          '<p class="result-note">Type ' + esc(row[3]) + " · Code " + esc(row[2]) + " · Opening balance " + moneyFmt(opening, "2") +
          " · Journal activity " + moneyFmt(debitNormal ? activity : -activity, "2") + " · Current balance <strong>" + moneyFmt(run, "2") + "</strong>." +
          (row[3] === "Income" || row[3] === "Expense" ? " The opening balance is year-to-date activity, not a balance carried forward." : "") + "</p>" +
          '<div class="table-wrap"><table class="db"><thead><tr><th>Date</th><th>Entry</th><th>Memo</th><th>Debit</th><th>Credit</th><th>Balance</th></tr></thead><tbody>' + rowsHtml + "</tbody></table></div></div>";
      }
      /* Journal entry editor: staged lines, saved only when balanced. */
      var ACCT_EDIT = null; /* { entryId, lines: [{key,id,label,account,debit,credit,memo}], removed: [ids] } */
      function acctNextLineId() {
        var max = 0;
        acctLines().forEach(function (l) { var n = Number(String(l[0]).replace(/^jl/, "")); if (!isNaN(n) && n > max) max = n; });
        return "jl" + (max + 1);
      }
      function acctEditTotals() {
        var d = 0, c = 0;
        (ACCT_EDIT ? ACCT_EDIT.lines : []).forEach(function (l) { d += Number(l.debit) || 0; c += Number(l.credit) || 0; });
        return { debit: d, credit: c, diff: d - c };
      }
      function acctRenderJeEditor() {
        var box = $("acctJeEditor");
        if (!box || !ACCT_EDIT) return;
        var entry = null;
        acctEntries().forEach(function (e) { if (e[0] === ACCT_EDIT.entryId) entry = e; });
        var acctOpts = function (sel) {
          /* MULTI-ENTITY (Part 3): a journal line posts to the active
             entity's chart only. */
          return acctCoaForEntity().map(function (c) { return '<option value="' + c[0] + '"' + (c[0] === sel ? " selected" : "") + ">" + esc(c[1]) + " (" + esc(c[3]) + ")</option>"; }).join("");
        };
        var rowsHtml = ACCT_EDIT.lines.map(function (l, i) {
          return '<tr><td><select data-je-acct="' + i + '" aria-label="Account">' + acctOpts(l.account) + '</select></td>' +
            '<td><input data-je-debit="' + i + '" type="number" min="0" step="0.01" value="' + (l.debit || "") + '" aria-label="Debit"></td>' +
            '<td><input data-je-credit="' + i + '" type="number" min="0" step="0.01" value="' + (l.credit || "") + '" aria-label="Credit"></td>' +
            '<td><input data-je-memo="' + i + '" type="text" value="' + esc(l.memo || "") + '" aria-label="Memo"></td>' +
            '<td><button type="button" class="row-act row-act-del" data-je-del="' + i + '">Delete</button></td></tr>';
        }).join("");
        var t = acctEditTotals();
        var balanced = Math.abs(t.diff) < 0.005 && ACCT_EDIT.lines.length > 0;
        box.innerHTML = '<h3>Journal lines</h3>' +
          '<p class="result-note">Lines save only as a balanced entry: total debits must equal total credits. Add lines below, then Save entry. ' +
          (entry ? "Entry " + esc(entry[1]) + " · " + esc(entry[3] || "") + "." : "") + "</p>" +
          '<div class="table-wrap"><table class="db"><thead><tr><th>Account</th><th>Debit</th><th>Credit</th><th>Memo</th><th></th></tr></thead><tbody>' + rowsHtml + "</tbody></table></div>" +
          '<p class="acct-totals">Debits ' + moneyFmt(t.debit, "2") + " · Credits " + moneyFmt(t.credit, "2") + " · " +
          (balanced ? '<span class="acct-ok">Balanced.</span>' : '<span class="acct-bad">Out of balance by ' + moneyFmt(Math.abs(t.diff), "2") + ".</span>") + "</p>" +
          '<p><button type="button" class="btn" id="acctJeAddLine">+ Add line</button> ' +
          '<button type="button" class="btn btn-primary" id="acctJeSave">Save entry</button></p>' +
          '<p class="result-note" id="acctJeMsg"></p>';
        Array.prototype.forEach.call(box.querySelectorAll("[data-je-acct]"), function (el) {
          el.addEventListener("change", function () { ACCT_EDIT.lines[Number(el.getAttribute("data-je-acct"))].account = el.value; });
        });
        Array.prototype.forEach.call(box.querySelectorAll("[data-je-debit]"), function (el) {
          el.addEventListener("input", function () { ACCT_EDIT.lines[Number(el.getAttribute("data-je-debit"))].debit = Number(el.value) || 0; acctJeTotalsOnly(); });
        });
        Array.prototype.forEach.call(box.querySelectorAll("[data-je-credit]"), function (el) {
          el.addEventListener("input", function () { ACCT_EDIT.lines[Number(el.getAttribute("data-je-credit"))].credit = Number(el.value) || 0; acctJeTotalsOnly(); });
        });
        Array.prototype.forEach.call(box.querySelectorAll("[data-je-memo]"), function (el) {
          el.addEventListener("input", function () { ACCT_EDIT.lines[Number(el.getAttribute("data-je-memo"))].memo = el.value; });
        });
        Array.prototype.forEach.call(box.querySelectorAll("[data-je-del]"), function (el) {
          el.addEventListener("click", function () {
            var idx = Number(el.getAttribute("data-je-del")), removed = ACCT_EDIT.lines.splice(idx, 1)[0];
            if (removed.id) ACCT_EDIT.removed.push(removed.id);
            acctRenderJeEditor();
          });
        });
        var add = $("acctJeAddLine");
        if (add) add.addEventListener("click", function () {
          var first = acctCoaForEntity()[0];
          ACCT_EDIT.lines.push({ key: "new" + ACCT_EDIT.lines.length + "-" + Date.now(), id: null, label: (entry ? entry[1] : "JE") + " line " + (ACCT_EDIT.lines.length + 1), account: first ? first[0] : "", debit: 0, credit: 0, memo: "" });
          acctRenderJeEditor();
        });
        var save = $("acctJeSave");
        if (save) save.addEventListener("click", acctSaveJe);
      }
      function acctJeTotalsOnly() {
        var t = acctEditTotals(), el = document.querySelector(".acct-totals");
        if (!el) return;
        var balanced = Math.abs(t.diff) < 0.005 && ACCT_EDIT.lines.length > 0;
        el.innerHTML = "Debits " + moneyFmt(t.debit, "2") + " · Credits " + moneyFmt(t.credit, "2") + " · " +
          (balanced ? '<span class="acct-ok">Balanced.</span>' : '<span class="acct-bad">Out of balance by ' + moneyFmt(Math.abs(t.diff), "2") + ".</span>");
      }
      function acctSaveJe() {
        var msg = $("acctJeMsg");
        var t = acctEditTotals();
        if (!ACCT_EDIT.lines.length) { if (msg) msg.textContent = "An entry needs at least one line."; return; }
        if (Math.abs(t.diff) >= 0.005) {
          /* Refuse: an unbalanced entry never reaches the database. */
          if (msg) msg.textContent = "Cannot save: this entry is out of balance by " + moneyFmt(Math.abs(t.diff), "2") + ". Total debits must equal total credits.";
          toast("Out of balance by " + moneyFmt(Math.abs(t.diff), "2") + ". Fix the lines before saving.");
          return;
        }
        var dbKey = "accounting:journal-lines";
        var sd = seedDb("accounting", "journal-lines");
        ACCT_EDIT.removed.forEach(function (id) {
          api.deleteSeedRow(dbKey, id);
          if (sd) sd.rows = sd.rows.filter(function (r) { return r[0] !== id; });
        });
        ACCT_EDIT.lines.forEach(function (l) {
          var cells = [l.id || acctNextLineId(), l.label, ACCT_EDIT.entryId, l.account, Number(l.debit) || 0, Number(l.credit) || 0, l.memo || ""];
          if (!l.id) {
            l.id = cells[0];
            api.createSeedRowWith(dbKey, l.id, cells);
            if (sd) sd.rows.push(cells);
          } else {
            var row = sd ? sd.rows.filter(function (r) { return r[0] === l.id; })[0] : null;
            if (row) {
              var idxMap = [0, 1, 2, 3, 4, 5];
              idxMap.forEach(function (idx) {
                if (row[idx + 1] !== cells[idx + 1]) { row[idx + 1] = cells[idx + 1]; api.saveSeedCell(dbKey, l.id, idx, cells[idx + 1]); }
              });
            }
          }
        });
        ACCT_EDIT.removed = [];
        if (msg) msg.textContent = "Saved. This entry balances.";
        toast("Journal entry saved and balanced.");
        renderPage();
      }
      function bindJournalEditor(entryId) {
        var box = document.createElement("div");
        box.id = "acctJeEditor";
        box.className = "acct-editor";
        $("panelBody").appendChild(box);
        var lines = acctLines().filter(function (l) { return l[2] === entryId; }).map(function (l) {
          return { key: l[0], id: l[0], label: l[1], account: l[3], debit: Number(l[4]) || 0, credit: Number(l[5]) || 0, memo: l[6] || "" };
        });
        ACCT_EDIT = { entryId: entryId, lines: lines, removed: [] };
        acctRenderJeEditor();
      }


      /* ================= Dashboards, reports, My Day, CSV =================
         Saved searches are the one definition behind charts and reports
         (see src/lib/saved-search.ts for the server twin). This client
         runner mirrors it so charts render live from the same data. */
      function savedSearchById(id) {
        for (var i = 0; i < SAVED_SEARCHES.length; i++) if (SAVED_SEARCHES[i].id === id) return SAVED_SEARCHES[i];
        return null;
      }
      function dashLayoutById(id) {
        for (var i = 0; i < DASH_LAYOUTS.length; i++) if (DASH_LAYOUTS[i].id === id) return DASH_LAYOUTS[i];
        return DASH_LAYOUTS[0] || null;
      }
      function numOf(v) {
        if (typeof v === "number" && isFinite(v)) return v;
        if (typeof v === "string" && v.trim() !== "") { var n = Number(v.replace(/[$,\s]/g, "")); return isFinite(n) ? n : null; }
        return null;
      }
      function isoAdd(iso, days) {
        var p = String(iso).split("-");
        var d = new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]) + days);
        function q(x) { return (x < 10 ? "0" : "") + x; }
        return d.getFullYear() + "-" + q(d.getMonth() + 1) + "-" + q(d.getDate());
      }
      /* Rows for a saved search: display values for grouping and filtering,
         raw values for numeric sums. Relation markers resolve to names. */
      function savedRowsFor(dbKey) {
        var schema = schemaFor(dbKey);
        var out = [];
        if (isCrm(dbKey)) {
          var d = DBS[dbKey.slice(4)];
          if (!d) return out;
          d.records.forEach(function (rec) {
            /* MULTI-ENTITY (Part 3): charts and reports run on the
               active entity's records, like the lists do. */
            if (!crmRecordVisible(dbKey.slice(4), rec)) return;
            var vals = {}, raws = {};
            schema.forEach(function (col) {
              vals[col.id] = recordValueForCol(dbKey, rec, col);
              raws[col.id] = col.id === "owner" ? (OWNERS[rec.owner] ? OWNERS[rec.owner].name : "") : (rec[col.id] == null ? "" : rec[col.id]);
            });
            out.push({ id: rec.id, vals: vals, raws: raws });
          });
          return out;
        }
        var sd = SEED[dbKey];
        if (!sd) return out;
        sd.rows.forEach(function (row) {
          /* MULTI-ENTITY (Part 3): charts and reports run on the
             active entity's records, like the lists do. */
          if (!seedRowVisible(dbKey, row)) return;
          var vals2 = {}, raws2 = {};
          schema.forEach(function (col) {
            vals2[col.id] = seedValueForCol(row, col);
            raws2[col.id] = col.custom ? seedCustomValue(dbKey, col.id, row[0]) : seedCellRaw(row, col);
          });
          out.push({ id: row[0], vals: vals2, raws: raws2 });
        });
        return out;
      }
      function matchSavedFilterClient(item, f, today) {
        var v = String(item.vals[f.colId] == null ? "" : item.vals[f.colId]);
        var fv = f.value === "$today" ? today : (f.value || "");
        if (f.op === "lt_col" || f.op === "gt_col") fv = String(item.raws[f.valueCol] == null ? "" : item.raws[f.valueCol]);
        if (f.op === "lt" || f.op === "gt" || f.op === "lt_col" || f.op === "gt_col") {
          var a = numOf(item.raws[f.colId]);
          var b = numOf(f.op === "lt" || f.op === "gt" ? f.value : item.raws[f.valueCol]);
          if (a == null || b == null) return false;
          return (f.op === "lt" || f.op === "lt_col") ? a < b : a > b;
        }
        return matchFilter(v, f.op, fv);
      }
      function runSavedSearchClient(def) {
        var schema = schemaFor(def.dbKey);
        if (!schema.length) return null;
        var items = savedRowsFor(def.dbKey);
        var filters = def.filters || [];
        var filtered = items.filter(function (it) {
          return filters.every(function (f) { return matchSavedFilterClient(it, f, TODAY); });
        });
        var moneyTotals = {};
        schema.forEach(function (col) {
          if (col.type !== "money" && col.type !== "number") return;
          var sum = 0, any = false;
          filtered.forEach(function (it) { var n = numOf(it.raws[col.id]); if (n != null) { sum += n; any = true; } });
          if (any) moneyTotals[col.id] = sum;
        });
        var groups = [];
        var total = filtered.length;
        if (def.groupBy) {
          var by = {};
          var metricCol = def.metric && def.metric.indexOf("sum:") === 0 ? def.metric.slice(4) : null;
          filtered.forEach(function (it) {
            var label = String(it.vals[def.groupBy] == null || it.vals[def.groupBy] === "" ? "(No value)" : it.vals[def.groupBy]);
            var g = by[label] || (by[label] = { label: label, value: 0, count: 0 });
            g.count += 1;
            if (metricCol) { var n = numOf(it.raws[metricCol]); if (n != null) g.value += n; }
            else g.value = g.count;
          });
          groups = Object.keys(by).map(function (k) { return by[k]; }).sort(function (a, b) { return b.value - a.value || a.label.localeCompare(b.label); });
          total = groups.reduce(function (t, g) { return t + g.value; }, 0);
        }
        var rows = filtered.slice();
        if (def.sortBy) {
          var key = def.sortBy, dir = def.sortDir === "desc" ? -1 : 1;
          rows.sort(function (a, b) {
            var an = numOf(a.raws[key]), bn = numOf(b.raws[key]);
            if (an != null && bn != null) return (an - bn) * dir;
            return String(a.vals[key] == null ? "" : a.vals[key]).localeCompare(String(b.vals[key] == null ? "" : b.vals[key])) * dir;
          });
        }
        return { schema: schema, cols: schema, rows: rows, groups: groups, total: total, moneyTotals: moneyTotals };
      }
      var CHART_COLORS = ["#2e6b4f", "#44648c", "#8a5a2b", "#6e4a8c", "#2b6b6b", "#8c2f39", "#93501f", "#54448a"];
      function chartValueFmt(def, v) {
        var metricCol = def.metric && def.metric.indexOf("sum:") === 0 ? def.metric.slice(4) : null;
        var col = metricCol ? colById(def.dbKey, metricCol) : null;
        if (col && col.type === "money") return moneyFmt(v, colFormat(col));
        if (col && col.type === "number") return numberFmt(v, colFormat(col));
        return String(v);
      }
      function chartHtml(search) {
        var def = search.def;
        var res = runSavedSearchClient(def);
        if (!res) return '<p class="result-note">This chart points at a database that no longer exists.</p>';
        if (!def.groupBy || !res.groups.length) return '<p class="result-note">No records match this chart yet.</p>';
        var total = res.total;
        if (def.chartType === "pie") {
          var acc = 0;
          var stops = res.groups.map(function (g, i) {
            var from = total ? (acc / total) * 360 : 0;
            acc += g.value;
            var to = total ? (acc / total) * 360 : 0;
            return CHART_COLORS[i % CHART_COLORS.length] + " " + from.toFixed(1) + "deg " + to.toFixed(1) + "deg";
          }).join(", ");
          var legend = res.groups.map(function (g, i) {
            var pct = total ? Math.round((g.value / total) * 100) : 0;
            return '<li><span class="pie-dot" style="background:' + CHART_COLORS[i % CHART_COLORS.length] + '"></span>' + esc(g.label) +
              '<span class="pie-val">' + esc(chartValueFmt(def, g.value)) + " · " + pct + "%</span></li>";
          }).join("");
          return '<div class="pie-wrap"><div class="pie-chart" style="background:conic-gradient(' + stops + ')" role="img" aria-label="' + esc(search.name) + '"></div>' +
            '<ul class="pie-legend">' + legend + "</ul></div>";
        }
        if (def.chartType === "line") {
          var max = Math.max.apply(null, res.groups.map(function (g) { return g.value; }).concat([1]));
          var pts = res.groups.map(function (g, i) {
            var x = res.groups.length === 1 ? 200 : 20 + (i * 360) / (res.groups.length - 1);
            var y = 130 - (g.value / max) * 110;
            return { x: x, y: y, g: g };
          });
          var line = pts.map(function (p) { return p.x.toFixed(0) + "," + p.y.toFixed(0); }).join(" ");
          var dots = pts.map(function (p) { return '<circle cx="' + p.x.toFixed(0) + '" cy="' + p.y.toFixed(0) + '" r="4" fill="#2e6b4f"><title>' + esc(p.g.label) + ": " + esc(chartValueFmt(def, p.g.value)) + "</title></circle>"; }).join("");
          var labels = pts.map(function (p) { return '<span class="line-lbl" style="left:' + (p.x / 4).toFixed(1) + '%">' + esc(p.g.label) + "</span>"; }).join("");
          return '<svg class="line-chart" viewBox="0 0 400 150" preserveAspectRatio="none" aria-label="' + esc(search.name) + '">' +
            '<polyline points="' + line + '" fill="none" stroke="#2e6b4f" stroke-width="2"/>' + dots + "</svg>" +
            '<div class="line-labels">' + labels + "</div>" +
            '<p class="result-note">Total: ' + esc(chartValueFmt(def, total)) + "</p>";
        }
        if (def.chartType === "table") {
          var trows = res.groups.map(function (g) {
            return "<tr><td class=\"cell-main\">" + esc(g.label) + "</td><td>" + esc(chartValueFmt(def, g.value)) + "</td><td>" + g.count + "</td></tr>";
          }).join("");
          return '<div class="table-wrap"><table class="db"><thead><tr><th>Group</th><th>' + esc(def.metric === "count" ? "Records" : "Total") + '</th><th>Records</th></tr></thead><tbody>' + trows +
            '</tbody></table></div><p class="result-note">Total: ' + esc(chartValueFmt(def, total)) + "</p>";
        }
        var maxBar = Math.max.apply(null, res.groups.map(function (g) { return g.value; }).concat([1]));
        var bars = res.groups.map(function (g) {
          var pct = maxBar ? Math.round((g.value / maxBar) * 100) : 0;
          return '<div class="bar-row"><span class="bar-lbl">' + esc(g.label) + '</span><span class="bar-track"><span class="bar-fill" style="width:' + pct + '%"></span></span>' +
            '<span class="bar-val">' + esc(chartValueFmt(def, g.value)) + "</span></div>";
        }).join("");
        return '<div class="chart-bars">' + bars + '</div><p class="result-note">Total: ' + esc(chartValueFmt(def, total)) + " · " + res.rows.length + " records</p>";
      }
      function chartCardHtml(search, layout) {
        var controls = "";
        if (layout) {
          var idx = layout.chartIds.indexOf(search.id);
          controls = '<span class="dash-card-ctl">' +
            '<button type="button" class="btn btn-small" data-dash-move="' + search.id + ':-1" aria-label="Move chart up"' + (idx <= 0 ? " disabled" : "") + '>↑</button>' +
            '<button type="button" class="btn btn-small" data-dash-move="' + search.id + ':1" aria-label="Move chart down"' + (idx < 0 || idx >= layout.chartIds.length - 1 ? " disabled" : "") + '>↓</button>' +
            '<button type="button" class="btn btn-small" data-dash-remove="' + search.id + '" aria-label="Remove chart from this dashboard">✕</button></span>';
        }
        return '<article class="dash-card"><header class="dash-card-head"><div><h3>' + esc(search.name) + '</h3>' +
          '<p class="result-note">' + esc(dbLabelFor(search.def.dbKey)) + " · " + esc(search.def.chartType || "bar") + " chart</p></div>" + controls + "</header>" +
          chartHtml(search) + "</article>";
      }
      function renderDashboardsPage() {
        var layout = dashLayoutById(state.dashLayout) || DASH_LAYOUTS[0];
        if (layout) state.dashLayout = layout.id;
        var tabs = DASH_LAYOUTS.map(function (l) {
          return '<button type="button" class="dash-tab' + (layout && l.id === layout.id ? " active" : "") + '" data-dash-tab="' + l.id + '">' + esc(l.name) + "</button>";
        }).join("");
        var widgets = "";
        if (layout) {
          widgets = layout.chartIds.map(function (id) {
            var s = savedSearchById(id);
            return s ? chartCardHtml(s, layout) : "";
          }).join("");
          if (!widgets) widgets = '<p class="result-note">This dashboard has no charts yet. Add one below.</p>';
        }
        var inLayout = layout ? layout.chartIds : [];
        var addOpts = SAVED_SEARCHES.filter(function (s) { return s.kind === "chart" && inLayout.indexOf(s.id) === -1; })
          .map(function (s) { return '<option value="' + s.id + '">' + esc(s.name) + " (" + esc(dbLabelFor(s.def.dbKey)) + ")</option>"; }).join("");
        var allCharts = SAVED_SEARCHES.filter(function (s) { return s.kind === "chart"; }).map(function (s) {
          return "<tr><td class=\"cell-main\">" + esc(s.name) + "</td><td>" + esc(dbLabelFor(s.def.dbKey)) + "</td><td>" + esc(s.def.chartType || "bar") +
            '</td><td><button type="button" class="btn btn-small" data-chart-del="' + s.id + '">Delete</button></td></tr>';
        }).join("");
        var dashRows = (SEED["reporting:dashboards"] ? SEED["reporting:dashboards"].rows : []).map(function (r) {
          return "<tr><td class=\"cell-main\">" + esc(cellText(r[1])) + "</td><td>" + esc(cellText(r[2])) + "</td><td>" + esc(String(r[3])) + "</td><td>" + esc(fmtDate(r[4])) + "</td></tr>";
        }).join("");
        $("pageInner").innerHTML =
          '<div class="dash-tabs" role="tablist" aria-label="Dashboards">' + tabs + "</div>" +
          (layout ? '<p class="result-note">Dashboard: <strong>' + esc(layout.name) + "</strong> · Owner " + esc(layout.owner) + '. Move charts with ↑ ↓, remove with ✕. The order saves.</p>' : "") +
          '<div class="dash-grid">' + widgets + "</div>" +
          '<section class="dash-builder"><h2>Add a chart to this dashboard</h2>' +
          (addOpts
            ? '<div class="builder-row"><label>Chart <select id="dashAddSel">' + addOpts + '</select></label>' +
              '<button type="button" class="btn btn-primary" id="dashAddBtn">Add chart</button></div>'
            : '<p class="result-note">Every saved chart is already on this dashboard. Build a new one below.</p>') +
          '<h2>Chart builder</h2><p class="result-note">A chart is a saved search: pick a database, group the records by a column, and pick a metric. It renders from live data, so it stays current as records change.</p>' +
          '<div class="builder-grid">' +
          '<label>Chart name<input id="cbName" type="text" placeholder="e.g. Deals by owner"></label>' +
          '<label>Database<select id="cbDb">' + allDatabases().map(function (d) { return '<option value="' + d.dbKey + '">' + esc(d.module + " · " + d.label) + "</option>"; }).join("") + "</select></label>" +
          '<label>Group by<select id="cbGroup"></select></label>' +
          '<label>Metric<select id="cbMetric"></select></label>' +
          '<label>Chart type<select id="cbType"><option value="bar">Bar</option><option value="line">Line</option><option value="pie">Pie</option><option value="table">Table</option></select></label>' +
          '<label>Filter column (optional)<select id="cbFilterCol"><option value="">No filter</option></select></label>' +
          '<label>Filter is<select id="cbFilterOp"><option value="is">is</option><option value="is_not">is not</option><option value="contains">contains</option><option value="before">is before</option><option value="after">is after</option></select></label>' +
          '<label>Filter value<input id="cbFilterVal" type="text" placeholder="e.g. Won"></label>' +
          "</div>" +
          '<button type="button" class="btn btn-primary" id="cbSave">Save chart and add to this dashboard</button></section>' +
          '<section class="dash-lists"><h2>All charts</h2><div class="table-wrap"><table class="db"><thead><tr><th>Chart</th><th>Database</th><th>Type</th><th></th></tr></thead><tbody>' + allCharts + '</tbody></table></div>' +
          '<h2>Dashboard records</h2><div class="table-wrap"><table class="db"><thead><tr><th>Dashboard</th><th>Owner</th><th>Views this month</th><th>Updated</th></tr></thead><tbody>' + dashRows + '</tbody></table></div></section>';
        /* ---- Bindings ---- */
        Array.prototype.forEach.call(document.querySelectorAll("[data-dash-tab]"), function (b) {
          b.addEventListener("click", function () { state.dashLayout = b.getAttribute("data-dash-tab"); renderPage(); });
        });
        Array.prototype.forEach.call(document.querySelectorAll("[data-dash-move]"), function (b) {
          b.addEventListener("click", function () {
            if (!layout) return;
            var parts = b.getAttribute("data-dash-move").split(":");
            var id = parts[0], dir = Number(parts[1]);
            var i = layout.chartIds.indexOf(id);
            var j = i + dir;
            if (i < 0 || j < 0 || j >= layout.chartIds.length) return;
            layout.chartIds.splice(i, 1);
            layout.chartIds.splice(j, 0, id);
            api.saveLayout(layout);
            renderPage();
            toast("Chart order saved.");
          });
        });
        Array.prototype.forEach.call(document.querySelectorAll("[data-dash-remove]"), function (b) {
          b.addEventListener("click", function () {
            if (!layout) return;
            layout.chartIds = layout.chartIds.filter(function (x) { return x !== b.getAttribute("data-dash-remove"); });
            api.saveLayout(layout);
            renderPage();
            toast("Chart removed from this dashboard.");
          });
        });
        var addBtn = $("dashAddBtn");
        if (addBtn) addBtn.addEventListener("click", function () {
          if (!layout) return;
          var id = $("dashAddSel").value;
          if (layout.chartIds.indexOf(id) === -1) {
            layout.chartIds.push(id);
            api.saveLayout(layout);
            renderPage();
            toast("Chart added to this dashboard.");
          }
        });
        Array.prototype.forEach.call(document.querySelectorAll("[data-chart-del]"), function (b) {
          b.addEventListener("click", function () {
            var id = b.getAttribute("data-chart-del");
            SAVED_SEARCHES = SAVED_SEARCHES.filter(function (s) { return s.id !== id; });
            DASH_LAYOUTS.forEach(function (l) { l.chartIds = l.chartIds.filter(function (x) { return x !== id; }); });
            api.deleteSearch(id);
            renderPage();
            toast("Chart deleted.");
          });
        });
        function syncChartBuilder() {
          var dbKey = $("cbDb").value;
          var schema = schemaFor(dbKey);
          var groupable = schema.filter(function (c) { return ["status", "select", "tags", "person", "text", "title"].indexOf(c.type) !== -1; });
          $("cbGroup").innerHTML = groupable.map(function (c) { return '<option value="' + c.id + '">' + esc(c.label) + "</option>"; }).join("");
          var metricOpts = '<option value="count">Count of records</option>' + schema.filter(function (c) { return c.type === "money" || c.type === "number"; })
            .map(function (c) { return '<option value="sum:' + c.id + '">Sum of ' + esc(c.label) + "</option>"; }).join("");
          $("cbMetric").innerHTML = metricOpts;
          $("cbFilterCol").innerHTML = '<option value="">No filter</option>' + schema.map(function (c) { return '<option value="' + c.id + '">' + esc(c.label) + "</option>"; }).join("");
        }
        var cbDb = $("cbDb");
        if (cbDb) { cbDb.value = "crm:deals"; syncChartBuilder(); cbDb.addEventListener("change", syncChartBuilder); }
        var cbSave = $("cbSave");
        if (cbSave) cbSave.addEventListener("click", function () {
          var name = $("cbName").value.trim();
          if (!name) { toast("Give the chart a name first."); return; }
          if (!layout) { toast("Pick a dashboard first."); return; }
          var def = { dbKey: $("cbDb").value, filters: [], groupBy: $("cbGroup").value, metric: $("cbMetric").value, chartType: $("cbType").value };
          if ($("cbFilterCol").value && $("cbFilterVal").value.trim()) {
            def.filters.push({ colId: $("cbFilterCol").value, op: $("cbFilterOp").value, value: $("cbFilterVal").value.trim() });
          }
          api.saveSearch({ kind: "chart", name: name, def: def, schedule: "None" }).then(function (json) {
            if (!json || !json.id) return;
            SAVED_SEARCHES.push({ id: json.id, kind: "chart", name: name, def: def, schedule: "None", lastRun: null });
            layout.chartIds.push(json.id);
            api.saveLayout(layout);
            renderPage();
            toast("Chart \u201C" + name + "\u201D saved and added to " + layout.name + ".");
          });
        });
      }
      function renderReportsPage() {
        var reports = SAVED_SEARCHES.filter(function (s) { return s.kind === "report"; });
        var cards = reports.map(function (rep) {
          var run = REPORT_RUNS[rep.id];
          var tableHtml = "";
          if (run) {
            var head = run.cols.map(function (c) { return "<th>" + esc(c.label) + "</th>"; }).join("");
            var body = run.rows.map(function (it) {
              return "<tr>" + run.cols.map(function (c) {
                var v = it.vals[c.id];
                return "<td" + (c.id === run.cols[0].id ? ' class="cell-main"' : "") + ">" +
                  (c.type === "money" ? esc(moneyFmt(numOf(it.raws[c.id]) || 0, colFormat(c))) :
                    c.type === "date" ? esc(fmtDate(String(v || ""))) : esc(String(v == null ? "" : v))) + "</td>";
              }).join("") + "</tr>";
            }).join("");
            var sums = Object.keys(run.moneyTotals || {}).map(function (cid) {
              var col = colById(rep.def.dbKey, cid);
              return esc(col ? col.label : cid) + ": " + esc(moneyFmt(run.moneyTotals[cid], col ? colFormat(col) : null));
            }).join(" · ");
            tableHtml = '<div class="table-wrap"><table class="db"><thead><tr>' + head + '</tr></thead><tbody>' + body + "</tbody></table></div>" +
              '<div class="table-footer"><span class="tf-count">' + run.rows.length + " record" + (run.rows.length === 1 ? "" : "s") + "</span>" +
              (sums ? '<span class="tf-sums">' + sums + "</span>" : "") + "</div>";
            if (!run.rows.length) tableHtml = '<p class="result-note">This report returns no rows right now. That is the live answer, not an error: nothing matches its saved search.</p>';
          }
          return '<article class="report-card"><header class="report-head"><div><h3>' + esc(rep.name) + '</h3>' +
            '<p class="result-note">' + esc(dbLabelFor(rep.def.dbKey)) + (rep.def.groupBy ? " · grouped by " + esc((colById(rep.def.dbKey, rep.def.groupBy) || {}).label || rep.def.groupBy) : "") + "</p></div>" +
            '<span class="report-actions"><button type="button" class="btn btn-primary" data-report-run="' + rep.id + '">Run</button>' +
            '<button type="button" class="btn" data-report-csv="' + rep.id + '">Download CSV</button></span></header>' +
            '<p class="report-meta">Schedule: <select data-report-schedule="' + rep.id + '" aria-label="Schedule for ' + esc(rep.name) + '">' +
            ["None", "Daily", "Weekly", "Monthly"].map(function (o) { return '<option value="' + o + '"' + (rep.schedule === o ? " selected" : "") + ">" + o + "</option>"; }).join("") +
            '</select> · Last run: <strong>' + (rep.lastRun ? esc(fmtDate(rep.lastRun, "long")) : "Never") + "</strong></p>" +
            tableHtml + "</article>";
        }).join("");
        $("pageInner").innerHTML =
          '<p class="result-note">Reports are runnable, exportable, scheduled tabular detail, built on the same saved searches as dashboard charts. Run one to see its live table; the Last run date updates when it runs.</p>' +
          cards +
          '<p class="result-note">Audit and compliance reporting lives separately under Users / Audit reports (module 68) and is not part of this list.</p>';
        Array.prototype.forEach.call(document.querySelectorAll("[data-report-run]"), function (b) {
          b.addEventListener("click", function () {
            var rep = savedSearchById(b.getAttribute("data-report-run"));
            if (!rep) return;
            var res = runSavedSearchClient(rep.def);
            if (!res) { toast("That report points at a database that no longer exists."); return; }
            REPORT_RUNS[rep.id] = res;
            renderPage();
            api.runReport(rep.id).then(function (json) {
              if (json && json.lastRun) { rep.lastRun = json.lastRun; renderPage(); }
            });
          });
        });
        Array.prototype.forEach.call(document.querySelectorAll("[data-report-csv]"), function (b) {
          b.addEventListener("click", function () {
            var id = b.getAttribute("data-report-csv");
            downloadFile("/api/saved-searches?format=csv&id=" + encodeURIComponent(id), "actus-report-" + id + ".csv");
          });
        });
        Array.prototype.forEach.call(document.querySelectorAll("[data-report-schedule]"), function (sel) {
          sel.addEventListener("change", function () {
            var rep = savedSearchById(sel.getAttribute("data-report-schedule"));
            if (!rep) return;
            rep.schedule = sel.value;
            api.saveSearch({ id: rep.id, kind: "report", name: rep.name, def: rep.def, schedule: rep.schedule });
            toast("Schedule for \u201C" + rep.name + "\u201D set to " + rep.schedule + ".");
          });
        });
      }
      /* My Day (feature f69): a per-person daily list. Tasks assigned to
         the person, process steps from the roles they hold, due/ready and
         overdue items, plus their meetings. The person is the signed-in
         user; the switcher above the list picks anyone else, and
         switching asks for that person's password (see
         switchUserFlow). ENTITY FILTERING: every source
         below is filtered to the active entity before the person/role
         filter runs. Tasks and workflows carry an Entity column and go
         through seedRowVisible; deals already went through
         crmRecordVisible; meetings carry no Entity column and are
         treated as Entity 1. In Entity 2 the BPIC lists are added
         (out.bpic): open outreach tasks, diagnostics in flight (Entity 2
         deals whose diagStage is booked, delivered, proposed, or active),
         and open issues. In Entity 5 the MBP lists are added
         (out.mbp): content due today, orders to fulfill, and recent
         orders; sample orders (Status "Sample") never appear. Every section count is the length
         of the filtered list it renders, so the counts are the
         entity-visible totals by construction. */
      function myDayItems(person, role) {
        var tasks = SEED["projects:tasks"] ? SEED["projects:tasks"].rows : [];
        var flows = SEED["workflows:workflows"] ? SEED["workflows:workflows"].rows : [];
        var meets = SEED["meetings:meetings"] ? SEED["meetings:meetings"].rows : [];
        var isDone = function (v) { return ["Done", "Complete", "Completed", "Closed"].indexOf(String(v)) !== -1; };
        var out = { overdue: [], today: [], upcoming: [], roles: [], meetingsToday: [], meetingsSoon: [], bpic: { outreach: [], pipeline: [], issues: [] }, mbp: { content: [], fulfill: [], recent: [] } };
        /* Column position (into SEED cols) for a label, or -1: every
           column below is read by label, not position, so a column
           reorder does not silently read the wrong cell. A -1 skips
           that database's list below instead of reading the row id. */
        function colIdx(dbKey, label) {
          var sd = SEED[dbKey];
          if (!sd) return -1;
          for (var i = 0; i < sd.cols.length; i++) if (sd.cols[i][0] === label) return i;
          return -1;
        }
        var soon = isoAdd(TODAY, 7);
        /* Core tables by label (audit item 15): tasks, workflows and
           meetings used to read cells by fixed position, so a column
           reorder showed the wrong owner, role, date or status. Same
           rule as the BPIC/MBP lists below. */
        var tkTitle = colIdx("projects:tasks", "Task");
        var tkStatus = colIdx("projects:tasks", "Status");
        var tkDue = colIdx("projects:tasks", "Due");
        var tkOwner = colIdx("projects:tasks", "Assigned to");
        if (tkTitle !== -1 && tkStatus !== -1 && tkDue !== -1 && tkOwner !== -1) {
          tasks.forEach(function (r) {
            /* MULTI-ENTITY: tasks carry an Entity column; a task from
               the other entity never reaches this person's day. */
            if (!seedRowVisible("projects:tasks", r)) return;
            if (String(r[tkOwner + 1] || "") !== person) return;
            var item = { kind: "Task", title: cellText(r[tkTitle + 1]), status: String(r[tkStatus + 1] || ""), due: String(r[tkDue + 1] || ""), open: "seed:projects:tasks:" + r[0] };
            if (!isDone(item.status) && item.due && item.due < TODAY) out.overdue.push(item);
            else if (item.due === TODAY) out.today.push(item);
            else if (item.due && item.due > TODAY && item.due <= soon) out.upcoming.push(item);
          });
        }
        var wfTitle = colIdx("workflows:workflows", "Workflow");
        var wfTrigger = colIdx("workflows:workflows", "Trigger");
        var wfStatus = colIdx("workflows:workflows", "Status");
        var wfDue = colIdx("workflows:workflows", "Due");
        var wfRole = colIdx("workflows:workflows", "Role");
        if (wfTitle !== -1 && wfTrigger !== -1 && wfStatus !== -1 && wfDue !== -1 && wfRole !== -1) {
          flows.forEach(function (r) {
            /* MULTI-ENTITY: workflows carry an Entity column, like tasks. */
            if (!seedRowVisible("workflows:workflows", r)) return;
            if (String(r[wfRole + 1] || "") !== role) return;
            var item = { kind: "Workflow", title: cellText(r[wfTitle + 1]) + " (" + cellText(r[wfTrigger + 1]) + ")", status: String(r[wfStatus + 1] || ""), due: String(r[wfDue + 1] || ""), open: "seed:workflows:workflows:" + r[0] };
            if (item.status === "Active") out.roles.push(item);
            if (item.status === "Active" && item.due && item.due < TODAY) out.overdue.push(item);
            else if (item.status === "Active" && item.due === TODAY) out.today.push(item);
            else if (item.status === "Active" && item.due && item.due > TODAY && item.due <= soon) out.upcoming.push(item);
          });
        }
        DBS.deals.records.forEach(function (rec) {
          /* MULTI-ENTITY (Part 3): My Day shows the active entity's
             deals, like the Deals list does. */
          if (!crmRecordVisible("deals", rec)) return;
          var owner = OWNERS[rec.owner] ? OWNERS[rec.owner].name : "";
          if (owner !== person) return;
          if (["Won", "Lost"].indexOf(rec.stage) !== -1) return;
          var item = { kind: "Deal follow up", title: rec.name + " (" + rec.company + ")", status: rec.stage, due: String(rec.next || ""), open: "crm:deals:" + rec.id };
          if (item.due && item.due < TODAY) out.overdue.push(item);
          else if (item.due === TODAY) out.today.push(item);
          else if (item.due && item.due > TODAY && item.due <= soon) out.upcoming.push(item);
        });
        var mtTitle = colIdx("meetings:meetings", "Meeting");
        var mtDate = colIdx("meetings:meetings", "Date");
        var mtAttendees = colIdx("meetings:meetings", "Attendees");
        var mtStatus = colIdx("meetings:meetings", "Status");
        if (mtTitle !== -1 && mtDate !== -1 && mtAttendees !== -1 && mtStatus !== -1) {
          meets.forEach(function (r) {
            /* MULTI-ENTITY: meetings carry no Entity column, so
               seedRowVisible cannot attribute them per row: they are
               Entity 1 sample data and stay in Entity 1. If an Entity
               column is ever added, isEntityScopedDb turns true and
               the seedRowVisible check below takes over. */
            if (!seedRowVisible("meetings:meetings", r)) return;
            if (!isEntityScopedDb("meetings:meetings") && state.activeEntity !== "Entity 1") return;
            var attendees = String(r[mtAttendees + 1] || "");
            if (attendees.indexOf(person) === -1) return;
            var item = { kind: "Meeting", title: cellText(r[mtTitle + 1]), status: String(r[mtStatus + 1] || ""), due: String(r[mtDate + 1] || ""), open: "seed:meetings:meetings:" + r[0] };
            if (item.due === TODAY) { out.today.push(item); out.meetingsToday.push(item); }
            else if (item.due && item.due < TODAY && item.status === "Scheduled") out.overdue.push(item);
            else if (item.due && item.due > TODAY && item.due <= soon) { out.upcoming.push(item); out.meetingsSoon.push(item); }
          });
        }
        /* BPIC (Entity 2): outreach, prospects, and issues carry no
           assignee and no due date in the seed, so they do not fit the
           overdue / today / upcoming buckets above; they get their own
           sections in renderMyDay, one row each, so each section count
           is the entity-visible total for that status. seedRowVisible
           is the same predicate the database lists use (bpic:* rows
           belong to Entity 2), so these lists are empty in Entity 1
           and Entity 1 work never leaks in here. */
        if (state.activeEntity === "Entity 2") {
          var otRows = SEED["bpic:outreach-tasks"] ? SEED["bpic:outreach-tasks"].rows : [];
          var otTask = colIdx("bpic:outreach-tasks", "Task");
          var otStatus = colIdx("bpic:outreach-tasks", "Status");
          var otDue = colIdx("bpic:outreach-tasks", "Due date");
          if (otTask !== -1 && otStatus !== -1 && otDue !== -1) {
            otRows.forEach(function (r) {
              if (!seedRowVisible("bpic:outreach-tasks", r)) return;
              if (String(r[otStatus + 1] || "") !== "To do") return;
              out.bpic.outreach.push({ kind: "Outreach", title: cellText(r[otTask + 1]), status: "To do", due: String(r[otDue + 1] || ""), open: "seed:bpic:outreach-tasks:" + r[0] });
            });
          }
          /* DIAGNOSTICS IN FLIGHT: reads the diagnostic pipeline's
             real state — Entity 2 deals (crm:deals) with a diagStage
             in one of the in-flight stages. "Lead" is not in flight
             yet and "Done" is finished, so neither is listed. This
             replaced the 32cd41b proxy (bpic:companies Status New)
             once the pipeline landed. */
          var inFlight = ["Diagnostic booked", "Diagnostic delivered", "Support plan proposed", "Support plan active"];
          (DBS.deals ? DBS.deals.records : []).forEach(function (rec) {
            if (!crmRecordVisible("deals", rec)) return;
            var stage = bpicDiagStage(rec);
            if (inFlight.indexOf(stage) === -1) return;
            var name = String(rec.name || "Untitled diagnostic") + (rec.company ? " · " + String(rec.company) : "");
            out.bpic.pipeline.push({ kind: "Diagnostic", title: name, status: stage, due: String(rec.next || ""), open: "crm:deals:" + rec.id });
          });
          var isRows = SEED["bpic:issue-tracking"] ? SEED["bpic:issue-tracking"].rows : [];
          var isTitle = colIdx("bpic:issue-tracking", "Issue");
          var isStatus = colIdx("bpic:issue-tracking", "Status");
          if (isTitle !== -1 && isStatus !== -1) {
            isRows.forEach(function (r) {
              if (!seedRowVisible("bpic:issue-tracking", r)) return;
              var st = String(r[isStatus + 1] || "");
              if (st !== "Open" && st !== "In progress") return;
              var title = cellText(r[isTitle + 1]) || "Untitled issue";
              out.bpic.issues.push({ kind: "Issue", title: title, status: st, due: "", open: "seed:bpic:issue-tracking:" + r[0] });
            });
          }
        }
        /* MBP (Entity 5): content due today, orders to fulfill, and
           recent orders. Like the BPIC lists these carry no assignee,
           so they get their own sections in renderMyDay and are not
           filtered by the person picker. Sample orders (Status
           "Sample") are not real sales and never appear here. Columns
           are read by label via mbpColIdx, never by position; a -1
           skips that database's list, same as the BPIC lists above.
           "To fulfill" is any non-final fulfillment status: the seed
           value is "To fulfill", and any other status that is not a
           finished one (Fulfilled, Delivered, Complete, Done,
           Cancelled, Refunded, Shipped) counts as still to fulfill. */
        if (state.activeEntity === "Entity 5") {
          var mbpFulfillFinal = ["Fulfilled", "Delivered", "Complete", "Completed", "Done", "Cancelled", "Refunded", "Shipped"];
          var ctRows = SEED["mbp:content"] ? SEED["mbp:content"].rows : [];
          var ctDate = mbpColIdx("mbp:content", "Post date");
          var ctStatus = mbpColIdx("mbp:content", "Status");
          if (ctDate !== -1 && ctStatus !== -1) {
            ctRows.forEach(function (r) {
              if (!seedRowVisible("mbp:content", r)) return;
              if (String(r[ctStatus + 1] || "") !== "Planned") return;
              if (String(r[ctDate + 1] || "") !== TODAY) return;
              out.mbp.content.push({ kind: "Content", title: mbpTitleCell("mbp:content", r, ["Post", "Title"]), status: "Planned", due: TODAY, open: "seed:mbp:content:" + r[0] });
            });
          }
          var mbpOrdRows = SEED["mbp:orders"] ? SEED["mbp:orders"].rows : [];
          var orStatus = mbpColIdx("mbp:orders", "Status");
          var orFulfill = mbpColIdx("mbp:orders", "Fulfillment status");
          var orDate = mbpColIdx("mbp:orders", "Order date");
          if (orStatus !== -1 && orFulfill !== -1) {
            mbpOrdRows.forEach(function (r) {
              if (!seedRowVisible("mbp:orders", r)) return;
              if (String(r[orStatus + 1] || "") === "Sample") return;
              var fs = String(r[orFulfill + 1] || "");
              if (!fs || mbpFulfillFinal.indexOf(fs) !== -1) return;
              out.mbp.fulfill.push({ kind: "Order to fulfill", title: mbpTitleCell("mbp:orders", r, ["Order", "Customer", "Plan"]), status: fs, due: orDate !== -1 ? String(r[orDate + 1] || "") : "", open: "seed:mbp:orders:" + r[0] });
            });
          }
          if (orStatus !== -1 && orDate !== -1) {
            var mbpRecent = mbpOrdRows.filter(function (r) {
              if (!seedRowVisible("mbp:orders", r)) return false;
              return String(r[orStatus + 1] || "") !== "Sample";
            }).sort(function (a, b) { return String(b[orDate + 1] || "").localeCompare(String(a[orDate + 1] || "")); }).slice(0, 5);
            mbpRecent.forEach(function (r) {
              out.mbp.recent.push({ kind: "Order", title: mbpTitleCell("mbp:orders", r, ["Order", "Customer", "Plan"]), status: String(r[orStatus + 1] || ""), due: String(r[orDate + 1] || ""), open: "seed:mbp:orders:" + r[0] });
            });
          }
        }
        var byDue = function (a, b) { return String(a.due).localeCompare(String(b.due)); };
        out.overdue.sort(byDue); out.today.sort(byDue); out.upcoming.sort(byDue);
        return out;
      }
      function myDaySection(title, items, emptyNote) {
        if (!items.length) return '<section class="myday-sec"><h2>' + esc(title) + ' <span class="count">0</span></h2><p class="result-note">' + esc(emptyNote) + "</p></section>";
        var rows = items.map(function (it) {
          return '<button type="button" class="myday-row" data-myday-open="' + esc(it.open) + '">' +
            '<span class="myday-kind">' + esc(it.kind) + '</span><span class="myday-title">' + esc(it.title) + "</span>" +
            (it.due ? '<span class="myday-due">' + esc(fmtDate(it.due)) + "</span>" : "") +
            (it.status ? chipFor(null, it.status) : "") + "</button>";
        }).join("");
        return '<section class="myday-sec"><h2>' + esc(title) + ' <span class="count">' + items.length + "</span></h2>" + rows + "</section>";
      }
      function renderMyDay() {
        var person = effectiveUserName();
        var role = currentUserRole(person);
        var items = myDayItems(person, role);
        var isBpic = state.activeEntity === "Entity 2";
        var isMbp = state.activeEntity === "Entity 5";
        var headNote = isBpic
          ? "BPIC work for Business Process Improvement Consultant: outreach, diagnostics in flight, and open issues."
          : isMbp
            ? "Murphy Bed Plans work: content due today, orders to fulfill, and recent orders."
            : "Process steps come from the workflows for your role (" + esc(role || "no role") + ").";
        var personOpts = usersList().map(function (u) {
          return '<option value="' + esc(u[1]) + '"' + (u[1] === person ? " selected" : "") + ">" + esc(u[1]) + " (" + esc(u[2]) + ")</option>";
        }).join("");
        $("pageInner").innerHTML =
          '<div class="myday-head"><div><h2>My Day</h2><p class="result-note">' + esc(fmtDate(TODAY, "long")) + " · " + headNote + "</p></div>" +
          '<label class="myday-person">Showing <select id="myDayPerson">' + personOpts + "</select></label></div>" +
          myDaySection("Overdue", items.overdue, "Nothing overdue. Nice.") +
          myDaySection("Due today", items.today, "Nothing due today.") +
          myDaySection("Coming up this week", items.upcoming, "Nothing coming up this week.") +
          myDaySection("Process steps for your role", items.roles, "No active workflows for this role.") +
          (isBpic
            ? myDaySection("Outreach tasks to do", items.bpic.outreach, "No open outreach tasks.") +
              myDaySection("Diagnostics in flight", items.bpic.pipeline, "No diagnostics in flight.") +
              myDaySection("Open issues", items.bpic.issues, "No open issues.") +
              '<p class="result-note">BPIC outreach and issues carry no assignee, and diagnostics show for the whole business, so these sections are not filtered by the person picked above.</p>'
            : "") +
          (isMbp
            ? myDaySection("Content due today", items.mbp.content, "No content due today.") +
              myDaySection("Orders to fulfill", items.mbp.fulfill, "No orders to fulfill.") +
              myDaySection("Recent orders", items.mbp.recent, "No recent orders.") +
              '<p class="result-note">Murphy Bed Plans content and orders carry no assignee, so these sections are not filtered by the person picked above.</p>'
            : "") +
          '<p class="result-note">You are signed in as ' + esc(person) + '. Pick a different person above to see their day; switching asks for that person\u2019s password.</p>';
        var sel = $("myDayPerson");
        if (sel) sel.addEventListener("change", function () {
          var target = sel.value;
          sel.value = person; /* the picker shows the current person again until a switch succeeds */
          if (target && target !== person) switchUserFlow(target);
        });
        Array.prototype.forEach.call(document.querySelectorAll("[data-myday-open]"), function (b) {
          b.addEventListener("click", function () {
            var parts = b.getAttribute("data-myday-open").split(":");
            if (parts[0] === "crm") openRecordIn(parts[1], parts[2]);
            /* A My Day workflow item opens the full-page builder, not
               the record side panel (Stream 3). */
            else if (parts[1] === "workflows" && parts[2] === "workflows") openWorkflow(parts[3]);
            else openSeedRecord(parts[1], parts[2], parts[3]);
          });
        });
      }
      /* CSV export and import (item 4), shown above the
         databases:data-import-and-export table. Export downloads any
         database as CSV; import reads a CSV file, maps its columns, and
         appends rows. CRM databases are export-only. */
      function parseCsvLine(line) {
        var out = [], cur = "", quoted = false;
        for (var i = 0; i < line.length; i++) {
          var ch = line[i];
          if (quoted) {
            if (ch === '"') { if (line[i + 1] === '"') { cur += '"'; i++; } else quoted = false; }
            else cur += ch;
          } else if (ch === '"') quoted = true;
          else if (ch === ",") { out.push(cur); cur = ""; }
          else cur += ch;
        }
        out.push(cur);
        return out;
      }
      /* Download a server file without leaving the app: a plain navigation
         (location.assign, or an <a href>) to a route that answers 404
         unmounts the whole workspace, top bar included, and a reload on
         the error page never brings it back. Fetch first; only start the
         download when the server actually answered with the file, and
         show a toast instead of navigating anywhere when it did not. */
      function downloadFile(url, fallbackName) {
        return fetch(url)
          .then(function (res) {
            if (!res.ok) throw new Error("Export failed (" + res.status + ").");
            var disp = res.headers.get("Content-Disposition") || "";
            var m = /filename="([^"]+)"/.exec(disp);
            return res.blob().then(function (blob) { return { blob: blob, name: m ? m[1] : fallbackName }; });
          })
          .then(function (got) {
            var href = URL.createObjectURL(got.blob);
            var a = document.createElement("a");
            a.href = href; a.download = got.name;
            document.body.appendChild(a); a.click(); a.remove();
            setTimeout(function () { URL.revokeObjectURL(href); }, 1000);
          })
          .catch(function (err) { toast(err && err.message ? err.message : "Export failed. Try again."); });
      }
      function exportImportHtml() {
        var seedDbs = allDatabases().filter(function (d) { return d.dbKey.indexOf("crm:") !== 0; });
        var opts = allDatabases().map(function (d) { return '<option value="' + d.dbKey + '">' + esc(d.module + " · " + d.label) + "</option>"; }).join("");
        var impOpts = seedDbs.map(function (d) { return '<option value="' + d.dbKey + '">' + esc(d.module + " · " + d.label) + "</option>"; }).join("");
        return '<section class="exp-panel"><h2>Exports and imports</h2>' +
          '<div class="exp-cols"><div><h3>Export a database</h3><p class="result-note">Downloads the whole database as a CSV file, with linked records shown by name.</p>' +
          '<div class="builder-row"><label>Database <select id="expDb">' + opts + '</select></label>' +
          '<button type="button" class="btn btn-primary" id="expDownload">Download CSV</button></div></div>' +
          '<div><h3>Import a CSV file</h3><p class="result-note">Pick a database, choose a CSV file, map its columns, preview what will happen, then import. Rows are appended with fresh ids, duplicates and invalid rows are skipped, and the import is logged below.</p>' +
          '<div class="builder-row"><label>Into database <select id="impDb">' + impOpts + '</select></label>' +
          '<label>CSV file <input id="impFile" type="file" accept=".csv,text/csv"></label></div>' +
          '<div id="impMapping"></div>' +
          '<div id="impPreview"></div>' +
          '<button type="button" class="btn btn-primary" id="impImport" disabled>Preview import</button></div></div></section>';
      }
      function bindExportImport() {
        var dl = $("expDownload");
        if (dl) dl.addEventListener("click", function () {
          var key = $("expDb").value;
          downloadFile("/api/csv?dbKey=" + encodeURIComponent(key), "actus-" + key.replace(/[^a-z0-9]+/gi, "-") + ".csv");
        });
        var fileInput = $("impFile");
        var impState = { text: "", header: [] };
        if (fileInput) fileInput.addEventListener("change", function () {
          var file = fileInput.files && fileInput.files[0];
          if (!file) return;
          var reader = new FileReader();
          reader.onload = function () {
            impState.text = String(reader.result || "");
            var firstLine = impState.text.split(/\r?\n/)[0] || "";
            impState.header = parseCsvLine(firstLine);
            var schema = schemaFor($("impDb").value);
            var rows = impState.header.map(function (h) {
              var match = schema.filter(function (c) { return c.label.toLowerCase() === h.trim().toLowerCase(); })[0];
              var opts = '<option value="">Skip this column</option>' + schema.map(function (c) {
                return '<option value="' + c.id + '"' + (match && match.id === c.id ? " selected" : "") + ">" + esc(c.label) + "</option>";
              }).join("");
              return '<div class="builder-row"><label>' + esc(h) + ' <select data-imp-map="' + esc(h) + '">' + opts + "</select></label></div>";
            }).join("");
            $("impMapping").innerHTML = "<h3>Map the columns</h3>" + rows;
            $("impImport").disabled = false;
          };
          reader.readAsText(file);
        });
        var impDb = $("impDb");
        if (impDb) impDb.addEventListener("change", function () { $("impMapping").innerHTML = ""; var pv = $("impPreview"); if (pv) pv.innerHTML = ""; $("impImport").disabled = true; if (fileInput) fileInput.value = ""; });
        var impBtn = $("impImport");
        if (impBtn) impBtn.addEventListener("click", function () {
          var mapping = {};
          Array.prototype.forEach.call(document.querySelectorAll("[data-imp-map]"), function (sel) {
            if (sel.value) mapping[sel.getAttribute("data-imp-map")] = sel.value;
          });
          var pv = $("impPreview");
          if (pv) pv.innerHTML = "<p class=\"result-note\">Checking the file…</p>";
          fetch("/api/csv/preview", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ dbKey: $("impDb").value, csv: impState.text, mapping: mapping }) })
            .then(function (res) { return res.json().then(function (json) { return { res: res, json: json }; }); })
            .then(function (got) {
              var json = got.json;
              if (!got.res.ok || !json || typeof json.createCount !== "number") {
                if (pv) pv.innerHTML = "";
                toast("Preview failed: " + ((json && json.error) || "unknown error"));
                return;
              }
              var errs = [];
              (json.rows || []).forEach(function (r) {
                (r.errors || []).forEach(function (e) {
                  if (errs.length < 10) errs.push("Line " + e.line + ", " + e.field + ": " + e.value + " " + e.message);
                });
              });
              var html = "<h3>Preview</h3><p class=\"result-note\">" +
                json.createCount + " row" + (json.createCount === 1 ? "" : "s") + " will be created" +
                (json.duplicateCount ? ", " + json.duplicateCount + " duplicate" + (json.duplicateCount === 1 ? "" : "s") + " skipped (matched on " + esc(json.keyColumn || "first column") + ")" : "") +
                (json.invalidCount ? ", " + json.invalidCount + " invalid row" + (json.invalidCount === 1 ? "" : "s") + " skipped" : "") +
                (json.skippedBlank ? ", " + json.skippedBlank + " blank line" + (json.skippedBlank === 1 ? "" : "s") + " skipped" : "") +
                ".</p>";
              if (errs.length) {
                html += "<p class=\"result-note\">Fix these rows in the file to import them:</p><ul>" +
                  errs.map(function (e) { return "<li>" + esc(e) + "</li>"; }).join("") + "</ul>";
              }
              if (json.valid) {
                html += "<button type=\"button\" class=\"btn btn-primary\" id=\"impConfirm\">Confirm import (" + json.createCount + " row" + (json.createCount === 1 ? "" : "s") + ")</button>";
              } else {
                html += "<p class=\"result-note\">Nothing new to import. Fix the file or pick different rows.</p>";
              }
              if (pv) pv.innerHTML = html;
              var confirmBtn = $("impConfirm");
              if (confirmBtn) confirmBtn.addEventListener("click", function () {
                confirmBtn.disabled = true;
                fetch("/api/csv", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ dbKey: $("impDb").value, csv: impState.text, mapping: mapping }) })
                  .then(function (res) { return res.json(); })
                  .then(function (done) {
                    if (done && done.ok) {
                      var note = "Imported " + done.imported + " record" + (done.imported === 1 ? "" : "s");
                      if (done.duplicates) note += ", " + done.duplicates + " duplicate" + (done.duplicates === 1 ? "" : "s") + " skipped";
                      if (done.invalid) note += ", " + done.invalid + " invalid row" + (done.invalid === 1 ? "" : "s") + " skipped";
                      toast(note + ". Reloading to show them.");
                      setTimeout(function () { window.location.reload(); }, 900);
                    } else toast("Import failed: " + ((done && done.error) || "unknown error"));
                  })
                  .catch(function () { toast("Import failed. Check the file and try again."); });
              });
            })
            .catch(function () { if (pv) pv.innerHTML = ""; toast("Preview failed. Check the file and try again."); });
        });
      }
      /* ================= Utility pages (Account, Settings, Help, What's new) =================
         Plain pages, not databases: they render straight into #pageInner
         and open with openUtilityPage(). Every link on them is real:
         Settings links to the settings pages that already exist, Help
         explains the app, What's new lists what this build shipped. */
      function versionString() {
        if (!VERSION || !VERSION.version) return "v0.1.0 · dev build";
        var date = "";
        if (VERSION.buildDate) {
          date = new Date(VERSION.buildDate + "T00:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
        }
        return "v" + VERSION.version + (date ? " · " + date : "") + (VERSION.commit ? " · " + VERSION.commit : "");
      }
      function utilityHead(icon, title, sub) {
        return '<div class="page-head"><span class="page-icon">' + (ICONS[icon] || ICONS.table) + '</span><div><h1>' + esc(title) + '</h1>' +
          '<p class="page-sub">' + sub + "</p></div></div>";
      }
      function snapRailCollapsed() {
        /* Same snap-back as the module rail click: back to icons right
           away, re-armed on mouseleave (see the Global events section). */
        var rail = $("sidebar");
        rail.classList.add("force-collapsed");
        if (document.activeElement && rail.contains(document.activeElement)) document.activeElement.blur();
      }
      function openUtilityPage(page) {
        state.notFound = null; state.mapId = null; state.workflowId = null; state.websitePageId = null; state.page = page;
        closeSidebarMobile(); renderPage();
        snapRailCollapsed();
      }
      function goToSub(moduleId, key) {
        state.notFound = null; state.page = null; PROPS_OPEN = {};
        state.module = moduleId; state.selected = moduleId; state.sub = key; state.mapId = null; state.workflowId = null; state.websitePageId = null;
        state.query = ""; state.groupFilter = "all";
        closeSidebarMobile(); renderPage();
        snapRailCollapsed();
      }
      function renderUtilityPage() {
        if (state.page === "account") { renderAccountPage(); return; }
        if (state.page === "settings") { renderSettingsPage(); return; }
        if (state.page === "modules") { renderModulesPage(); return; }
        if (state.page === "help") { renderHelpPage(); return; }
        if (state.page === "whats-new") { renderWhatsNewPage(); return; }
        state.page = null; renderPage();
      }
      /* Account: who is signed in (from the session), which entities
         they can access, and the password-gated user switch. Switching
         the signed-in user here also switches the
         entity-access preview (the old top-bar "Viewing as" job). */
      /* Which Account tab is showing: "account" (the signed-in user and
         entities) or "customization" (feature f71). Kept outside state
         so a re-render after a toggle stays on the same tab. */
      var ACCOUNT_TAB = "account";
      function renderAccountPage() {
        if (ACCOUNT_TAB === "customization") { renderCustomizationTab(); return; }
        var name = currentUserName();
        var role = currentUserRole(name);
        var acc = entityAccessFor(name);
        var entRows = entityList().map(function (e) {
          var can = acc.allowed.indexOf(e.tag) !== -1;
          return "<tr><td>" + esc(e.tag) + "</td><td>" + esc(e.legalName) + "</td><td>" + (can ? "Can access" + (e.tag === acc.def ? " (default)" : "") : "No access") + "</td><td>" + (e.tag === state.activeEntity ? "Active now" : "") + "</td></tr>";
        }).join("");
        var userOpts = usersList().map(function (u) {
          return '<option value="' + esc(u[1]) + '"' + (u[1] === name ? " selected" : "") + ">" + esc(u[1]) + " (" + esc(u[2]) + ")</option>";
        }).join("");
        $("pageInner").innerHTML =
          utilityHead("target", "Account", "Who you are signed in as in this local app.") +
          accountTabsHtml("account") +
          '<div class="settings-list">' +
          '<section><h2 class="section-title">Signed in as</h2>' +
          '<p><strong>' + esc(name) + '</strong>' + (role ? " · " + esc(role) : "") + (AUTH_SESSION && AUTH_SESSION.email ? " · " + esc(AUTH_SESSION.email) : "") + '</p>' +
          '<p class="result-note">You signed in on this computer. Your sign-in stays active here until you sign out.</p>' +
          '<p><button type="button" class="btn" id="acctSignOutBtn">Sign out</button> <span class="result-note">Signing out returns to the sign-in screen.</span></p></section>' +
          '<section><h2 class="section-title">Entities you can access</h2>' +
          '<table class="report-table"><thead><tr><th>Entity</th><th>Legal name</th><th>Access</th><th></th></tr></thead><tbody>' + entRows + '</tbody></table></section>' +
          '<section><h2 class="section-title">Switch user</h2>' +
          '<p class="result-note">Switching to another person needs that person\u2019s password. A wrong password keeps you signed in as yourself.</p>' +
          '<label class="myday-person">Switch to <select id="acctUser">' + userOpts + '</select></label></section>' +
          '</div>';
        var signOutBtn = $("acctSignOutBtn");
        if (signOutBtn) signOutBtn.addEventListener("click", signOut);
        var sel = $("acctUser");
        if (sel) sel.addEventListener("change", function () {
          var target = sel.value;
          sel.value = name; /* the picker shows the signed-in user again until a switch succeeds */
          if (target && target !== name) switchUserFlow(target);
        });
        bindAccountTabs();
      }
      function accountTabsHtml(active) {
        return '<div class="acct-tabs" role="tablist" aria-label="Account pages">' +
          '<button type="button" class="acct-tab' + (active === "account" ? " active" : "") + '" role="tab" aria-selected="' + (active === "account" ? "true" : "false") + '" data-acct-tab="account">Account</button>' +
          '<button type="button" class="acct-tab' + (active === "customization" ? " active" : "") + '" role="tab" aria-selected="' + (active === "customization" ? "true" : "false") + '" data-acct-tab="customization">Customization</button>' +
          '</div>';
      }
      function bindAccountTabs() {
        Array.prototype.forEach.call($("pageInner").querySelectorAll("[data-acct-tab]"), function (btn) {
          btn.addEventListener("click", function () {
            ACCOUNT_TAB = btn.getAttribute("data-acct-tab");
            renderPage();
          });
        });
      }
      /* ================= Customization tab (feature f71) =================
         Every sidebar tab and sub-tab, each with an on/off toggle, for the
         signed-in user in the active entity. The list comes from
         customizationList, which is built from the same MODULES and
         SUBPAGES the sidebar renders from, so a sidebar restructure moves
         this list with it. A toggle writes users:sidebar-customization
         and re-renders, so the sidebar changes at once and the choice
         survives a reload. Switching entity (top bar) or local user
         (Account tab) switches which set of toggles applies. The Account
         item is listed but locked on: it holds these settings. */
      function renderCustomizationTab() {
        var name = effectiveUserName();
        var cur = entityList().filter(function (e) { return e.tag === state.activeEntity; })[0];
        var entLabel = cur ? cur.tag + " · " + cur.legalName : state.activeEntity;
        var list = customizationList();
        var total = 0, shown = 0;
        function effOn(group, sub) {
          return sidebarTabVisible(group.key) && sidebarTabVisible(sub.key) && sub.globalOn;
        }
        list.groups.forEach(function (g) {
          total += 1;
          if (sidebarTabVisible(g.key) && g.subs.some(function (s) { return s.globalOn && sidebarTabVisible(s.key); })) shown += 1;
          g.subs.forEach(function (s) { total += 1; if (effOn(g, s)) shown += 1; });
        });
        list.bottom.forEach(function (b) { total += 1; if (sidebarTabVisible(b.key)) shown += 1; });
        total += 1; shown += 1; /* Account: always shown. */
        var html = utilityHead("target", "Account", "Choose which sidebar tabs this user sees in this entity.") +
          accountTabsHtml("customization") +
          '<div class="settings-list">' +
          viewAsControlHtml() +
          '<p><strong>For ' + esc(name) + ' in ' + esc(entLabel) + '.</strong> ' + shown + " of " + total + ' tabs shown.</p>' +
          '<p class="result-note">Hide the tabs you do not use and the sidebar shrinks to what matters. These settings are per user and per entity: switch entity at the top and a different set of tabs applies. A module switched off in Settings, Modules stays hidden no matter what you pick here; this tab can only hide further, never reveal one. Reseeding restores every tab: the default is all on.' + (isPreviewing() ? " You are previewing as " + esc(name) + ": these toggles show that user's settings and are disabled until you exit the preview." : "") + "</p>" +
          '<p><button type="button" class="btn" id="customShowAll"' + (isPreviewing() ? " disabled" : "") + '>Show all tabs</button> <span class="result-note">Turn every tab back on for ' + esc(name) + ' in ' + esc(state.activeEntity) + '.</span></p>';
        list.groups.forEach(function (g) {
          if (!g.subs.length) return;
          var onSubs = g.subs.filter(function (s) { return sidebarTabVisible(s.key); }).length;
          var allGlobalOff = g.subs.every(function (s) { return !s.globalOn; });
          html += '<section><h2 class="section-title">' + esc(g.label) + " · " + onSubs + " of " + g.subs.length + ' on</h2>';
          html += '<div class="module-row"><div class="module-main">' +
            '<div class="module-name">' + esc(g.label) + ' (whole module)</div>' +
            '<div class="result-note">Hiding the module hides all of its tabs at once.</div>' +
            (allGlobalOff ? '<div class="result-note">Every page here is off in Settings, Modules, so this module is hidden regardless.</div>' : "") +
            '</div>' + toggleHtml(sidebarTabVisible(g.key), g.label + " module", 'data-custom-tab="' + g.key + '"', isPreviewing()) + '</div>';
          g.subs.forEach(function (s) {
            html += '<div class="module-row custom-sub-row"><div class="module-main">' +
              '<div class="module-name">' + esc(s.label) + '</div>' +
              (s.globalOn ? "" : '<div class="result-note">Hidden by Settings, Modules: its module is off there, so this switch has no effect until it is back on.</div>') +
              '</div>' + toggleHtml(sidebarTabVisible(s.key), s.label, 'data-custom-tab="' + s.key + '"', isPreviewing()) + '</div>';
          });
          html += '</section>';
        });
        html += '<section><h2 class="section-title">Sidebar bottom</h2>';
        list.bottom.forEach(function (b) {
          html += '<div class="module-row"><div class="module-main">' +
            '<div class="module-name">' + esc(b.label) + '</div>' +
            '</div>' + toggleHtml(sidebarTabVisible(b.key), b.label, 'data-custom-tab="' + b.key + '"', isPreviewing()) + '</div>';
        });
        html += '<div class="module-row"><div class="module-main">' +
          '<div class="module-name">Account</div>' +
          '<div class="result-note">Always shown: this page holds these settings.</div>' +
          '</div><span class="toggle-wrap"><span class="toggle-state">Always on</span></span></div>';
        html += '</section></div>';
        $("pageInner").innerHTML = html;
        bindAccountTabs();
        bindViewAsControl(); /* VIEW AS (f73) */
        Array.prototype.forEach.call($("pageInner").querySelectorAll(".toggle[data-custom-tab]"), function (btn) {
          btn.addEventListener("click", function () {
            var key = btn.getAttribute("data-custom-tab");
            var on = !sidebarTabVisible(key);
            setSidebarTabVisible(key, on);
            toast((on ? "Tab shown: " : "Tab hidden: ") + key + ".");
          });
        });
        var showAll = $("customShowAll");
        if (showAll) showAll.addEventListener("click", function () {
          if (isPreviewing()) { editBlockedToast(); return; }
          var sd = customizationDb();
          if (!sd) return;
          var cols = customizationCols();
          var changed = 0;
          sd.rows.forEach(function (row) {
            if (row[cols.user + 1] === name && row[cols.entity + 1] === state.activeEntity && row[cols.visible + 1] === "Off") {
              row[cols.visible + 1] = "On";
              api.saveSeedCell(SIDEBAR_CUSTOM_DB, row[0], cols.visible, "On");
              changed++;
            }
          });
          renderPage();
          toast(changed ? "All tabs shown again for " + name + " in " + state.activeEntity + "." : "Every tab was already on.");
        });
      }
      /* ORPHAN ENTITY TAGS (Dec 10, 2026): "Entity N" tags that still
         appear in seeded rows but have no entity row any more (the
         Entities table's per-record Delete removes the row, not the
         data). Only tags shaped like "Entity N" count: some databases
         reuse the Entity column for other values. The server sweeps the
         same tags (plus CRM, AI, SimpleFIN and visibility rows) when
         demo companies are removed; this is only the button state. */
      function orphanEntityTags() {
        var sd = SEED["users:entities"];
        var live = {};
        if (sd) sd.rows.forEach(function (r) { live[r[1]] = true; });
        var found = {};
        Object.keys(SEED).forEach(function (dbKey) {
          if (dbKey === "users:entities" || dbKey === "users:entity-access") return;
          var table = SEED[dbKey];
          if (!table || !table.cols || !table.rows) return;
          var entityIdx = -1;
          for (var i = 0; i < table.cols.length; i++) if (table.cols[i][0] === "Entity") { entityIdx = i; break; }
          if (entityIdx < 0) return;
          table.rows.forEach(function (r) {
            var v = String(r[entityIdx + 1] || "");
            if (/^Entity \d+$/.test(v) && !live[v]) found[v] = true;
          });
        });
        return Object.keys(found).sort();
      }
      function renderSettingsPage() {
        /* REMOVE DEMO COMPANIES (Dec 8, 2026): the control below lists
           the workspace's demo entities from users:entities, the same
           source the Modules page uses (r[8] is the Status column). */
        var demoEnts = (SEED["users:entities"] ? SEED["users:entities"].rows : []).filter(function (r) { return r[8] === "Demo"; });
        var orphanTags = orphanEntityTags();
        var isSettingsAdmin = currentUserRole(currentUserName()) === "Admin" && !isPreviewing();
        var demoRemoveHtml =
          !isSettingsAdmin
            ? '<p class="result-note">Removing demo companies needs an admin; switch to an admin on the Account page to do it.</p>'
            : (!demoEnts.length && !orphanTags.length)
              ? '<p><button type="button" class="btn" id="settingsRemoveDemosBtn" disabled>Remove demo companies</button> <span class="result-note">No demo companies in this workspace.</span></p>'
              : '<p><button type="button" class="btn" id="settingsRemoveDemosBtn">Remove demo companies</button> <span class="result-note" id="settingsRemoveDemosNote">' +
                (demoEnts.length ? 'Demo companies in this workspace: ' + esc(demoEnts.map(function (r) { return r[1] + " · " + r[2]; }).join("; ")) + '. ' : '') +
                (orphanTags.length ? 'Data left behind by deleted entities (' + esc(orphanTags.join(", ")) + ') is still here. ' : '') +
                'This removes them and all their records. It cannot be undone.</span></p>';
        /* ADD ENTITY (Dec 10, 2026): an admin adds a missing business (or
           a fresh Demo account) without reseeding. The new entity gets a
           chart of accounts copied from the Entity 1 template. */
        var addEntityHtml = "";
        if (isSettingsAdmin) {
          addEntityHtml =
            '<p>Add a business to this workspace, without reseeding. The new entity gets a chart of accounts and shows in the entity switcher.</p>' +
            '<div class="m-field"><label for="settingsNewEntityName">Business name</label><input id="settingsNewEntityName" type="text" autocomplete="organization" placeholder="e.g. Actus ERP"></div>' +
            '<div class="m-field"><label for="settingsNewEntityStatus">Status</label><select id="settingsNewEntityStatus"><option value="Active">Active</option><option value="Demo">Demo</option></select></div>' +
            '<p><button type="button" class="btn" id="settingsAddEntityBtn">Add entity</button> <span class="result-note" id="settingsAddEntityNote"></span></p>';
        }
        /* AUTH (login preview): change your own password, and (admin
           only) set a password for another user who has none yet, so
           they can sign in. While previewing as another user the
           password controls are off: the session belongs to the
           signed-in user, not the preview. */
        var pwResetHtml = "";
        if (isSettingsAdmin) {
          var pwOthers = usersList().filter(function (u) { return u[1] !== currentUserName(); });
          var pwResetOpts = pwOthers.map(function (u) { return '<option value="' + esc(u[0]) + '">' + esc(u[1]) + " (" + esc(u[2]) + ")</option>"; }).join("");
          /* The reset also needs the user's sign-in email when they
             have no login yet (the server requires it to create one);
             when they already have a login the email they have stands
             and the field is just shown for reference. The email lives
             in the users:users Email cell (row[6]). */
          pwResetHtml =
            '<p>As an admin, you can also set a password for another user who does not have one yet, so they can sign in.</p>' +
            '<label class="myday-person">User <select id="pwResetUser">' + pwResetOpts + '</select></label>' +
            '<div class="m-field"><label for="pwResetEmail">Email for that user (their sign-in email)</label><input id="pwResetEmail" type="email" autocomplete="email"></div>' +
            '<div class="m-field"><label for="pwResetNew">New password for that user</label><input id="pwResetNew" type="password" autocomplete="new-password"></div>' +
            '<p><button type="button" class="btn" id="settingsResetPwBtn">Set password</button> <span class="result-note" id="settingsResetPwNote"></span></p>';
        }
        var pwSectionHtml =
          '<section><h2 class="section-title">Password</h2>' +
          (isPreviewing() ? '<p class="result-note">You are previewing as ' + esc(previewUserName()) + '. Exit the preview to change passwords.</p>' : "") +
          '<p>Change the password you sign in with.</p>' +
          '<div class="m-field"><label for="pwCurrent">Current password</label><input id="pwCurrent" type="password" autocomplete="current-password"></div>' +
          '<div class="m-field"><label for="pwNew">New password</label><input id="pwNew" type="password" autocomplete="new-password"></div>' +
          '<div class="m-field"><label for="pwNew2">New password again</label><input id="pwNew2" type="password" autocomplete="new-password"></div>' +
          '<p><button type="button" class="btn" id="settingsChangePwBtn">Change password</button> <span class="result-note" id="settingsChangePwNote"></span></p>' +
          pwResetHtml +
          '</section>';
        $("pageInner").innerHTML =
          utilityHead("sliders", "Settings", "Settings for this local app. Each one opens a real page.") +
          '<div class="settings-list">' +
          '<section><h2 class="section-title">App</h2>' +
          '<p><button type="button" class="btn" data-goto-sub="meetings:transcription-settings">Transcription settings</button> <span class="result-note">How meetings are transcribed: the local engine or Groq, and the API key.</span></p>' +
          '<p><button type="button" class="btn" data-goto-sub="users:language-and-accessibility">Language and accessibility</button></p>' +
          '<p><button type="button" class="btn" data-goto-sub="users:notifications">Notifications</button> <span class="result-note">The notification feed and its alert toggles.</span></p>' +
          '<p><button type="button" class="btn" data-goto-sub="integrations:stripe-settings">Stripe settings</button> <span class="result-note">Test or live mode and the Stripe keys for invoice payments.</span></p></section>' +
          '<section><h2 class="section-title">Local app</h2>' +
          '<p>Version: <strong>' + esc(versionString()) + '</strong></p>' +
          '<p class="result-note">Actus runs on this computer. Its data lives in the local SQLite database and is never sent anywhere. Reseeding restores the sample data.</p></section>' +
          '<section><h2 class="section-title">Account</h2>' +
          '<p><button type="button" class="btn" id="settingsAccountBtn">Open the Account page</button> <span class="result-note">Who you are signed in as, and which entities you can access.</span></p></section>' +
          pwSectionHtml +
          '<section><h2 class="section-title">Modules</h2>' +
          '<p><button type="button" class="btn" id="settingsModulesBtn">Open the Modules page</button> <span class="result-note">Switch modules on and off. Only an admin can change them; a module that is off leaves the sidebar but keeps its data.</span></p></section>' +
          '<section><h2 class="section-title">Company setup</h2>' +
          '<p><button type="button" class="btn" id="settingsOnboardingBtn">Open Company setup</button> <span class="result-note">The first-run setup: business info, vertical, demo or clean start, team, modules, branding, integrations, and first process tree. Open it here any time. Once setup is done it opens as a summary, with Review setup to walk through the steps again.</span></p>' +
          demoRemoveHtml +
          addEntityHtml +
          '</section>' +
          '<section><h2 class="section-title">Roles and permissions</h2>' +
          '<p><button type="button" class="btn" data-goto-sub="users:roles-and-permissions">Open Roles and permissions</button> <span class="result-note">Per role, which tabs a role can view and which it can edit. Only an admin can change them.</span></p></section>' +
          '<section><h2 class="section-title">MCP</h2>' +
          '<p>AI assistants can read Actus over MCP at <code>' + esc(location.origin + '/api/mcp') + '</code> (Streamable HTTP). Read tools: list databases, get a record, list records, search, run a saved search. Website write tools (pages, posts, media, SEO) need a per-connection token: creates and updates always make drafts, and only a token with publish permission can publish.</p>' +
          '<p><button type="button" class="btn" data-goto-sub="website:mcp-tokens">Manage MCP tokens</button> <button type="button" class="btn" data-goto-sub="website:ai-change-log">View the AI change log</button> <button type="button" class="btn" id="mcpDocBtn">Read the connection note (docs/mcp.md)</button></p></section>' +
          '</div>';
        var ab = $("settingsAccountBtn");
        if (ab) ab.addEventListener("click", function () { openUtilityPage("account"); });
        var mb = $("settingsModulesBtn");
        if (mb) mb.addEventListener("click", function () { openUtilityPage("modules"); });
        var ob = $("settingsOnboardingBtn");
        if (ob) ob.addEventListener("click", function () { location.href = "/onboarding"; });
        var mcpBtn = $("mcpDocBtn");
        if (mcpBtn) mcpBtn.addEventListener("click", openMcpDoc);
        var rdBtn = $("settingsRemoveDemosBtn");
        if (rdBtn) rdBtn.addEventListener("click", confirmRemoveDemos);
        /* ADD ENTITY (Dec 10, 2026): POST /api/onboarding
           { action: "create-entity", legalName, status } -> { ok, entity }.
           A raw fetch (not apiCall) so the server's error text survives. */
        var aeBtn = $("settingsAddEntityBtn");
        if (aeBtn) aeBtn.addEventListener("click", function () {
          if (isPreviewing()) { editBlockedToast(); return; }
          var note = $("settingsAddEntityNote");
          var nameInput = $("settingsNewEntityName");
          var statusSel = $("settingsNewEntityStatus");
          var name = nameInput ? nameInput.value.trim() : "";
          var status = statusSel && statusSel.value === "Demo" ? "Demo" : "Active";
          if (!name) { if (note) note.textContent = "Enter a business name first."; return; }
          aeBtn.disabled = true;
          fetch("/api/onboarding", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "create-entity", legalName: name, status: status }) })
            .then(function (res) { return res.json().catch(function () { return {}; }).then(function (json) { return { ok: res.ok, json: json }; }); })
            .then(function (out) {
              aeBtn.disabled = false;
              if (!out.ok || !out.json || out.json.error) {
                var msg = (out.json && out.json.error) || "The server refused to add the entity.";
                if (note) note.textContent = msg + " Nothing was added.";
                toast(msg);
                return;
              }
              var ent = out.json.entity || {};
              var text = "Added " + (ent.tag || "the entity") + " · " + (ent.legalName || name) + ".";
              if (note) note.textContent = text + " Reloading so the entity switcher updates.";
              toast(text);
              setTimeout(function () { location.reload(); }, 1200);
            })
            .catch(function () {
              aeBtn.disabled = false;
              if (note) note.textContent = "Could not reach the server. Nothing was added.";
              toast("Could not reach the server. Nothing was added.");
            });
        });
        /* AUTH: change your own password (POST /api/auth/
           change-password { currentPassword, newPassword }), and for
           an admin, set another user's password (the same endpoint
           with { userId, email, newPassword }: the email is required
           when the target has no login yet, and ignored when they
           already have one). The server's error text is shown as-is, so
           a policy it enforces (a minimum length, for example) is what
           the user sees. */
        var cpBtn = $("settingsChangePwBtn");
        if (cpBtn) cpBtn.addEventListener("click", function () {
          if (isPreviewing()) { editBlockedToast(); return; }
          var note = $("settingsChangePwNote");
          var cur = $("pwCurrent").value;
          var nw = $("pwNew").value;
          var nw2 = $("pwNew2").value;
          if (!cur || !nw) { if (note) note.textContent = "Enter your current password and a new one."; return; }
          if (nw !== nw2) { if (note) note.textContent = "The two new passwords don't match."; return; }
          cpBtn.disabled = true;
          authPost("/api/auth/change-password", { currentPassword: cur, newPassword: nw }).then(function (out) {
            cpBtn.disabled = false;
            if (!out.ok) { if (note) note.textContent = (out.json && out.json.error) || "That current password didn't match."; return; }
            if (note) note.textContent = "Password changed.";
            $("pwCurrent").value = ""; $("pwNew").value = ""; $("pwNew2").value = "";
            toast("Password changed.");
          }).catch(function () { cpBtn.disabled = false; if (note) note.textContent = "Could not reach the server."; });
        });
        var rpBtn = $("settingsResetPwBtn");
        var rpUserSel = $("pwResetUser");
        var rpEmailInput = $("pwResetEmail");
        function fillResetEmail() {
          if (!rpUserSel || !rpEmailInput) return;
          var found = null;
          usersList().forEach(function (u) { if (u[0] === rpUserSel.value) found = u; });
          rpEmailInput.value = found && found[6] ? String(found[6]) : "";
        }
        if (rpUserSel) { fillResetEmail(); rpUserSel.addEventListener("change", fillResetEmail); }
        if (rpBtn) rpBtn.addEventListener("click", function () {
          if (isPreviewing()) { editBlockedToast(); return; }
          var note = $("settingsResetPwNote");
          var uid = $("pwResetUser").value;
          var em = $("pwResetEmail").value.trim();
          var nw = $("pwResetNew").value;
          if (!em) { if (note) note.textContent = "Enter an email for that user first: it becomes their sign-in email."; return; }
          if (!nw) { if (note) note.textContent = "Enter a new password for that user."; return; }
          var targetName = "";
          usersList().forEach(function (u) { if (u[0] === uid) targetName = u[1]; });
          rpBtn.disabled = true;
          authPost("/api/auth/change-password", { userId: uid, email: em, newPassword: nw }).then(function (out) {
            rpBtn.disabled = false;
            if (!out.ok) { if (note) note.textContent = (out.json && out.json.error) || "Could not set that password."; return; }
            if (note) note.textContent = "Password set for " + targetName + ". They can sign in with " + em + " now.";
            $("pwResetNew").value = "";
            toast("Password set for " + targetName + ".");
          }).catch(function () { rpBtn.disabled = false; if (note) note.textContent = "Could not reach the server."; });
        });
      }
      /* REMOVE DEMO COMPANIES (Dec 8, 2026): Settings control for the
         onboarding stream's remove-demos endpoint: POST /api/onboarding
         { action: "remove-demos" } -> { ok: true, removed: { entities:
         [tags], names: [legal names], crm, seedRows, maps } } (confirmed
         in src/app/api/onboarding/route.ts, landed by the onboarding
         stream). The response is read defensively: a plain removed array
         or the { entities } object also work. A raw fetch (not apiCall)
         so the server's error text survives: apiCall swallows it behind
         a generic toast. */
      function confirmRemoveDemos() {
        if (isPreviewing()) { toast("Previewing: editing is disabled."); return; }
        var demoEnts = (SEED["users:entities"] ? SEED["users:entities"].rows : []).filter(function (r) { return r[8] === "Demo"; });
        var orphanTags = orphanEntityTags();
        if (!demoEnts.length && !orphanTags.length) { toast("No demo companies to remove."); return; }
        var names = demoEnts.map(function (r) { return r[1] + " · " + r[2]; }).join("; ");
        var what = names;
        if (orphanTags.length) what += (what ? "; " : "") + "data left behind by deleted entities (" + orphanTags.join(", ") + ")";
        /* The sub names the entities that survive, from the live list:
           hard-coding "Entity 1, Entity 2" was wrong on installs where
           those tags are not the user's own entities. */
        var ownEnts = (SEED["users:entities"] ? SEED["users:entities"].rows : []).filter(function (r) { return r[8] !== "Demo"; });
        var ownText = ownEnts.length
          ? "Your own entities (" + ownEnts.map(function (r) { return esc(r[1]) + " · " + esc(r[2]); }).join("; ") + ") are not touched."
          : "Your own entities are not touched.";
        var orphanText = orphanTags.length ? " Data left behind by deleted entities (" + orphanTags.map(function (t) { return esc(t); }).join(", ") + ") is removed too." : "";
        openModal("Remove demo companies?", "This removes " + what + ", and all their records, maps and sample data. This cannot be undone.",
          '<p class="m-sub" style="margin:0">' + ownText + orphanText + '</p>', "Remove demo companies", function () {
            var btn = $("settingsRemoveDemosBtn");
            var note = $("settingsRemoveDemosNote");
            if (btn) btn.disabled = true;
            fetch("/api/onboarding", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "remove-demos" }) })
              .then(function (res) { return res.json().catch(function () { return {}; }).then(function (json) { return { ok: res.ok, json: json }; }); })
              .then(function (out) {
                if (!out.ok || !out.json || out.json.error) {
                  var msg = (out.json && out.json.error) || "The server refused the removal.";
                  if (note) note.textContent = msg + " Nothing was removed.";
                  toast(msg);
                  if (btn) btn.disabled = false;
                  return;
                }
                var removed = out.json.removed;
                var list = Array.isArray(removed)
                  ? removed
                  : (removed && Array.isArray(removed.names) && removed.names.length
                    ? removed.names
                    : (removed && Array.isArray(removed.entities) ? removed.entities : []));
                var orphans = removed && Array.isArray(removed.orphans) ? removed.orphans : [];
                var text = list.length ? "Removed demo companies: " + list.join(", ") + "." : "Demo companies removed.";
                if (orphans.length) text += " Also removed data left behind by deleted entities (" + orphans.join(", ") + ").";
                if (note) note.textContent = text + " Reloading so the entity switcher updates.";
                toast(text);
                setTimeout(function () { location.reload(); }, 1200);
              })
              .catch(function () {
                if (note) note.textContent = "Could not reach the server. Nothing was removed.";
                toast("Could not reach the server. Nothing was removed.");
                if (btn) btn.disabled = false;
              });
          });
        $("modalSave").classList.add("btn-danger");
        setTimeout(function () { $("modalSave").classList.remove("btn-danger"); }, 0);
      }
      /* Small markdown renderer for the in-app doc viewer: headings,
         fenced code, tables, bullet lists, paragraphs, inline code,
         bold, and links. Everything is escaped first, so doc text can
         never inject markup. */
      function mdInline(text) {
        var out = esc(text);
        out = out.replace(/`([^`]+)`/g, "<code>$1</code>");
        out = out.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
        out = out.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noreferrer">$1</a>');
        return out;
      }
      function mdToHtml(md) {
        var lines = String(md || "").replace(/\r\n?/g, "\n").split("\n");
        var html = "", inCode = false, inList = false, inTable = false;
        var closeList = function () { if (inList) { html += "</ul>"; inList = false; } };
        var closeTable = function () { if (inTable) { html += "</tbody></table>"; inTable = false; } };
        lines.forEach(function (line) {
          if (/^```/.test(line)) {
            if (inCode) { html += "</code></pre>"; inCode = false; }
            else { closeList(); closeTable(); html += '<pre class="doc-code"><code>'; inCode = true; }
            return;
          }
          if (inCode) { html += esc(line) + "\n"; return; }
          var h = line.match(/^(#{1,3})\s+(.*)$/);
          if (h) { closeList(); closeTable(); html += "<h" + h[1].length + ' class="doc-h">' + mdInline(h[2]) + "</h" + h[1].length + ">"; return; }
          if (/^\s*\|.*\|\s*$/.test(line)) {
            var cells = line.split("|").slice(1, -1).map(function (c) { return c.trim(); });
            if (cells.length && cells.every(function (c) { return /^:?-+:?$/.test(c); })) return; /* separator row */
            if (!inTable) { closeList(); html += '<table class="doc-table"><thead><tr>' + cells.map(function (c) { return "<th>" + mdInline(c) + "</th>"; }).join("") + "</tr></thead><tbody>"; inTable = true; return; }
            html += "<tr>" + cells.map(function (c) { return "<td>" + mdInline(c) + "</td>"; }).join("") + "</tr>";
            return;
          }
          var li = line.match(/^\s*[-*]\s+(.*)$/);
          if (li) { closeTable(); if (!inList) { html += '<ul class="doc-list">'; inList = true; } html += "<li>" + mdInline(li[1]) + "</li>"; return; }
          if (!line.trim()) { closeList(); closeTable(); return; }
          closeList(); closeTable();
          html += '<p class="doc-p">' + mdInline(line) + "</p>";
        });
        if (inCode) html += "</code></pre>";
        closeList(); closeTable();
        return html;
      }
      /* Docs viewer (D7): fetch the repo's docs/mcp.md through the docs
         route and show it in a modal, instead of a toast that goes
         nowhere. */
      function openMcpDoc() {
        fetch("/api/docs?file=mcp.md").then(function (res) { return res.json(); }).then(function (json) {
          if (!json || !json.ok) { toast("Could not open the MCP connection note."); return; }
          openModal("MCP connection note", "docs/mcp.md", '<div class="doc-body">' + mdToHtml(json.markdown) + "</div>", "Close", function () { closeModal(); });
          var card = document.querySelector(".modal-card"); if (card) card.classList.add("doc-modal");
        }).catch(function () { toast("Could not open the MCP connection note."); });
      }
      /* Admin Modules tab (feature f18): switch the 100 research modules
         on and off, grouped by sidebar category. Admin only: the local
         user shown on the Account page carries the role, and there is no
         real sign-in yet, so the gate is that local role. A toggle writes
         the Enabled cell in research:modules and re-renders, so the
         sidebar changes at once. SIDEBAR CONSOLIDATION: the groups match
         the new sidebar: the 12 modules, plus Library for the modules
         whose pages nest under Library (Meetings, m97). Research is not
         a group here: its pages carry no research module and nest under
         the BPIC group while Entity 2 is active. BPIC is a group: one
         switch for the whole workspace (see below); its pages carry no
         research module tag and follow that switch instead. */
      function renderModulesPage() {
        var name = currentUserName();
        var role = currentUserRole(name);
        if (role !== "Admin" || isPreviewing()) {
          $("pageInner").innerHTML =
            utilityHead("layers", "Modules", "Switch the modules this workspace uses on and off.") +
            '<div class="settings-list"><section><p>' + (isPreviewing() ? "You are previewing as <strong>" + esc(previewUserName()) + "</strong> (" + esc(currentUserRole(previewUserName()) || "no role") + "). Modules are read-only while previewing; exit the preview to change them." : "You are signed in as <strong>" + esc(name) + "</strong> (" + esc(role || "no role") + "). Only an admin can change modules.") + "</p>" +
            '<p><button type="button" class="btn" id="modulesAccountBtn">Open the Account page</button> <span class="result-note">The Account page shows who the local app treats as signed in. Switch to an admin there to change modules.</span></p></section></div>';
          var ab = $("modulesAccountBtn");
          if (ab) ab.addEventListener("click", function () { openUtilityPage("account"); });
          return;
        }
        var sd = researchModulesDb();
        var cols = researchModuleCols();
        var withPages = modulesWithPages();
        var onCount = 0;
        var groups = {};
        MODULE_CATEGORIES.forEach(function (c) { groups[c] = []; });
        var libraryRows = [];
        (sd ? sd.rows : []).forEach(function (row) {
          var cat = researchModuleCategory(row[0]);
          /* The old "meetings" category has no rail module any more:
             its pages nest under Library, so its modules group there. */
          if (cat === "meetings") { libraryRows.push(row); }
          else {
            if (!groups[cat]) groups[cat] = [];
            groups[cat].push(row);
          }
          if (researchModuleEnabled(row[0])) onCount++;
        });
        var total = sd ? sd.rows.length : 0;
        /* BPIC WORKSPACE (Stream B): BPIC is a virtual module, not a row
           in research:modules, so it gets its own section below with one
           switch for the whole workspace. Until an admin flips it there
           is no seed row: the switch reads On (a missing row defaults
           to On), and the header count includes it, so the section and
           the header agree. Flipping it off creates the row (Category
           "bpic", Enabled "Off") the same way the Roles page creates a
           row for a new role; flipping it back on writes "On". Research
           stays out of this tab: its pages nest under the BPIC group and
           follow the BPIC switch, but they are not toggleable entries of
           their own. The listed row is the seed row when one exists, else
           a same-shaped stand-in (id, name, Rank, Description, then the
           remaining research:modules cells, Category "bpic", Enabled). */
        var bpicRow = researchModuleById("bpic");
        var bpicListedRow = bpicRow || ["bpic", "BPIC", "", VIRTUAL_MODULES.bpic.desc, "", "", "", "", "", "", "", "", "", "bpic", "On"];
        if (!bpicRow) { total += 1; if (researchModuleEnabled("bpic")) onCount += 1; }
        /* MBP WORKSPACE (Stream B): same stand-in treatment as BPIC.
           MBP is a virtual module, not a row in research:modules, so it
           gets its own section below with one switch for the whole
           workspace. Until an admin flips it there is no seed row: the
           switch reads On (a missing row defaults to On), and the header
           count includes it. Flipping it off creates the row (Category
           "mbp", Enabled "Off"); flipping it back on writes "On". */
        var mbpRow = researchModuleById("mbp");
        var mbpListedRow = mbpRow || ["mbp", "MBP", "", VIRTUAL_MODULES.mbp.desc, "", "", "", "", "", "", "", "", "", "mbp", "On"];
        if (!mbpRow) { total += 1; if (researchModuleEnabled("mbp")) onCount += 1; }
        /* DEMO ACCOUNTS (Stream 2): load one vertical's demo data into a
           fresh demo entity. The loader never wipes data and never flips
           the global switches below: a vertical's module preset is a
           per-user-per-entity sidebar customization for the demo entity.
           Agency turns Purchasing and HR off; restaurants turn
           Integrations off. */
        var demoEnts = (SEED["users:entities"] ? SEED["users:entities"].rows : []).filter(function (r) { return r[8] === "Demo"; });
        var demoList = demoEnts.length
          ? '<p class="result-note">Demo entities in this workspace: ' + demoEnts.map(function (r) { return esc(r[1] + " · " + r[2]); }).join("; ") + '.</p>'
          : '<p class="result-note">No demo entities yet. The agency and restaurant demos ship pre-loaded after a reseed; load one here to make a second copy.</p>';
        var demoSection = '<section><h2 class="section-title">Demo accounts</h2>' +
          '<p class="result-note">Load a vertical demo into a fresh demo entity, with its own zero-opening chart of accounts and its module preset. It never touches Entity 1 or Entity 2, and it refuses an entity that already has data.</p>' +
          demoList +
          '<p><button type="button" class="btn" data-demo-load="agency">Load agency demo</button> ' +
          '<button type="button" class="btn" data-demo-load="restaurants">Load restaurant demo</button></p></section>';
        var html = utilityHead("layers", "Modules", "Switch the modules this workspace uses on and off. Only an admin can change them.") +
          '<div class="settings-list">' +
          demoSection +
          '<p><strong>' + onCount + " of " + total + ' modules on.</strong></p>' +
          '<p class="result-note">Turning a module off hides its pages from the sidebar and from All databases. Its data stays in the database and comes back when the module is switched on again. Turning off every module in a group hides that group from the sidebar.</p>';
        var sections = MODULE_CATEGORIES.map(function (catId) {
          var m = moduleById(catId);
          return { label: m ? m.label : catId, rows: groups[catId] || [] };
        });
        if (libraryRows.length) sections.push({ label: "Library", rows: libraryRows });
        sections.push({ label: "BPIC", rows: [bpicListedRow] });
        sections.push({ label: "MBP", rows: [mbpListedRow] });
        sections.forEach(function (sec) {
          var rows = sec.rows;
          if (!rows.length) return;
          var on = rows.filter(function (r) { return researchModuleEnabled(r[0]); }).length;
          html += '<section><h2 class="section-title">' + esc(sec.label) + " · " + on + " of " + rows.length + ' on</h2>';
          rows.forEach(function (row) {
            var id = row[0];
            var isOn = researchModuleEnabled(id);
            /* BPIC's and MBP's pages carry no research-module tag (the
               workspace switch governs them), so withPages has no "bpic"
               or "mbp" key; the workspace itself is the page set, and it
               always has pages. */
            var noPage = (id === "bpic" || id === "mbp") ? false : !withPages[id];
            /* A module with no page yet (NPS, plugin system, accessibility
               tools) shows no switch: there is nothing to switch on, and a
               toggle would promise a page that does not exist. The row
               still lists it, with its description. */
            /* The Payroll row's seeded description is internal research
               language ("Gusto or QuickBooks Payroll, do not build it"):
               it must not leak into the app. Rendering-side fix only; the
               seed file is untouched. The replacement is the scope from
               the same row's research note. */
            var desc = id === "m36" ? "Payroll hours, pay stubs and direct deposit files; filing stays with your accountant or filing service." : (row[3] || "");
            html += '<div class="module-row"><div class="module-main">' +
              '<div class="module-name">' + esc(row[1]) + '</div>' +
              '<div class="result-note">' + esc(desc) + "</div>" +
              (noPage ? '<div class="result-note">No page in the app yet.</div>' : "") +
              "</div>" +
              (noPage ? "" : toggleHtml(isOn, row[1], 'data-module-toggle="' + id + '"')) +
              "</div>";
          });
          html += "</section>";
        });
        html += "</div>";
        $("pageInner").innerHTML = html;
        Array.prototype.forEach.call($("pageInner").querySelectorAll("[data-demo-load]"), function (btn) {
          btn.addEventListener("click", function () {
            var slug = btn.getAttribute("data-demo-load");
            btn.disabled = true;
            api.demoLoad(slug).then(function (res) {
              btn.disabled = false;
              if (res && res.ok) {
                toast("Demo loaded into " + res.entityTag + " (" + res.legalName + "). Reloading so the new entity shows in the switcher.");
                setTimeout(function () { location.reload(); }, 1200);
              } else if (res && res.error) {
                toast(res.error);
              }
            });
          });
        });
        Array.prototype.forEach.call($("pageInner").querySelectorAll(".toggle[data-module-toggle]"), function (btn) {
          btn.addEventListener("click", function () {
            var id = btn.getAttribute("data-module-toggle");
            var row = researchModuleById(id);
            if (cols.enabled < 0) return;
            var on = !researchModuleEnabled(id);
            if (!row) {
              /* BPIC and MBP have no seed row until an admin flips them:
                 create it (Category "bpic" / "mbp") so the switch has a
                 cell to write. Any other id without a row cannot happen:
                 every other toggle is rendered from a seed row. */
              if ((id !== "bpic" && id !== "mbp") || !sd) return;
              var wsLabel = id === "bpic" ? "BPIC" : "MBP";
              var cells = [id, wsLabel, "", VIRTUAL_MODULES[id].desc, "", "", "", "", "", "", "", "", "", id, on ? "On" : "Off"];
              (sd.rows = sd.rows || []).push(cells);
              api.createSeedRowWith("research:modules", id, cells);
              renderPage();
              toast("Module " + (on ? "turned on." : "turned off."));
              return;
            }
            row[cols.enabled + 1] = on ? "On" : "Off";
            api.saveSeedCell("research:modules", row[0], cols.enabled, row[cols.enabled + 1]);
            renderPage();
            toast("Module " + (on ? "turned on." : "turned off."));
          });
        });
      }
      /* ================= View as control (feature f73) =================
         The same control in both places the admin makes these changes:
         the Roles and permissions page and the Account Customization
         tab. Admin-only: it renders only when the signed-in user is an
         Admin, never in the sidebar or the rail. A button opens a
         popover listing every user (real buttons, not a native select,
         so a mouse click selects reliably); picking one starts a
         preview, and "Exit view" ends it. */
      function viewAsControlHtml() {
        if (!signedInIsAdmin()) return "";
        var p = previewUserName();
        var label = p ? "Viewing as " + p + " (" + (currentUserRole(p) || "no role") + ")" : "View as…";
        return '<section><h2 class="section-title">View as (admin preview)</h2>' +
          '<p class="result-note">Preview the whole app as another user to check that the role and customization changes took effect. You stay signed in as admin; the preview is read-only and editing is disabled until you exit it.</p>' +
          '<p><button type="button" class="btn" id="viewAsBtn">' + esc(label) + '</button>' +
          (p ? ' <button type="button" class="btn" id="viewAsExitBtn">Exit view</button>' : "") + "</p></section>";
      }
      function bindViewAsControl() {
        var btn = $("viewAsBtn");
        if (!btn) return;
        btn.addEventListener("click", function (e) {
          /* stopPropagation: the document click handler closes the
             popover on any click outside it, so without this the menu
             opens and closes in the same click. */
          e.stopPropagation();
          popHandlers.viewAsPick = function (b) {
            var name = b.getAttribute("data-user");
            if (name) { setPreviewUser(name); toast("Viewing as " + name + " (" + (currentUserRole(name) || "no role") + "). Editing is disabled while previewing."); }
          };
          popHandlers.viewAsExit = function () { exitPreview(); };
          var opts = usersList().map(function (u) {
            return '<button type="button" class="pop-item" data-pop="viewAsPick" data-user="' + esc(u[1]) + '">' + esc(u[1]) + " (" + esc(u[2]) + ")</button>";
          }).join("");
          if (previewUserName()) opts += '<button type="button" class="pop-item" data-pop="viewAsExit">Exit view (back to admin)</button>';
          openPopover(btn, '<div class="pop-title">View as</div>' + opts);
        });
        var exit = $("viewAsExitBtn");
        if (exit) exit.addEventListener("click", function () { exitPreview(); });
      }
      /* Roles and permissions (feature f72): the admin sets, per role,
         which tabs and sub-tabs the role can View and which it can Edit,
         and can add more roles. The matrix is grouped by sidebar module,
         derived from SUBPAGES like the sidebar itself. A new role starts
         from the Viewer default (view-only everywhere) and the admin
         edits from there. Non-admins see the same matrix read-only.
         Changing a role's permissions writes its Permissions JSON cell
         in users:role-tab-permissions and re-renders, so the sidebar
         and the edit gating change at once. */
      var ROLE_PERMS_SELECTED = "Admin";
      function renderRolePermissionsPage() {
        var name = currentUserName();
        var role = currentUserRole(name);
        var isAdmin = role === "Admin" && !isPreviewing(); /* VIEW AS (f73): the matrix is read-only while previewing */
        var rolesSd = SEED["users:roles-and-permissions"];
        var roles = rolesSd ? rolesSd.rows : [];
        if (!roles.some(function (r) { return r[1] === ROLE_PERMS_SELECTED; })) ROLE_PERMS_SELECTED = roles.length ? roles[0][1] : "Admin";
        var selRole = ROLE_PERMS_SELECTED;
        var perms = rolePermsFor(selRole);
        function rpCheck(key, kind, scope) {
          var p = rolePerm(selRole, key);
          var checked = kind === "view" ? p.view : p.edit;
          return '<input type="checkbox" data-rp-key="' + esc(key) + '" data-rp-kind="' + kind + '"' + (scope ? ' data-rp-scope="module"' : "") + (checked ? " checked" : "") + (isAdmin ? "" : " disabled") + ' aria-label="' + esc(kind + " " + key) + '">';
        }
        var roleRows = roles.map(function (r) {
          return "<tr><td>" + esc(r[1]) + "</td><td>" + esc(r[2]) + "</td><td>" + esc(r[3]) + "</td><td>" + esc(r[4] || "") + "</td></tr>";
        }).join("");
        var picker = roles.map(function (r) {
          return '<button type="button" class="btn' + (r[1] === selRole ? " btn-primary" : "") + '" data-rp-role="' + esc(r[1]) + '">' + esc(r[1]) + "</button>";
        }).join(" ");
        var matrix = "";
        Object.keys(SUBPAGES).forEach(function (modId) {
          /* Research has no sidebar group of its own (its pages nest
             under the BPIC group while Entity 2 is active), so it stays
             out of the matrix: a role cannot toggle tabs that are not
             in the sidebar. BPIC does have a sidebar group (its own
             rail button under Entity 2), so it is listed here like any
             other module, with a row per sub-tab a role can be granted.
             Reverses the 32cd41b bug-10 hiding for BPIC only. */
          if (modId === "research") return;
          var m = moduleById(modId);
          matrix += '<tr class="role-mod-row"><td><strong>' + esc(m ? m.label : modId) + '</strong></td><td>' + rpCheck(modId, "view", true) + "</td><td>" + rpCheck(modId, "edit", true) + "</td></tr>";
          (SUBPAGES[modId] || []).forEach(function (e) {
            var k = e.db || e.key || slugify(e.label || "");
            var key = modId + ":" + k;
            matrix += '<tr><td class="role-sub-label">' + esc(e.label || k) + "</td><td>" + rpCheck(key, "view", false) + "</td><td>" + rpCheck(key, "edit", false) + "</td></tr>";
          });
        });
        $("pageInner").innerHTML =
          utilityHead("users", "Roles and permissions", "Per role, which tabs a role can view and which it can edit. Roles set the ceiling: a globally switched-off module stays hidden regardless of role.") +
          '<div class="settings-list">' +
          viewAsControlHtml() +
          '<section><h2 class="section-title">Roles</h2>' +
          '<table class="report-table"><thead><tr><th>Role</th><th>Members</th><th>Access</th><th>Notes</th></tr></thead><tbody>' + roleRows + "</tbody></table></section>" +
          '<section><h2 class="section-title">Edit a role</h2>' +
          (isAdmin ? "" : isPreviewing() ? '<p class="result-note">You are previewing as <strong>' + esc(previewUserName()) + "</strong> (" + esc(currentUserRole(previewUserName()) || "no role") + '). Role permissions are read-only while previewing; exit the preview to change them.</p>' : '<p class="result-note">You are signed in as <strong>' + esc(name) + "</strong> (" + esc(role || "no role") + '). Only an admin can change role permissions. Switch to an admin on the Account page to change them.</p>') +
          '<p>' + picker + "</p>" +
          '<p class="result-note">Editing <strong>' + esc(selRole) + '</strong>. View and Edit are separate: Edit implies View, and unchecking View also removes Edit. A module row sets every sub-tab under it at once.</p>' +
          '<div class="role-matrix-wrap"><table class="report-table role-matrix"><thead><tr><th>Tab / sub-tab</th><th>View</th><th>Edit</th></tr></thead><tbody>' + matrix + "</tbody></table></div>" +
          (isAdmin ? '<p><button type="button" class="btn" id="rpResetBtn">Reset ' + esc(selRole) + ' to its default</button></p>' : "") +
          "</section>" +
          (isAdmin ? '<section><h2 class="section-title">Add a role</h2>' +
            '<p class="result-note">A new role starts view-only everywhere, like Viewer. Set its tabs above after adding it.</p>' +
            '<p><label class="myday-person">Role name <input id="rpNewName" type="text" placeholder="e.g. Estimator" aria-label="New role name"></label> <button type="button" class="btn btn-primary" id="rpAddBtn">Add role</button></p></section>' : "") +
          "</div>";
        Array.prototype.forEach.call($("pageInner").querySelectorAll("[data-rp-role]"), function (b) {
          b.addEventListener("click", function () { ROLE_PERMS_SELECTED = b.getAttribute("data-rp-role"); renderPage(); });
        });
        bindViewAsControl(); /* VIEW AS (f73) */
        Array.prototype.forEach.call($("pageInner").querySelectorAll("[data-rp-key]"), function (box) {
          box.addEventListener("change", function () {
            var key = box.getAttribute("data-rp-key");
            var kind = box.getAttribute("data-rp-kind");
            var checked = box.checked;
            var apply = function (k) {
              var p = rolePermsFor(selRole)[k] || { view: true, edit: false };
              if (kind === "view") { p.view = checked; if (!checked) p.edit = false; }
              else { p.edit = checked; if (checked) p.view = true; }
              rolePermsFor(selRole)[k] = p;
            };
            if (box.getAttribute("data-rp-scope") === "module") {
              apply(key);
              roleTabKeys().forEach(function (t) { if (t.module === key) apply(t.key); });
            } else apply(key);
            saveRolePerms(selRole, rolePermsFor(selRole));
            toast("Permissions saved for " + selRole + ".");
            renderPage();
          });
        });
        var resetBtn = $("rpResetBtn");
        if (resetBtn) resetBtn.addEventListener("click", function () {
          var builtin = ["Admin", "Manager", "Staff", "Viewer", "Finance", "Field lead", "Showroom", "Contractor"].indexOf(selRole) !== -1;
          var fresh = roleDefaultPerms(builtin ? selRole : "Viewer");
          saveRolePerms(selRole, fresh);
          toast(selRole + " reset to its default permissions.");
          renderPage();
        });
        var addBtn = $("rpAddBtn");
        if (addBtn) addBtn.addEventListener("click", function () {
          var input = $("rpNewName");
          var newName = input ? input.value.trim() : "";
          if (!newName) { toast("Give the new role a name first."); return; }
          if (roles.some(function (r) { return r[1].toLowerCase() === newName.toLowerCase(); })) { toast("A role called " + newName + " already exists."); return; }
          var roleId = "ro" + Date.now().toString(36);
          var permId = "rp" + Date.now().toString(36);
          var permJson = JSON.stringify(roleDefaultPerms("Viewer"));
          var rolesRow = [roleId, newName, "0", "Read only", "Added by an admin"];
          var permRow = [permId, newName, permJson, "Added by an admin"];
          (SEED["users:roles-and-permissions"].rows = SEED["users:roles-and-permissions"].rows || []).push(rolesRow);
          (SEED[ROLE_PERMS_DB].rows = SEED[ROLE_PERMS_DB].rows || []).push(permRow);
          ROLE_PERMS_CACHE[newName] = roleDefaultPerms("Viewer");
          api.createSeedRowWith("users:roles-and-permissions", roleId, rolesRow);
          api.createSeedRowWith(ROLE_PERMS_DB, permId, permRow);
          ROLE_PERMS_SELECTED = newName;
          toast("Role " + newName + " added. It starts view-only; set its tabs above.");
          renderPage();
        });
      }
      function renderHelpPage() {
        $("pageInner").innerHTML =
          utilityHead("book", "Help", "How Actus works, and where things live.") +
          '<div class="settings-list">' +
          '<section><h2 class="section-title">What Actus is</h2>' +
          '<p>Actus is an open-source ERP for small businesses, built in the open over 100 days starting January 2027. This build is the local app with sample data: everything runs on this computer, and nothing leaves it.</p></section>' +
          '<section><h2 class="section-title">Finding your way around</h2>' +
          '<p>Hover the left rail to see the modules. Pick one to see its pages in the second sidebar. <strong>Library</strong> opens the SOP library and knowledge base, with Meetings nested under it, and <strong>My Tasks</strong> opens My Day: the tasks, follow-ups, and meetings for the person signed in locally.</p>' +
          '<p>BPIC is Entity 2: switch entities in the top bar to see its databases, with Research nested under them. Under Entity 1 there is no BPIC group and no Research tab.</p>' +
          '<p>Settings, Help and What\u2019s new live in the account menu: click the initials circle at the bottom left of the sidebar.</p>' +
          '<p>An admin can switch modules on and off from Settings, Modules. A module that is off leaves the sidebar, but its data stays in the database.</p>' +
          '<p>On the Account page, the Customization tab hides individual sidebar tabs for the signed-in user in the active entity, on top of the module switches.</p>' +
          '<p>An admin can preview the app as another user from the Roles and permissions page or the Account Customization tab, to check that role and customization changes took effect. The preview is read-only, with a banner and an Exit view button.</p></section>' +
          '<section><h2 class="section-title">Entities</h2>' +
          '<p>One database can hold several legal entities. The entity switcher in the top bar picks the entity new records belong to; the Account page shows which entities the signed-in user can access.</p></section>' +
          '<section><h2 class="section-title">Your data</h2>' +
          '<p>Records live in the local SQLite database. Deleting a record deletes it for good: there is no trash to recover it from. Reseeding restores the sample data, and wipes anything added since the last seed.</p></section>' +
          '<section><h2 class="section-title">Getting support</h2>' +
          '<p>There is no support channel yet. Actus is still in its local-first build phase; support arrives with the hosted service after the 100-day build.</p></section>' +
          '</div>';
      }
      function renderWhatsNewPage() {
        $("pageInner").innerHTML =
          utilityHead("sparkles", "What\'s new", "What shipped in this build: " + esc(versionString()) + ".") +
          '<div class="settings-list">' +
          '<section><h2 class="section-title">v0.1.0 · December 7, 2026</h2>' +
          '<ul>' +
          '<li><strong>Multi-entity, v1.</strong> Two entities (My Business LLC and Business Process Improvement Consultant), one database, per-entity charts of accounts, and a combined P&amp;L and balance sheet.</li>' +
          '<li><strong>Dashboards round.</strong> A saved-search chart builder, a Leadership dashboard, My Day, CSV export and import, and rebuilt Reports.</li>' +
          '<li><strong>Native accounting (module 8).</strong> Chart of accounts, journal entries, general ledger, P&amp;L, balance sheet, cash flow, bank reconciliation, and automatic posting of invoices, payments, and expenses.</li>' +
          '<li><strong>Quote to cash.</strong> Quote to order to invoice to paid, for service businesses, with manual mark-paid for now.</li>' +
          '<li><strong>Admin Modules tab.</strong> An admin can switch any of the 100 modules on and off from Settings, Modules. A module that is off leaves the sidebar and All databases; its data stays in the database and comes back when the module is switched on.</li>' +
          '<li><strong>Sidebar consolidation.</strong> The sidebar has 12 top-level modules and no scrollbar: Settings, Help and What\u2019s new moved into the account menu under the initials circle at the bottom left, the entity switcher lives in the top bar only, BPIC appears only while Entity 2 is active (with Research nested under it), and Meetings nests under Library.</li>' +
          '<li><strong>Sidebar customization.</strong> The Account page has a Customization tab: every sidebar tab and sub-tab can be switched off for the signed-in user in the active entity, so the sidebar shows only what that user needs there. It hides on top of the Modules tab and never reveals a module that is off globally.</li>' +
          '<li><strong>View as (admin preview).</strong> From the Roles and permissions page or the Account Customization tab, an admin can preview the whole app as any other user, to check role and customization changes. The admin stays signed in; a banner reads "Viewing as …" with an Exit view button, and the preview is read-only.</li>' +
          '</ul></section>' +
          '<section><h2 class="section-title">Earlier</h2>' +
          '<p class="result-note">The 100-day build in public starts January 1, 2027. Until then, December is local groundwork: the app runs on this computer from the local repo.</p></section>' +
          '</div>';
      }

      /* ================= Payroll (module 36) =================
         Pay runs built from time tracking: pick a pay period, pull each
         employee's hours from projects:time-tracking, compute gross from
         hours times the employee's rate (salary staff get a fixed period
         amount instead), add manual deduction line items, review and
         adjust, then finalize. Finalizing writes the pay run, one pay
         stub per employee, and a balanced journal entry (Dr Payroll
         expenses 6000, Cr Payroll liabilities 2030 for deductions
         withheld, Cr Business checking 1000 for net pay), with every
         account resolved BY CODE from the chart of accounts, never by
         hardcoded id (recurAcctCodeIdForEntity). No tax is calculated
         anywhere: filing, deposits, and liability stay with the
         accountant or a payroll provider.
         Hours approval: projects:time-tracking carries NO approval
         status column, so there is nothing to filter on. The run
         therefore shows every employee's hours for the period with a
         review/adjust step before finalizing, and the reviewer is the
         approval. Time entries are dated only in their Entry label
         ("Dec 4, install work"); entries whose label has no date are
         listed and left out of the run.
         The direct-deposit file is a NACHA PPD file built server-side
         at /api/payroll?run=<id>&format=nacha from the bank details on
         the employee record. An employee with no bank details is flagged
         on this page and left OUT of the file; the stub still exists and
         the run still posts, so that person is paid another way. */
      var PAYROLL = { start: "", end: "", lines: null, undated: [], done: null };
      var PAYROLL_DB = "hr:payroll";
      var PAYROLL_STUBS_DB = "hr:pay-stubs";
      var PAYROLL_EMP_DB = "hr:employees";
      var PAYROLL_TIME_DB = "projects:time-tracking";
      var PAYROLL_EXPENSE_CODE = "6000"; // Payroll expenses
      var PAYROLL_LIAB_CODE = "2030"; // Payroll liabilities
      var PAYROLL_CASH_CODE = "1000"; // Business checking
      var PAYROLL_MONTHS = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 };
      var PAYROLL_MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
      function payrollParseIso(iso) {
        var p = String(iso || "").split("-");
        if (p.length !== 3) return null;
        var d = new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]));
        return isNaN(d.getTime()) ? null : d;
      }
      function payrollIso(d) {
        var m = d.getMonth() + 1, day = d.getDate();
        return d.getFullYear() + "-" + (m < 10 ? "0" : "") + m + "-" + (day < 10 ? "0" : "") + day;
      }
      function payrollShort(d) { return PAYROLL_MONTH_NAMES[d.getMonth()] + " " + d.getDate(); }
      function payrollMoney2(n) { return Math.round((Number(n) || 0) * 100) / 100; }
      /* "401(k): 100; Health insurance: 60" -> [{label, amount}].
         A line may also be written "Label 100". Returns {lines} or {error}. */
      function payrollParseDeductions(text) {
        var out = [];
        var parts = String(text || "").split(";");
        for (var i = 0; i < parts.length; i++) {
          var part = parts[i].trim();
          if (!part) continue;
          var m = part.match(/^(.+?)[:=]\s*([\d,]+(?:\.\d{1,2})?)$/) || part.match(/^(.+?)\s+([\d,]+(?:\.\d{1,2})?)$/);
          if (!m) return { error: "Could not read deduction \"" + part + "\". Write each one as \"Label: amount\", separated by semicolons." };
          var amt = Number(m[2].replace(/,/g, ""));
          if (isNaN(amt) || amt < 0) return { error: "Deduction \"" + part + "\" has no usable amount." };
          out.push({ label: m[1].trim(), amount: payrollMoney2(amt) });
        }
        return { lines: out };
      }
      function payrollDeductionText(lines) {
        return lines.map(function (l) { return l.label + ": " + l.amount.toFixed(2); }).join("; ");
      }
      function payrollDeductionTotal(lines) {
        return payrollMoney2(lines.reduce(function (s, l) { return s + l.amount; }, 0));
      }
      /* Date of a time entry, from its label ("Dec 4, install work").
         The year is whichever of the period's start/end years puts the
         date inside the period; null when the label carries no date or
         the date falls outside the period. */
      function payrollLabelHasDate(label) {
        return /^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+\d{1,2}\b/.test(String(label || ""));
      }
      function payrollEntryDate(label, start, end) {
        var m = String(label || "").match(/^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+(\d{1,2})\b/);
        if (!m) return null;
        var month = PAYROLL_MONTHS[m[1]], day = Number(m[2]);
        var years = [start.getFullYear(), end.getFullYear()];
        for (var i = 0; i < years.length; i++) {
          var d = new Date(years[i], month, day);
          if (d >= start && d <= end) return d;
        }
        return null;
      }
      function payrollEmployees() {
        var sd = seedDb("hr", "employees");
        if (!sd) return [];
        var statusIdx = q2cColIdx(PAYROLL_EMP_DB, "Status");
        return sd.rows.filter(function (r) {
          return statusIdx < 0 || String(r[statusIdx + 1] || "") === "Active";
        });
      }
      function payrollEmpCell(emp, label) {
        var idx = q2cColIdx(PAYROLL_EMP_DB, label);
        return idx < 0 ? "" : emp[idx + 1];
      }
      function payrollHasBank(emp) {
        return String(payrollEmpCell(emp, "Routing number") || "").replace(/\D/g, "").length === 9 &&
          String(payrollEmpCell(emp, "Account number") || "").trim() !== "";
      }
      function payrollBankNote(emp) {
        if (!payrollHasBank(emp)) return "No bank details";
        var acct = String(payrollEmpCell(emp, "Account number") || "").trim();
        return esc(String(payrollEmpCell(emp, "Account type") || "Checking")) + " \u2026" + esc(acct.slice(-4)) + " at " + esc(String(payrollEmpCell(emp, "Bank name") || ""));
      }
      function payrollComputeLines(startIso, endIso) {
        var start = payrollParseIso(startIso), end = payrollParseIso(endIso);
        if (!start || !end || end < start) return { error: "Pick a pay period with an end date on or after its start date." };
        var tt = seedDb("projects", "time-tracking");
        var personIdx = q2cColIdx(PAYROLL_TIME_DB, "Person");
        var hoursIdx = q2cColIdx(PAYROLL_TIME_DB, "Hours");
        var entryIdx = q2cColIdx(PAYROLL_TIME_DB, "Entry");
        var hoursByName = {};
        var undated = [];
        if (tt) tt.rows.forEach(function (r) {
          var label = entryIdx >= 0 ? String(r[entryIdx + 1] || "") : "";
          var d = payrollEntryDate(label, start, end);
          if (!d) {
            // Dated but outside the period is normal; only a label with
            // no date at all is called out.
            if (!payrollLabelHasDate(label)) undated.push(label || String(r[1] || ""));
            return;
          }
          var person = personIdx >= 0 ? String(r[personIdx + 1] || "") : "";
          var h = hoursIdx >= 0 ? Number(r[hoursIdx + 1]) || 0 : 0;
          hoursByName[person] = payrollMoney2((hoursByName[person] || 0) + h);
        });
        var lines = payrollEmployees().map(function (emp) {
          var name = String(emp[1] || "");
          var payType = String(payrollEmpCell(emp, "Pay type") || "Hourly");
          var rate = Number(payrollEmpCell(emp, "Pay rate")) || 0;
          var salaryAmount = Number(payrollEmpCell(emp, "Salary amount")) || 0;
          var hourly = payType !== "Salary";
          return {
            id: emp[0], name: name, payType: payType, rate: rate, salaryAmount: salaryAmount, hourly: hourly,
            hours: hourly ? (hoursByName[name] || 0) : null,
            deductions: [], bankOk: payrollHasBank(emp),
          };
        });
        return { lines: lines, undated: undated };
      }
      function payrollLineGross(line) {
        if (!line.hourly) return payrollMoney2(line.salaryAmount);
        return payrollMoney2((Number(line.hours) || 0) * line.rate);
      }
      function payrollLineNet(line) {
        return payrollMoney2(payrollLineGross(line) - payrollDeductionTotal(line.deductions));
      }
      function payrollTotals(lines) {
        var t = { gross: 0, deductions: 0, net: 0 };
        lines.forEach(function (l) {
          t.gross = payrollMoney2(t.gross + payrollLineGross(l));
          t.deductions = payrollMoney2(t.deductions + payrollDeductionTotal(l.deductions));
          t.net = payrollMoney2(t.net + payrollLineNet(l));
        });
        return t;
      }
      function payrollNextRunNumber(payYear) {
        var sd = SEED[PAYROLL_DB];
        var max = 0;
        if (sd) sd.rows.forEach(function (r) {
          var m = String(r[1] || "").match(/^PR-(\d{4})-(\d+)$/);
          if (m && Number(m[1]) === payYear) max = Math.max(max, Number(m[2]));
        });
        var seq = max + 1;
        return "PR-" + payYear + "-" + (seq < 10 ? "0" + seq : String(seq));
      }
      function payrollExistingRunFor(periodLabel) {
        var sd = SEED[PAYROLL_DB];
        if (!sd) return null;
        var found = null;
        sd.rows.forEach(function (r) { if (String(r[2] || "") === periodLabel) found = r; });
        return found;
      }
      function payrollRefreshLine(line) {
        var g = $("pr-gross-" + line.id), n = $("pr-net-" + line.id);
        if (g) g.textContent = moneyFmt(payrollLineGross(line), "2");
        if (n) n.textContent = moneyFmt(payrollLineNet(line), "2");
        var t = payrollTotals(PAYROLL.lines);
        var tg = $("pr-total-gross"), td = $("pr-total-ded"), tn = $("pr-total-net");
        if (tg) tg.textContent = moneyFmt(t.gross, "2");
        if (td) td.textContent = moneyFmt(t.deductions, "2");
        if (tn) tn.textContent = moneyFmt(t.net, "2");
      }
      function payrollReviewHtml() {
        if (!PAYROLL.lines) return "";
        var t = payrollTotals(PAYROLL.lines);
        var rows = PAYROLL.lines.map(function (line) {
          var gross = payrollLineGross(line), net = payrollLineNet(line);
          return "<tr>" +
            "<td>" + esc(line.name) + "</td>" +
            "<td>" + esc(line.payType) + "</td>" +
            "<td>" + (line.hourly
              ? '<input type="number" min="0" step="0.25" value="' + line.hours + '" data-pr-hours="' + line.id + '" aria-label="Hours for ' + esc(line.name) + '" style="width:80px">'
              : "<span class=\"rel-empty\">Fixed</span>") + "</td>" +
            "<td class=\"money\">" + (line.hourly ? moneyFmt(line.rate, "2") + "/hr" : moneyFmt(line.salaryAmount, "2") + " / period") + "</td>" +
            "<td class=\"money\" id=\"pr-gross-" + line.id + "\">" + moneyFmt(gross, "2") + "</td>" +
            '<td><input type="text" value="" placeholder="401(k): 100; Health insurance: 60" data-pr-ded="' + line.id + '" aria-label="Deductions for ' + esc(line.name) + '" style="width:220px"></td>' +
            "<td class=\"money\" id=\"pr-net-" + line.id + "\">" + moneyFmt(net, "2") + "</td>" +
            "<td>" + (line.bankOk ? payrollBankNote(line) : '<strong>No bank details on file</strong> \u2014 excluded from the direct-deposit file; pay another way.') + "</td>" +
            "</tr>";
        }).join("");
        var missing = PAYROLL.lines.filter(function (l) { return !l.bankOk; });
        var undatedNote = PAYROLL.undated.length
          ? "<p class=\"result-note\">" + PAYROLL.undated.length + " time entr" + (PAYROLL.undated.length === 1 ? "y" : "ies") + " could not be dated from " + (PAYROLL.undated.length === 1 ? "its" : "their") + " label and " + (PAYROLL.undated.length === 1 ? "was" : "were") + " left out of this run: " + esc(PAYROLL.undated.join("; ")) + ". Time entries are dated from their Entry label (\"Dec 4, install work\").</p>"
          : "";
        var bankNote = missing.length
          ? "<p class=\"result-note\"><strong>" + missing.map(function (l) { return esc(l.name); }).join(", ") + "</strong> " + (missing.length === 1 ? "has" : "have") + " no bank details on file, so " + (missing.length === 1 ? "that person is" : "they are") + " excluded from the direct-deposit file. Add Bank name, Routing number, Account number, and Account type on the employee record to include them next time.</p>"
          : "";
        return "<h3>Review hours and pay</h3>" +
          "<p class=\"result-note\">Time tracking has no approval status, so this review is the approval: check each person's hours, adjust them if needed, add manual deduction lines, then finalize. Salary staff are paid their fixed period amount; their time entries do not change gross pay. No tax is calculated: filing, deposits, and liability stay with the accountant or a payroll provider.</p>" +
          undatedNote + bankNote +
          '<table class="report-table"><thead><tr><th>Employee</th><th>Pay type</th><th>Hours</th><th>Rate</th><th>Gross</th><th>Deductions (Label: amount; \u2026)</th><th>Net</th><th>Direct deposit</th></tr></thead><tbody>' + rows + "</tbody>" +
          '<tfoot><tr><td colspan="4"><strong>Totals</strong></td><td class="money" id="pr-total-gross"><strong>' + moneyFmt(t.gross, "2") + '</strong></td><td class="money" id="pr-total-ded"><strong>' + moneyFmt(t.deductions, "2") + '</strong></td><td class="money" id="pr-total-net"><strong>' + moneyFmt(t.net, "2") + '</strong></td><td></td></tr></tfoot></table>' +
          '<p><button type="button" class="btn btn-primary" id="prFinalize">Finalize pay run</button></p>';
      }
      function payrollPageHtml(sd, rows, view) {
        var today = TODAY;
        if (!PAYROLL.start) {
          var end = payrollParseIso(today) || new Date();
          var start = new Date(end.getFullYear(), end.getMonth(), end.getDate() - 13);
          PAYROLL.start = payrollIso(start);
          PAYROLL.end = payrollIso(end);
        }
        var doneHtml = "";
        if (PAYROLL.done) {
          var d = PAYROLL.done;
          doneHtml = '<div class="placeholder-box"><h2>Pay run ' + esc(d.runLabel) + ' finalized</h2>' +
            "<p>Gross " + moneyFmt(d.gross, "2") + " \u00b7 deductions " + moneyFmt(d.deductions, "2") + " \u00b7 net " + moneyFmt(d.net, "2") + ". Posted as journal entry " + esc(d.jeTitle) + " (Dr Payroll expenses " + moneyFmt(d.gross, "2") + ", Cr Payroll liabilities " + moneyFmt(d.deductions, "2") + ", Cr Business checking " + moneyFmt(d.net, "2") + "). " +
            (d.excluded.length ? esc(d.excluded.join(", ")) + " had no bank details and " + (d.excluded.length === 1 ? "was" : "were") + " left out of the direct-deposit file." : "Every employee had bank details on file.") + "</p>" +
            '<p><button type="button" class="btn btn-primary" id="prDownload">Download direct-deposit file (NACHA)</button> ' +
            '<button type="button" class="btn" id="prOpenJe">Open journal entry</button> ' +
            '<button type="button" class="btn" id="prViewStubs">View pay stubs</button></p></div>';
        }
        var startD = payrollParseIso(PAYROLL.start), endD = payrollParseIso(PAYROLL.end);
        var existing = startD && endD ? payrollExistingRunFor(payrollShort(startD) + " to " + payrollShort(endD)) : null;
        var dupNote = existing ? "<p class=\"result-note\">A pay run already exists for this period (" + esc(String(existing[1] || "")) + ", " + esc(String(existing[4] || "")) + "). Finalizing again will create a second run for the same period.</p>" : "";
        var body = seedTableView(PAYROLL_DB, sd, rows);
        return '<section class="exp-panel"><h2>New pay run</h2>' +
          "<p class=\"result-note\">Pick a pay period. Hours come from projects:time-tracking; salary staff get their fixed period amount. Review and adjust before finalizing: finalizing writes the pay run, one pay stub per employee, and the balanced journal entry, and it cannot be undone from here.</p>" +
          '<div class="builder-row"><label>Period start <input type="date" id="prStart" value="' + esc(PAYROLL.start) + '"></label>' +
          '<label>Period end <input type="date" id="prEnd" value="' + esc(PAYROLL.end) + '"></label>' +
          '<button type="button" class="btn btn-primary" id="prReview">Review hours</button></div>' +
          dupNote + doneHtml +
          '<div id="prReviewWrap">' + payrollReviewHtml() + "</div></section>" +
          '<section><h2 style="margin-top:18px">Pay runs</h2><p class="result-note">The seeded example is PR-2027-02 (Dec 21 to Jan 3), already paid and posted as JE-1059. Open it to see its stubs, or download its direct-deposit file: Marty McFly has no bank details, so he is flagged and left out of that file.</p></section>' +
          '<div class="viewbar-sticky">' + viewBar(null) + seedToolbarHtml(PAYROLL_DB, rows.length, sd.rows.length) + "</div>" + body;
      }
      function renderPayrollPage() {
        var sd = seedDb("hr", "payroll");
        if (!sd) { renderModuleOverview(); return; }
        var view = activeView(PAYROLL_DB);
        var rows = seedVisibleRows(PAYROLL_DB, sd);
        rows = applyViewLimit(rows, view);
        $("pageInner").innerHTML = payrollPageHtml(sd, rows, view);
        bindPayrollPage();
        bindSeedPageEvents(PAYROLL_DB, sd, view);
      }
      function bindPayrollPage() {
        var s = $("prStart"), e = $("prEnd");
        if (s) s.addEventListener("change", function () { PAYROLL.start = s.value; PAYROLL.lines = null; var w = $("prReviewWrap"); if (w) w.innerHTML = ""; });
        if (e) e.addEventListener("change", function () { PAYROLL.end = e.value; PAYROLL.lines = null; var w = $("prReviewWrap"); if (w) w.innerHTML = ""; });
        var rv = $("prReview");
        if (rv) rv.addEventListener("click", function () {
          var res = payrollComputeLines(PAYROLL.start, PAYROLL.end);
          if (res.error) { toast(res.error); return; }
          PAYROLL.lines = res.lines;
          PAYROLL.undated = res.undated || [];
          PAYROLL.done = null;
          renderPage();
        });
        Array.prototype.forEach.call(document.querySelectorAll("[data-pr-hours]"), function (input) {
          input.addEventListener("input", function () {
            var line = (PAYROLL.lines || []).filter(function (l) { return l.id === input.getAttribute("data-pr-hours"); })[0];
            if (!line) return;
            line.hours = Number(input.value) || 0;
            payrollRefreshLine(line);
          });
        });
        Array.prototype.forEach.call(document.querySelectorAll("[data-pr-ded]"), function (input) {
          input.addEventListener("change", function () {
            var line = (PAYROLL.lines || []).filter(function (l) { return l.id === input.getAttribute("data-pr-ded"); })[0];
            if (!line) return;
            var parsed = payrollParseDeductions(input.value);
            if (parsed.error) { toast(parsed.error + " (" + line.name + ")"); input.value = payrollDeductionText(line.deductions); return; }
            line.deductions = parsed.lines;
            input.value = payrollDeductionText(line.deductions);
            payrollRefreshLine(line);
          });
        });
        var fin = $("prFinalize");
        if (fin) fin.addEventListener("click", function () { payrollFinalize(); });
        var dl = $("prDownload");
        if (dl) dl.addEventListener("click", function () {
          if (PAYROLL.done) downloadFile("/api/payroll?run=" + encodeURIComponent(PAYROLL.done.runId) + "&format=nacha", "nacha-" + PAYROLL.done.runLabel + ".txt");
        });
        var oj = $("prOpenJe");
        if (oj) oj.addEventListener("click", function () {
          if (PAYROLL.done) openSeedRecord("accounting", "journal-entries", PAYROLL.done.jeId);
        });
        var vs = $("prViewStubs");
        if (vs) vs.addEventListener("click", function () {
          state.module = "hr"; state.selected = "hr"; state.sub = "pay-stubs"; state.db = null; renderPage();
        });
      }
      function payrollFinalize() {
        var lines = PAYROLL.lines || [];
        if (!lines.length) { toast("Review hours first."); return; }
        var start = payrollParseIso(PAYROLL.start), end = payrollParseIso(PAYROLL.end);
        var periodLabel = payrollShort(start) + " to " + payrollShort(end);
        var payDate = payrollIso(new Date(end.getFullYear(), end.getMonth(), end.getDate() + 1));
        var payYear = Number(payDate.slice(0, 4));
        var totals = payrollTotals(lines);
        if (totals.gross <= 0) { toast("Nothing to pay in this period: every employee's gross is $0."); return; }
        var overDeducted = null;
        lines.forEach(function (l) { if (payrollLineNet(l) < 0 && !overDeducted) overDeducted = l.name; });
        if (overDeducted) { toast(overDeducted + "'s deductions are larger than gross pay. Fix a deduction line and try again."); return; }
        var expenseId = recurAcctCodeIdForEntity(PAYROLL_EXPENSE_CODE, "Entity 1");
        var liabId = recurAcctCodeIdForEntity(PAYROLL_LIAB_CODE, "Entity 1");
        var cashId = recurAcctCodeIdForEntity(PAYROLL_CASH_CODE, "Entity 1");
        if (!expenseId || !liabId || !cashId) { toast("The chart of accounts is missing a payroll account (6000, 2030, or 1000). The run was not posted."); return; }
        var runLabel = payrollNextRunNumber(payYear);
        var runId = q2cNextRowId(PAYROLL_DB, "pay");
        var runCells = [runId, runLabel, periodLabel, totals.gross, "Paid", payDate, totals.deductions, totals.net, ""];
        q2cCreateRow(PAYROLL_DB, runId, runCells, {}).then(function (ok) {
          if (!ok) { toast("Could not save the pay run."); return; }
          var jeNum = q2cNextDocNumber("accounting:journal-entries", "JE");
          var jeId = q2cNextRowId("accounting:journal-entries", "je");
          var jeTitle = "JE-" + jeNum;
          var entryCells = [jeId, jeTitle, payDate, "Pay run " + runLabel + " posted (" + periodLabel + ")", "Entity 1"];
          return q2cCreateRow("accounting:journal-entries", jeId, entryCells, {}).then(function (okJe) {
            if (!okJe) { toast("Pay run saved, but the journal entry could not be posted."); return; }
            var l1 = q2cNextRowId("accounting:journal-lines", "jl");
            var line1 = [l1, jeTitle + " - 6000 Payroll expenses", jeId, expenseId, totals.gross, 0, "Pay run " + runLabel + " gross pay"];
            return q2cCreateRow("accounting:journal-lines", l1, line1, {}).then(function (ok1) {
              if (!ok1) { toast("Journal entry saved, but its lines could not be posted."); return; }
              var next = Promise.resolve(true);
              if (totals.deductions > 0) {
                next = next.then(function () {
                  var l2 = q2cNextRowId("accounting:journal-lines", "jl");
                  var line2 = [l2, jeTitle + " - 2030 Payroll liabilities", jeId, liabId, 0, totals.deductions, "Pay run " + runLabel + " deductions withheld"];
                  return q2cCreateRow("accounting:journal-lines", l2, line2, {});
                });
              }
              return next.then(function (ok2) {
                if (!ok2) { toast("Journal entry saved, but a line could not be posted."); return; }
                var l3 = q2cNextRowId("accounting:journal-lines", "jl");
                var line3 = [l3, jeTitle + " - 1000 Business checking", jeId, cashId, 0, totals.net, "Pay run " + runLabel + " net pay by direct deposit"];
                return q2cCreateRow("accounting:journal-lines", l3, line3, {}).then(function (ok3) {
                  if (!ok3) { toast("Journal entry saved, but its cash line could not be posted."); return; }
                  var stubChain = Promise.resolve(true);
                  lines.forEach(function (line) {
                    stubChain = stubChain.then(function (okPrev) {
                      if (!okPrev) return false;
                      var stubId = q2cNextRowId(PAYROLL_STUBS_DB, "ps");
                      var stubCells = [stubId, runLabel + " - " + line.name, markerFor(PAYROLL_DB, runId), markerFor(PAYROLL_EMP_DB, line.id), periodLabel,
                        line.hourly ? payrollMoney2(Number(line.hours) || 0) : "",
                        payrollLineGross(line), payrollDeductionTotal(line.deductions), payrollLineNet(line),
                        payrollDeductionText(line.deductions), "Paid"];
                      return q2cCreateRow(PAYROLL_STUBS_DB, stubId, stubCells, {});
                    });
                  });
                  return stubChain.then(function (okStubs) {
                    if (!okStubs) { toast("Pay run and journal entry posted, but a pay stub could not be saved."); return; }
                    var runRow = seedRow("hr", "payroll", runId);
                    if (runRow) {
                      var jeIdx = q2cColIdx(PAYROLL_DB, "Journal entry");
                      if (jeIdx >= 0) { runRow[jeIdx + 1] = jeId; api.saveSeedCell(PAYROLL_DB, runId, jeIdx, jeId); }
                    }
                    PAYROLL.done = {
                      runId: runId, runLabel: runLabel, jeId: jeId, jeTitle: jeTitle,
                      gross: totals.gross, deductions: totals.deductions, net: totals.net,
                      excluded: lines.filter(function (l) { return !l.bankOk; }).map(function (l) { return l.name; }),
                    };
                    PAYROLL.lines = null;
                    renderPage();
                    toast("Pay run " + runLabel + " finalized: " + moneyFmt(totals.net, "2") + " net, posted as " + jeTitle + ".");
                  });
                });
              });
            });
          });
        });
      }
      /* A pay stub's record panel: the stub as a pay stub reads, not just
         its table columns. Deduction lines come from the Deduction detail
         column ("Label: amount; Label: amount"). */
      function payStubPanelHtml(row) {
        var idx = function (label) { return q2cColIdx(PAYROLL_STUBS_DB, label); };
        var runVal = idx("Pay run") >= 0 ? String(row[idx("Pay run") + 1] || "") : "";
        var empVal = idx("Employee") >= 0 ? String(row[idx("Employee") + 1] || "") : "";
        var period = idx("Period") >= 0 ? String(row[idx("Period") + 1] || "") : "";
        var hours = idx("Hours") >= 0 ? row[idx("Hours") + 1] : "";
        var gross = idx("Gross") >= 0 ? Number(row[idx("Gross") + 1]) || 0 : 0;
        var dedTotal = idx("Deductions") >= 0 ? Number(row[idx("Deductions") + 1]) || 0 : 0;
        var net = idx("Net") >= 0 ? Number(row[idx("Net") + 1]) || 0 : 0;
        var detail = idx("Deduction detail") >= 0 ? String(row[idx("Deduction detail") + 1] || "") : "";
        var runRel = parseRel(runVal), empRel = parseRel(empVal);
        var runId = runRel ? runRel.id : "";
        var empRow = empRel ? seedRow(empRel.module, empRel.key, empRel.id) : null;
        var empName = empRow ? String(empRow[1] || "") : cellText(empVal);
        var rate = empRow ? Number(payrollEmpCell(empRow, "Pay rate")) || 0 : 0;
        var salaryAmount = empRow ? Number(payrollEmpCell(empRow, "Salary amount")) || 0 : 0;
        var payType = empRow ? String(payrollEmpCell(empRow, "Pay type") || "") : "";
        var bankOk = empRow ? payrollHasBank(empRow) : false;
        var dedParsed = payrollParseDeductions(detail);
        var dedRows = dedParsed.lines ? dedParsed.lines.map(function (l) {
          return "<tr><td>" + esc(l.label) + "</td><td class=\"money\">" + moneyFmt(l.amount, "2") + "</td></tr>";
        }).join("") : "";
        var h = '<div class="rel-section"><h3>Pay stub</h3>' +
          "<p><strong>" + esc(empName) + "</strong> \u00b7 " + esc(period) + (runRel ? " \u00b7 " + subRelChip("hr", "payroll", runId) : "") + "</p>" +
          '<table class="report-table"><tbody>' +
          "<tr><td>Pay type</td><td>" + esc(payType) + (payType === "Salary" ? " (fixed " + moneyFmt(salaryAmount, "2") + " per period)" : " (" + moneyFmt(rate, "2") + "/hr)") + "</td></tr>" +
          (hours !== "" && hours != null ? "<tr><td>Hours</td><td>" + esc(String(hours)) + "</td></tr>" : "") +
          "<tr><td>Gross pay</td><td class=\"money\">" + moneyFmt(gross, "2") + "</td></tr>" +
          dedRows +
          "<tr><td>Deductions</td><td class=\"money\">" + moneyFmt(dedTotal, "2") + "</td></tr>" +
          "<tr><td><strong>Net pay</strong></td><td class=\"money\"><strong>" + moneyFmt(net, "2") + "</strong></td></tr>" +
          "</tbody></table>" +
          (bankOk
            ? "<p class=\"result-note\">Direct deposit: " + payrollBankNote(empRow) + ".</p>"
            : "<p class=\"result-note\"><strong>No bank details on file for " + esc(empName) + "</strong>, so this stub was left out of the pay run's direct-deposit file. Add bank details on the employee record to include them next time.</p>") +
          (runId ? '<p><button type="button" class="btn" id="psNacha">Download direct-deposit file (NACHA) for this run</button></p>' : "") +
          "</div>";
        return { html: h, runId: runId };
      }
      function bindPayStubPanel(runId) {
        var b = $("psNacha");
        if (b && runId) b.addEventListener("click", function () { downloadFile("/api/payroll?run=" + encodeURIComponent(runId) + "&format=nacha", "nacha-" + runId + ".txt"); });
      }
      /* ================= Website builder (module 15, builder B) =================
         Content model + publishing + public site. Pages and posts are
         stored as Puck JSON in the Body cell (the shared shape is
         src/lib/website/puck-data.ts); the visual Puck editor itself is
         builder A's. The public site lives under /site and reads the same
         website:* databases. The sidebar ids are wb-* under Website;
         the databases are website:* (see WB_DBKEY above). */
      function wbColIdx(sd, label) {
        if (!sd) return -1;
        for (var i = 0; i < sd.cols.length; i++) if (sd.cols[i][0] === label) return i;
        return -1;
      }
      function wbCell(sd, row, label) {
        var idx = wbColIdx(sd, label);
        return idx < 0 ? "" : (row[idx + 1] == null ? "" : row[idx + 1]);
      }
      /* Website dashboard: counts of published and draft pages and posts,
         categories, tags, media and redirects, recent posts, and links
         out to the public site. */
      function renderWebsiteDashboard() {
        var pages = seedDb("website", "pages");
        var posts = seedDb("website", "posts");
        var cats = seedDb("website", "categories");
        var tags = seedDb("website", "tags");
        var media = seedDb("website", "media");
        var redirects = seedDb("website", "redirects");
        var sites = seedDb("website", "sites");
        var site = sites && sites.rows[0] ? sites.rows[0] : null;
        function count(sd, pred) {
          if (!sd) return 0;
          return sd.rows.filter(pred || function () { return true; }).length;
        }
        var pubPages = count(pages, function (r) { return wbCell(pages, r, "Status") === "Published"; });
        var draftPages = count(pages, function (r) { return wbCell(pages, r, "Status") !== "Published"; });
        var pubPosts = count(posts, function (r) { return wbCell(posts, r, "Status") === "Published"; });
        var draftPosts = count(posts, function (r) { return wbCell(posts, r, "Status") !== "Published"; });
        var recent = (posts ? posts.rows.slice() : []).sort(function (a, b) {
          return String(wbCell(posts, b, "Publish date")).localeCompare(String(wbCell(posts, a, "Publish date")));
        }).slice(0, 5);
        function stat(label, value) {
          return '<div class="wb-stat"><div class="wb-stat-num">' + value + '</div><div class="wb-stat-label">' + esc(label) + "</div></div>";
        }
        var recentHtml = recent.length ? recent.map(function (r) {
          var slug = String(wbCell(posts, r, "Slug") || "");
          var status = String(wbCell(posts, r, "Status") || "");
          var title = esc(cellText(r[1]));
          var link = status === "Published" && slug ? '<a href="/site/' + esc(slug) + '" target="_blank" rel="noreferrer">' + title + "</a>" : title;
          return "<tr><td>" + link + "</td><td>" + esc(status) + "</td><td>" + esc(String(wbCell(posts, r, "Publish date") || "")) + "</td></tr>";
        }).join("") : '<tr><td colspan="3">No posts yet.</td></tr>';
        var pagesHtml = (pages ? pages.rows : []).map(function (r) {
          var slug = String(wbCell(pages, r, "Slug") || "");
          var status = String(wbCell(pages, r, "Status") || "");
          var title = esc(cellText(r[1]));
          var link = status === "Published" && slug ? '<a href="/site/' + esc(slug) + '" target="_blank" rel="noreferrer">' + title + "</a>" : title;
          return "<tr><td>" + link + "</td><td>" + esc(status) + "</td><td>" + esc(slug) + "</td></tr>";
        }).join("") || '<tr><td colspan="3">No pages yet.</td></tr>';
        $("pageInner").innerHTML =
          '<div class="wb-dashboard"><h2>Website</h2>' +
          (site ? '<p class="panel-sub">' + esc(cellText(site[1])) + (site[2] ? " · " + esc(String(site[2])) : "") + ' · <a href="/site" target="_blank" rel="noreferrer">View public site</a></p>' : '<p class="panel-sub"><a href="/site" target="_blank" rel="noreferrer">View public site</a></p>') +
          '<div class="wb-stats">' +
          stat("Published pages", pubPages) + stat("Draft pages", draftPages) +
          stat("Published posts", pubPosts) + stat("Draft posts", draftPosts) +
          stat("Categories", count(cats)) + stat("Tags", count(tags)) +
          stat("Media files", count(media)) + stat("Redirects", count(redirects)) +
          "</div>" +
          '<h3>Recent posts</h3><table class="wb-table"><thead><tr><th>Post</th><th>Status</th><th>Publish date</th></tr></thead><tbody>' + recentHtml + "</tbody></table>" +
          '<h3>Pages</h3><table class="wb-table"><thead><tr><th>Page</th><th>Status</th><th>Slug</th></tr></thead><tbody>' + pagesHtml + "</tbody></table>" +
          '<p class="result-note">Pages and posts are built in the visual editor as Puck blocks and published from the record panel. Changing the slug of a published page writes a redirect, so the old link keeps working.</p></div>';
      }
      /* Record-panel extras for a website page or post: Body validity,
         public / preview links, and the guarded Publish / Unpublish
         actions (the publish route checks slug, Body and collisions). */
      function websitePanelExtrasHtml(sd, dbKey, row) {
        var slug = String(wbCell(sd, row, "Slug") || "");
        var status = String(wbCell(sd, row, "Status") || "");
        var token = String(wbCell(sd, row, "Preview token") || "");
        var body = String(wbCell(sd, row, "Body") || "");
        var bodyNote = "";
        try {
          var parsed = JSON.parse(body);
          var n = parsed && Array.isArray(parsed.content) ? parsed.content.length : 0;
          var okShape = parsed && parsed.root && Array.isArray(parsed.content);
          bodyNote = okShape
            ? '<p class="result-note">Body: valid Puck JSON (' + n + ' block' + (n === 1 ? "" : "s") + '). Edit it visually in the Puck editor, or as JSON in the Body field above.</p>'
            : '<p class="result-note" style="color:#9c3830">Body: valid JSON, but not Puck page data (it needs root and content). This page will show as empty on the public site.</p>';
        } catch (e) {
          bodyNote = '<p class="result-note" style="color:#9c3830">Body: not valid JSON. Fix it before publishing, or the public site will show this page as missing.</p>';
        }
        var links = "";
        if (slug && status === "Published") links = '<p><a href="/site/' + esc(slug) + '" target="_blank" rel="noreferrer">View live page</a></p>';
        else if (slug && token) links = '<p><a href="/site/' + esc(slug) + "?preview=" + esc(token) + '" target="_blank" rel="noreferrer">Open draft preview</a> (only people with this link can see it)</p>';
        else if (slug) links = '<p>No preview link yet. <button type="button" class="btn" data-wb-token>Create preview link</button></p>';
        var action = status === "Published"
          ? '<button type="button" class="btn" data-wb-unpublish>Unpublish</button>'
          : '<button type="button" class="btn" data-wb-publish>Publish</button>';
        return '<div class="wb-panel-extras"><h3>Website</h3>' + bodyNote + links + "<p>" + action + "</p>" +
          '<p class="result-note">Publishing checks the slug and the Body, and refuses a slug that is already live. Changing the slug of a published page writes a redirect from the old URL, so the old link keeps working.</p></div>';
      }
      function bindWebsitePanelExtras(sd, dbKey, row) {
        var rowId = row[0];
        var pub = document.querySelector("[data-wb-publish]");
        if (pub) pub.addEventListener("click", function () { wbPublish(sd, dbKey, row, "publish"); });
        var unpub = document.querySelector("[data-wb-unpublish]");
        if (unpub) unpub.addEventListener("click", function () { wbPublish(sd, dbKey, row, "unpublish"); });
        var tok = document.querySelector("[data-wb-token]");
        if (tok) tok.addEventListener("click", function () {
          if (isPreviewing()) { editBlockedToast(); return; }
          var idx = wbColIdx(sd, "Preview token");
          if (idx < 0) return;
          var token = "wb-preview-" + slugify(cellText(row[1]) || rowId) + "-" + Date.now().toString(36);
          row[idx + 1] = token;
          api.saveSeedCell(dbKey, rowId, idx, token).then(function () {
            renderPage();
            if (state.seedOpen) openSeedRecord(state.seedOpen.module, state.seedOpen.key, rowId);
            toast("Preview link created.");
          });
        });
      }
      function wbPublish(sd, dbKey, row, action) {
        if (isPreviewing()) { editBlockedToast(); return; }
        fetch("/api/website/publish", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ dbKey: dbKey, id: row[0], action: action })
        })
          .then(function (res) { return res.json().catch(function () { return {}; }).then(function (data) { return { ok: res.ok, data: data }; }); })
          .then(function (out) {
            if (!out.ok) { toast(out.data && out.data.error ? out.data.error : "Could not publish."); return; }
            refreshSeedDb(dbKey).then(function () {
              renderPage();
              if (state.seedOpen) openSeedRecord(state.seedOpen.module, state.seedOpen.key, row[0]);
              toast(action === "publish" ? "Published. Live at " + (out.data.url || "") : "Unpublished. The page is a draft again.");
            });
          })
          .catch(function () { toast("Could not reach the server."); });
      }
      /* ================= BPIC diagnostic pipeline + invoicing (Stream C) =================
         AUDIT (why this is a purpose-built page, not the generic board):
         the two board primitives do not fit. The CRM deals board groups by
         the shared stages.json list (New lead, Contacted, Qualified,
         Proposal, Negotiation, Won, Lost), the generic sales cycle, and the
         bpic:companies Status column holds prospect status (New, ...), not
         a journey stage. Adding the six diagnostic stages to the shared
         stages.json would put them in every Entity 1 deal's stage dropdown
         and add six empty columns to the generic deals board. So this page
         is BPIC-specific, but it still runs on the existing deals
         primitive: one BPIC deal (crm:deals, entity "Entity 2") is one
         diagnostic engagement, with its company and contact relations and
         its value (the $1,000 diagnostic fee) intact. The diagnostic stage
         lives on the deal record itself as `diagStage` (CRM records are
         stored as JSON, so the extra field persists through
         api.saveCrmRecords; a deal without one reads as "Lead"), plus
         `supportMonthly` and `supportTerm` for the support-plan math.
         Nothing here touches the generic stage list or the seed data.
         Invoicing reuses the quote-to-cash invoice rows and the Stripe
         collect/verify/record-payment flows unchanged: a BPIC invoice is
         an ordinary accounting:invoices-and-payments row whose journal
         entry posts in Entity 2, which is what makes it an Entity 2
         invoice (q2cEntityOfInvoice) and what makes Stripe post the
         payment in Entity 2's chart. No server change was needed: the
         Stripe checkout route is invoice-generic (no Entity 1 or
         sales-order assumption). */
      var BPIC_DIAG_FEE = 1000;
      var BPIC_SUPPORT_MONTHLY_MIN = 1500;
      var BPIC_SUPPORT_FIRST_MONTH_OFF = 1000;
      var BPIC_FREE_WEBSITE_THRESHOLD = 10000;
      var BPIC_DIAG_STAGES = ["Lead", "Diagnostic booked", "Diagnostic delivered", "Support plan proposed", "Support plan active", "Done"];
      var BPIC_DIAG_STAGE_COLORS = {
        "Lead": { bg: "#eef0f2", fg: "#5a6068" },
        "Diagnostic booked": { bg: "#e3ecf5", fg: "#33597e" },
        "Diagnostic delivered": { bg: "#e6e0f2", fg: "#54448a" },
        "Support plan proposed": { bg: "#fdf0da", fg: "#8a6116" },
        "Support plan active": { bg: "#e0f0e4", fg: "#2e6b4f" },
        "Done": { bg: "#e0f0e4", fg: "#2e6b4f" }
      };
      function bpicDiagStage(rec) {
        var s = rec ? rec.diagStage : null;
        return BPIC_DIAG_STAGES.indexOf(s) !== -1 ? s : "Lead";
      }
      function bpicSupportMonthly(rec) {
        var n = Number(rec ? rec.supportMonthly : 0);
        return n > 0 ? Math.round(n) : BPIC_SUPPORT_MONTHLY_MIN;
      }
      function bpicSupportTerm(rec) {
        var n = Number(rec ? rec.supportTerm : 0);
        return n >= 3 && n <= 6 ? n : 6;
      }
      /* Support-plan math, shown per deal. The free-website rule counts
         diagnostic + support BEFORE the $1,000 first-month discount:
         base 6-month plan qualifies ($1,000 + 6 x $1,500 = $10,000 exactly),
         base 3-month does not ($1,000 + 3 x $1,500 = $5,500). The discount
         itself only lowers what the client pays: first month
         $1,500 - $1,000 = $500, support total after discount $8,000. */
      function bpicSupportMath(rec) {
        var monthly = bpicSupportMonthly(rec);
        var term = bpicSupportTerm(rec);
        var supportTotal = monthly * term;
        var firstMonthDue = Math.max(0, monthly - BPIC_SUPPORT_FIRST_MONTH_OFF);
        return {
          monthly: monthly, term: term, supportTotal: supportTotal,
          firstMonthDue: firstMonthDue,
          totalDue: supportTotal - BPIC_SUPPORT_FIRST_MONTH_OFF,
          combinedBeforeDiscount: BPIC_DIAG_FEE + supportTotal,
          qualifies: (BPIC_DIAG_FEE + supportTotal) >= BPIC_FREE_WEBSITE_THRESHOLD
        };
      }
      function bpicDeals() {
        var d = DBS.deals;
        if (!d) return [];
        return d.records.filter(function (r) { return crmRecordVisible("deals", r); });
      }
      function bpicSaveDeal(rec) {
        api.saveCrmRecords([{ db: "deals", rec: rec }]);
      }
      function bpicPipelineGuard() {
        if (state.activeEntity !== "Entity 2") {
          $("pageInner").innerHTML = '<div class="placeholder-box"><span class="ph-ic">' + ICONS.target + '</span><h2>BPIC lives in Entity 2</h2>' +
            "<p>This page belongs to Entity 2 (Business Process Improvement Consultant). Switch entities above to see it.</p></div>";
          return false;
        }
        return true;
      }
      function renderBpicPipeline() {
        if (!bpicPipelineGuard()) return;
        var deals = bpicDeals();
        var editable = canEditDb("crm:deals");
        var head = '<p class="result-note" style="margin:0 0 10px">One deal is one $1,000 diagnostic engagement. Drag a card to another column, or use its stage menu, to move it along. ' +
          'The support plan starts at $1,500 a month for 3 to 6 months, with $1,000 off the first month when it starts within 30 days. ' +
          'Diagnostic + support of $10,000 or more before the discount earns the free website build (up to 5 pages; domain and hosting not included). Base 6-month qualifies at exactly $10,000; base 3-month does not.</p>' +
          (editable
            ? '<p style="margin:0 0 14px"><button type="button" class="btn btn-primary" id="bpicNewDiag">+ New diagnostic</button></p>'
            : '<p style="margin:0 0 14px">' + readOnlyTagHtml() + '</p>');
        var cols = BPIC_DIAG_STAGES.map(function (stage) {
          var inCol = deals.filter(function (r) { return bpicDiagStage(r) === stage; });
          var color = BPIC_DIAG_STAGE_COLORS[stage];
          var sum = inCol.reduce(function (s, r) { return s + (Number(r.value) || 0); }, 0);
          var cards = inCol.map(function (r) { return bpicPipelineCard(r, editable); }).join("");
          return '<section class="board-col" data-col="' + esc(stage) + '">' +
            '<div class="board-col-head"><span class="board-drag" aria-hidden="true">⋮⋮</span><span class="pill" style="background:' + color.bg + ';color:' + color.fg + '">' + esc(stage) + '</span>' +
            '<span class="n">' + inCol.length + '</span>' +
            (sum ? '<span class="sum">' + money(sum) + '</span>' : "") + "</div>" +
            (cards || '<div class="board-empty">Nothing here</div>') + "</section>";
        }).join("");
        $("pageInner").innerHTML = head + '<div class="board board-cards-medium">' + cols + "</div>" +
          '<p class="result-note" style="margin-top:10px">Drag a card to another column to change its diagnostic stage. The monthly price and term on a card are the support plan being proposed for that deal; changing them updates the math on the card and the invoice amounts offered on the Invoicing page.</p>';
        bindBpicPipelineEvents(editable);
      }
      function bpicPipelineCard(r, editable) {
        var m = bpicSupportMath(r);
        var stageOpts = BPIC_DIAG_STAGES.map(function (s) {
          return '<option value="' + esc(s) + '"' + (s === bpicDiagStage(r) ? " selected" : "") + ">" + esc(s) + "</option>";
        }).join("");
        var termOpts = [3, 4, 5, 6].map(function (t) {
          return '<option value="' + t + '"' + (t === m.term ? " selected" : "") + ">" + t + " months</option>";
        }).join("");
        return '<article class="deal-card" draggable="' + (editable ? "true" : "false") + '" role="button" tabindex="0" aria-label="' + esc(r.name) + '" data-bpic-open="' + r.id + '" data-bpic-drag="' + r.id + '">' +
          '<div class="dc-title">' + esc(r.name) + '</div><div class="dc-co">' + esc(r.company || "No company yet") + "</div>" +
          '<div class="dc-meta"><span class="dc-value">Diagnostic ' + money(Number(r.value) || BPIC_DIAG_FEE) + "</span><span>" + fmtDate(r.next) + "</span></div>" +
          '<div class="dc-meta" style="display:block;margin-top:8px">' +
          "<div>Support: <strong>" + money(m.monthly) + "/mo</strong> x " + m.term + " mo = <strong>" + money(m.supportTotal) + "</strong></div>" +
          "<div>First month after $1,000 off: <strong>" + money(m.firstMonthDue) + "</strong> · Support after discount: " + money(m.totalDue) + "</div>" +
          "<div>Diagnostic + support: <strong>" + money(m.combinedBeforeDiscount) + "</strong> · Free website: <strong>" + (m.qualifies ? "Yes" : "No") + "</strong></div>" +
          "</div>" +
          (editable
            ? '<div style="display:flex;gap:6px;margin-top:8px;flex-wrap:wrap">' +
              '<label style="font-size:12px">Stage <select data-bpic-stage="' + r.id + '" aria-label="Diagnostic stage for ' + esc(r.name) + '">' + stageOpts + "</select></label>" +
              '<label style="font-size:12px">$/mo <input type="number" min="1500" step="50" value="' + m.monthly + '" data-bpic-monthly="' + r.id + '" style="width:90px" aria-label="Support monthly price for ' + esc(r.name) + '"></label>' +
              '<label style="font-size:12px">Term <select data-bpic-term="' + r.id + '" aria-label="Support term for ' + esc(r.name) + '">' + termOpts + "</select></label>" +
              "</div>"
            : "") +
          "</article>";
      }
      function bindBpicPipelineEvents(editable) {
        var nb = $("bpicNewDiag");
        if (nb) nb.addEventListener("click", function () {
          var d = DBS.deals;
          if (!d) return;
          var id = "r" + Date.now();
          var base = {
            id: id, name: "New diagnostic", owner: 0,
            stage: "New lead", diagStage: "Lead",
            value: BPIC_DIAG_FEE, next: TODAY,
            company: "", companyId: null, contact: "", contactId: null,
            entity: "Entity 2", location: "Remote", department: "Sales", project: "",
            supportMonthly: BPIC_SUPPORT_MONTHLY_MIN, supportTerm: 6
          };
          d.records.unshift(base);
          (META["crm:deals"] = META["crm:deals"] || {})[id] = { createdAt: TODAY, createdBy: OWNERS[base.owner].name, updatedAt: TODAY, updatedBy: OWNERS[base.owner].name };
          api.createCrmRecord("deals", base);
          renderPage();
          openRecordIn("deals", id);
          toast("New diagnostic added. Fill in the company and contact on the right.");
        });
        Array.prototype.forEach.call($("pageInner").querySelectorAll("[data-bpic-open]"), function (el) {
          el.addEventListener("click", function (e) {
            if (e.target.closest("select, input")) return;
            openRecordIn("deals", el.getAttribute("data-bpic-open"));
          });
          el.addEventListener("keydown", function (e) {
            if ((e.key === "Enter" || e.key === " ") && !e.target.closest("select, input")) { e.preventDefault(); openRecordIn("deals", el.getAttribute("data-bpic-open")); }
          });
        });
        if (!editable) return;
        function dealById(id) {
          return (DBS.deals ? DBS.deals.records : []).filter(function (x) { return x.id === id; })[0] || null;
        }
        function moveDeal(id, stage) {
          var r = dealById(id);
          if (!r || bpicDiagStage(r) === stage) return;
          r.diagStage = stage;
          bpicSaveDeal(r);
          toast(r.name + " moved to " + stage + ".");
          renderPage();
        }
        Array.prototype.forEach.call($("pageInner").querySelectorAll("[data-bpic-stage]"), function (sel) {
          sel.addEventListener("change", function () { moveDeal(sel.getAttribute("data-bpic-stage"), sel.value); });
        });
        Array.prototype.forEach.call($("pageInner").querySelectorAll("[data-bpic-monthly]"), function (inp) {
          inp.addEventListener("change", function () {
            var r = dealById(inp.getAttribute("data-bpic-monthly"));
            if (!r) return;
            var n = Math.round(Number(inp.value) || 0);
            if (n < BPIC_SUPPORT_MONTHLY_MIN) { toast("The support plan starts at $1,500 a month."); renderPage(); return; }
            r.supportMonthly = n;
            bpicSaveDeal(r);
            renderPage();
          });
        });
        Array.prototype.forEach.call($("pageInner").querySelectorAll("[data-bpic-term]"), function (sel) {
          sel.addEventListener("change", function () {
            var r = dealById(sel.getAttribute("data-bpic-term"));
            if (!r) return;
            r.supportTerm = Number(sel.value);
            bpicSaveDeal(r);
            renderPage();
          });
        });
        /* Drag and drop between columns, same pattern as the CRM board:
           the card carries the deal id, the column carries the stage. */
        var dragId = null;
        Array.prototype.forEach.call($("pageInner").querySelectorAll("[data-bpic-drag]"), function (card) {
          card.addEventListener("dragstart", function (e) {
            dragId = card.getAttribute("data-bpic-drag");
            card.classList.add("dragging");
            if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
          });
          card.addEventListener("dragend", function () { card.classList.remove("dragging"); });
        });
        Array.prototype.forEach.call($("pageInner").querySelectorAll(".board-col"), function (col) {
          col.addEventListener("dragover", function (e) { e.preventDefault(); col.classList.add("drag-over"); });
          col.addEventListener("dragleave", function () { col.classList.remove("drag-over"); });
          col.addEventListener("drop", function (e) {
            e.preventDefault(); col.classList.remove("drag-over");
            if (!dragId) return;
            moveDeal(dragId, col.getAttribute("data-col"));
            dragId = null;
          });
        });
      }
      /* ================= BPIC invoicing =================
         Lists the Entity 2 invoices (accounting:invoices-and-payments rows
         whose journal entry posts in Entity 2) and issues new ones. A BPIC
         invoice is an ordinary invoice row: no sales order, one invoice
         line, tax rate 0 (the 7% default would turn a $1,000 diagnostic
         into $1,070 on the first line edit), due in 30 days, Status Sent,
         and its journal entry posted in Entity 2 (Dr Receivables 1100 /
         Cr Service revenue 4000 in Entity 2's chart). Collecting, verifying
         and recording payments reuse the existing Stripe flows untouched:
         Collect opens Stripe Checkout for the amount owed, Verify asks
         Stripe whether the linked session is paid, Record payment posts the
         cash entry in the invoice's entity. */
      function bpicInvoices() {
        var sd = SEED[Q2C_INVOICES];
        if (!sd) return [];
        return sd.rows.filter(function (row) { return q2cEntityOfInvoice(row) === "Entity 2"; });
      }
      function renderBpicInvoicing() {
        if (!bpicPipelineGuard()) return;
        var deals = bpicDeals();
        var editable = canEditDb(Q2C_INVOICES);
        var invoices = bpicInvoices();
        var amtIdx = q2cColIdx(Q2C_INVOICES, "Amount");
        var paidIdx = q2cColIdx(Q2C_INVOICES, "Amount paid");
        var owedIdx = q2cColIdx(Q2C_INVOICES, "Amount owed");
        var dueIdx = q2cColIdx(Q2C_INVOICES, "Due date");
        var statusIdx = q2cColIdx(Q2C_INVOICES, "Status");
        var coIdx = q2cColIdx(Q2C_INVOICES, "Company");
        var dealOpts = deals.map(function (d) {
          var m = bpicSupportMath(d);
          return '<option value="' + esc(d.id) + '">' + esc(d.name + (d.company ? " — " + d.company : "")) + " (" + esc(bpicDiagStage(d)) + ", " + money(m.monthly) + "/mo x " + m.term + " mo)</option>";
        }).join("");
        var rowsHtml = invoices.map(function (row) {
          var owed = owedIdx >= 0 ? Number(row[owedIdx + 1] || 0) : 0;
          var status = statusIdx >= 0 ? String(row[statusIdx + 1] || "") : "";
          return "<tr><td><button type=\"button\" class=\"linklike\" data-bpic-inv-open=\"" + esc(row[0]) + "\">" + esc(String(row[1] || "")) + "</button></td>" +
            "<td>" + esc(String(coIdx >= 0 ? row[coIdx + 1] || "" : "")) + "</td>" +
            '<td class="money">' + money(amtIdx >= 0 ? Number(row[amtIdx + 1] || 0) : 0) + "</td>" +
            '<td class="money">' + money(paidIdx >= 0 ? Number(row[paidIdx + 1] || 0) : 0) + "</td>" +
            '<td class="money">' + money(owed) + "</td>" +
            "<td>" + esc(dueIdx >= 0 ? String(row[dueIdx + 1] || "") : "") + "</td>" +
            "<td>" + esc(status) + "</td>" +
            "<td>" + (owed > 0
              ? '<button type="button" class="btn btn-small" data-bpic-inv-collect="' + esc(row[0]) + '">Collect with Stripe</button> <button type="button" class="btn btn-small" data-bpic-inv-verify="' + esc(row[0]) + '">Verify payment</button> <button type="button" class="btn btn-small" data-bpic-inv-record="' + esc(row[0]) + '">Record payment</button>'
              : '<span class="result-note">Paid</span>') + "</td></tr>";
        }).join("");
        $("pageInner").innerHTML =
          '<p class="result-note" style="margin:0 0 10px">Invoices for Entity 2 only. A diagnostic invoice is the flat $1,000 fee. A support-plan invoice bills one month: the first month is the monthly price less the $1,000 first-month discount, later months bill the full monthly price. Invoices post to Entity 2\u2019s books, and Stripe collects the amount owed.</p>' +
          '<p class="result-note" id="bpicStripeNote">Checking Stripe setup…</p>' +
          (editable && deals.length
            ? '<section style="margin:0 0 18px"><h2 style="margin:0 0 8px">Issue an invoice</h2>' +
              '<div style="display:flex;gap:8px;flex-wrap:wrap;align-items:end">' +
              '<label style="font-size:12px">Deal<br><select id="bpicInvDeal">' + dealOpts + "</select></label>" +
              '<label style="font-size:12px">Type<br><select id="bpicInvKind"><option value="diagnostic">Diagnostic — $1,000</option><option value="support-first">Support plan — first month ($1,000 off)</option><option value="support-month">Support plan — later month (full price)</option></select></label>' +
              '<label style="font-size:12px">Amount<br><input id="bpicInvAmount" type="number" min="0" step="1" style="width:110px"></label>' +
              '<button type="button" class="btn btn-primary" id="bpicInvCreate">Create invoice</button>' +
              "</div><p class=\"result-note\" style=\"margin:8px 0 0\">The amount fills in from the deal and type; change it before creating if the agreed price differs. Due in 30 days.</p></section>"
            : (editable ? '<p class="result-note">No BPIC deals yet. Add one from the Diagnostic pipeline first.</p>' : "<p>" + readOnlyTagHtml() + "</p>")) +
          (invoices.length
            ? '<div class="table-wrap"><table class="db"><thead><tr><th>Invoice</th><th>Company</th><th>Amount</th><th>Paid</th><th>Owed</th><th>Due date</th><th>Status</th><th>Actions</th></tr></thead><tbody>' + rowsHtml + "</tbody></table></div>"
            : '<div class="placeholder-box"><h2>No Entity 2 invoices yet</h2><p>Issue the first one above. It will appear here and in Accounting &gt; Invoices and payments, posted to Entity 2.</p></div>');
        bpicRefreshStripeNote();
        bindBpicInvoicingEvents(editable);
      }
      function bpicRefreshStripeNote() {
        var note = $("bpicStripeNote");
        if (!note) return;
        if (q2cStripeStatus) { note.innerHTML = q2cStripeNoteHtml(q2cStripeStatus); return; }
        fetch("/api/stripe/publishable-key").then(function (res) {
          if (!res.ok) {
            q2cStripeStatus = { configured: false, mode: "test" };
            note.innerHTML = q2cStripeNotSetupHtml();
            return null;
          }
          return res.json().then(function (json) {
            q2cStripeStatus = { configured: true, mode: (json && json.mode) || "test" };
            note.textContent = q2cStripeNoteHtml(q2cStripeStatus);
          });
        }).catch(function () {
          q2cStripeStatus = null;
          note.textContent = "Could not check Stripe setup. The Collect payment button will report the Stripe status when you use it.";
        });
      }
      function bpicInvoiceAmountFor(deal, kind) {
        var m = bpicSupportMath(deal);
        if (kind === "support-first") return m.firstMonthDue;
        if (kind === "support-month") return m.monthly;
        return BPIC_DIAG_FEE;
      }
      function bpicInvoiceLabelFor(deal, kind) {
        var who = deal.company || deal.name;
        if (kind === "support-first") return "BPIC Support plan — first month, " + who + " ($1,000 first-month discount applied)";
        if (kind === "support-month") return "BPIC Support plan — monthly, " + who;
        return "BPIC Diagnostic — " + who;
      }
      function bindBpicInvoicingEvents(editable) {
        var sd = SEED[Q2C_INVOICES];
        function rowById(id) {
          if (!sd) return null;
          return sd.rows.filter(function (r) { return r[0] === id; })[0] || null;
        }
        var dealSel = $("bpicInvDeal"), kindSel = $("bpicInvKind"), amtInp = $("bpicInvAmount");
        function syncAmount() {
          if (!dealSel || !kindSel || !amtInp) return;
          var deal = bpicDeals().filter(function (d) { return d.id === dealSel.value; })[0];
          if (!deal) return;
          amtInp.value = String(bpicInvoiceAmountFor(deal, kindSel.value));
        }
        if (dealSel) dealSel.addEventListener("change", syncAmount);
        if (kindSel) kindSel.addEventListener("change", syncAmount);
        syncAmount();
        var createBtn = $("bpicInvCreate");
        if (createBtn && editable) createBtn.addEventListener("click", function () {
          var deal = bpicDeals().filter(function (d) { return d.id === (dealSel ? dealSel.value : ""); })[0];
          if (!deal) { toast("Pick a deal first."); return; }
          var kind = kindSel ? kindSel.value : "diagnostic";
          var amount = Math.round(Number(amtInp ? amtInp.value : 0) || 0);
          if (amount <= 0) { toast("Enter an amount greater than zero."); return; }
          var label = bpicInvoiceLabelFor(deal, kind);
          openModal("Create invoice?", label + " · " + money(amount) + ".",
            '<p class="m-sub" style="margin:0">An Entity 2 invoice will be created for ' + money(amount) + ', due in 30 days. It posts Dr Receivables 1100 / Cr Service revenue 4000 in Entity 2\u2019s books. Collect it with Stripe from this page once it exists.</p>',
            "Create invoice", function () {
              closeModal();
              var num = q2cNextDocNumber(Q2C_INVOICES, "INV");
              var invId = q2cNextRowId(Q2C_INVOICES, "in");
              recurPostInvoiceJe("INV-" + num, TODAY, amount, "Entity 2").then(function (jeId) {
                var cells = [invId, "INV-" + num,
                  deal.company || "",
                  "",
                  amount, 0, amount, q2cAddDays(TODAY, 30), "Sent",
                  deal.location || "", deal.department || "Sales", deal.project || "",
                  jeId || "", ""];
                return q2cCreateRow(Q2C_INVOICES, invId, cells, { taxrate: 0 });
              }).then(function (ok) {
                if (!ok) { toast("Could not create the invoice."); return null; }
                var lid = q2cNextRowId(Q2C_INVOICE_LINES, "il");
                var lcells = [lid, label, markerFor(Q2C_INVOICES, invId), ""];
                return q2cCreateRow(Q2C_INVOICE_LINES, lid, lcells, { qty: 1, unitprice: amount, linetotal: amount });
              }).then(function (ok) {
                if (ok === null) return;
                state.module = "accounting"; state.selected = "accounting"; state.sub = "invoices-and-payments";
                closeSidebarMobile();
                renderPage();
                openSeedRecord("accounting", "invoices-and-payments", invId);
                toast("Invoice INV-" + num + " created for " + money(amount) + ".");
              });
            });
        });
        Array.prototype.forEach.call($("pageInner").querySelectorAll("[data-bpic-inv-open]"), function (el) {
          el.addEventListener("click", function () { openSeedRecord("accounting", "invoices-and-payments", el.getAttribute("data-bpic-inv-open")); });
        });
        Array.prototype.forEach.call($("pageInner").querySelectorAll("[data-bpic-inv-collect]"), function (el) {
          el.addEventListener("click", function () { var row = rowById(el.getAttribute("data-bpic-inv-collect")); if (row) q2cCollectWithStripe(row); });
        });
        Array.prototype.forEach.call($("pageInner").querySelectorAll("[data-bpic-inv-verify]"), function (el) {
          el.addEventListener("click", function () { var row = rowById(el.getAttribute("data-bpic-inv-verify")); if (row) stVerifyPayment(row); });
        });
        Array.prototype.forEach.call($("pageInner").querySelectorAll("[data-bpic-inv-record]"), function (el) {
          el.addEventListener("click", function () { var row = rowById(el.getAttribute("data-bpic-inv-record")); if (row) q2cRecordPaymentFlow(row, false); });
        });
      }
      /* ================= MBP sales dashboard + invoicing =================
         Murphy Bed Plans workspace (Entity 5). Same shapes as the BPIC
         pipeline/invoicing block above, over mbp:orders instead of
         deals: the dashboard aggregates mbp:orders rows, and invoicing
         issues INV- invoices whose journal entry posts in Entity 5.
         mbp: databases carry no Entity column; they are Entity 5 by
         prefix (see entityTagOf), so every row read goes through
         seedRowVisible and every column is read by label via
         mbpColIdx, never by position. Sample orders (Status "Sample")
         are not real sales: they are excluded from every sales number
         and from invoicing and My Day, and shown only as their own
         count. Pricing: a full build plan is $100, an AI-assisted
         design is $5. The exit-math target is 439 plans a month at
         $100, $43,900 a month in revenue. */
      var MBP_PLAN_PRICE = 100;
      var MBP_AI_ASSIST_PRICE = 5;
      var MBP_EXIT_MONTHLY_PLANS = 439;
      var MBP_EXIT_MONTHLY_REVENUE = MBP_EXIT_MONTHLY_PLANS * MBP_PLAN_PRICE;
      /* Column position (into SEED cols) for a label, or -1: same rule
         as the colIdx helper inside myDayItems, shared here so the
         dashboard, invoicing, and My Day MBP lists all read columns
         by label. A -1 skips that list or metric instead of reading
         the row id. */
      function mbpColIdx(dbKey, label) {
        var sd = SEED[dbKey];
        if (!sd) return -1;
        for (var i = 0; i < sd.cols.length; i++) if (sd.cols[i][0] === label) return i;
        return -1;
      }
      /* Display title for an mbp: row: the first of the candidate
         label columns that exists and is non-empty, else the
         database's title column (the first column in cols). */
      function mbpTitleCell(dbKey, r, labels) {
        for (var i = 0; i < labels.length; i++) {
          var c = mbpColIdx(dbKey, labels[i]);
          if (c !== -1) { var v = cellText(r[c + 1]); if (v) return v; }
        }
        var sd = SEED[dbKey];
        if (sd && sd.cols.length) return cellText(r[1]) || String(r[0] || "");
        return String(r[0] || "");
      }
      function mbpOrderCustomer(r) { return mbpTitleCell("mbp:orders", r, ["Customer", "Order", "Plan"]); }
      function mbpIsSampleOrder(r) {
        var c = mbpColIdx("mbp:orders", "Status");
        return c !== -1 && String(r[c + 1] || "") === "Sample";
      }
      function mbpOrders() {
        var sd = SEED["mbp:orders"];
        if (!sd) return [];
        return sd.rows.filter(function (r) { return seedRowVisible("mbp:orders", r); });
      }
      function mbpRealOrders() {
        return mbpOrders().filter(function (r) { return !mbpIsSampleOrder(r); });
      }
      function mbpGuard() {
        if (state.activeEntity !== "Entity 5") {
          $("pageInner").innerHTML = '<div class="placeholder-box"><span class="ph-ic">' + ICONS.target + '</span><h2>Murphy Bed Plans lives in Entity 5</h2>' +
            "<p>This page belongs to Entity 5 (Murphy Bed Plans). Switch entities above to see it.</p></div>";
          return false;
        }
        return true;
      }
      function renderMbpDashboard() {
        if (!mbpGuard()) return;
        var orders = mbpRealOrders();
        var sampleCount = mbpOrders().length - orders.length;
        var amtIdx = mbpColIdx("mbp:orders", "Amount");
        var dateIdx = mbpColIdx("mbp:orders", "Order date");
        var typeIdx = mbpColIdx("mbp:orders", "Type");
        if (typeIdx === -1) typeIdx = mbpColIdx("mbp:orders", "Kind");
        var monthPrefix = String(TODAY).slice(0, 7);
        var monthLabel = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"][Number(String(TODAY).slice(5, 7)) - 1] + " " + String(TODAY).slice(0, 4);
        var revenue = 0, planCount = 0, monthPlans = 0, aiCount = 0, aiRevenue = 0;
        orders.forEach(function (r) {
          var amt = amtIdx !== -1 ? Number(r[amtIdx + 1] || 0) : 0;
          revenue += amt;
          /* An AI-assisted design is $5; when the orders table carries
             a Type/Kind column it is identified by that instead. It is
             a prerequisite purchase, not a plan sale, so it counts in
             revenue but never in plans sold or the monthly target. */
          var isAi = typeIdx !== -1 ? /ai/i.test(String(r[typeIdx + 1] || "")) : amt === MBP_AI_ASSIST_PRICE;
          if (isAi) { aiCount += 1; aiRevenue += amt; return; }
          planCount += 1;
          if (dateIdx !== -1 && String(r[dateIdx + 1] || "").slice(0, 7) === monthPrefix) monthPlans += 1;
        });
        var progress = monthPlans / MBP_EXIT_MONTHLY_PLANS;
        var pct = Math.round(progress * 100);
        function mbpStat(label, big, sub) {
          return '<a href="#/mbp/orders" style="flex:1;min-width:180px;border:1px solid var(--line,#d8dee3);border-radius:10px;padding:14px 16px;text-decoration:none;color:inherit;display:block">' +
            '<div style="font-size:12px;color:#5a6068">' + esc(label) + '</div>' +
            '<div style="font-size:28px;font-weight:700;margin:4px 0">' + esc(big) + '</div>' +
            '<div style="font-size:12px;color:#5a6068">' + esc(sub) + '</div></a>';
        }
        $("pageInner").innerHTML =
          '<p class="result-note" style="margin:0 0 10px">Murphy Bed Plans sales, from the Orders table. Sample orders are not real sales: they are left out of every number below and counted separately. Each metric opens the Orders page.</p>' +
          (orders.length === 0
            ? '<div class="placeholder-box"><h2>No real orders yet</h2><p>0 plans sold, $0 revenue. Sample orders do not count as sales. The first real order will show up here as soon as it is added to Orders.</p></div>'
            : "") +
          '<div style="display:flex;gap:10px;flex-wrap:wrap;margin:0 0 14px">' +
          mbpStat("Plans sold", String(planCount), money(revenue) + " revenue in total") +
          mbpStat("Revenue", money(revenue), orders.length + " non-sample order" + (orders.length === 1 ? "" : "s")) +
          mbpStat("Orders this month", String(monthPlans), monthLabel + " · " + pct + "% of the " + MBP_EXIT_MONTHLY_PLANS + "-plan monthly target") +
          mbpStat("Exit-math target", money(MBP_EXIT_MONTHLY_REVENUE) + "/mo", MBP_EXIT_MONTHLY_PLANS + " plans a month at " + money(MBP_PLAN_PRICE)) +
          "</div>" +
          '<div style="margin:0 0 14px"><div style="font-size:12px;color:#5a6068;margin-bottom:6px">Progress to this month\u2019s target: ' + monthPlans + " of " + MBP_EXIT_MONTHLY_PLANS + " plans (" + pct + '%)</div>' +
          '<div style="height:10px;border-radius:5px;background:#eef0f2;overflow:hidden"><div style="height:10px;width:' + Math.min(100, pct) + '%;background:#2e6b4f"></div></div></div>' +
          (aiCount
            ? '<p class="result-note">AI-assisted designs: ' + aiCount + " order" + (aiCount === 1 ? "" : "s") + " · " + money(aiRevenue) + " at " + money(MBP_AI_ASSIST_PRICE) + " each. These are included in Revenue above but not in Plans sold or the monthly target.</p>"
            : "") +
          '<p class="result-note">Sample orders: ' + sampleCount + '. They are test rows, not real sales, and are excluded from plans sold, revenue, and the monthly target.</p>' +
          '<p><a class="btn btn-primary" href="#/mbp/orders">Open Orders</a></p>';
      }
      /* ================= MBP invoicing =================
         Lists the Entity 5 invoices (accounting:invoices-and-payments
         rows whose journal entry posts in Entity 5) and issues new
         ones from mbp:orders rows. An MBP invoice is an ordinary
         invoice row: no sales order, one invoice line, tax rate 0
         (the 7% default would turn a $100 plan into $107 on the first
         line edit), due in 30 days, Status Sent, and its journal
         entry posted in Entity 5 (Dr Receivables 1100 / Cr Service
         revenue 4000 in Entity 5's chart). Invoice numbers stay on
         the global INV- sequence; the entity MBP- prefix is stored
         data only and is not used by the creator, same as BPIC.
         Collecting, verifying and recording payments reuse the
         existing Stripe flows untouched. */
      function mbpInvoices() {
        var sd = SEED[Q2C_INVOICES];
        if (!sd) return [];
        return sd.rows.filter(function (row) { return q2cEntityOfInvoice(row) === "Entity 5"; });
      }
      function renderMbpInvoicing() {
        if (!mbpGuard()) return;
        var orders = mbpRealOrders();
        var editable = canEditDb(Q2C_INVOICES);
        var invoices = mbpInvoices();
        var amtIdx = q2cColIdx(Q2C_INVOICES, "Amount");
        var paidIdx = q2cColIdx(Q2C_INVOICES, "Amount paid");
        var owedIdx = q2cColIdx(Q2C_INVOICES, "Amount owed");
        var dueIdx = q2cColIdx(Q2C_INVOICES, "Due date");
        var statusIdx = q2cColIdx(Q2C_INVOICES, "Status");
        var coIdx = q2cColIdx(Q2C_INVOICES, "Company");
        var oAmtIdx = mbpColIdx("mbp:orders", "Amount");
        var oDateIdx = mbpColIdx("mbp:orders", "Order date");
        var orderOpts = orders.map(function (r) {
          var amt = oAmtIdx !== -1 ? Number(r[oAmtIdx + 1] || 0) : 0;
          var when = oDateIdx !== -1 ? String(r[oDateIdx + 1] || "") : "";
          return '<option value="' + esc(r[0]) + '">' + esc(mbpOrderCustomer(r) + " — " + money(amt) + (when ? " · " + when : "")) + "</option>";
        }).join("");
        var rowsHtml = invoices.map(function (row) {
          var owed = owedIdx >= 0 ? Number(row[owedIdx + 1] || 0) : 0;
          var status = statusIdx >= 0 ? String(row[statusIdx + 1] || "") : "";
          return "<tr><td><button type=\"button\" class=\"linklike\" data-mbp-inv-open=\"" + esc(row[0]) + "\">" + esc(String(row[1] || "")) + "</button></td>" +
            "<td>" + esc(String(coIdx >= 0 ? row[coIdx + 1] || "" : "")) + "</td>" +
            '<td class="money">' + money(amtIdx >= 0 ? Number(row[amtIdx + 1] || 0) : 0) + "</td>" +
            '<td class="money">' + money(paidIdx >= 0 ? Number(row[paidIdx + 1] || 0) : 0) + "</td>" +
            '<td class="money">' + money(owed) + "</td>" +
            "<td>" + esc(dueIdx >= 0 ? String(row[dueIdx + 1] || "") : "") + "</td>" +
            "<td>" + esc(status) + "</td>" +
            "<td>" + (owed > 0
              ? '<button type="button" class="btn btn-small" data-mbp-inv-collect="' + esc(row[0]) + '">Collect with Stripe</button> <button type="button" class="btn btn-small" data-mbp-inv-verify="' + esc(row[0]) + '">Verify payment</button> <button type="button" class="btn btn-small" data-mbp-inv-record="' + esc(row[0]) + '">Record payment</button>'
              : '<span class="result-note">Paid</span>') + "</td></tr>";
        }).join("");
        $("pageInner").innerHTML =
          '<p class="result-note" style="margin:0 0 10px">Invoices for Entity 5 only. A full build plan invoices at $100; an AI-assisted design invoices at $5. Invoices post to Entity 5\u2019s books, and Stripe collects the amount owed.</p>' +
          '<p class="result-note" id="mbpStripeNote">Checking Stripe setup…</p>' +
          (editable && orders.length
            ? '<section style="margin:0 0 18px"><h2 style="margin:0 0 8px">Issue an invoice</h2>' +
              '<div style="display:flex;gap:8px;flex-wrap:wrap;align-items:end">' +
              '<label style="font-size:12px">Order<br><select id="mbpInvOrder">' + orderOpts + "</select></label>" +
              '<label style="font-size:12px">Type<br><select id="mbpInvKind"><option value="plan">Full build plan — $100</option><option value="ai-assist">AI-assisted design — $5</option></select></label>' +
              '<label style="font-size:12px">Amount<br><input id="mbpInvAmount" type="number" min="0" step="1" style="width:110px"></label>' +
              '<button type="button" class="btn btn-primary" id="mbpInvCreate">Create invoice</button>' +
              "</div><p class=\"result-note\" style=\"margin:8px 0 0\">The amount fills in from the order and type; change it before creating if the agreed price differs. Due in 30 days. Sample orders are not invoiced.</p></section>"
            : (editable ? '<p class="result-note">No Murphy Bed Plans orders yet. Add one from the <a href="#/mbp/orders">Orders</a> page first.</p>' : "<p>" + readOnlyTagHtml() + "</p>")) +
          (invoices.length
            ? '<div class="table-wrap"><table class="db"><thead><tr><th>Invoice</th><th>Company</th><th>Amount</th><th>Paid</th><th>Owed</th><th>Due date</th><th>Status</th><th>Actions</th></tr></thead><tbody>' + rowsHtml + "</tbody></table></div>"
            : '<div class="placeholder-box"><h2>No Entity 5 invoices yet</h2><p>Issue the first one above. It will appear here and in Accounting &gt; Invoices and payments, posted to Entity 5.</p></div>');
        mbpRefreshStripeNote();
        bindMbpInvoicingEvents(editable);
      }
      function mbpRefreshStripeNote() {
        var note = $("mbpStripeNote");
        if (!note) return;
        if (q2cStripeStatus) { note.innerHTML = q2cStripeNoteHtml(q2cStripeStatus); return; }
        fetch("/api/stripe/publishable-key").then(function (res) {
          if (!res.ok) {
            q2cStripeStatus = { configured: false, mode: "test" };
            note.innerHTML = q2cStripeNotSetupHtml();
            return null;
          }
          return res.json().then(function (json) {
            q2cStripeStatus = { configured: true, mode: (json && json.mode) || "test" };
            note.textContent = q2cStripeNoteHtml(q2cStripeStatus);
          });
        }).catch(function () {
          q2cStripeStatus = null;
          note.textContent = "Could not check Stripe setup. The Collect payment button will report the Stripe status when you use it.";
        });
      }
      function mbpInvoiceAmountFor(order, kind) {
        if (kind === "ai-assist") return MBP_AI_ASSIST_PRICE;
        return MBP_PLAN_PRICE;
      }
      function mbpInvoiceLabelFor(order, kind) {
        var who = mbpOrderCustomer(order);
        if (kind === "ai-assist") return "MBP AI-assisted design — " + who;
        return "MBP Full build plan — " + who;
      }
      function bindMbpInvoicingEvents(editable) {
        var sd = SEED[Q2C_INVOICES];
        function rowById(id) {
          if (!sd) return null;
          return sd.rows.filter(function (r) { return r[0] === id; })[0] || null;
        }
        var orderSel = $("mbpInvOrder"), kindSel = $("mbpInvKind"), amtInp = $("mbpInvAmount");
        function syncAmount() {
          if (!orderSel || !kindSel || !amtInp) return;
          var order = mbpRealOrders().filter(function (o) { return o[0] === orderSel.value; })[0];
          if (!order) return;
          amtInp.value = String(mbpInvoiceAmountFor(order, kindSel.value));
        }
        if (orderSel) orderSel.addEventListener("change", syncAmount);
        if (kindSel) kindSel.addEventListener("change", syncAmount);
        syncAmount();
        var createBtn = $("mbpInvCreate");
        if (createBtn && editable) createBtn.addEventListener("click", function () {
          var order = mbpRealOrders().filter(function (o) { return o[0] === (orderSel ? orderSel.value : ""); })[0];
          if (!order) { toast("Pick an order first."); return; }
          var kind = kindSel ? kindSel.value : "plan";
          var amount = Math.round(Number(amtInp ? amtInp.value : 0) || 0);
          if (amount <= 0) { toast("Enter an amount greater than zero."); return; }
          var label = mbpInvoiceLabelFor(order, kind);
          openModal("Create invoice?", label + " · " + money(amount) + ".",
            '<p class="m-sub" style="margin:0">An Entity 5 invoice will be created for ' + money(amount) + ', due in 30 days. It posts Dr Receivables 1100 / Cr Service revenue 4000 in Entity 5\u2019s books. Collect it with Stripe from this page once it exists.</p>',
            "Create invoice", function () {
              closeModal();
              var num = q2cNextDocNumber(Q2C_INVOICES, "INV");
              var invId = q2cNextRowId(Q2C_INVOICES, "in");
              recurPostInvoiceJe("INV-" + num, TODAY, amount, "Entity 5").then(function (jeId) {
                var cells = [invId, "INV-" + num,
                  mbpOrderCustomer(order),
                  "",
                  amount, 0, amount, q2cAddDays(TODAY, 30), "Sent",
                  "", "Sales", "",
                  jeId || "", ""];
                return q2cCreateRow(Q2C_INVOICES, invId, cells, { taxrate: 0 });
              }).then(function (ok) {
                if (!ok) { toast("Could not create the invoice."); return null; }
                var lid = q2cNextRowId(Q2C_INVOICE_LINES, "il");
                var lcells = [lid, label, markerFor(Q2C_INVOICES, invId), ""];
                return q2cCreateRow(Q2C_INVOICE_LINES, lid, lcells, { qty: 1, unitprice: amount, linetotal: amount });
              }).then(function (ok) {
                if (ok === null) return;
                state.module = "accounting"; state.selected = "accounting"; state.sub = "invoices-and-payments";
                closeSidebarMobile();
                renderPage();
                openSeedRecord("accounting", "invoices-and-payments", invId);
                toast("Invoice INV-" + num + " created for " + money(amount) + ".");
              });
            });
        });
        Array.prototype.forEach.call($("pageInner").querySelectorAll("[data-mbp-inv-open]"), function (el) {
          el.addEventListener("click", function () { openSeedRecord("accounting", "invoices-and-payments", el.getAttribute("data-mbp-inv-open")); });
        });
        Array.prototype.forEach.call($("pageInner").querySelectorAll("[data-mbp-inv-collect]"), function (el) {
          el.addEventListener("click", function () { var row = rowById(el.getAttribute("data-mbp-inv-collect")); if (row) q2cCollectWithStripe(row); });
        });
        Array.prototype.forEach.call($("pageInner").querySelectorAll("[data-mbp-inv-verify]"), function (el) {
          el.addEventListener("click", function () { var row = rowById(el.getAttribute("data-mbp-inv-verify")); if (row) stVerifyPayment(row); });
        });
        Array.prototype.forEach.call($("pageInner").querySelectorAll("[data-mbp-inv-record]"), function (el) {
          el.addEventListener("click", function () { var row = rowById(el.getAttribute("data-mbp-inv-record")); if (row) q2cRecordPaymentFlow(row, false); });
        });
      }
      function renderSubPage() {
        var m = moduleById(state.module);
        var s = findSub(state.module, state.sub);
        /* ALL-DATABASES ROWS (audit item 1): same exemption as the
           renderPage guard. A real seeded database whose tab a sidebar
           customization switched off still opens: fall back to the raw
           subpage entry (label and icon) instead of bouncing back to
           the first visible module. CRM database entries (s.db) still
           take the CRM path below. */
        if (!s && seedDb(state.module, state.sub)) s = rawSub(state.module, state.sub);
        if (!s || s.db) { state.sub = null; renderPage(); return; }
        var dbKey = currentDbKey();
        if (state.module === "website" && state.sub === "website-editor") { renderWebsiteEditorList(); return; }
        if (state.module === "accounting" && ACCT_REPORTS[state.sub]) { renderAcctReport(state.sub); return; }
        if (dbKey === "databases:all-databases") { renderAllDatabases(); return; }
        /* MULTI-ENTITY (Part 3): the combined report is a computed page,
           not a database table. */
        if (dbKey === "accounting:combined-reports") { renderCombinedReports(); return; }
        if (dbKey === "reporting:my-day") { renderMyDay(); return; }
        if (dbKey === "reporting:dashboards") { renderDashboardsPage(); return; }
        /* CONSTRAINT FINDER (Dec 10, 2026): the tab in the dashboards
           section is a real page (/constraints), not the seeded
           reporting:constraint-finder table, so opening it navigates
           away instead of rendering that table. The page itself
           enforces the visibility setting, so a hidden tab that is
           opened by a deep link shows the not-visible message there. */
        if (dbKey === "reporting:constraint-finder") { window.location.href = "/constraints"; return; }
        if (dbKey === "reporting:reports") { renderReportsPage(); return; }
        /* Computed profitability pages (feature f22): the seed tables are
           empty; the rows are computed live from jobs, time, expenses
           and invoices. */
        if (dbKey === "reporting:job-costing-and-profitability") { renderJobProfitabilityPage(); return; }
        if (dbKey === "reporting:client-profitability") { renderClientProfitabilityPage(); return; }
        /* BPIC diagnostic pipeline + invoicing (Stream C): computed pages
           over the CRM deals and the quote-to-cash invoices, Entity 2 only. */
        if (dbKey === "bpic:diagnostic-pipeline") { renderBpicPipeline(); return; }
        if (dbKey === "bpic:invoicing") { renderBpicInvoicing(); return; }
        /* MBP sales dashboard + invoicing (Stream C): computed pages
           over mbp:orders and the quote-to-cash invoices, Entity 5 only. */
        if (dbKey === "mbp:sales-dashboard") { renderMbpDashboard(); return; }
        if (dbKey === "mbp:invoicing") { renderMbpInvoicing(); return; }
        var sd = seedDb(state.module, state.sub);
        if (sd && dbKey === "users:language-and-accessibility") { renderLanguageSettings(sd); return; }
        if (sd && dbKey === "users:notifications") { renderNotificationsFeed(sd); return; }
        if (sd && dbKey === "users:audit-reports") { renderAuditReportsList(sd); return; }
        if (sd && dbKey === "meetings:transcription-settings") { renderTranscriptionSettings(sd); return; }
        if (sd && dbKey === "integrations:stripe-settings") { renderStripeSettings(sd); return; }
        if (sd && dbKey === "website:mcp-tokens") { renderMcpTokensPage(); return; }
        /* Website builder V3 (features f96-f100): SEO, Menus, Redirects. */
        if (dbKey === "website:wd-seo") { renderWebsiteSeo(); return; }
        if (dbKey === "website:wd-menus") { renderWebsiteMenus(); return; }
        if (dbKey === "website:wd-redirects") { renderWebsiteRedirects(); return; }
        if (dbKey === "users:roles-and-permissions") { renderRolePermissionsPage(); return; }
        if (dbKey === "hr:payroll") { renderPayrollPage(); return; }
        /* Website builder (module 15, builder B): the dashboard is a
           computed page, not a database table. */
        if (state.module === "website" && state.sub === "wb-dashboard") { renderWebsiteDashboard(); return; }
        var mapTotal = dbKey === "workflows:process-maps" ? userMapCount() : 0;
        if (!sd || !sd.rows.length) {
          if (sd) {
            /* A real database with no rows yet (a brand-new database, or one
               whose rows were all deleted): show the toolbar so the first
               record or column can be added, then the empty message. Without
               the toolbar the page is a dead end. */
            var emptyView = activeView(dbKey);
            $("pageInner").innerHTML = (dbKey === SOCIAL_DB_KEY ? socialHeaderHtml() : "") + '<div class="viewbar-sticky">' + viewBar(null) + seedToolbarHtml(dbKey, 0, 0) + "</div>" +
              '<div class="placeholder-box"><span class="ph-ic">' + (ICONS[s.icon] || ICONS.table) + '</span><h2>No records yet</h2>' +
              "<p>" + esc(s.label) + " is empty. Add the first record with + New record, or shape it first with + Column.</p></div>";
            bindSeedPageEvents(dbKey, sd, emptyView);
            if (dbKey === SOCIAL_DB_KEY) bindSocialHeader();
            return;
          }
          $("pageInner").innerHTML =
            '<div class="placeholder-box"><span class="ph-ic">' + (ICONS[s.icon] || ICONS.table) + '</span><h2>No records yet</h2>' +
            "<p>" + esc(s.label) + " is part of the " + esc(m.label) + " module planned for the end of the 100-day build. It starts empty, like every new database in Actus, and fills in as the business uses it.</p></div>";
          return;
        }
        var view = activeView(dbKey);
        var rows = seedVisibleRows(dbKey, sd);
        if (dbKey === "workflows:process-maps") rows = rows.concat(userMapRows());
        rows = applyViewLimit(rows, view);
        /* MULTI-ENTITY (Part 3): say why a table is empty when entity
           scoping hid every row, instead of leaving a bare "No records". */
        var scopeNote = entityScopeNote(dbKey, sd, rows);
        var scopeHtml = scopeNote ? '<div class="result-note"><p>' + scopeNote + "</p></div>" : "";
        var body = "";
        if (view.type === "board") body = seedBoardView(dbKey, sd, rows, view);
        else if (view.type === "calendar") body = seedCalendarView(dbKey, sd, rows, view);
        else if (view.type === "gallery") body = seedGalleryView(dbKey, sd, rows, view);
        else if (view.type === "timeline") body = seedTimelineView(dbKey, sd, rows, view);
        else if (view.type === "map") body = seedMapViewHtml(dbKey, sd, rows, view);
        else body = seedTableView(dbKey, sd, rows);
        $("pageInner").innerHTML = (dbKey === "databases:data-import-and-export" ? exportImportHtml() : "") + (dbKey === "meetings:meetings" ? meetingsHeaderHtml() : "") + (dbKey === SOCIAL_DB_KEY ? socialHeaderHtml() : "") + '<div class="viewbar-sticky">' + viewBar(null) + seedToolbarHtml(dbKey, rows.length, sd.rows.length + mapTotal) + "</div>" + scopeHtml + body;
        bindSeedPageEvents(dbKey, sd, view);
        if (dbKey === SOCIAL_DB_KEY) bindSocialHeader();
        if (dbKey === "databases:data-import-and-export") bindExportImport();
        if (dbKey === "meetings:meetings") bindMeetingsHeader();
        if (view.type === "map") initSeedMap(dbKey, sd, rows, view);
      }
      /* Opening a row: a process-tree row opens its canvas, a workflow row
         opens the workflow itself (the full-page builder), anything else
         opens the record panel. The row Edit button always opens the panel,
         except on workflows, where it opens the builder too. A workflow's
         linked tree is reached from inside the builder, never by
         clicking the workflow row. */
      function openSeedRowOrMap(dbKey, rowId) {
        if (dbKey === "website:pages") { openWebsiteEditor(rowId); return; }
        if (dbKey === "workflows:process-maps") { openMap(rowId); return; }
        if (dbKey === "workflows:workflows") { openWorkflow(rowId); return; }
        openSeedRecord(state.module, state.sub, rowId);
      }
      function bindSeedPageEvents(dbKey, sd, view) {
        bindViewControls(dbKey);
        bindCellPickers();
        bindBoardColumnDrag(dbKey, view);
        bindColumnResize(dbKey, view);
        bindRelChips($("pageInner"));
        bindSubRelChips($("pageInner"));
        var q = $("seedQ");
        if (q) q.addEventListener("input", function () {
          state.query = q.value;
          var pos = q.selectionStart;
          renderPage();
          var q2 = $("seedQ"); if (q2) { q2.focus(); q2.setSelectionRange(pos, pos); }
        });
        Array.prototype.forEach.call($("pageInner").querySelectorAll("[data-seed-open]"), function (el) {
          el.addEventListener("click", function () { openSeedRowOrMap(dbKey, el.getAttribute("data-seed-open")); });
          if (el.tagName === "ARTICLE") el.addEventListener("keydown", function (e) { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openSeedRowOrMap(dbKey, el.getAttribute("data-seed-open")); } });
        });
        Array.prototype.forEach.call($("pageInner").querySelectorAll("[data-map-open]"), function (el) {
          el.addEventListener("click", function (e) { e.stopPropagation(); openMap(el.getAttribute("data-map-open")); });
        });
        var nm = $("newMapBtn");
        if (nm) nm.addEventListener("click", function () { openMap(null); });
        var nsb = $("newSeedBtn");
        if (nsb) nsb.addEventListener("click", function () { addSeedRecord(dbKey); });
        var rrb = $("recurRunBtn");
        if (rrb) rrb.addEventListener("click", function () { recurRunNow(); });
        Array.prototype.forEach.call(document.querySelectorAll("[data-seed-row-edit]"), function (b) {
          b.addEventListener("click", function (e) {
            e.stopPropagation();
            var editId = b.getAttribute("data-seed-row-edit");
            /* Edit on a workflow opens the full-page builder, not the
               record side panel (Stream 3). */
            if (dbKey === "workflows:workflows") { openWorkflow(editId); return; }
            openSeedRecord(state.module, state.sub, editId);
          });
        });
        Array.prototype.forEach.call(document.querySelectorAll("[data-seed-row-del]"), function (b) {
          b.addEventListener("click", function (e) { e.stopPropagation(); confirmDeleteSeedRecord(dbKey, b.getAttribute("data-seed-row-del")); });
        });
        /* SOCIAL PUBLISHING (v1): Publish now on a Draft or Scheduled row,
           Retry on a Failed row. The endpoint writes the final Status,
           Published link and Error back itself; this page only flips the
           row to Publishing while it runs, then refreshes from the server.
           A network failure puts the row back to its previous status. */
        Array.prototype.forEach.call(document.querySelectorAll("[data-social-publish]"), function (b) {
          b.addEventListener("click", function (e) {
            e.stopPropagation();
            if (dbKey !== SOCIAL_DB_KEY) return;
            var rowId = b.getAttribute("data-social-publish");
            var sd = SEED[dbKey];
            var row = sd && sd.rows.filter(function (x) { return x[0] === rowId; })[0];
            if (!row) return;
            var statusIdx = sd.cols.findIndex(function (c) { return c[0] === "Status"; });
            if (statusIdx < 0) return;
            var prev = row[statusIdx + 1];
            row[statusIdx + 1] = "Publishing";
            api.saveSeedCell(dbKey, rowId, statusIdx, "Publishing");
            renderPage();
            fetch("/api/social/publish/" + encodeURIComponent(rowId), { method: "POST" }).then(function (res) {
              return res.json().catch(function () { return null; }).then(function (json) { return { ok: res.ok, json: json }; });
            }).then(function (out) {
              refreshSeedDb(dbKey).then(function () { renderPage(); });
              if (out.ok && out.json && out.json.ok) toast("Post published.");
              else toast((out.json && out.json.error) || "Publishing failed.");
            }).catch(function () {
              row[statusIdx + 1] = prev;
              api.saveSeedCell(dbKey, rowId, statusIdx, prev);
              renderPage();
              toast("Publishing is not available right now. The post is back to " + prev + ".");
            });
          });
        });
        /* FLOW AUTOMATION: "Run now" on an automation row. Updates the
           row's Last run and Runs cells in place from the run result. */
        Array.prototype.forEach.call(document.querySelectorAll("[data-automation-run]"), function (b) {
          b.addEventListener("click", function (e) {
            e.stopPropagation();
            var ruleId = b.getAttribute("data-automation-run");
            b.disabled = true; b.textContent = "Running…";
            api.runAutomation(ruleId).then(function (res) {
              if (!res || !res.result) { renderPage(); return; }
              var sd = seedDb("workflows", "automations");
              if (sd && res.result.status === "Done") {
                var row = sd.rows.filter(function (x) { return x[0] === ruleId; })[0];
                if (row) {
                  var lastIdx = sd.cols.findIndex(function (c) { return c[0] === "Last run"; });
                  var runsIdx = sd.cols.findIndex(function (c) { return c[0] === "Runs"; });
                  if (lastIdx >= 0) row[lastIdx + 1] = TODAY;
                  if (runsIdx >= 0) row[runsIdx + 1] = String((parseInt(row[runsIdx + 1], 10) || 0) + 1);
                }
              }
              renderPage();
              toast(res.result.message);
            });
          });
        });
        Array.prototype.forEach.call(document.querySelectorAll(".cell-check[data-check-db]"), function (el) {
          el.addEventListener("click", function (e) { e.stopPropagation(); });
          el.addEventListener("change", function () {
            var seedIdx = el.getAttribute("data-check-seed-idx");
            if (seedIdx !== null && seedIdx !== "") {
              /* Base seed column (onboarding task Done, rank 20): the
                 value lives in the row itself, so save the cell through
                 the standard cell route, not a custom value. */
              var sd = SEED[dbKey];
              var sRow = sd && sd.rows.filter(function (r) { return r[0] === el.getAttribute("data-check-row"); })[0];
              if (sRow) sRow[Number(seedIdx) + 1] = el.checked ? "true" : "false";
              api.saveSeedCell(dbKey, el.getAttribute("data-check-row"), Number(seedIdx), el.checked ? "true" : "false");
            } else {
              setSeedCustomValue(dbKey, el.getAttribute("data-check-col"), el.getAttribute("data-check-row"), el.checked);
              api.saveSeedCustomValue(dbKey, el.getAttribute("data-check-col"), el.getAttribute("data-check-row"), el.checked);
            }
            renderPage(); toast(el.checked ? "Checked." : "Unchecked.");
          });
        });
        var cp = $("calPrev"), cn = $("calNext"), ct = $("calToday");
        if (cp) cp.addEventListener("click", function () { shiftCal(-1); });
        if (cn) cn.addEventListener("click", function () { shiftCal(1); });
        if (ct) ct.addEventListener("click", function () { state.calCursor = (function () { var t = todayParts(); return { y: t.y, m: t.m }; })(); state.calWeekAnchor = null; renderPage(); });
        /* Board drag and drop for seeded databases */
        var dragId = null;
        Array.prototype.forEach.call(document.querySelectorAll("[data-seed-drag]"), function (card) {
          card.addEventListener("dragstart", function () { dragId = card.getAttribute("data-seed-drag"); card.classList.add("dragging"); });
          card.addEventListener("dragend", function () { card.classList.remove("dragging"); });
        });
        Array.prototype.forEach.call(document.querySelectorAll("[data-seed-col]"), function (colEl) {
          colEl.addEventListener("dragover", function (e) { e.preventDefault(); colEl.classList.add("drag-over"); });
          colEl.addEventListener("dragleave", function () { colEl.classList.remove("drag-over"); });
          colEl.addEventListener("drop", function (e) {
            e.preventDefault(); colEl.classList.remove("drag-over");
            if (!dragId) return;
            if (!canEditDb(dbKey)) return;
            var gCol = colById(dbKey, view.groupBy);
            var row = sd.rows.filter(function (x) { return x[0] === dragId; })[0];
            if (row && gCol && seedValueForCol(row, gCol) !== colEl.getAttribute("data-seed-col")) {
              if (gCol.custom) { setSeedCustomValue(dbKey, gCol.id, row[0], colEl.getAttribute("data-seed-col")); api.saveSeedCustomValue(dbKey, gCol.id, row[0], colEl.getAttribute("data-seed-col")); }
              else { row[gCol.seedIdx + 1] = colEl.getAttribute("data-seed-col"); api.saveSeedCell(dbKey, row[0], gCol.seedIdx, colEl.getAttribute("data-seed-col")); }
              toast(cellText(row[1]) + " moved to " + colEl.getAttribute("data-seed-col") + ".");
            }
            dragId = null; renderPage();
          });
        });
      }

      /* ================= Detail panel ================= */
      /* ---- Panel history: following a relation chip pushes the current
         panel, so Back returns to the record you came from. ---- */
      var PANEL_HISTORY = [];
      var restoringPanel = false;
      function pushPanelHistory() {
        if (restoringPanel) return;
        if (state.seedOpen) {
          var cur = state.seedOpen;
          PANEL_HISTORY.push({ kind: "seed", module: cur.module, key: cur.key, id: cur.id });
        } else if (state.openId) {
          PANEL_HISTORY.push({ kind: "crm", dbKey: state.panelDb, id: state.openId });
        }
      }
      function updatePanelBack() {
        $("panelBack").style.display = PANEL_HISTORY.length ? "" : "none";
      }
      function goPanelBack() {
        var prev = PANEL_HISTORY.pop();
        if (!prev) return;
        restoringPanel = true;
        if (prev.kind === "seed") openSeedRecord(prev.module, prev.key, prev.id);
        else openRecordIn(prev.dbKey, prev.id);
        restoringPanel = false;
        updatePanelBack();
      }
      function openRecord(id) { openRecordIn(state.db, id); }
      function openRecordIn(dbKey, id) {
        var d = DBS[dbKey]; if (!d) return;
        d.id = dbKey;
        var r = d.records.filter(function (x) { return x.id === id; })[0];
        if (!r) return;
        /* MULTI-ENTITY (Part 3): an "Own business" record in an entity
           the viewing user cannot access never opens. */
        if (!crmRecordVisible(dbKey, r)) { toast("You do not have access to that entity's records."); return; }
        if (state.openId !== id || state.panelDb !== dbKey) pushPanelHistory();
        state.openId = id; state.panelDb = dbKey; state.seedOpen = null;
        var fields = panelFields(d, r);
        $("panelBody").innerHTML = "<h2>" + esc(r.name) + '</h2><p class="panel-sub">' + esc(d.kind) + " · " + esc(d.label) + " database</p>" +
          (d.id === "deals" ? '<div style="display:flex;gap:8px;margin:12px 0 4px;flex-wrap:wrap"><button type="button" class="btn btn-primary" data-q2c-newquote="1">New quote</button></div>' : "") +
          fields + reverseSections(d, r) + (d.id === "companies" ? profitClientPanelHtml(r.id) : "") +
          '<p class="result-note" style="margin-top:14px">Relation fields link to records in other databases. Click a chip to open the linked record. Edits update every view at once.</p>';
        /* The eyebrow is set after the body builds, so a failure while
           building the body can never leave a mismatched eyebrow. */
        $("panelKind").textContent = d.kind;
        applyPanelOpenMode("crm:" + dbKey);
        $("panel").classList.add("open");
        $("scrim").classList.add("open");
        updatePanelBack();
        bindPanelEvents(d, r);
        /* Live profitability (feature f22): the client's rollup and its
           per-job breakdown. */
        if (d.id === "companies") bindProfitPanelButtons($("panelBody"));
        applyPanelReadOnly("crm:" + dbKey);
      }
      function closePanel() {
        state.openId = null; state.panelDb = null; state.seedOpen = null;
        PANEL_HISTORY.length = 0;
        updatePanelBack();
        $("panel").classList.remove("open", "panel-center", "panel-full");
        $("scrim").classList.remove("open");
      }
      function propRow(lbl, inner) {
        return '<div class="prop"><span class="p-lbl">' + lbl + '</span><span class="p-val">' + inner + "</span></div>";
      }
      function relPropRow(lbl, targetDb, currentId, fallbackName, field) {
        var rec = findRec(targetDb, currentId);
        var chip = '<span class="rel-chips">' + relChip(targetDb, rec) + '</span><span class="rel-type" style="margin-left:6px">Relation</span>';
        var target = DBS[targetDb];
        if (!target) return propRow(lbl, chip);
        var opts = '<option value="">No link</option>' + target.records.map(function (x) {
          return '<option value="' + x.id + '"' + (currentId === x.id ? " selected" : "") + ">" + esc(x.name) + "</option>";
        }).join("");
        return propRow(lbl, chip + '<div class="rel-edit"><select data-rel-field="' + field + '" data-rel-target="' + targetDb + '" aria-label="Change linked ' + esc(target.kind.toLowerCase()) + '">' + opts + "</select></div>");
      }
      function reverseSections(d, r) {
        var h = "";
        if (d.id === "companies") {
          h += '<div class="rel-section"><h3>Contacts · linked from Contacts</h3>' + relChipList("contacts", contactsForCompany(r.id)) + "</div>";
          h += '<div class="rel-section"><h3>Deals · linked from Deals</h3>' + relChipList("deals", dealsForCompany(r.id)) + "</div>";
        } else if (d.id === "contacts") {
          h += '<div class="rel-section"><h3>Deals · linked from Deals</h3>' + relChipList("deals", dealsForContact(r.id)) + "</div>";
        }
        var seeded = seedBacklinksForCrm(d.id, r.id);
        Object.keys(seeded).forEach(function (dbKey) {
          var parts = dbKey.split(":");
          var sub = findSub(parts[0], parts[1]);
          var label = sub ? sub.label : parts[1];
          var chips = seeded[dbKey].map(function (row) {
            if (dbKey.indexOf("crm:") === 0 && DBS[parts[1]]) return relChip(parts[1], row);
            return subRelChip(parts[0], parts[1], row[0]);
          }).join("");
          h += '<div class="rel-section"><h3>' + esc(label) + ' · linked from ' + esc(label) + '</h3><span class="rel-chips">' + chips + "</span></div>";
        });
        return h;
      }
      function panelFields(d, r) {
        var h = "";
        h += propRow("Name", '<input data-f="name" value="' + esc(r.name) + '">');
        if (d.id === "deals") {
          h += relPropRow("Company", "companies", r.companyId, r.company, "companyId");
          h += relPropRow("Contact", "contacts", r.contactId, r.contact, "contactId");
          h += propRow("Value", '<input data-f="value" data-money="1" type="text" inputmode="decimal" value="' + esc(money(r.value || 0)) + '">');
          h += propRow("Cover", seedFileControl("crm:" + d.id, { colId: "cover" }, r.id, String(r.cover || "")));
        } else if (d.id === "contacts") {
          h += relPropRow("Company", "companies", r.companyId, r.company, "companyId");
          h += propRow("Role", '<input data-f="role" value="' + esc(r.role) + '">');
          h += propRow("Email", '<input data-f="email" value="' + esc(r.email) + '">');
        } else {
          h += propRow("Industry", '<input data-f="industry" value="' + esc(r.industry) + '">');
          h += propRow("Client since", '<input data-f="since" value="' + esc(r.since) + '">');
          h += propRow("Address", '<input data-f="address" value="' + esc(r.address || "") + '" placeholder="Street address, city, state">');
        }
        var opts = d.groups.map(function (g) {
          return '<option value="' + esc(g) + '"' + (r[d.groupProp] === g ? " selected" : "") + ">" + esc(g) + "</option>";
        }).join("");
        var dbKeyP = "crm:" + d.id;
        var gColP = colById(dbKeyP, d.groupProp);
        var dColP = colById(dbKeyP, d.dateProp);
        h += propRow(gColP ? gColP.label : d.groupLabel, '<select data-f="' + d.groupProp + '">' + opts + "</select>");
        h += propRow(dColP ? dColP.label : d.dateLabel, '<input data-f="' + d.dateProp + '" type="date" value="' + esc(r[d.dateProp] || "") + '">');
        /* Custom columns the user added appear here as editable properties too. */
        (CUSTOM_COLS[dbKeyP] || []).forEach(function (cc) {
          var lbl = (COL_LABELS[dbKeyP] || {})[cc.id] || cc.label;
          var val = r[cc.id] == null ? "" : r[cc.id];
          if (isAutoType(cc.type)) {
            h += propRow(esc(lbl), '<span class="p-val-static">' + esc(autoValue(dbKeyP, cc, r.id) || "—") + "</span>");
          } else if (cc.type === "status" || cc.type === "select") {
            var so = optLabels(cc.options).map(function (o) { return '<option value="' + esc(o) + '"' + (String(val) === o ? " selected" : "") + ">" + esc(o) + "</option>"; }).join("");
            h += propRow(esc(lbl), '<select data-f="' + cc.id + '">' + (cc.type === "select" ? '<option value="">No value</option>' : "") + so + "</select>");
          } else if (cc.type === "tags") {
            h += propRow(esc(lbl), '<input data-f="' + cc.id + '" value="' + esc(val) + '" placeholder="Tag one, tag two">');
          } else if (cc.type === "relation") {
            var target = cc.target || "crm:companies";
            var recs = recordsForTarget(target);
            var cur = String(val || "");
            var ropts = '<option value="">No link</option>' + recs.map(function (x) { var mk = markerFor(target, x.id); return '<option value="' + esc(mk) + '"' + (cur === mk ? " selected" : "") + ">" + esc(x.name) + "</option>"; }).join("");
            h += propRow(esc(lbl), '<span class="rel-chips">' + markerChip(cur) + '</span><div class="rel-edit"><select data-rel-field="custom:' + cc.id + '" data-rel-target="' + esc(target) + '" aria-label="Change linked record">' + ropts + "</select></div>");
          } else if (cc.type === "file") {
            h += propRow(esc(lbl), seedFileControl(dbKeyP, { colId: cc.id }, r.id, String(val || "")));
          } else if (cc.type === "checkbox") {
            h += propRow(esc(lbl), '<input type="checkbox" data-f="' + cc.id + '"' + (val === true || val === "true" ? " checked" : "") + '>');
          } else if (cc.type === "date") {
            h += propRow(esc(lbl), '<input data-f="' + cc.id + '" type="date" value="' + esc(val) + '">');
          } else if (cc.type === "money") {
            h += propRow(esc(lbl), '<input data-f="' + cc.id + '" data-money="1" type="text" inputmode="decimal" value="' + esc(money(Number(val) || 0)) + '">');
          } else if (cc.type === "number") {
            h += propRow(esc(lbl), '<input data-f="' + cc.id + '" type="number" value="' + esc(val) + '">');
          } else if (cc.type === "person") {
            var po = OWNERS.map(function (o) { return '<option value="' + esc(o.name) + '"' + (String(val) === o.name ? " selected" : "") + ">" + esc(o.name) + "</option>"; }).join("");
            h += propRow(esc(lbl), '<select data-f="' + cc.id + '">' + po + "</select>");
          } else if (cc.type === "url") {
            h += propRow(esc(lbl), '<input data-f="' + cc.id + '" type="url" value="' + esc(val) + '" placeholder="https://example.com">');
          } else if (cc.type === "email") {
            h += propRow(esc(lbl), '<input data-f="' + cc.id + '" type="email" value="' + esc(val) + '">');
          } else if (cc.type === "phone") {
            h += propRow(esc(lbl), '<input data-f="' + cc.id + '" type="tel" value="' + esc(val) + '">');
          } else {
            h += propRow(esc(lbl), '<input data-f="' + cc.id + '" value="' + esc(val) + '">');
          }
        });
        var ownerOpts = OWNERS.map(function (o, i) {
          return '<option value="' + i + '"' + (r.owner === i ? " selected" : "") + ">" + esc(o.name) + "</option>";
        }).join("");
        h += propRow("Owner", '<select data-f="owner">' + ownerOpts + "</select>");
        return h;
      }
      function bindPanelEvents(d, r) {
        bindRelChips($("panelBody"));
        bindSubRelChips($("panelBody"));
        Array.prototype.forEach.call($("panelBody").querySelectorAll("[data-q2c-newquote]"), function (el) {
          el.addEventListener("click", function () { q2cNewQuoteFromDeal(r); });
        });
        var inputs = $("panelBody").querySelectorAll("[data-f]");
        Array.prototype.forEach.call(inputs, function (el) {
          el.addEventListener("change", function () {
            var f = el.getAttribute("data-f");
            if (el.getAttribute("data-money") === "1") {
              r[f] = Number(String(el.value).replace(/[^0-9.\-]/g, "")) || 0;
              el.value = money(r[f]);
            } else if (el.type === "checkbox") {
              r[f] = el.checked;
            } else r[f] = f === "owner" ? Number(el.value) : el.value;
            var touched = [{ db: d.id, rec: r }];
            if (f === "name") {
              if (d.id === "companies") {
                DBS.deals.records.forEach(function (x) { if (x.companyId === r.id) { x.company = r.name; touched.push({ db: "deals", rec: x }); } });
                DBS.contacts.records.forEach(function (x) { if (x.companyId === r.id) { x.company = r.name; touched.push({ db: "contacts", rec: x }); } });
              }
              if (d.id === "contacts") DBS.deals.records.forEach(function (x) { if (x.contactId === r.id) { x.contact = r.name; touched.push({ db: "deals", rec: x }); } });
            }
            api.saveCrmRecords(touched);
            renderPage();
            toast("Saved. Every view now shows the update.");
          });
        });
        Array.prototype.forEach.call($("panelBody").querySelectorAll("[data-file-upload]"), function (el) {
          el.addEventListener("change", function () {
            var file = el.files && el.files[0];
            if (!file) return;
            var fd = new FormData();
            fd.append("file", file);
            toast("Uploading " + file.name + "…");
            fetch("/api/uploads", { method: "POST", body: fd }).then(function (res) { return res.json(); }).then(function (json) {
              if (!json || !json.ok || !json.url) { toast("Upload failed."); return; }
              r[el.getAttribute("data-file-custom")] = json.url;
              api.saveCrmRecords([{ db: d.id, rec: r }]);
              renderPage(); openRecordIn(d.id, r.id);
              toast("File attached.");
            }).catch(function () { toast("Upload failed."); });
          });
        });
        Array.prototype.forEach.call($("panelBody").querySelectorAll("[data-file-remove]"), function (el) {
          el.addEventListener("click", function () {
            r[el.getAttribute("data-file-custom")] = "";
            api.saveCrmRecords([{ db: d.id, rec: r }]);
            renderPage(); openRecordIn(d.id, r.id);
            toast("File removed.");
          });
        });
        Array.prototype.forEach.call($("panelBody").querySelectorAll("[data-rel-field]"), function (el) {
          el.addEventListener("change", function () {
            var field = el.getAttribute("data-rel-field");
            var target = el.getAttribute("data-rel-target");
            if (field.indexOf("custom:") === 0) {
              var colId = field.slice(7);
              r[colId] = el.value || "";
              api.saveCrmRecords([{ db: d.id, rec: r }]);
              renderPage();
              openRecordIn(d.id, r.id);
              toast(el.value ? "Linked." : "Link cleared.");
              return;
            }
            var linked = findRec(target, el.value);
            r[field] = el.value || null;
            if (field === "companyId") r.company = linked ? linked.name : "";
            if (field === "contactId") r.contact = linked ? linked.name : "";
            api.saveCrmRecords([{ db: d.id, rec: r }]);
            renderPage();
            openRecordIn(d.id, r.id);
            toast(linked ? "Linked to " + linked.name + "." : "Link cleared.");
          });
        });
      }

      /* ================= Popover + modal (columns / views) ================= */
      var modalSaveFn = null;
      function closePopover() { $("popover").style.display = "none"; $("popover").innerHTML = ""; }
      function openPopover(anchorEl, html) {
        var pop = $("popover");
        pop.innerHTML = html;
        pop.style.display = "block";
        var rect = anchorEl.getBoundingClientRect();
        var pw = Math.min(280, window.innerWidth - 16);
        var left = Math.max(8, Math.min(rect.left, window.innerWidth - pw - 8));
        pop.style.left = left + "px";
        pop.style.top = (rect.bottom + 6) + "px";
        /* A tall popover (the cell picker lists every option) must stay
           inside the viewport: open above the anchor when there is no
           room below, else clamp to the bottom edge. */
        var ph = pop.offsetHeight;
        if (rect.bottom + 6 + ph > window.innerHeight) {
          var above = rect.top - 6 - ph;
          pop.style.top = Math.max(8, above >= 8 ? above : window.innerHeight - ph - 8) + "px";
        }
        Array.prototype.forEach.call(pop.querySelectorAll("[data-pop]"), function (b) {
          b.addEventListener("click", function () { var fn = b.getAttribute("data-pop"); closePopover(); if (popHandlers[fn]) popHandlers[fn](b); });
        });
      }
      var popHandlers = {};
      function openModal(title, sub, bodyHtml, saveLabel, onSave) {
        $("modalTitle").textContent = title;
        $("modalSub").textContent = sub || "";
        $("modalBody").innerHTML = bodyHtml;
        $("modalSave").textContent = saveLabel || "Save";
        modalSaveFn = onSave;
        $("modalScrim").classList.add("open");
        var first = $("modalBody").querySelector("input, select");
        if (first) { first.focus(); if (first.select) first.select(); }
      }
      function closeModal() { $("modalScrim").classList.remove("open"); modalSaveFn = null; var card = document.querySelector(".modal-card"); if (card) card.classList.remove("doc-modal"); }
      function applyColumnRename(dbKey, colId, v) {
        (COL_LABELS[dbKey] = COL_LABELS[dbKey] || {})[colId] = v;
        api.renameColumn(dbKey, colId, v);
        /* Keep seeded storage label in sync for panel titles */
        if (dbKey.indexOf("crm:") !== 0) { var p = dbKey.split(":"); var sd = seedDb(p[0], p[1]); var c2 = colById(dbKey, colId); if (sd && c2 && !c2.custom && c2.seedIdx != null && sd.cols[c2.seedIdx]) sd.cols[c2.seedIdx][0] = v; }
      }
      function renameColumnFlow(dbKey, colId) {
        var col = colById(dbKey, colId); if (!col) return;
        openModal("Rename column", "The new name shows in the table header, filters, views, and the record panel. The data does not change.",
          '<div class="m-field"><label for="mName">Column name</label><input id="mName" type="text" value="' + esc(col.label) + '"></div>',
          "Rename", function () {
            var v = $("mName").value.trim(); if (!v) { toast("Give the column a name first."); return false; }
            applyColumnRename(dbKey, colId, v);
            closeModal(); renderPage(); toast("Column renamed to \u201C" + v + "\u201D.");
          });
      }
      function renameViewFlow(dbKey, viewId) {
        var views = ensureViews(dbKey);
        var v = views.filter(function (x) { return x.id === viewId; })[0]; if (!v) return;
        openModal("Rename view", "Views are just saved ways of looking at the same records. Renaming a view does not change any data.",
          '<div class="m-field"><label for="mName">View name</label><input id="mName" type="text" value="' + esc(v.name) + '"></div>',
          "Rename", function () {
            var nv = $("mName").value.trim(); if (!nv) { toast("Give the view a name first."); return false; }
            v.name = nv; api.updateView(dbKey, v.id, { name: nv }); closeModal(); renderPage(); toast("View renamed to \u201C" + nv + "\u201D.");
          });
      }
      /* The property types the Add Column picker offers: exactly the types
         Actus supports, from the column-type handling in this file. The
         Process tree type is left out on purpose: it only makes sense as
         the workflow map link, never as a column added from here. */
      var ADD_COL_TYPES = [
        ["text", "Text", "Plain text", "type"],
        ["number", "Number", "Numbers with optional decimals", "gauge"],
        ["money", "Money", "Currency amounts", "dollar"],
        ["select", "Select", "One choice from a list", "list"],
        ["tags", "Multi-select", "Several choices from a list", "tag"],
        ["status", "Status", "A choice that groups the board", "board"],
        ["date", "Date", "A calendar date", "calendar"],
        ["person", "Person", "A teammate", "userplus"],
        ["file", "Files & media", "Files and images", "image"],
        ["checkbox", "Checkbox", "Checked or unchecked", "checksq"],
        ["url", "URL", "A web link", "share"],
        ["email", "Email", "An email address", "mail"],
        ["phone", "Phone", "A phone number", "phone"],
        ["relation", "Relation", "A link to another database", "layers"],
        ["created_time", "Created time", "Filled in automatically on creation", "clock"],
        ["created_by", "Created by", "Filled in automatically on creation", "users"],
        ["updated_time", "Last edited time", "Filled in automatically on edit", "refresh"],
        ["updated_by", "Last edited by", "Filled in automatically on edit", "pen"],
        ["place", "Place", "An address for the map", "pin"]
      ];
      /* Notion-style Add Column picker: a name box at the top, a search
         box that filters the type list as you type, and the types as an
         icon grid. Clicking a type creates the column with the entered
         name (or the type name when the box is empty). Relation needs a
         target database, so it selects and waits for the Add button. */
      function addColumnFlow(dbKey) {
        var byModule = {};
        allDatabases().forEach(function (db) { (byModule[db.module] = byModule[db.module] || []).push(db); });
        var targetOpts = Object.keys(byModule).map(function (mod) {
          return '<optgroup label="' + esc(mod) + '">' + byModule[mod].map(function (db) { return '<option value="' + esc(db.dbKey) + '">' + esc(db.label) + "</option>"; }).join("") + "</optgroup>";
        }).join("");
        var selectedType = "text";
        openModal("Add a column", "Name the column, then pick a type. Date columns can become calendar or timeline views, Status, Select and Multi-select columns can become board views, Files & media columns can become gallery views, and Place columns can become map views.",
          '<div class="m-field"><label for="mName">Column name</label><input id="mName" type="text" placeholder="e.g. Due date, Priority, Budget"></div>' +
          '<div class="m-field"><label for="mTypeSearch">Type</label><input id="mTypeSearch" type="text" placeholder="Search types" aria-label="Search types"></div>' +
          '<div class="type-grid" id="mTypeGrid">' + ADD_COL_TYPES.map(function (t) {
            return '<button type="button" class="type-cell' + (t[0] === selectedType ? " selected" : "") + '" data-addcol-type="' + t[0] + '" data-type-search="' + esc((t[1] + " " + t[2]).toLowerCase()) + '">' +
              '<span class="type-ic">' + smallIcon(t[3]) + '</span><span class="type-name">' + esc(t[1]) + '</span><span class="type-desc">' + esc(t[2]) + "</span></button>";
          }).join("") + "</div>" +
          '<p class="m-sub" id="mNoType" style="display:none">No types match that search.</p>' +
          '<div class="m-field" id="mOptsWrap" style="display:none"><label for="mOpts">Options, separated by commas</label><input id="mOpts" type="text" value="To do, In progress, Done" placeholder="To do, In progress, Done"></div>' +
          '<div class="m-field" id="mTargetWrap" style="display:none"><label for="mTarget">Link to database</label><select id="mTarget">' + targetOpts + "</select></div>" +
          '<p class="m-sub" id="mAutoNote" style="display:none">Created time, Created by, Last edited time, and Last edited by fill in automatically from the record. They are read-only.</p>',
          "Add column", function () { commitAddColumn(dbKey, selectedType); });
        $("mTypeSearch").addEventListener("input", function () {
          var q = $("mTypeSearch").value.trim().toLowerCase();
          var any = false;
          Array.prototype.forEach.call(document.querySelectorAll("[data-addcol-type]"), function (b) {
            var show = !q || b.getAttribute("data-type-search").indexOf(q) !== -1;
            b.style.display = show ? "" : "none";
            if (show) any = true;
          });
          $("mNoType").style.display = any ? "none" : "block";
        });
        Array.prototype.forEach.call(document.querySelectorAll("[data-addcol-type]"), function (b) {
          b.addEventListener("click", function () {
            selectedType = b.getAttribute("data-addcol-type");
            Array.prototype.forEach.call(document.querySelectorAll("[data-addcol-type]"), function (x) { x.classList.toggle("selected", x === b); });
            syncAddColExtras(selectedType);
            if (selectedType !== "relation") commitAddColumn(dbKey, selectedType);
          });
        });
        function syncAddColExtras(t) {
          $("mOptsWrap").style.display = (t === "status" || t === "select" || t === "tags") ? "block" : "none";
          $("mTargetWrap").style.display = t === "relation" ? "block" : "none";
          $("mAutoNote").style.display = isAutoType(t) ? "block" : "none";
          if (t === "select" || t === "tags") { var mo = $("mOpts"); if (mo.value === "To do, In progress, Done") mo.value = "Option 1, Option 2, Option 3"; }
          if (t === "status") { var mo2 = $("mOpts"); if (mo2.value === "Option 1, Option 2, Option 3") mo2.value = "To do, In progress, Done"; }
        }
        function commitAddColumn(dbKey2, type) {
          var name = $("mName") ? $("mName").value.trim() : "";
          if (!name) {
            var t = ADD_COL_TYPES.filter(function (x) { return x[0] === type; })[0];
            name = t ? t[1] : "Column";
          }
          var opts = [];
          if (type === "status" || type === "select" || type === "tags") {
            opts = $("mOpts").value.split(",").map(function (s) { return s.trim(); }).filter(Boolean);
            if (!opts.length) opts = type === "status" ? ["To do", "In progress", "Done"] : ["Option 1", "Option 2", "Option 3"];
          }
          var target = type === "relation" && $("mTarget") ? $("mTarget").value : null;
          addColumnToDb(dbKey2, name, type, opts, target);
          closeModal(); renderPage();
          toast("Column \u201C" + name + "\u201D added." +
            (type === "date" ? " A calendar or timeline view is now available in + Add view." : "") +
            ((type === "status" || type === "select" || type === "tags") ? " A board view is now available in + Add view." : "") +
            (type === "file" ? " A gallery view is now available in + Add view." : "") +
            (type === "place" ? " A map view is now available in + Add view." : ""));
        }
      }
      function addColumnToDb(dbKey, name, type, opts, target) {
        if (dbKey.indexOf("crm:") === 0) {
          var id = "custom_" + Date.now().toString(36);
          var entry = { id: id, label: name, type: type, options: opts };
          if (type === "relation" && target) entry.options = [target];
          (CUSTOM_COLS[dbKey] = CUSTOM_COLS[dbKey] || []).push(entry);
          var d = DBS[dbKey.split(":")[1]];
          var firstOpt = opts[0];
          var def = (type === "status" || type === "select") ? (typeof firstOpt === "string" ? firstOpt : (firstOpt && firstOpt.label) || "") : (type === "money" || type === "number" ? 0 : (type === "person" ? OWNERS[0].name : (type === "checkbox" ? false : "")));
          if (!isAutoType(type)) d.records.forEach(function (r) { r[id] = def; });
          api.addColumn(dbKey, { id: id, label: name, type: type, options: opts, target: target });
          if (type === "date" || type === "status" || type === "select" || type === "tags") ensureViews(dbKey);
          return id;
        }
        var p = dbKey.split(":");
        var sd = seedDb(p[0], p[1]); if (!sd) return null;
        var sid = "custom_" + Date.now().toString(36);
        var entry2 = { id: sid, label: name, type: type, options: opts };
        if (type === "relation" && target) entry2.options = [target];
        (CUSTOM_COLS[dbKey] = CUSTOM_COLS[dbKey] || []).push(entry2);
        var defCell = (type === "status" || type === "select") ? (typeof opts[0] === "string" ? opts[0] : (opts[0] && opts[0].label) || "") : (type === "checkbox" ? false : "");
        if (!isAutoType(type)) sd.rows.forEach(function (row) { setSeedCustomValue(dbKey, sid, row[0], defCell); });
        api.addColumn(dbKey, { id: sid, label: name, type: type, options: opts, target: target });
        if (type === "date" || type === "status" || type === "select" || type === "tags") ensureViews(dbKey);
        return sid;
      }
      function createView(dbKey, type, colId, suggestedName, extra) {
        var views = ensureViews(dbKey);
        var base = suggestedName || (type === "board" ? "Board" : (type === "calendar" ? "Calendar" : (type === "gallery" ? "Gallery" : (type === "timeline" ? "Timeline" : (type === "map" ? "Map" : "Table")))));
        var name = base, n = 2;
        while (views.some(function (v) { return v.name === name; })) { name = base + " " + n; n++; }
        var v = { id: "v" + Date.now().toString(36), name: name, type: type };
        if (type === "board") v.groupBy = colId;
        if (type === "calendar") v.dateBy = colId;
        if (type === "gallery") v.coverBy = colId;
        if (type === "map") v.addressBy = colId;
        if (type === "timeline") v.dateBy = colId;
        if (extra) for (var k in extra) v[k] = extra[k];
        views.push(v);
        ACTIVE_VIEW[dbKey] = v.id;
        api.createView(dbKey, v);
        return v;
      }
      function addViewFlow(dbKey, anchorEl) {
        var schema = schemaFor(dbKey);
        var hasStatus = schema.some(function (c) { return GROUPABLE_TYPES.indexOf(c.type) !== -1; });
        var hasDate = schema.some(function (c) { return c.type === "date"; });
        var hasFile = schema.some(function (c) { return c.type === "file"; });
        var hasPlace = schema.some(function (c) { return c.type === "place"; });
        popHandlers.addTable = function () { newViewFlow(dbKey, "table"); };
        popHandlers.addBoardPick = function () { newViewFlow(dbKey, "board"); };
        popHandlers.addCalPick = function () { newViewFlow(dbKey, "calendar"); };
        popHandlers.addGalleryPick = function () { newViewFlow(dbKey, "gallery"); };
        popHandlers.addTimelinePick = function () { newViewFlow(dbKey, "timeline"); };
        popHandlers.addMapPick = function () { newViewFlow(dbKey, "map"); };
        openPopover(anchorEl,
          '<button type="button" class="pop-item" data-pop="addTable">' + ICONS.table + ' Table view</button>' +
          '<button type="button" class="pop-item" data-pop="addBoardPick"' + (hasStatus ? "" : " disabled") + '>' + ICONS.board + ' Board view (kanban)</button>' +
          (hasStatus ? "" : '<div class="pop-note">Add a Select, Multi-select, Status, or Person column first to get a board.</div>') +
          '<button type="button" class="pop-item" data-pop="addCalPick"' + (hasDate ? "" : " disabled") + '>' + ICONS.calendar + ' Calendar view</button>' +
          (hasDate ? "" : '<div class="pop-note">Add a Date column first to get a calendar.</div>') +
          '<button type="button" class="pop-item" data-pop="addGalleryPick"' + (hasFile ? "" : " disabled") + '>' + ICONS.image + ' Gallery view</button>' +
          (hasFile ? "" : '<div class="pop-note">Add a Files & media column first to get a gallery.</div>') +
          '<button type="button" class="pop-item" data-pop="addTimelinePick"' + (hasDate ? "" : " disabled") + '>' + ICONS.list + ' Timeline view</button>' +
          (hasDate ? "" : '<div class="pop-note">Add a Date column first to get a timeline.</div>') +
          '<button type="button" class="pop-item" data-pop="addMapPick"' + (hasPlace ? "" : " disabled") + '>' + ICONS.map + ' Map view</button>' +
          (hasPlace ? "" : '<div class="pop-note">Add a Place column first to get a map.</div>'));
      }
      /* The view types Actus supports: every one of these renders in
         renderPage and renderSubPage, so the picker offers all six. */
      var VIEW_TYPES = [
        ["table", "Table", "Rows and columns", "table"],
        ["board", "Board", "Cards grouped in columns", "board"],
        ["calendar", "Calendar", "Records on dates", "calendar"],
        ["gallery", "Gallery", "Cards with covers", "image"],
        ["timeline", "Timeline", "Bars across dates", "list"],
        ["map", "Map", "Records plotted by address", "map"]
      ];
      function defaultViewName(type) {
        return type === "board" ? "Board" : (type === "calendar" ? "Calendar" : (type === "gallery" ? "Gallery" : (type === "timeline" ? "Timeline" : (type === "map" ? "Map" : "Table"))));
      }
      /* The New view panel: view name, a view-type grid, the options for
         the picked type, plus load limit, open pages in, and source.
         Done creates the view with those settings, saved through the
         views API. Switching types rebuilds the panel and keeps the name. */
      function newViewFlow(dbKey, type, draftName) {
        var schema = schemaFor(dbKey);
        var groupable = schema.filter(function (c) { return GROUPABLE_TYPES.indexOf(c.type) !== -1; });
        var dates = schema.filter(function (c) { return c.type === "date"; });
        var files = schema.filter(function (c) { return c.type === "file"; });
        var places = schema.filter(function (c) { return c.type === "place"; });
        var available = { table: true, board: groupable.length > 0, calendar: dates.length > 0, gallery: files.length > 0, timeline: dates.length > 0, map: places.length > 0 };
        var optHtml = function (cols, id, cur) { return cols.map(function (c) { return '<option value="' + c.id + '"' + (cur === c.id ? " selected" : "") + ">" + esc(c.label) + "</option>"; }).join(""); };
        var perType = "";
        if (type === "board") {
          perType = groupable.length
            ? '<div class="m-field"><label for="mViewGroup">Group by</label><select id="mViewGroup">' + optHtml(groupable) + '</select></div>' +
              '<div class="m-field"><label for="mViewCardSize">Card size</label><select id="mViewCardSize"><option value="small">Small</option><option value="medium" selected>Medium</option><option value="large">Large</option></select></div>' +
              '<div class="m-field"><label for="mViewCardLayout">Card layout</label><select id="mViewCardLayout"><option value="detailed" selected>Detailed</option><option value="compact">Compact</option></select></div>'
            : '<p class="m-sub">Add a Status, Select, Multi-select, or Person column first to get a board.</p>';
        } else if (type === "calendar") {
          perType = dates.length
            ? '<div class="m-field"><label for="mViewDate">Show calendar by</label><select id="mViewDate">' + optHtml(dates) + '</select></div>' +
              '<div class="m-field"><label for="mViewCalView">Show as</label><select id="mViewCalView"><option value="month" selected>Month</option><option value="week">Week</option></select></div>' +
              '<div class="m-field"><label class="check-line"><input type="checkbox" id="mViewWeekends" checked> Show weekends</label></div>'
            : '<p class="m-sub">Add a Date column first to get a calendar.</p>';
        } else if (type === "map") {
          perType = places.length
            ? '<div class="m-field"><label for="mViewPlace">Map by</label><select id="mViewPlace">' + optHtml(places) + "</select></div>"
            : '<p class="m-sub">Add a Place column first to get a map.</p>';
        } else if (type === "gallery") {
          perType = files.length
            ? '<div class="m-field"><label for="mViewCover">Cover column</label><select id="mViewCover">' + optHtml(files) + "</select></div>"
            : '<p class="m-sub">Add a Files &amp; media column first to get a gallery.</p>';
        } else if (type === "timeline") {
          perType = dates.length
            ? '<div class="m-field"><label for="mViewStart">Start date</label><select id="mViewStart">' + optHtml(dates) + '</select></div>' +
              '<div class="m-field"><label for="mViewEnd">End date</label><select id="mViewEnd">' + optHtml(dates) + "</select></div>"
            : '<p class="m-sub">Add a Date column first to get a timeline.</p>';
        } else {
          perType = '<div class="m-field"><label for="mViewGroup">Group by</label><select id="mViewGroup"><option value="">No grouping</option>' + optHtml(groupable) + "</select></div>";
        }
        var name = draftName || defaultViewName(type);
        openModal("New view", "Pick a type and set it up. The view shows the same records as every other view of this database.",
          '<div class="m-field"><label for="mViewName">View name</label><input id="mViewName" type="text" value="' + esc(name) + '"></div>' +
          '<div class="m-field"><label>Type</label><div class="type-grid" id="mViewTypeGrid">' + VIEW_TYPES.map(function (t) {
            return '<button type="button" class="type-cell' + (t[0] === type ? " selected" : "") + '" data-newview-type="' + t[0] + '"' + (available[t[0]] ? "" : " disabled") + '>' +
              '<span class="type-ic">' + smallIcon(t[3]) + '</span><span class="type-name">' + esc(t[1]) + '</span><span class="type-desc">' + esc(t[2]) + "</span></button>";
          }).join("") + "</div></div>" +
          perType +
          '<div class="m-field"><label for="mViewLimit">Load limit</label><input id="mViewLimit" type="number" min="1" placeholder="No limit" aria-label="Load limit"></div>' +
          '<div class="m-field"><label for="mViewOpenIn">Open pages in</label><select id="mViewOpenIn"><option value="side" selected>Side panel</option><option value="center">Center peek</option><option value="full">Full page</option></select></div>' +
          '<p class="m-sub">Source: ' + esc(dbLabelFor(dbKey)) + "</p>",
          "Done", function () {
            var vname = $("mViewName").value.trim() || defaultViewName(type);
            var settings = {};
            var colId = null;
            if (type === "board") {
              if (!$("mViewGroup")) { toast("Add a Status, Select, Multi-select, or Person column first."); return false; }
              colId = $("mViewGroup").value;
              settings.cardSize = $("mViewCardSize").value;
              settings.cardLayout = $("mViewCardLayout").value;
            } else if (type === "calendar") {
              if (!$("mViewDate")) { toast("Add a Date column first."); return false; }
              colId = $("mViewDate").value;
              settings.calView = $("mViewCalView").value;
              settings.showWeekends = $("mViewWeekends").checked;
            } else if (type === "map") {
              if (!$("mViewPlace")) { toast("Add a Place column first."); return false; }
              colId = $("mViewPlace").value;
            } else if (type === "gallery") {
              if (!$("mViewCover")) { toast("Add a Files & media column first."); return false; }
              colId = $("mViewCover").value;
            } else if (type === "timeline") {
              if (!$("mViewStart")) { toast("Add a Date column first."); return false; }
              colId = $("mViewStart").value;
            }
            var lim = $("mViewLimit") ? Number($("mViewLimit").value) : 0;
            if (lim > 0) settings.loadLimit = lim;
            settings.openIn = $("mViewOpenIn").value;
            var extra = { settings: settings };
            if (type === "timeline") extra.endBy = $("mViewEnd").value;
            if (type === "table") { var gv = $("mViewGroup").value; if (gv) extra.groupBy = gv; }
            var v = createView(dbKey, type, colId, vname, extra);
            closeModal(); renderPage(); toast("View \u201C" + v.name + "\u201D added.");
          });
        Array.prototype.forEach.call(document.querySelectorAll("[data-newview-type]"), function (b) {
          b.addEventListener("click", function () {
            var cur = $("mViewName") ? $("mViewName").value : "";
            newViewFlow(dbKey, b.getAttribute("data-newview-type"), cur);
          });
        });
      }
      function pickColumnFlow(dbKey, wantType, viewType) {
        /* A board groups by any groupable column (Status, Select,
           Multi-select, or Person), not just Status, so the board picker
           accepts all of those. Other view types match one exact type. */
        var schema = schemaFor(dbKey).filter(function (c) { return viewType === "board" ? GROUPABLE_TYPES.indexOf(c.type) !== -1 : c.type === wantType; });
        if (!schema.length) { toast("Add a " + (TYPE_LABELS[wantType] || wantType) + " column first."); return; }
        if (schema.length === 1) {
          var v = createView(dbKey, viewType, schema[0].id);
          renderPage(); toast(v.name + " view added, using \u201C" + schema[0].label + "\u201D.");
          return;
        }
        var titles = { board: "New board view", calendar: "New calendar view", gallery: "New gallery view", map: "New map view" };
        var labels = { board: "Group by", calendar: "Date column", gallery: "Cover column", map: "Address column" };
        var subs = {
          board: "The board groups records into one column per value of the column you pick.",
          calendar: "The calendar places each record on the date in the Date column you pick.",
          gallery: "The gallery shows a card per record, with its cover from the Files & media column you pick.",
          map: "The map plots records that have an address in the Place column you pick."
        };
        var opts = schema.map(function (c) { return '<option value="' + c.id + '">' + esc(c.label) + "</option>"; }).join("");
        openModal(titles[viewType] || "New view", subs[viewType] || "",
          '<div class="m-field"><label for="mCol">' + labels[viewType] + '</label><select id="mCol">' + opts + "</select></div>",
          "Create view", function () {
            var col = colById(dbKey, $("mCol").value);
            var vv = createView(dbKey, viewType, $("mCol").value);
            closeModal(); renderPage(); toast(vv.name + " view added, using \u201C" + (col ? col.label : "") + "\u201D.");
          });
      }
      function pickTimelineFlow(dbKey) {
        var dates = schemaFor(dbKey).filter(function (c) { return c.type === "date"; });
        if (!dates.length) { toast("Add a Date column first."); return; }
        if (dates.length === 1) {
          var v = createView(dbKey, "timeline", dates[0].id, null, { endBy: dates[0].id });
          renderPage(); toast(v.name + " view added, using \u201C" + dates[0].label + "\u201D.");
          return;
        }
        var opts = dates.map(function (c) { return '<option value="' + c.id + '">' + esc(c.label) + "</option>"; }).join("");
        openModal("New timeline view", "The timeline draws a bar per record from its start date to its end date.",
          '<div class="m-field"><label for="mStart">Start date</label><select id="mStart">' + opts + "</select></div>" +
          '<div class="m-field"><label for="mEnd">End date</label><select id="mEnd">' + opts + "</select></div>",
          "Create view", function () {
            var vv = createView(dbKey, "timeline", $("mStart").value, null, { endBy: $("mEnd").value });
            closeModal(); renderPage(); toast(vv.name + " view added.");
          });
      }
      function timelineSettingsFlow(dbKey, view) {
        var dates = schemaFor(dbKey).filter(function (c) { return c.type === "date"; });
        if (!dates.length) { toast("Add a Date column first."); return; }
        var opts = function (cur) { return dates.map(function (c) { return '<option value="' + c.id + '"' + (cur === c.id ? " selected" : "") + ">" + esc(c.label) + "</option>"; }).join(""); };
        openModal("Timeline settings", "Pick which date columns this timeline uses.",
          '<div class="m-field"><label for="mStart">Start date</label><select id="mStart">' + opts(view.dateBy) + '</select></div>' +
          '<div class="m-field"><label for="mEnd">End date</label><select id="mEnd">' + opts(view.endBy || view.dateBy) + "</select></div>",
          "Save", function () {
            view.dateBy = $("mStart").value; view.endBy = $("mEnd").value;
            api.updateView(dbKey, view.id, { dateBy: view.dateBy, endBy: view.endBy });
            closeModal(); renderPage(); toast("View updated.");
          });
      }
      function gallerySettingsFlow(dbKey, view) {
        var files = schemaFor(dbKey).filter(function (c) { return c.type === "file"; });
        if (!files.length) { toast("Add a Files & media column first."); return; }
        var opts = files.map(function (c) { return '<option value="' + c.id + '"' + (view.coverBy === c.id ? " selected" : "") + ">" + esc(c.label) + "</option>"; }).join("");
        openModal("Gallery settings", "Pick which Files & media column supplies the card covers.",
          '<div class="m-field"><label for="mCol">Cover column</label><select id="mCol">' + opts + "</select></div>",
          "Save", function () { view.coverBy = $("mCol").value; api.updateView(dbKey, view.id, { coverBy: view.coverBy }); closeModal(); renderPage(); toast("View updated."); });
      }
      function mapSettingsFlow(dbKey, view) {
        var places = schemaFor(dbKey).filter(function (c) { return c.type === "place"; });
        if (!places.length) { toast("Add a Place column first."); return; }
        var opts = places.map(function (c) { return '<option value="' + c.id + '"' + (view.addressBy === c.id ? " selected" : "") + ">" + esc(c.label) + "</option>"; }).join("");
        openModal("Map settings", "Pick which Place column supplies the addresses to plot.",
          '<div class="m-field"><label for="mCol">Address column</label><select id="mCol">' + opts + "</select></div>",
          "Save", function () { view.addressBy = $("mCol").value; api.updateView(dbKey, view.id, { addressBy: view.addressBy }); closeModal(); renderPage(); toast("View updated."); });
      }
      function viewMenuFlow(dbKey, viewId, anchorEl) {
        var views = ensureViews(dbKey);
        var v = views.filter(function (x) { return x.id === viewId; })[0]; if (!v) return;
        popHandlers.vmRename = function () { renameViewFlow(dbKey, viewId); };
        popHandlers.vmDelete = function () {
          if (views.length <= 1) { toast("A database needs at least one view."); return; }
          VIEW_STORE[dbKey] = views.filter(function (x) { return x.id !== viewId; });
          if (ACTIVE_VIEW[dbKey] === viewId) ACTIVE_VIEW[dbKey] = VIEW_STORE[dbKey][0].id;
          api.deleteView(dbKey, viewId);
          renderPage(); toast("View \u201C" + v.name + "\u201D deleted. The records are unchanged.");
        };
        popHandlers.vmRegroup = function () { retargetViewFlow(dbKey, v); };
        popHandlers.vmUngroup = function () {
          v.groupBy = null;
          api.updateView(dbKey, v.id, { groupBy: null });
          renderPage(); toast("Grouping cleared.");
        };
        var extra = "";
        if (v.type === "board" || v.type === "calendar") extra = '<button type="button" class="pop-item" data-pop="vmRegroup">' + (v.type === "board" ? "Change grouping column" : "Change date column") + "</button>";
        if (v.type === "table") extra = '<button type="button" class="pop-item" data-pop="vmRegroup">Group by</button>' + (v.groupBy ? '<button type="button" class="pop-item" data-pop="vmUngroup">Clear grouping</button>' : "");
        if (v.type === "timeline") extra = '<button type="button" class="pop-item" data-pop="vmRegroup">Timeline settings</button>';
        if (v.type === "gallery") extra = '<button type="button" class="pop-item" data-pop="vmRegroup">Gallery settings</button>';
        if (v.type === "map") extra = '<button type="button" class="pop-item" data-pop="vmRegroup">Map settings</button>';
        openPopover(anchorEl,
          '<button type="button" class="pop-item" data-pop="vmRename">Rename view</button>' + extra +
          '<div class="pop-sep"></div><button type="button" class="pop-item pop-danger" data-pop="vmDelete">Delete view</button>' +
          '<div class="pop-note">Deleting a view never deletes records.</div>');
      }
      function retargetViewFlow(dbKey, view) {
        if (view.type === "timeline") { timelineSettingsFlow(dbKey, view); return; }
        if (view.type === "gallery") { gallerySettingsFlow(dbKey, view); return; }
        if (view.type === "map") { mapSettingsFlow(dbKey, view); return; }
        var isGroup = view.type === "board" || view.type === "table";
        var schema = schemaFor(dbKey).filter(function (c) { return isGroup ? GROUPABLE_TYPES.indexOf(c.type) !== -1 : c.type === "date"; });
        if (!schema.length) { toast(isGroup ? "Add a Select, Multi-select, Status, or Person column first." : "Add a Date column first."); return; }
        var cur = isGroup ? view.groupBy : view.dateBy;
        var opts = schema.map(function (c) { return '<option value="' + c.id + '"' + (cur === c.id ? " selected" : "") + ">" + esc(c.label) + "</option>"; }).join("");
        openModal(isGroup ? (view.type === "board" ? "Board grouping" : "Table grouping") : "Calendar date column", "Pick which column this view uses.",
          '<div class="m-field"><label for="mCol">Column</label><select id="mCol">' + opts + "</select></div>" +
          (isGroup && view.type === "table" ? '<p class="m-sub">Grouping a table splits it into collapsible sections, one per value. A record with several tags appears under each tag.</p>' : ""),
          "Save", function () {
            if (isGroup) { view.groupBy = $("mCol").value; api.updateView(dbKey, view.id, { groupBy: view.groupBy }); }
            else { view.dateBy = $("mCol").value; api.updateView(dbKey, view.id, { dateBy: view.dateBy }); }
            closeModal(); renderPage(); toast("View updated.");
          });
      }
      function columnMenuFlow(dbKey, colId, anchorEl) {
        var col = colById(dbKey, colId); if (!col) return;
        popHandlers.cmRename = function () { renameColumnFlow(dbKey, colId); };
        popHandlers.cmFilter = function () {
          var firstOpts = (col.type === "status" || col.type === "select" || col.type === "tags") ? choiceOptionsFor(dbKey, col) : [];
          (FILTERS[dbKey] = FILTERS[dbKey] || []).push({ colId: colId, op: (col.type === "status" || col.type === "select") ? "is" : "contains", value: firstOpts.length ? firstOpts[0].label : "" });
          FILTER_OPEN[dbKey] = true; renderPage();
        };
        popHandlers.cmHide = function () {
          (HIDDEN_COLS[dbKey] = HIDDEN_COLS[dbKey] || []).push(colId); api.setColumnHidden(dbKey, colId, true); renderPage(); toast("Column \u201C" + col.label + "\u201D hidden. Bring it back from Properties.");
        };
        popHandlers.cmBoard = function () { var v = createView(dbKey, "board", colId); renderPage(); toast("Board view \u201C" + v.name + "\u201D added, grouped by \u201C" + col.label + "\u201D."); };
        popHandlers.cmCal = function () { var v = createView(dbKey, "calendar", colId); renderPage(); toast("Calendar view \u201C" + v.name + "\u201D added, using \u201C" + col.label + "\u201D."); };
        popHandlers.cmTimeline = function () { var v = createView(dbKey, "timeline", colId, null, { endBy: colId }); renderPage(); toast("Timeline view \u201C" + v.name + "\u201D added, using \u201C" + col.label + "\u201D."); };
        popHandlers.cmGallery = function () { var v = createView(dbKey, "gallery", colId); renderPage(); toast("Gallery view \u201C" + v.name + "\u201D added, using \u201C" + col.label + "\u201D as the cover."); };
        popHandlers.cmMap = function () { var v = createView(dbKey, "map", colId); renderPage(); toast("Map view \u201C" + v.name + "\u201D added, using \u201C" + col.label + "\u201D."); };
        popHandlers.cmDelete = function () { deleteColumnFlow(dbKey, col); };
        /* A computed profitability column (feature f22) has no stored
           values to delete and no type to change: only Filter and Hide
           make sense. The Delete path splices the seed columns by index
           and would corrupt the table if it ever ran on one. */
        var html = (col.computed ? "" : '<button type="button" class="pop-item" data-pop="cmRename">Rename column</button>') +
          '<button type="button" class="pop-item" data-pop="cmFilter">Filter by this column</button>' +
          '<button type="button" class="pop-item" data-pop="cmHide">Hide column</button>';
        if (GROUPABLE_TYPES.indexOf(col.type) !== -1) html += '<div class="pop-sep"></div><button type="button" class="pop-item" data-pop="cmBoard">' + ICONS.board + ' Create board view from this column</button>';
        if (col.type === "date") html += '<div class="pop-sep"></div><button type="button" class="pop-item" data-pop="cmCal">' + ICONS.calendar + ' Create calendar view from this column</button>' +
          '<button type="button" class="pop-item" data-pop="cmTimeline">' + ICONS.list + ' Create timeline view from this column</button>';
        if (col.type === "file") html += '<div class="pop-sep"></div><button type="button" class="pop-item" data-pop="cmGallery">' + ICONS.image + ' Create gallery view from this column</button>';
        if (col.type === "place") html += '<div class="pop-sep"></div><button type="button" class="pop-item" data-pop="cmMap">' + ICONS.map + ' Create map view from this column</button>';
        var isCustom = !!col.custom || (dbKey.indexOf("crm:") !== 0 && col.seedIdx >= 0 && false);
        if (col.computed) html += '<div class="pop-note">Computed live from jobs, time, expenses, and invoices. Not typed in, so it cannot be renamed or deleted.</div>';
        else html += '<div class="pop-sep"></div><button type="button" class="pop-item pop-danger" data-pop="cmDelete">Delete column</button>' +
          '<div class="pop-note">' + esc(TYPE_LABELS[col.type] || col.type) + ' column. Deleting removes the column and its values from every record.</div>';
        openPopover(anchorEl, html);
      }
      function deleteColumnFlow(dbKey, col) {
        /* Computed profitability columns (feature f22) have no stored
           values; the seed branch below splices by seedIdx and would
           remove the wrong column. The column menu never offers Delete
           for them; this is the backstop. */
        if (col.computed) { toast("A computed column cannot be deleted."); return; }
        openModal("Delete column \u201C" + col.label + "\u201D?", "This removes the column and its values from every record in this database. Views grouped or placed by this column fall back to the Table view.",
          '<p class="m-sub" style="margin:0">This cannot be undone.</p>', "Delete column", function () {
            if (dbKey.indexOf("crm:") === 0) {
              CUSTOM_COLS[dbKey] = (CUSTOM_COLS[dbKey] || []).filter(function (c) { return c.id !== col.id; });
              var d = DBS[dbKey.split(":")[1]];
              /* Base columns keep their data but hide; custom columns are removed outright. */
              if (!col.custom) { (HIDDEN_COLS[dbKey] = HIDDEN_COLS[dbKey] || []).push(col.id); }
              else d.records.forEach(function (r) { delete r[col.id]; });
            } else if (col.custom) {
              CUSTOM_COLS[dbKey] = (CUSTOM_COLS[dbKey] || []).filter(function (c) { return c.id !== col.id; });
              if (SEED_CUSTOM_VALUES[dbKey]) delete SEED_CUSTOM_VALUES[dbKey][col.id];
              if (COL_LABELS[dbKey]) delete COL_LABELS[dbKey][col.id];
            } else {
              var p = dbKey.split(":"); var sd = seedDb(p[0], p[1]);
              if (sd) { sd.cols.splice(col.seedIdx, 1); sd.rows.forEach(function (row) { row.splice(col.seedIdx + 1, 1); }); }
              delete COL_LABELS[dbKey];
            }
            /* Drop views and filters that depended on the column */
            (VIEW_STORE[dbKey] || []).slice().forEach(function (v) {
              if (v.groupBy === col.id || v.dateBy === col.id) {
                VIEW_STORE[dbKey] = VIEW_STORE[dbKey].filter(function (x) { return x.id !== v.id; });
              }
            });
            if (!VIEW_STORE[dbKey] || !VIEW_STORE[dbKey].length) delete VIEW_STORE[dbKey];
            api.deleteColumn(dbKey, col);
            FILTERS[dbKey] = (FILTERS[dbKey] || []).filter(function (f) { return f.colId !== col.id; });
            HIDDEN_COLS[dbKey] = (HIDDEN_COLS[dbKey] || []).filter(function (x) { return x !== col.id; });
            ensureViews(dbKey);
            closeModal(); renderPage(); toast("Column deleted.");
          });
        $("modalSave").classList.add("btn-danger");
        setTimeout(function () { $("modalSave").classList.remove("btn-danger"); }, 0);
      }
      function bindViewControls(dbKey) {
        /* A re-render rebuilds the Properties panel from live data, so
           any staged option rename the panel no longer shows is
           discarded rather than applied stale. */
        PROPS_DRAFTS[dbKey] = [];
        Array.prototype.forEach.call(document.querySelectorAll("[data-viewid]"), function (b) {
          b.addEventListener("click", function () { ACTIVE_VIEW[dbKey] = b.getAttribute("data-viewid"); api.setActiveView(dbKey, b.getAttribute("data-viewid")); var av = activeView(dbKey); state.view = av.type; renderPage(); });
        });
        Array.prototype.forEach.call(document.querySelectorAll("[data-viewmenu]"), function (b) {
          b.addEventListener("click", function (e) { e.stopPropagation(); viewMenuFlow(dbKey, b.getAttribute("data-viewmenu"), b); });
        });
        var avb = $("addViewBtn");
        if (avb) avb.addEventListener("click", function (e) { e.stopPropagation(); addViewFlow(dbKey, avb); }); /* stopPropagation: the document click handler closes the popover on any click outside it, so without this the menu opens and closes in the same click */
        Array.prototype.forEach.call(document.querySelectorAll("[data-colmenu]"), function (b) {
          b.addEventListener("click", function (e) { e.stopPropagation(); columnMenuFlow(dbKey, b.getAttribute("data-colmenu"), b); });
        });
        Array.prototype.forEach.call(document.querySelectorAll("[data-addcol]"), function (b) {
          b.addEventListener("click", function () { addColumnFlow(dbKey); });
        });
        var acb = $("addColBtn"); if (acb) acb.addEventListener("click", function () { addColumnFlow(dbKey); });
        var pacb = $("propsAddColBtn"); if (pacb) pacb.addEventListener("click", function () { addColumnFlow(dbKey); });
        var pdb = $("propsDoneBtn"); if (pdb) pdb.addEventListener("click", function () { var n = applyPropRenames(dbKey); PROPS_OPEN[dbKey] = false; renderPage(); if (n) toast(n === 1 ? "Option renamed." : n + " options renamed."); });
        var pddb = $("propsDeleteDbBtn"); if (pddb) pddb.addEventListener("click", function () { var p = dbKey.split(":"); var s = findSub(p[0], p[1]); confirmDeleteDatabase(dbKey, s ? s.label : dbKey); });
        var cb = $("countsBtn"); if (cb) cb.addEventListener("click", function () { FOOTER_ON[dbKey] = FOOTER_ON[dbKey] === false ? true : false; renderPage(); });
        Array.prototype.forEach.call(document.querySelectorAll("[data-group-toggle]"), function (el) {
          el.addEventListener("click", function () {
            var k = el.getAttribute("data-group-toggle");
            GROUP_COLLAPSED[k] = !GROUP_COLLAPSED[k];
            renderPage();
          });
        });
        var fb = $("filterBtn"); if (fb) fb.addEventListener("click", function () { FILTER_OPEN[dbKey] = !FILTER_OPEN[dbKey]; renderPage(); });
        var pb = $("propsBtn"); if (pb) pb.addEventListener("click", function () { if (PROPS_OPEN[dbKey]) PROPS_DRAFTS[dbKey] = []; PROPS_OPEN[dbKey] = !PROPS_OPEN[dbKey]; renderPage(); });
        var afb = $("addFilterBtn");
        if (afb) afb.addEventListener("click", function () {
          var schema = schemaFor(dbKey); if (!schema.length) return;
          (FILTERS[dbKey] = FILTERS[dbKey] || []).push({ colId: schema[0].id, op: "contains", value: "" });
          renderPage();
        });
        var cfb = $("clearFiltersBtn");
        if (cfb) cfb.addEventListener("click", function () { FILTERS[dbKey] = []; renderPage(); });
        Array.prototype.forEach.call(document.querySelectorAll("[data-filter-col]"), function (el) {
          el.addEventListener("change", function () { var f = FILTERS[dbKey][Number(el.getAttribute("data-filter-col"))]; f.colId = el.value; var c = colById(dbKey, f.colId); if (c && (c.type === "status" || c.type === "select")) { f.op = "is"; var labs = choiceOptionsFor(dbKey, c); f.value = labs.length ? labs[0].label : ""; } if (c && c.type === "tags") { f.op = "contains"; var labs2 = choiceOptionsFor(dbKey, c); f.value = labs2.length ? labs2[0].label : ""; } if (c && c.type === "checkbox") { f.op = "is"; f.value = "Yes"; } renderPage(); });
        });
        Array.prototype.forEach.call(document.querySelectorAll("[data-filter-pick]"), function (el) {
          el.addEventListener("click", function (e) { e.stopPropagation(); openFilterValuePicker(dbKey, Number(el.getAttribute("data-filter-pick")), el); });
        });
        Array.prototype.forEach.call(document.querySelectorAll("[data-filter-op]"), function (el) {
          el.addEventListener("change", function () { FILTERS[dbKey][Number(el.getAttribute("data-filter-op"))].op = el.value; renderPage(); });
        });
        Array.prototype.forEach.call(document.querySelectorAll("[data-filter-val]"), function (el) {
          el.addEventListener("change", function () { FILTERS[dbKey][Number(el.getAttribute("data-filter-val"))].value = el.value; renderPage(); });
          el.addEventListener("keydown", function (e) { if (e.key === "Enter") { FILTERS[dbKey][Number(el.getAttribute("data-filter-val"))].value = el.value; renderPage(); } });
        });
        Array.prototype.forEach.call(document.querySelectorAll("[data-filter-remove]"), function (el) {
          el.addEventListener("click", function () { FILTERS[dbKey].splice(Number(el.getAttribute("data-filter-remove")), 1); renderPage(); });
        });
        Array.prototype.forEach.call(document.querySelectorAll("[data-toggle-col]"), function (el) {
          el.addEventListener("click", function () {
            var id = el.getAttribute("data-toggle-col");
            var h = (HIDDEN_COLS[dbKey] = HIDDEN_COLS[dbKey] || []);
            var i = h.indexOf(id);
            if (i === -1) h.push(id); else h.splice(i, 1);
            api.setColumnHidden(dbKey, id, h.indexOf(id) !== -1);
            renderPage();
          });
        });
        Array.prototype.forEach.call(document.querySelectorAll("[data-rename-col]"), function (el) {
          el.addEventListener("click", function () { renameColumnFlow(dbKey, el.getAttribute("data-rename-col")); });
        });
        Array.prototype.forEach.call(document.querySelectorAll("[data-prop-name]"), function (el) {
          el.addEventListener("change", function () {
            var id = el.getAttribute("data-prop-name");
            var v = el.value.trim();
            if (!v) { renderPage(); return; }
            var col = colById(dbKey, id);
            if (col && v !== col.label) {
              (COL_LABELS[dbKey] = COL_LABELS[dbKey] || {})[id] = v;
              api.renameColumn(dbKey, id, v);
              if (dbKey.indexOf("crm:") !== 0) { var p = dbKey.split(":"); var sd = seedDb(p[0], p[1]); var c2 = colById(dbKey, id); if (sd && c2 && !c2.custom && c2.seedIdx != null && sd.cols[c2.seedIdx]) sd.cols[c2.seedIdx][0] = v; }
              toast("Column renamed to \u201C" + v + "\u201D.");
            }
            renderPage();
          });
        });
        Array.prototype.forEach.call(document.querySelectorAll("[data-prop-type]"), function (el) {
          el.addEventListener("change", function () {
            var id = el.getAttribute("data-prop-type");
            var col = colById(dbKey, id);
            var nt = el.value;
            if (col) el.value = col.type; /* revert display; the flow re-renders on success */
            changeColumnType(dbKey, id, nt);
          });
        });
        Array.prototype.forEach.call(document.querySelectorAll("[data-prop-fmt]"), function (el) {
          el.addEventListener("change", function () { setColumnFormat(dbKey, el.getAttribute("data-prop-fmt"), el.value); });
        });
        Array.prototype.forEach.call(document.querySelectorAll("[data-opt-label]"), function (el) {
          el.addEventListener("change", function () {
            var v = el.value.trim();
            if (!v) { renderPage(); return; } /* empty means "never mind": restore the live name */
            stagePropRename(dbKey, el.getAttribute("data-opt-label"), Number(el.getAttribute("data-opt-index")), v);
          });
        });
        Array.prototype.forEach.call(document.querySelectorAll("[data-opt-color]"), function (el) {
          el.addEventListener("change", function () { recolorOption(dbKey, el.getAttribute("data-opt-color"), Number(el.getAttribute("data-opt-index")), el.value); });
        });
        Array.prototype.forEach.call(document.querySelectorAll("[data-opt-del]"), function (el) {
          el.addEventListener("click", function () { deleteOption(dbKey, el.getAttribute("data-opt-del"), Number(el.getAttribute("data-opt-index"))); });
        });
        Array.prototype.forEach.call(document.querySelectorAll("[data-opt-add]"), function (el) {
          el.addEventListener("click", function () { addOptionFlow(dbKey, el.getAttribute("data-opt-add")); });
        });
      }

      /* ================= Page events ================= */
      function bindPageEvents() {
        bindViewControls(currentDbKey());
        bindCellPickers();
        bindBoardColumnDrag(currentDbKey(), activeView(currentDbKey()));
        bindColumnResize(currentDbKey(), activeView(currentDbKey()));
        var q = $("q");
        if (q) q.addEventListener("input", function () {
          state.query = q.value;
          var pos = q.selectionStart;
          renderPage();
          var q2 = $("q"); q2.focus(); q2.setSelectionRange(pos, pos);
        });
        var gf = $("groupFilter");
        if (gf) gf.addEventListener("change", function () { state.groupFilter = gf.value; renderPage(); });
        var ss = $("sortSel");
        if (ss) ss.addEventListener("change", function () { state.sort = ss.value; renderPage(); });
        var nb = $("newBtn");
        if (nb) nb.addEventListener("click", addRecord);
        Array.prototype.forEach.call(document.querySelectorAll("[data-crm-row-edit]"), function (b) {
          b.addEventListener("click", function (e) { e.stopPropagation(); openRecord(b.getAttribute("data-crm-row-edit")); });
        });
        Array.prototype.forEach.call(document.querySelectorAll("[data-crm-row-del]"), function (b) {
          b.addEventListener("click", function (e) { e.stopPropagation(); confirmDeleteCrmRecord(b.getAttribute("data-crm-row-del")); });
        });
        Array.prototype.forEach.call(document.querySelectorAll(".cell-check[data-check-db]"), function (el) {
          el.addEventListener("click", function (e) { e.stopPropagation(); });
          el.addEventListener("change", function () {
            var r = db().records.filter(function (x) { return x.id === el.getAttribute("data-check-row"); })[0];
            if (!r) return;
            r[el.getAttribute("data-check-col")] = el.checked;
            api.saveCrmRecords([{ db: db().id, rec: r }]);
            renderPage(); toast(el.checked ? "Checked." : "Unchecked.");
          });
        });
        Array.prototype.forEach.call(document.querySelectorAll("[data-view]"), function (b) {
          b.addEventListener("click", function () { state.view = b.getAttribute("data-view"); renderPage(); });
        });
        bindRelChips($("pageInner"));
        Array.prototype.forEach.call(document.querySelectorAll("[data-open]"), function (el) {
          el.addEventListener("click", function () { openRecord(el.getAttribute("data-open")); });
          if (el.tagName === "ARTICLE") {
            el.addEventListener("keydown", function (e) {
              if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openRecord(el.getAttribute("data-open")); }
            });
          }
        });
        var cp = $("calPrev"), cn = $("calNext"), ct = $("calToday");
        if (cp) cp.addEventListener("click", function () { shiftCal(-1); });
        if (cn) cn.addEventListener("click", function () { shiftCal(1); });
        if (ct) ct.addEventListener("click", function () { state.calCursor = (function () { var t = todayParts(); return { y: t.y, m: t.m }; })(); state.calWeekAnchor = null; renderPage(); });
        /* Board drag and drop */
        var dragId = null;
        Array.prototype.forEach.call(document.querySelectorAll("[data-drag]"), function (card) {
          card.addEventListener("dragstart", function (e) {
            dragId = card.getAttribute("data-drag");
            card.classList.add("dragging");
            if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
          });
          card.addEventListener("dragend", function () { card.classList.remove("dragging"); });
          /* A plain click also opens the record; drag suppresses it via dragend ordering in most browsers. */
        });
        Array.prototype.forEach.call(document.querySelectorAll(".board-col"), function (col) {
          col.addEventListener("dragover", function (e) { e.preventDefault(); col.classList.add("drag-over"); });
          col.addEventListener("dragleave", function () { col.classList.remove("drag-over"); });
          col.addEventListener("drop", function (e) {
            e.preventDefault(); col.classList.remove("drag-over");
            if (!dragId) return;
            var d = db();
            var dbKey2 = currentDbKey();
            if (!canEditDb(dbKey2)) { editBlockedToast(); dragId = null; return; }
            var view2 = activeView(dbKey2);
            var gId = view2.groupBy || d.groupProp;
            var r = d.records.filter(function (x) { return x.id === dragId; })[0];
            if (r && r[gId] !== col.getAttribute("data-col")) {
              r[gId] = col.getAttribute("data-col");
              api.saveCrmRecords([{ db: d.id, rec: r }]);
              toast(r.name + " moved to " + r[gId] + ".");
            }
            dragId = null;
            renderPage();
          });
        });
      }
      function shiftMonth(delta) {
        var m = state.calCursor.m + delta, y = state.calCursor.y;
        if (m < 0) { m = 11; y--; } if (m > 11) { m = 0; y++; }
        state.calCursor = { y: y, m: m };
        /* Paging the month moves the week anchor with it, so a later
           switch to the week view lands on this month, not today's week. */
        state.calWeekAnchor = isoOf(y, m, 1);
        renderPage();
      }
      function addRecord() {
        var d = db();
        var id = "r" + Date.now();
        var base = { id: id, name: "Untitled " + d.kind.toLowerCase(), owner: 0 };
        base[d.groupProp] = d.groups[0];
        base[d.dateProp] = TODAY;
        /* MULTI-ENTITY (Part 3): a new CRM record defaults to the active
           entity, at the Fort Mill office, owned by Sales. */
        base.entity = state.activeEntity;
        base.location = "Fort Mill";
        base.department = "Sales";
        if (d.id === "deals") { base.company = ""; base.companyId = null; base.contact = ""; base.contactId = null; base.value = 0; base.project = ""; }
        if (d.id === "contacts") { base.company = ""; base.companyId = null; base.role = ""; base.email = ""; }
        if (d.id === "companies") { base.industry = ""; base.since = "2026"; }
        d.records.unshift(base);
        (META["crm:" + d.id] = META["crm:" + d.id] || {})[id] = { createdAt: TODAY, createdBy: OWNERS[base.owner].name, updatedAt: TODAY, updatedBy: OWNERS[base.owner].name };
        /* A new lead is assigned by the round-robin rule; apply the owner
           the engine picked so the panel and board show it right away. */
        api.createCrmRecord(d.id, base);
        state.groupFilter = "all"; state.query = "";
        renderPage();
        openRecord(id);
        toast("New " + d.kind.toLowerCase() + " added. Fill in the details on the right.");
      }

      /* ================= Global events ================= */
      $("moduleNav").addEventListener("click", function (e) {
        var b = e.target.closest("[data-module]"); if (!b) return;
        var id = b.getAttribute("data-module");
        if (window.innerWidth <= 760) {
          /* Mobile two-step: tap a module to see its pages in the second sidebar. */
          state.page = null;
          state.selected = id;
          renderSidebar();
          $("subSidebar").classList.add("open");
          return;
        }
        /* Desktop: open that module's overview page (CRM's home is Deals). */
        state.notFound = null;
        state.page = null;
        PROPS_OPEN = {};
        state.module = id; state.selected = id; state.sub = null; state.mapId = null; state.workflowId = null; state.websitePageId = null;
        if (id === "crm") state.db = "deals";
        state.query = ""; state.groupFilter = "all";
        closeSidebarMobile(); renderPage();
        /* Snap the rail back to icons right away, even though the pointer is
           still over it, so the second sidebar is fully visible and not
           covered by the expanded rail. It stays collapsed until the pointer
           leaves the rail (see the mouseleave handler below). */
        var rail = $("sidebar");
        rail.classList.add("force-collapsed");
        if (document.activeElement && rail.contains(document.activeElement)) document.activeElement.blur();
      });
      /* The sidebar foot: Library (opens the Library group, with Meetings
         nested under it), My Tasks, and the account button, which opens
         the account menu instead of navigating. The document-level click
         handler closes an open popover when the click lands outside it,
         so the account menu must stop the click here or it opens and
         closes in the same tick. */
      $("sideBottom").addEventListener("click", function (e) {
        var b = e.target.closest("[data-side]"); if (!b) return;
        var key = b.getAttribute("data-side");
        if (key === "account") { e.stopPropagation(); openAccountMenu(b); return; }
        if (key === "library") {
          /* ONE HOME (Stream 3): Library opens the Library group
             (Meetings, which has no rail tab of its own). The SOP
             library is no longer opened from here: it lives under
             Processes, and opening it from there keeps the Processes
             sidebar on screen. */
          state.notFound = null; state.page = null; PROPS_OPEN = {};
          state.module = "meetings"; state.selected = "library"; state.sub = "meetings"; state.mapId = null; state.workflowId = null; state.websitePageId = null;
          state.query = ""; state.groupFilter = "all";
          closeSidebarMobile(); renderPage();
          snapRailCollapsed();
          return;
        }
        if (key === "mytasks") { goToSub("reporting", "my-day"); return; }
        if (UTILITY_PAGES[key]) { openUtilityPage(key); return; }
      });
      $("subSidebar").addEventListener("click", function (e) {
        var dbBtn = e.target.closest("[data-db]");
        if (dbBtn) {
          state.notFound = null;
          state.page = null;
          PROPS_OPEN = {};
          state.module = "crm"; state.selected = "crm"; state.sub = null; state.mapId = null; state.workflowId = null; state.websitePageId = null; state.db = dbBtn.getAttribute("data-db");
          state.groupFilter = "all"; state.query = ""; closeSidebarMobile(); renderPage(); return;
        }
        var subBtn = e.target.closest("[data-sub]");
        if (subBtn) {
          state.notFound = null;
          state.page = null;
          PROPS_OPEN = {};
          var parts = subBtn.getAttribute("data-sub").split(":");
          state.module = parts[0]; state.selected = parts[0]; state.sub = parts[1]; state.mapId = null; state.workflowId = null; state.websitePageId = null;
          state.query = ""; state.groupFilter = "all";
          closeSidebarMobile(); renderPage(); return;
        }
      });
      $("pageInner").addEventListener("click", function (e) {
        var delDb = e.target.closest("[data-db-del]");
        if (delDb) {
          confirmDeleteDatabase(delDb.getAttribute("data-db-del"), delDb.getAttribute("data-db-del-label") || delDb.getAttribute("data-db-del"));
          return;
        }
        var gdb = e.target.closest("[data-goto-db]");
        if (gdb) {
          state.notFound = null;
          state.page = null;
          state.module = "crm"; state.selected = "crm"; state.sub = null; state.mapId = null; state.workflowId = null; state.websitePageId = null; state.db = gdb.getAttribute("data-goto-db");
          state.groupFilter = "all"; renderPage(); return;
        }
        var g = e.target.closest("[data-goto-sub]");
        if (g) {
          state.notFound = null;
          state.page = null;
          var parts = g.getAttribute("data-goto-sub").split(":");
          state.module = parts[0]; state.selected = parts[0]; state.sub = parts[1]; state.mapId = null; state.workflowId = null; state.websitePageId = null; state.query = ""; state.groupFilter = "all"; renderPage();
        }
      });
      /* Breadcrumbs navigate too: Actus goes home (My Day, the landing
         view), the module segment goes up to that module's overview
         (CRM's home is Deals), and the current-page segment returns to
         the top of this list. */
      $("crumb").addEventListener("click", function (e) {
        var b = e.target.closest("[data-crumb]"); if (!b) return;
        var kind = b.getAttribute("data-crumb");
        closePanel();
        if (kind === "home") {
          state.notFound = null;
          state.page = null;
          state.module = "reporting"; state.selected = "reporting"; state.sub = "my-day";
          state.mapId = null; state.workflowId = null; state.websitePageId = null;
          state.groupFilter = "all"; state.query = "";
        } else if (kind === "module") {
          state.notFound = null;
          state.page = null;
          state.selected = state.module;
          state.sub = null;
          state.mapId = null; state.workflowId = null; state.websitePageId = null;
          if (state.module === "crm") state.db = "deals";
          state.groupFilter = "all"; state.query = "";
        }
        closeSidebarMobile();
        renderPage();
        var pageEl = document.querySelector(".page");
        if (pageEl) pageEl.scrollTop = 0;
      });
      $("panelClose").addEventListener("click", closePanel);
      $("panelBack").addEventListener("click", goPanelBack);
      /* PAGE BACK (Stream 3): the top-bar Back button returns to the
         previous view in one click. Bound once at boot; renderPage
         enables it whenever the stack is non-empty. */
      var pageBackBtn = $("pageBackBtn");
      if (pageBackBtn) pageBackBtn.addEventListener("click", goPageBack);
      updatePageBackBtn();
      $("panelDone").addEventListener("click", closePanel);
      $("scrim").addEventListener("click", closePanel);
      $("panelDelete").addEventListener("click", function () {
        /* VIEW AS (f73): the footer Delete button is not covered by
           applyPanelReadOnly, so gate it here. canEditDb is false while
           previewing, and this also closes the gap where a read-only
           role could delete from a record panel. */
        var delKey = state.seedOpen ? state.seedOpen.module + ":" + state.seedOpen.key : (state.panelDb || state.db ? "crm:" + (state.panelDb || state.db) : null);
        if (delKey && !canEditDb(delKey)) { editBlockedToast(); return; }
        if (state.seedOpen) {
          /* The record panel Delete asks first, exactly like the row
             Delete: deleting straight from the panel used to remove the
             record with no confirmation at all. */
          confirmDeleteSeedRecord(state.seedOpen.module + ":" + state.seedOpen.key, state.seedOpen.id);
          return;
        }
        if (!state.openId) return;
        var d = DBS[state.panelDb || state.db]; d.id = state.panelDb || state.db;
        var deletedId = state.openId;
        var delRec = d.records.filter(function (x) { return x.id === deletedId; })[0];
        openModal("Delete " + d.kind.toLowerCase() + "?", "This removes “" + (delRec ? delRec.name : deletedId) + "” from the database. This cannot be undone.",
          '<p class="m-sub" style="margin:0">Linked records keep their other fields; the link to this record is cleared.</p>', "Delete", function () {
            d.records = d.records.filter(function (x) { return x.id !== deletedId; });
            if (d.id === "companies") DBS.deals.records.concat(DBS.contacts.records).forEach(function (x) { if (x.companyId === deletedId) x.companyId = null; });
            if (d.id === "contacts") DBS.deals.records.forEach(function (x) { if (x.contactId === deletedId) x.contactId = null; });
            api.deleteCrmRecord(d.id, deletedId);
            closeModal(); closePanel(); renderPage();
            toast(d.kind + " deleted from the database.");
          });
        $("modalSave").classList.add("btn-danger");
        setTimeout(function () { $("modalSave").classList.remove("btn-danger"); }, 0);
      });
      document.addEventListener("keydown", function (e) { if (e.key === "Escape") { closePanel(); closeSidebarMobile(); closePopover(); closeModal(); } });
      $("modalCancel").addEventListener("click", closeModal);
      $("modalScrim").addEventListener("click", function (e) { if (e.target === $("modalScrim")) closeModal(); });
      $("modalSave").addEventListener("click", function () { if (modalSaveFn) modalSaveFn(); });
      document.addEventListener("click", function (e) {
        var pop = $("popover");
        if (pop.style.display !== "none" && !pop.contains(e.target)) closePopover();
      });

      var sidebar = $("sidebar"), sideScrim = $("sideScrim"), subSidebar = $("subSidebar");
      /* Re-arm the hover expansion once the pointer has left the rail: the
         next hover expands it again, and the next click snaps it back. */
      sidebar.addEventListener("mouseleave", function () {
        sidebar.classList.remove("force-collapsed");
      });
      function closeSidebarMobile() {
        sidebar.classList.remove("open"); sideScrim.classList.remove("open");
        subSidebar.classList.remove("open");
      }
      $("menuBtn").addEventListener("click", function () {
        sidebar.classList.add("open"); sideScrim.classList.add("open");
      });
      sideScrim.addEventListener("click", closeSidebarMobile);

      /* ================= Process tree builder (module 3) =================
         A visual canvas builder for one process tree, adapted from the
         BPI builder. Node types: Start, Task (a step, assigned to a
         role), Sub-process (links to another tree), Decision, End.
         Drag nodes to move; drag from a port dot to connect (dropping
         on empty canvas adds a connected task); click a connection
         to edit or delete it; right-click a block for its inspector;
         Fit and Align; zoom. One tree per process, in four states:
         Current, and Future A, B and C, each a full graph saved with
         the tree; a Future state starts as a copy of Current. Each
         step carries minutes per run, runs per month, and an hourly
         rate, and the tree shows the cost per step and a total.
         Trees save to the separate maps database, so a reseed never
         wipes them. A tree belongs to one entity (process_maps.entity)
         and only appears in that entity's lists; a tree saved before
         entity scoping belongs to Entity 1 by default. */
      function mapUid(prefix) { return prefix + "-" + Date.now().toString(36) + Math.floor(Math.random() * 1296).toString(36); }
      function mapTitle(id) {
        if (MB && MB.map && MB.map.id === id) return MB.map.title;
        if (MAPS[id]) return MAPS[id].title;
        var row = seedRow("workflows", "process-maps", id);
        return row ? cellText(row[1]) : "Process tree";
      }
      /* ENTITY SCOPING (Stream 3): a process tree belongs to one
         entity and only appears in that entity's lists. A tree saved
         before entity scoping, or a seeded row with no Entity cell,
         belongs to Entity 1 by default, so existing user trees stay
         exactly where they were. */
      function mapEntity(mp) { return (mp && mp.entity) || "Entity 1"; }
      function mapEntityFromSeed(seedKey) {
        var row = seedRow("workflows", "process-maps", seedKey);
        return row ? (cellText(row[5]) || "Entity 1") : "Entity 1";
      }
      /* Options for picking which tree a workflow is wired to: the seeded
         trees first, then any tree the user has saved, each only from
         the active entity. */
      function mapSelectOptions(current) {
        var opts = "";
        var seedMaps = SEED["workflows:process-maps"];
        if (seedMaps) seedMaps.rows.forEach(function (r) {
          if ((cellText(r[5]) || "Entity 1") !== state.activeEntity) return;
          opts += '<option value="' + esc(r[0]) + '"' + (current === r[0] ? " selected" : "") + ">" + esc(cellText(r[1])) + "</option>";
        });
        for (var id in MAPS) {
          if (MAPS[id].seedKey) continue;
          if (mapEntity(MAPS[id]) !== state.activeEntity) continue;
          opts += '<option value="' + esc(id) + '"' + (current === id ? " selected" : "") + ">" + esc(MAPS[id].title) + "</option>";
        }
        return opts;
      }
      /* The workflow record wired to a map, if one exists. The workflow
         record holds the assignee and the relations; the map itself stays
         a plain canvas in the maps database. */
      function workflowForMap(mapId) {
        var cv = SEED_CUSTOM_VALUES["workflows:workflows"];
        if (!cv || !cv.map) return null;
        var wfId = null;
        for (var id in cv.map) if (cv.map[id] === mapId) { wfId = id; break; }
        if (!wfId) return null;
        var row = seedRow("workflows", "workflows", wfId);
        return row ? { id: wfId, row: row } : null;
      }
      /* The workflow bar under the map toolbar: the workflow name, its
         owner and its linked records, with a way back to edit the record. */
      function workflowBarHtml(mapId) {
        var wf = workflowForMap(mapId);
        if (!wf) return "";
        var cv = SEED_CUSTOM_VALUES["workflows:workflows"] || {};
        function cvVal(colId) { return cv[colId] && cv[colId][wf.id] ? String(cv[colId][wf.id]) : ""; }
        var owner = cvVal("owner"), deal = cvVal("deal"), company = cvVal("company"), job = cvVal("job");
        var chips = "";
        if (owner) chips += '<span class="wf-bar-item">Owner ' + personChip(owner) + "</span>";
        if (deal) chips += '<span class="wf-bar-item">Deal ' + markerChip(deal) + "</span>";
        if (company) chips += '<span class="wf-bar-item">Company ' + markerChip(company) + "</span>";
        if (job) chips += '<span class="wf-bar-item">Job ' + markerChip(job) + "</span>";
        return '<div class="map-workflow-bar"><span class="wf-bar-label">Workflow: <strong>' + esc(cellText(wf.row[1])) + "</strong></span>" + chips +
          '<button type="button" class="btn btn-small" id="mapEditWorkflowBtn" data-wf-id="' + esc(wf.id) + '">Edit workflow</button></div>';
      }
      function mapSeedSteps(id) {
        var row = seedRow("workflows", "process-maps", id);
        return row ? Number(row[2]) || 0 : 0;
      }
      function mapTaskCount(graph) {
        if (!graph) return 0;
        var n = 0;
        for (var i = 0; i < graph.nodes.length; i++) if (graph.nodes[i].kind === "task") n++;
        return n;
      }
      function userMapCount() {
        var n = 0;
        for (var id in MAPS) if (!MAPS[id].seedKey) n++;
        return n;
      }
      function userMapRows() {
        var q = state.query.trim().toLowerCase();
        var rows = [];
        for (var id in MAPS) {
          var mp = MAPS[id];
          if (mp.seedKey) continue;
          /* ENTITY SCOPING (Stream 3): a saved tree only lists in
             its own entity. */
          if (mapEntity(mp) !== state.activeEntity) continue;
          if (q && mp.title.toLowerCase().indexOf(q) === -1) continue;
          rows.push([id, mp.title, String(mapTaskCount(mp.current)), "", mp.updatedAt || ""]);
        }
        return rows;
      }
      function mapStepCost(step) {
        var hours = ((Number(step.minutesPerRun) || 0) + (Number(step.reworkMinutesPerRun) || 0)) / 60 * (Number(step.timesPerMonth) || 0);
        return hours * (Number(step.hourlyRate) || 0);
      }
      function mapPhaseTotal(graph) {
        var t = 0;
        for (var i = 0; i < graph.steps.length; i++) t += mapStepCost(graph.steps[i]);
        return t;
      }
      function mapStepForNode(graph, node) {
        if (!node || !node.stepId) return null;
        for (var i = 0; i < graph.steps.length; i++) if (graph.steps[i].id === node.stepId) return graph.steps[i];
        return null;
      }
      function mapNodeById(graph, id) {
        for (var i = 0; i < graph.nodes.length; i++) if (graph.nodes[i].id === id) return graph.nodes[i];
        return null;
      }
      function mapEdgeById(graph, id) {
        for (var i = 0; i < graph.edges.length; i++) if (graph.edges[i].id === id) return graph.edges[i];
        return null;
      }
      function mapDefaultGraph() {
        var s = mapUid("n"), e = mapUid("n");
        return {
          nodes: [
            { id: s, kind: "start", title: "Start", x: 60, y: ALIGN_ROW_MIDDLE - 48 },
            { id: e, kind: "end", title: "End", x: 290, y: ALIGN_ROW_MIDDLE - 48 }
          ],
          edges: [{ id: mapUid("e"), from: s, to: e }],
          steps: []
        };
      }
      function mapNewStep() {
        return { id: mapUid("s"), title: "New step", details: "", role: "", minutesPerRun: 30, reworkMinutesPerRun: 0, hourlyRate: 45, timesPerMonth: 10, linkDbKey: "", linkRecordId: "" };
      }
      /* The link a step shows on the canvas: the database label, the linked
         record when one is picked, and the live record count otherwise. */
      function mapStepLinkText(step) {
        if (!step || !step.linkDbKey) return "";
        var ldb = allDatabases().filter(function (x) { return x.dbKey === step.linkDbKey; })[0];
        var recs = recordsForTarget(step.linkDbKey);
        var rec = step.linkRecordId ? recs.filter(function (x) { return x.id === step.linkRecordId; })[0] : null;
        return "Linked: " + (ldb ? ldb.label : step.linkDbKey) + " · " + (rec ? rec.name : recs.length + " records");
      }
      function mapNewTaskNode(step, cx, cy) {
        var tl = placementTopLeft("task", { x: cx, y: cy });
        return { id: mapUid("n"), kind: "task", title: step.title, x: tl.x, y: tl.y, stepId: step.id };
      }
      /* Place a seeded map's recorded steps on the canvas: one task block per
         recorded step, laid out left to right in rows of seven, wired
         Start -> Step 1 -> ... -> End. The blocks start as "Step 1" and so
         on; rename them to match the recorded steps, then save. */
      function mapPlaceSeedSteps() {
        var m = MB.map, g = mapActiveGraph();
        var n = m.seedSteps || 0;
        if (!n) { toast("This process tree has no recorded steps to place."); return; }
        /* Place only the steps not already on the canvas, so the button stays
           useful after a save: a map saved with a few blocks still offers
           the rest of its recorded steps. New blocks continue the numbering
           after the blocks already there. */
        var tasks = g.nodes.filter(function (x) { return x.kind === "task"; });
        var have = tasks.length;
        var remaining = n - have;
        if (remaining <= 0) { toast("All recorded steps are already on the canvas."); return; }
        var startNode = g.nodes.filter(function (x) { return x.kind === "start"; })[0];
        var endNode = g.nodes.filter(function (x) { return x.kind === "end"; })[0];
        var perRow = 7, gapX = 220, gapY = 180;
        var baseY = ALIGN_ROW_MIDDLE - 48;
        var prev = tasks[tasks.length - 1] || startNode;
        /* Drop the edge from the last block to End so the new blocks insert
           before End instead of after it. */
        if (prev && endNode) g.edges = g.edges.filter(function (e) { return !(e.from === prev.id && e.to === endNode.id); });
        for (var i = have + 1; i <= n; i++) {
          var step = mapNewStep();
          step.title = "Step " + i;
          g.steps.push(step);
          var col = (i - 1) % perRow, row = Math.floor((i - 1) / perRow);
          var node = mapNewTaskNode(step, 60 + (col + 1) * gapX + 100, baseY + row * gapY + 52);
          g.nodes.push(node);
          if (prev) g.edges.push({ id: mapUid("e"), from: prev.id, to: node.id });
          prev = node;
        }
        if (endNode && prev) {
          var lastRow = Math.floor((n - 1) / perRow);
          var lastCol = (n - 1) % perRow;
          endNode.x = 60 + (lastCol + 2) * gapX;
          endNode.y = baseY + lastRow * gapY;
          g.edges.push({ id: mapUid("e"), from: prev.id, to: endNode.id });
        }
        MB.dirty = true;
        renderMapBuilder();
        mapFit();
        toast(remaining + " steps placed on the canvas. Rename them to match the recorded steps, then save.");
      }
      /* Add one step after the last task block (or after Start when the map
         has none), keeping End at the end of the line. */
      function mapAddStep() {
        var g = mapActiveGraph();
        var step = mapNewStep();
        g.steps.push(step);
        var tasks = g.nodes.filter(function (n) { return n.kind === "task"; });
        var startNode = g.nodes.filter(function (n) { return n.kind === "start"; })[0];
        var endNode = g.nodes.filter(function (n) { return n.kind === "end"; })[0];
        var from = tasks[tasks.length - 1] || startNode;
        var node;
        if (from) {
          var cx = from.x + 220 + 100;
          var cy = from.y + 52;
          if (cx + 100 > STAGE_W - 40) { cx = 60 + 220 + 100; cy = from.y + 180 + 52; }
          node = mapNewTaskNode(step, cx, cy);
          g.nodes.push(node);
          if (endNode) {
            var hadEndEdge = g.edges.some(function (e) { return e.from === from.id && e.to === endNode.id; });
            g.edges = g.edges.filter(function (e) { return !(e.from === from.id && e.to === endNode.id); });
            g.edges.push({ id: mapUid("e"), from: from.id, to: node.id });
            if (hadEndEdge) {
              g.edges.push({ id: mapUid("e"), from: node.id, to: endNode.id });
              endNode.x = node.x + 220;
              endNode.y = node.y;
            }
          } else {
            g.edges.push({ id: mapUid("e"), from: from.id, to: node.id });
          }
        } else {
          node = mapNewTaskNode(step, 380, ALIGN_ROW_MIDDLE);
          g.nodes.push(node);
        }
        MB.dirty = true;
        renderMapBuilder();
        toast("Step added. Right-click it to rename it, then save.");
      }

      var MB = null; /* open map builder: {map, phase, zoom, pan, heights, selNode, selEdge, inspector, menu, notice, dirty, fitDone} */
      function ensureMapOpen(id) {
        if (MB && MB.map.id === id) return;
        var map;
        if (MAPS[id]) {
          map = JSON.parse(JSON.stringify(MAPS[id]));
          /* A saved map carries its seedKey (from the maps table) but not its
             recorded step count, which lives in the seed data: fill it in so
             the Place steps button still knows how many steps to place. */
          if (map.seedKey && typeof map.seedSteps !== "number") map.seedSteps = mapSeedSteps(map.seedKey);
          /* ENTITY SCOPING (Stream 3): a tree saved before entity
             scoping has no entity; it belongs to Entity 1. A seeded
             tree takes its entity from its seed row. */
          if (!map.entity) map.entity = map.seedKey ? mapEntityFromSeed(map.seedKey) : "Entity 1";
        } else {
          map = { id: id, title: mapTitle(id), seedKey: id, seedSteps: mapSeedSteps(id), current: mapDefaultGraph(), afterA: null, afterB: null, afterC: null, updatedAt: "", entity: mapEntityFromSeed(id) };
        }
        /* AUTO-PLACE (Stream 3): a seeded tree with recorded steps
           opens with those steps already on the canvas. Decided here,
           not only in openMap, so a bookmarked or deep-linked first
           open places them too. renderMapBuilder runs the placement
           after the first fit, then saves. */
        var autoPlace = !MAPS[id] && (map.seedSteps || 0) > 0 && mapTaskCount(map.current) === 0;
        MB = { map: map, phase: "current", zoom: 1, pan: { x: 0, y: 0 }, heights: {}, selNode: null, selEdge: null, inspector: null, menu: null, notice: "", dirty: false, fitDone: false, autoPlace: autoPlace, pendingPort: null };
      }
      /* ================= Website editor (V1) =================
         The Puck visual editor lives in React (src/components/website/),
         mounted by CrmApp.tsx into the container below. The shell fetches
         fresh rows from the server before mounting, so a page saved in
         this session (which the boot payload does not know about) still
         opens with its latest body. Jobs come from hr:job-postings, the
         hiring module's open-role postings, for the dynamic Jobs block. */
      var websiteEditorMountedId = null; /* page id the live Puck root belongs to; null when no editor is mounted */
      var websiteEditorLoadingId = null; /* page id whose editor data is being fetched */
      function websitePageTitle(id) {
        var sd = seedDb("website", "pages");
        if (!sd) return id;
        var row = sd.rows.filter(function (r) { return r[0] === id; })[0];
        return row ? String(row[1] || id) : id;
      }
      function openWebsiteEditor(id) {
        state.notFound = null;
        state.websitePageId = id;
        state.workflowId = null;
        state.module = "website"; state.selected = "website"; state.sub = null;
        renderPage();
      }
      function websiteJobsFromRows(rows) {
        return (rows || []).map(function (r) {
          return { id: String(r[0]), title: String(r[1] || ""), department: String(r[2] || ""), location: String(r[3] || ""), status: String(r[4] || ""), posted: String(r[5] || ""), description: String(r[6] || "") };
        });
      }
      function renderWebsiteEditorList() {
        var sd = seedDb("website", "pages");
        var rows = sd ? sd.rows : [];
        var cards = rows.map(function (r) {
          return '<div class="website-list-row"><div><strong>' + esc(String(r[1] || r[0])) + '</strong> <span class="website-editor-status">' + esc(String(r[3] || "Draft")) + '</span><br><span class="website-editor-slug">/' + esc(String(r[2] || "")) + '</span></div>' +
            '<span style="flex:1"></span><a class="btn btn-primary" href="#/website/editor/' + esc(String(r[0])) + '">Open in editor</a></div>';
        }).join("");
        $("pageInner").innerHTML =
          '<h2 class="page-title">Website editor</h2>' +
          '<p class="result-note">Pick a page to open it in the visual editor. Pages are built from blocks, and the AI writes the same blocks, never raw code.</p>' +
          '<div class="website-list">' + (cards || '<p>No pages yet. Add one from the Pages table.</p>') + '</div>' +
          '<div class="meetings-actions" style="margin-top:14px"><button type="button" class="btn btn-primary" id="websiteNewPage">+ New page</button></div>';
        var nb = $("websiteNewPage");
        if (nb) nb.addEventListener("click", function () {
          apiCall("/api/seed-rows", { dbKey: "website:pages" }).then(function (res) {
            if (res && res.id) { location.hash = "#/website/editor/" + res.id; }
            else toast("Could not create the page.");
          }).catch(function () { toast("Could not create the page."); });
        });
      }
      function renderWebsiteEditor() {
        var mount = window.__actusMountWebsiteEditor;
        var id = state.websitePageId;
        if (!mount) {
          $("pageInner").innerHTML = '<div class="placeholder-box"><h2>Editor unavailable</h2><p>The website editor did not load. Reload the app and try again.</p></div>';
          return;
        }
        /* Already mounted for this page (renderPage can fire while the
           editor is open, e.g. an entity switch): re-mounting would wipe
           unsaved edits, so leave the live editor alone. */
        if (websiteEditorMountedId === id && document.querySelector(".website-editor-mount")) return;
        if (websiteEditorLoadingId === id) return;
        websiteEditorLoadingId = id;
        $("pageInner").innerHTML = '<div class="placeholder-box"><h2>Loading editor…</h2></div>';
        Promise.all([
          fetch("/api/seed-rows?dbKey=" + encodeURIComponent("website:pages")).then(function (r) { return r.json(); }),
          fetch("/api/seed-rows?dbKey=" + encodeURIComponent("website:page-versions")).then(function (r) { return r.json(); }),
          fetch("/api/seed-rows?dbKey=" + encodeURIComponent("hr:job-postings")).then(function (r) { return r.json(); })
        ]).then(function (results) {
          websiteEditorLoadingId = null;
          if (state.websitePageId !== id) return; /* navigated away while loading */
          var pages = results[0] || {};
          var vers = results[1] || {};
          var jobs = results[2] || {};
          var row = (pages.rows || []).filter(function (r) { return r[0] === id; })[0];
          if (!row) {
            $("pageInner").innerHTML = '<div class="placeholder-box"><h2>That page does not exist</h2><p>No website page with id <strong>' + esc(id) + '</strong>. Pick one from the Pages table.</p><p><a class="btn btn-primary" href="#/website/wb-pages">Back to Pages</a></p></div>';
            return;
          }
          var versions = (vers.rows || []).filter(function (r) { return r[2] === id; }).map(function (r) {
            return { id: String(r[0]), label: String(r[1] || r[0]), created: String(r[3] || ""), source: String(r[4] || ""), body: String(r[5] || "") };
          }).reverse();
          var host = document.createElement("div");
          host.className = "website-editor-mount";
          $("pageInner").innerHTML = "";
          $("pageInner").appendChild(host);
          websiteEditorMountedId = id;
          mount(host, {
            pageId: String(row[0]),
            pageTitle: String(row[1] || row[0]),
            pageSlug: String(row[2] || ""),
            pageStatus: String(row[3] || "Draft"),
            initialBody: String(row[4] || ""),
            jobs: websiteJobsFromRows(jobs.rows),
            versions: versions
          });
        }).catch(function () {
          websiteEditorLoadingId = null;
          if (state.websitePageId !== id) return;
          $("pageInner").innerHTML = '<div class="placeholder-box"><h2>Editor did not load</h2><p>The page data could not be read. Try again.</p></div>';
        });
      }
      function openMap(id) {
        if (!id) {
          var nid = mapUid("map");
          MB = { map: { id: nid, title: "New process tree", seedKey: null, seedSteps: 0, current: mapDefaultGraph(), afterA: null, afterB: null, afterC: null, updatedAt: "", entity: state.activeEntity }, phase: "current", zoom: 1, pan: { x: 0, y: 0 }, heights: {}, selNode: null, selEdge: null, inspector: null, menu: null, notice: "", dirty: false, fitDone: false, autoPlace: false, pendingPort: null };
        } else {
          /* AUTO-PLACE (Stream 3): a seeded tree with recorded steps
             opens with those steps already on the canvas. A tree that
             only shows Start and End while its table row says 14 steps
             reads as broken; the Place steps button stays for the
             rest after a partial save, but the first open never shows
             an empty canvas for a tree that has recorded steps. */
          var hadSaved = !!MAPS[id];
          ensureMapOpen(id);
          if (!hadSaved && MB.map.seedKey && (MB.map.seedSteps || 0) > 0 && mapTaskCount(MB.map.current) === 0) MB.autoPlace = true;
        }
        state.notFound = null; state.workflowId = null;
        state.module = "workflows"; state.selected = "workflows"; state.sub = "process-maps"; state.mapId = MB.map.id;
        closeSidebarMobile();
        renderPage();
      }
      /* A Future state starts as a copy of Current the first time it is
         opened, so the toggle never shows a blank canvas for a tree
         that has a Current state. The copy is saved with the tree, so
         a peeked-at Future state keeps its starting point. */
      function mapActiveGraph() {
        if (MB.phase === "current") return MB.map.current;
        var key = MB.phase;
        if (!MB.map[key]) MB.map[key] = JSON.parse(JSON.stringify(MB.map.current));
        return MB.map[key];
      }
      function mapSetPhase(phase) {
        if (MB.phase === phase) return;
        MB.phase = phase;
        MB.selNode = null; MB.selEdge = null; MB.inspector = null; MB.menu = null; MB.pendingPort = null;
        MB.fitDone = false;
        renderMapBuilder();
      }
      function mapSave(showToast) {
        MB.map.updatedAt = new Date().toISOString().slice(0, 10);
        var saved = JSON.parse(JSON.stringify(MB.map));
        api.saveMap(MB.map).then(function (res) {
          if (!res || res.error) return;
          if (!MB || MB.map.id !== saved.id) return;
          MAPS[MB.map.id] = saved;
          MB.dirty = false;
          if (showToast) toast("Process tree saved.");
          renderMapBuilder();
        });
      }
      function mapNodeHtml(n) {
        var g = mapActiveGraph();
        var cls = "map-node node-" + (n.kind === "gateway-if" ? "decision" : (n.kind === "gateway-merge" ? "merge" : n.kind));
        var sel = MB.selNode === n.id ? " selected" : "";
        var inner = "";
        if (n.kind === "start" || n.kind === "end") {
          inner = '<div class="map-eyebrow">' + (n.kind === "start" ? "Start" : "End") + '</div><div class="map-node-title">' + esc(n.title) + "</div>";
        } else if (n.kind === "gateway-if") {
          inner = '<svg class="map-diamond" viewBox="0 0 200 100" preserveAspectRatio="none" aria-hidden="true"><polygon points="100,0 200,50 100,100 0,50" /></svg>' +
            '<div class="map-eyebrow">Decision</div><div class="map-node-title">' + esc(n.title) + "</div>";
        } else if (n.kind === "gateway-merge") {
          inner = '<div class="map-eyebrow">Merge</div><div class="map-node-title">' + esc(n.title) + "</div>";
        } else if (n.kind === "sub-process") {
          var linked = n.subMapId ? mapTitle(n.subMapId) : null;
          inner = '<div class="map-eyebrow">Sub-process</div><div class="map-node-title">' + esc(n.title) + "</div>" +
            (linked ? '<div class="map-node-meta">' + esc(linked) + "</div>" : '<span class="map-badge">To be mapped</span>');
        } else {
          var step = mapStepForNode(g, n);
          var meta = step ? (Number(step.minutesPerRun) || 0) + " min/run, " + (Number(step.timesPerMonth) || 0) + "x/mo, " + money(mapStepCost(step)) + "/mo" : "";
          var linkMeta = mapStepLinkText(step);
          inner = '<div class="map-eyebrow">' + esc(step && step.role ? step.role : "Task") + '</div><div class="map-node-title">' + esc(n.title) + "</div>" +
            (meta ? '<div class="map-node-meta">' + meta + "</div>" : "") +
            (linkMeta ? '<div class="map-node-meta">' + esc(linkMeta) + "</div>" : "");
        }
        var ports = ["left", "right", "top", "bottom"].map(function (p) {
          return '<button type="button" class="map-port port-' + p + '" data-port="' + p + '" data-node="' + n.id + '" role="button" aria-label="Connect from the ' + p + ' port" tabindex="0"></button>';
        }).join("");
        return '<div class="' + cls + sel + '" data-node="' + n.id + '" style="left:' + n.x + "px;top:" + n.y + 'px" role="button" tabindex="0" aria-label="' + esc(n.title) + '">' + inner + ports + "</div>";
      }
      function renderMapBuilder() {
        if (!state.mapId) return;
        ensureMapOpen(state.mapId);
        var m = MB.map;
        var g = mapActiveGraph();
        var total = mapPhaseTotal(g);
        var mappedCount0 = g.nodes.filter(function (x) { return x.kind === "task"; }).length;
        var unplaced = MB.phase === "current" ? (m.seedSteps || 0) - mappedCount0 : 0;
        /* A tree with recorded steps still to place has no cost inputs yet:
           say so instead of showing $0/mo for a 14-step process. */
        var totalHtml = (total === 0 && unplaced > 0)
          ? "Total cost: <strong>Not mapped yet</strong>"
          : "Total cost: <strong>" + money(total) + "/mo</strong>";
        var seedNote = "";
        /* Recorded steps belong to the Current state: a Future state is
           a variant the user shapes by hand, so it never offers them. */
        if (MB.phase === "current" && m.seedKey && (m.seedSteps || 0) > 0) {
          /* Offer the remaining recorded steps even after a save: a tree saved
             with a few blocks still has unmapped steps to place. */
          var mappedCount = g.nodes.filter(function (x) { return x.kind === "task"; }).length;
          var leftCount = (m.seedSteps || 0) - mappedCount;
          if (leftCount > 0) {
            seedNote = '<p class="map-note">Recorded steps: ' + (m.seedSteps || 0) + '. ' + (mappedCount ? mappedCount + ' mapped so far. ' : 'The steps are not mapped yet. ') +
              '<button type="button" class="btn btn-small" id="mapPlaceStepsBtn">Place ' + leftCount + ' steps on the canvas</button> Or add steps one at a time with + Add step, then save.</p>';
          }
        }
        var notice = MB.notice ? '<div class="map-notice" role="status"><span><strong>Align skipped:</strong> ' + esc(MB.notice) + '</span><button type="button" class="map-notice-x" id="mapNoticeX" aria-label="Dismiss message">✕</button></div>' : "";
        /* A pending keyboard connection: Enter on a port arms it, Enter on
           another node or port completes it, Escape cancels it. */
        var pendingBar = "";
        if (MB.pendingPort) {
          var pn = mapNodeById(g, MB.pendingPort.nodeId);
          pendingBar = '<div class="map-notice" role="status"><span>Connecting from <strong>' + esc(pn ? pn.title : MB.pendingPort.nodeId) + '</strong>. Press Enter on another node or port to connect, or Escape to cancel.</span><button type="button" class="map-notice-x" id="mapPendingX" aria-label="Cancel connection">✕</button></div>';
        }
        var phaseBtns = [["current", "Current"], ["afterA", "Future A"], ["afterB", "Future B"], ["afterC", "Future C"]].map(function (ph) {
          return '<button type="button" class="btn map-phase-btn' + (MB.phase === ph[0] ? " active" : "") + '" data-phase="' + ph[0] + '" aria-pressed="' + (MB.phase === ph[0] ? "true" : "false") + '">' + ph[1] + "</button>";
        }).join("");
        var overlay = "";
        if (MB.inspector) overlay += mapInspectorHtml();
        if (MB.menu) overlay += mapMenuHtml();
        $("pageInner").innerHTML =
          '<div class="map-wrap">' +
          '<div class="map-toolbar">' +
          '<button type="button" class="btn" id="mapBack">← Process trees</button>' +
          '<input id="mapTitleInput" class="map-title-input" type="text" value="' + esc(m.title) + '" aria-label="Process tree title">' +
          '<span class="map-phase" role="group" aria-label="Current or future state">' + phaseBtns + "</span>" +
          '<span class="map-total" title="Estimated cost of running this process each month, from the time and rate on each step.' + (unplaced > 0 ? " The recorded steps are not on the canvas yet, so there is no cost to show." : "") + '">' + totalHtml + "</span>" +
          '<span class="spacer"></span>' +
          '<span class="map-dirty">' + (MB.dirty ? "Unsaved changes" : "Saved") + "</span>" +
          '<button type="button" class="btn" id="mapZoomOut" aria-label="Zoom out">−</button>' +
          '<span class="map-zoom-lbl" id="mapZoomLbl">' + Math.round(MB.zoom * 100) + '%</span>' +
          '<button type="button" class="btn" id="mapZoomIn" aria-label="Zoom in">+</button>' +
          '<button type="button" class="btn" id="mapFitBtn">Fit</button>' +
          '<button type="button" class="btn" id="mapAlignBtn">Align</button>' +
          '<button type="button" class="btn" id="mapAddStepBtn">+ Add step</button>' +
          '<button type="button" class="btn btn-primary" id="mapSaveBtn">Save process tree</button>' +
          "</div>" + workflowBarHtml(m.id) + notice + pendingBar + seedNote +
          '<div class="map-canvas" id="mapCanvas">' +
          '<div class="map-stage" id="mapStage" style="transform:translate(' + MB.pan.x + "px," + MB.pan.y + "px) scale(" + MB.zoom + ')">' +
          '<svg class="map-svg" id="mapSvg" width="' + STAGE_W + '" height="' + STAGE_H + '"></svg>' +
          '<div class="map-nodes" id="mapNodes">' + g.nodes.map(mapNodeHtml).join("") + "</div>" +
          mapEdgeActionsHtml(g) +
          "</div>" +
          '<p class="map-hint">Drag a node to move it. Drag the dotted background to pan. Tap a line, or a node\'s left or top dot, for + to add a step and × to delete the connection. Drag from a later node back to an earlier one to draw a revision loop. Right-click a block to open its Inspector next to your mouse, or right-click empty canvas (press and hold on a phone) to add a shape there. Keyboard: Tab reaches nodes and ports, Enter selects or connects, arrow keys move a node, and Delete removes the selected step or connection.</p>' +
          "</div>" +
          '<div id="mapOverlay">' + overlay + "</div>" +
          "</div>";
        bindMapBuilder();
        measureMapHeights();
        drawMapEdges();
        /* The + / x bar was placed with estimated node heights; nudge
           it onto the freshly measured midpoint so it sits on its line. */
        if (MB.selEdge) {
          var ea = $("mapEdgeActions");
          if (ea) {
            var routedEa = routeAllEdges(g.edges, g.nodes, MB.heights);
            for (var ei = 0; ei < routedEa.length; ei++) if (routedEa[ei].id === MB.selEdge) { ea.style.left = routedEa[ei].mid.x + "px"; ea.style.top = routedEa[ei].mid.y + "px"; }
          }
        }
        if (!MB.fitDone) { MB.fitDone = true; mapFit(); }
        /* AUTO-PLACE (Stream 3): the first open of a seeded tree lands
           its recorded steps on the canvas, then saves, so the tree
           never sits at Start and End with steps unmapped. Runs after
           the first render so the canvas exists to fit against. */
        if (MB.autoPlace) {
          MB.autoPlace = false;
          mapPlaceSeedSteps();
          mapSave(false);
        }
      }
      /* The + / x bar on a selected line, at the line's midpoint (BPIC):
         + adds a step in the middle of the connection, x deletes it.
         The bar lives in the stage so it pans and zooms with the canvas,
         counter-scaled so the buttons stay tappable at any zoom. */
      function mapEdgeActionsHtml(g) {
        if (!MB.selEdge) return "";
        var routed = routeAllEdges(g.edges, g.nodes, MB.heights);
        var r = null;
        for (var i = 0; i < routed.length; i++) if (routed[i].id === MB.selEdge) r = routed[i];
        var e = mapEdgeById(g, MB.selEdge);
        if (!r || !e) return "";
        var from = mapNodeById(g, e.from), to = mapNodeById(g, e.to);
        var label = (from ? from.title : "?") + " → " + (to ? to.title : "?");
        return '<div class="map-edge-actions" id="mapEdgeActions" style="left:' + r.mid.x + "px;top:" + r.mid.y + "px;transform:translate(-50%, -50%) scale(" + (1 / (MB.zoom || 1)) + ')">' +
          '<span class="map-edge-actions-label">' + esc(label) + "</span>" +
          '<button type="button" class="map-edge-actions-btn" id="mapEdgeAddStep" title="Add a step here" aria-label="Add a step here on ' + esc(label) + '">+</button>' +
          '<button type="button" class="map-edge-actions-btn" id="mapEdgeDeleteBtn" title="Delete this connection" aria-label="Delete connection ' + esc(label) + '">×</button>' +
          "</div>";
      }
      /* Add one step in the middle of a connection: the new block lands
         on the line's midpoint and the line is rewired through it. */
      function mapInsertStepOnEdge(edgeId) {
        var g = mapActiveGraph();
        var e = mapEdgeById(g, edgeId);
        if (!e) return;
        var routed = routeAllEdges(g.edges, g.nodes, MB.heights);
        var r = null;
        for (var i = 0; i < routed.length; i++) if (routed[i].id === edgeId) r = routed[i];
        var mid = r ? r.mid : { x: 600, y: ALIGN_ROW_MIDDLE };
        var step = mapNewStep();
        g.steps.push(step);
        var node = mapNewTaskNode(step, mid.x + 100, mid.y + 52);
        g.nodes.push(node);
        g.edges = g.edges.filter(function (x) { return x.id !== edgeId; });
        g.edges.push({ id: mapUid("e"), from: e.from, to: node.id });
        g.edges.push({ id: mapUid("e"), from: node.id, to: e.to });
        MB.selEdge = null; MB.inspector = null; MB.dirty = true;
        renderMapBuilder();
        toast("Step added on the connection. Right-click it to rename it, then save.");
      }
      function measureMapHeights() {
        var g = mapActiveGraph();
        var stage = $("mapStage");
        if (!stage) return;
        var z = MB.zoom || 1;
        for (var i = 0; i < g.nodes.length; i++) {
          var n = g.nodes[i];
          var el = stage.querySelector('[data-node="' + n.id + '"]');
          if (el) MB.heights[n.id] = Math.round(el.getBoundingClientRect().height / z);
        }
      }
      function drawMapEdges() {
        var svg = $("mapSvg");
        if (!svg) return;
        var g = mapActiveGraph();
        var routed = routeAllEdges(g.edges, g.nodes, MB.heights);
        var byId = {};
        for (var i = 0; i < routed.length; i++) byId[routed[i].id] = routed[i];
        var html = "";
        for (var j = 0; j < g.edges.length; j++) {
          var e = g.edges[j];
          var r = byId[e.id];
          if (!r) continue;
          var from = mapNodeById(g, e.from);
          var d = roundedEdgePath(r.points);
          var branch = from && from.kind === "gateway-if";
          var sel = MB.selEdge === e.id ? " selected" : "";
          var label = e.label || (e.share != null ? e.share + "%" : "");
          html += '<path class="map-edge-hit" data-edge="' + e.id + '" d="' + d + '" fill="none" stroke="transparent" stroke-width="16" pointer-events="stroke"/>' +
            '<path class="map-edge' + (branch ? " branch" : "") + (r.loopBack ? " loop" : "") + sel + '" data-edge="' + e.id + '" d="' + d + '" fill="none" pointer-events="none"/>';
          if (label) html += '<text class="map-edge-label" x="' + r.labelPoint.x + '" y="' + r.labelPoint.y + '" text-anchor="middle">' + esc(label) + "</text>";
        }
        svg.innerHTML = html;
      }
      function mapCanvasPoint(clientX, clientY) {
        var c = $("mapCanvas").getBoundingClientRect();
        return { x: (clientX - c.left - MB.pan.x) / MB.zoom, y: (clientY - c.top - MB.pan.y) / MB.zoom };
      }
      function mapApplyTransform() {
        var stage = $("mapStage");
        if (stage) stage.style.transform = "translate(" + MB.pan.x + "px," + MB.pan.y + "px) scale(" + MB.zoom + ")";
        var lbl = $("mapZoomLbl");
        if (lbl) lbl.textContent = Math.round(MB.zoom * 100) + "%";
      }
      function mapZoomBy(factor) {
        var canvas = $("mapCanvas");
        if (!canvas) return;
        var cx = canvas.clientWidth / 2, cy = canvas.clientHeight / 2;
        var before = { x: (cx - MB.pan.x) / MB.zoom, y: (cy - MB.pan.y) / MB.zoom };
        MB.zoom = Math.max(0.15, Math.min(2, MB.zoom * factor));
        MB.pan.x = cx - before.x * MB.zoom;
        MB.pan.y = cy - before.y * MB.zoom;
        mapClampPan();
      }
      /* Keep the canvas from panning so far that the whole map leaves the
         view: at least a margin of the map stays on screen, so zooming in
         never clips the Start node off the left edge with no way back. */
      function mapClampPan() {
        var g = mapActiveGraph();
        var canvas = $("mapCanvas");
        if (!canvas || !g || !g.nodes.length) return;
        var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        for (var i = 0; i < g.nodes.length; i++) {
          var n = g.nodes[i];
          var h = MB.heights[n.id] || PLACEMENT_NODE_HEIGHT[n.kind] || 96;
          minX = Math.min(minX, n.x); minY = Math.min(minY, n.y);
          maxX = Math.max(maxX, n.x + nodeWidth(n)); maxY = Math.max(maxY, n.y + h);
        }
        var cw = canvas.clientWidth, ch = canvas.clientHeight, z = MB.zoom, margin = 40;
        if ((maxX - minX) * z <= cw - 2 * margin) MB.pan.x = Math.max(margin - minX * z, Math.min(cw - margin - maxX * z, MB.pan.x));
        else MB.pan.x = Math.max(cw - margin - maxX * z, Math.min(margin - minX * z, MB.pan.x));
        if ((maxY - minY) * z <= ch - 2 * margin) MB.pan.y = Math.max(margin - minY * z, Math.min(ch - margin - maxY * z, MB.pan.y));
        else MB.pan.y = Math.max(ch - margin - maxY * z, Math.min(margin - minY * z, MB.pan.y));
        mapApplyTransform();
      }
      function mapFit() {
        var g = mapActiveGraph();
        var canvas = $("mapCanvas");
        if (!canvas || !g.nodes.length) return;
        var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        for (var i = 0; i < g.nodes.length; i++) {
          var n = g.nodes[i];
          var h = MB.heights[n.id] || PLACEMENT_NODE_HEIGHT[n.kind] || 96;
          minX = Math.min(minX, n.x); minY = Math.min(minY, n.y);
          maxX = Math.max(maxX, n.x + nodeWidth(n)); maxY = Math.max(maxY, n.y + h);
        }
        var vw = canvas.clientWidth, vh = canvas.clientHeight;
        var z = Math.max(0.15, Math.min(1, Math.min((vw - 80) / (maxX - minX), (vh - 80) / (maxY - minY))));
        MB.zoom = z;
        MB.pan.x = (vw - (maxX - minX) * z) / 2 - minX * z;
        MB.pan.y = (vh - (maxY - minY) * z) / 2 - minY * z;
        mapApplyTransform();
        drawMapEdges();
      }
      function mapAlign() {
        var g = mapActiveGraph();
        if (isBranchedMap(g.nodes, g.edges)) {
          MB.notice = "This process tree is branched, so Align leaves it exactly as it is. Align only lines up a straight-line tree.";
          renderMapBuilder();
          return;
        }
        MB.notice = "";
        var order = g.steps.map(function (s) { return s.id; });
        var pos = alignRowPositions(g.nodes, order, MB.heights);
        for (var i = 0; i < g.nodes.length; i++) {
          var p = pos[g.nodes[i].id];
          if (p) { g.nodes[i].x = p.x; g.nodes[i].y = p.y; }
        }
        MB.dirty = true;
        renderMapBuilder();
      }
      function mapSelectNode(id) {
        MB.selNode = id; MB.selEdge = null;
        var nodes = document.querySelectorAll("#mapNodes .map-node");
        for (var i = 0; i < nodes.length; i++) nodes[i].classList.toggle("selected", nodes[i].getAttribute("data-node") === id);
        var edges = document.querySelectorAll("#mapSvg .map-edge");
        for (var j = 0; j < edges.length; j++) edges[j].classList.remove("selected");
      }
      function mapSelectEdge(id) {
        MB.selEdge = id; MB.selNode = null;
        var nodes = document.querySelectorAll("#mapNodes .map-node");
        for (var i = 0; i < nodes.length; i++) nodes[i].classList.remove("selected");
        var edges = document.querySelectorAll("#mapSvg .map-edge");
        for (var j = 0; j < edges.length; j++) edges[j].classList.toggle("selected", edges[j].getAttribute("data-edge") === id);
      }
      function bindMapBuilder() {
        var back = $("mapBack");
        if (back) back.addEventListener("click", function () { state.mapId = null; state.websitePageId = null; state.workflowId = null; MB = null; renderPage(); });
        Array.prototype.forEach.call(document.querySelectorAll("[data-phase]"), function (b) {
          b.addEventListener("click", function () { mapSetPhase(b.getAttribute("data-phase")); });
        });
        var px = $("mapPendingX");
        if (px) px.addEventListener("click", function () { MB.pendingPort = null; renderMapBuilder(); });
        /* The + / x bar sits in the stage: its own pointerdown must not
           start a pan drag, and its buttons must not select a node. */
        var ea = $("mapEdgeActions");
        if (ea) ea.addEventListener("pointerdown", function (e) { e.stopPropagation(); });
        var eAdd = $("mapEdgeAddStep");
        if (eAdd) eAdd.addEventListener("click", function (e) { e.stopPropagation(); mapInsertStepOnEdge(MB.selEdge); });
        var eDel = $("mapEdgeDeleteBtn");
        if (eDel) eDel.addEventListener("click", function (e) { e.stopPropagation(); mapDeleteEdge(MB.selEdge); });
        var ti = $("mapTitleInput");
        if (ti) ti.addEventListener("change", function () {
          MB.map.title = ti.value.trim() || "New process tree";
          MB.dirty = true;
          renderCrumb();
          renderMapBuilder();
        });
        var nx = $("mapNoticeX");
        if (nx) nx.addEventListener("click", function () { MB.notice = ""; renderMapBuilder(); });
        var zo = $("mapZoomOut"), zi = $("mapZoomIn");
        if (zo) zo.addEventListener("click", function () { mapZoomBy(1 / 1.25); });
        if (zi) zi.addEventListener("click", function () { mapZoomBy(1.25); });
        var fb = $("mapFitBtn");
        if (fb) fb.addEventListener("click", mapFit);
        var ab = $("mapAlignBtn");
        if (ab) ab.addEventListener("click", mapAlign);
        var sb = $("mapSaveBtn");
        if (sb) sb.addEventListener("click", function () { mapSave(true); });
        var psb = $("mapPlaceStepsBtn");
        if (psb) psb.addEventListener("click", mapPlaceSeedSteps);
        var asb = $("mapAddStepBtn");
        if (asb) asb.addEventListener("click", mapAddStep);
        var ew = $("mapEditWorkflowBtn");
        if (ew) ew.addEventListener("click", function () { openWorkflow(ew.getAttribute("data-wf-id")); });
        /* Relation chips in the workflow bar open their records. */
        bindRelChips($("pageInner"));
        bindSubRelChips($("pageInner"));
        bindMapCanvas();
        bindMapOverlay();
      }
      /* REVISION LOOPS (Stream 3, BPIC): does following the existing
         edges from `fromId` reach `toId`? A connection to a node that
         can already reach the source runs backwards, so it is a
         revision loop, not a forward step. */
      function mapReaches(g, fromId, toId) {
        var seen = {};
        var queue = [fromId];
        while (queue.length) {
          var cur = queue.shift();
          if (cur === toId) return true;
          if (seen[cur]) continue;
          seen[cur] = true;
          for (var i = 0; i < g.edges.length; i++) if (g.edges[i].from === cur) queue.push(g.edges[i].to);
        }
        return false;
      }
      /* Connect two nodes, shared by the port drag, the port tap and
         keyboard Enter. A revision loop stores no ports: the router
         picks the loop route (below or above the row) instead of
         honoring the dragged ports, which would draw the loop as a
         stub retracing the forward line. Returns false when the
         connection already exists. */
      function mapConnectNodes(fromId, fromPort, toId, toPort) {
        var g = mapActiveGraph();
        if (g.edges.some(function (x) { return x.from === fromId && x.to === toId; })) return false;
        var from = mapNodeById(g, fromId), to = mapNodeById(g, toId);
        if (!from || !to) return false;
        if (mapReaches(g, toId, fromId)) {
          g.edges.push({ id: mapUid("e"), from: fromId, to: toId });
        } else {
          var tp = toPort;
          if (!tp) {
            var fh = MB.heights[from.id] || PLACEMENT_NODE_HEIGHT[from.kind] || 96;
            var th = MB.heights[to.id] || PLACEMENT_NODE_HEIGHT[to.kind] || 96;
            tp = resolveDropPort(from, to, fh, th);
          }
          var edge = { id: mapUid("e"), from: fromId, to: toId, toPort: tp };
          if (fromPort) edge.fromPort = fromPort;
          g.edges.push(edge);
        }
        MB.dirty = true;
        return true;
      }
      /* The right-click menu at a point, shared by the contextmenu
         event and the touch long-press (BPIC: press and hold on a
         phone stands in for right-click). */
      function mapContextMenuAt(clientX, clientY, nodeEl, edgeEl) {
        if (nodeEl) { mapSelectNode(nodeEl.getAttribute("data-node")); MB.menu = null; MB.inspector = { kind: "node", id: nodeEl.getAttribute("data-node"), x: clientX, y: clientY }; renderMapBuilder(); }
        else if (edgeEl) { mapSelectEdge(edgeEl.getAttribute("data-edge")); MB.menu = null; MB.inspector = { kind: "edge", id: edgeEl.getAttribute("data-edge"), x: clientX, y: clientY }; renderMapBuilder(); }
        else { var cp = mapCanvasPoint(clientX, clientY); MB.inspector = null; MB.menu = { x: clientX, y: clientY, canvasX: cp.x, canvasY: cp.y }; renderMapBuilder(); }
      }
      function bindMapCanvas() {
        var canvas = $("mapCanvas");
        if (!canvas) return;
        var drag = null;
        var tempPath = null;
        /* TOUCH LONG-PRESS (Stream 3, BPIC): holding a finger still
           for 500ms stands in for right-click. A move past 10px
           cancels it, so a pan never opens a menu. */
        var longPressTimer = null;
        var longPressStart = null;
        var longPressFired = false;
        function cancelLongPress() {
          if (longPressTimer) { clearTimeout(longPressTimer); longPressTimer = null; }
          longPressStart = null;
        }
        canvas.addEventListener("pointerdown", function (e) {
          var port = e.target.closest ? e.target.closest(".map-port") : null;
          var nodeEl = e.target.closest ? e.target.closest(".map-node") : null;
          var edgeEl = e.target.closest ? e.target.closest(".map-edge-hit") : null;
          if (e.button !== 0) return;
          if (e.pointerType === "touch") {
            var lpX = e.clientX, lpY = e.clientY, lpNode = nodeEl, lpEdge = edgeEl;
            longPressStart = { x: lpX, y: lpY };
            longPressTimer = setTimeout(function () {
              longPressTimer = null; longPressStart = null; longPressFired = true;
              drag = null;
              if (tempPath && tempPath.parentNode) tempPath.parentNode.removeChild(tempPath);
              tempPath = null;
              mapContextMenuAt(lpX, lpY, lpNode, lpEdge);
            }, 500);
          }
          if (port && nodeEl) {
            e.preventDefault();
            e.stopPropagation();
            var g = mapActiveGraph();
            var src = mapNodeById(g, nodeEl.getAttribute("data-node"));
            if (!src) return;
            var svg = $("mapSvg");
            tempPath = document.createElementNS("http://www.w3.org/2000/svg", "path");
            tempPath.setAttribute("class", "map-edge-temp");
            svg.appendChild(tempPath);
            drag = { type: "port", nodeId: src.id, port: port.getAttribute("data-port"), startClientX: e.clientX, startClientY: e.clientY, moved: false };
            canvas.setPointerCapture(e.pointerId);
            return;
          }
          if (nodeEl) {
            var g2 = mapActiveGraph();
            var n = mapNodeById(g2, nodeEl.getAttribute("data-node"));
            if (!n) return;
            mapSelectNode(n.id);
            MB.inspector = null; MB.menu = null;
            var pt = mapCanvasPoint(e.clientX, e.clientY);
            drag = { type: "node", nodeId: n.id, startX: pt.x, startY: pt.y, origX: n.x, origY: n.y, moved: false };
            canvas.setPointerCapture(e.pointerId);
            return;
          }
          if (edgeEl) {
            mapSelectEdge(edgeEl.getAttribute("data-edge"));
            drag = { type: "edge", edgeId: edgeEl.getAttribute("data-edge"), x: e.clientX, y: e.clientY, moved: false };
            canvas.setPointerCapture(e.pointerId);
            return;
          }
          MB.selNode = null; MB.selEdge = null; MB.pendingPort = null;
          var hadOverlay = MB.inspector || MB.menu;
          MB.inspector = null; MB.menu = null;
          var nodes = document.querySelectorAll("#mapNodes .map-node");
          for (var i = 0; i < nodes.length; i++) nodes[i].classList.remove("selected");
          var edges = document.querySelectorAll("#mapSvg .map-edge");
          for (var j = 0; j < edges.length; j++) edges[j].classList.remove("selected");
          drag = { type: "pan", startClientX: e.clientX, startClientY: e.clientY, startPanX: MB.pan.x, startPanY: MB.pan.y, moved: false, hadOverlay: !!hadOverlay };
          canvas.setPointerCapture(e.pointerId);
        });
        canvas.addEventListener("pointermove", function (e) {
          if (longPressTimer && longPressStart && Math.abs(e.clientX - longPressStart.x) + Math.abs(e.clientY - longPressStart.y) > 10) cancelLongPress();
          if (!drag) return;
          var g = mapActiveGraph();
          if (drag.type === "node") {
            var n = mapNodeById(g, drag.nodeId);
            if (!n) return;
            var pt = mapCanvasPoint(e.clientX, e.clientY);
            var nx = Math.round((drag.origX + (pt.x - drag.startX)) / 10) * 10;
            var ny = Math.round((drag.origY + (pt.y - drag.startY)) / 10) * 10;
            var h = MB.heights[n.id] || PLACEMENT_NODE_HEIGHT[n.kind] || 96;
            var others = [];
            for (var i = 0; i < g.nodes.length; i++) {
              if (g.nodes[i].id === n.id) continue;
              others.push({ y: g.nodes[i].y, h: MB.heights[g.nodes[i].id] || PLACEMENT_NODE_HEIGHT[g.nodes[i].kind] || 96 });
            }
            var snapY = snapDragCenterY(ny, h, others);
            if (snapY !== null) ny = Math.round(snapY);
            n.x = Math.max(0, Math.min(2200, nx));
            n.y = Math.max(0, Math.min(750, ny));
            var el = canvas.querySelector('[data-node="' + n.id + '"]');
            if (el) { el.style.left = n.x + "px"; el.style.top = n.y + "px"; }
            drag.moved = true;
            drawMapEdges();
            return;
          }
          if (drag.type === "port") {
            var src = mapNodeById(g, drag.nodeId);
            if (!src || !tempPath) return;
            if (Math.abs(e.clientX - drag.startClientX) + Math.abs(e.clientY - drag.startClientY) > 6) drag.moved = true;
            var p = mapCanvasPoint(e.clientX, e.clientY);
            var sh = MB.heights[src.id] || PLACEMENT_NODE_HEIGHT[src.kind] || 96;
            var start = mapPortPoint(src, drag.port, sh);
            tempPath.setAttribute("d", "M " + start.x + " " + start.y + " L " + p.x + " " + p.y);
            return;
          }
          if (drag.type === "pan") {
            MB.pan.x = drag.startPanX + (e.clientX - drag.startClientX);
            MB.pan.y = drag.startPanY + (e.clientY - drag.startClientY);
            if (Math.abs(e.clientX - drag.startClientX) + Math.abs(e.clientY - drag.startClientY) > 4) drag.moved = true;
            mapApplyTransform();
            return;
          }
          if (drag.type === "edge") {
            if (Math.abs(e.clientX - drag.x) + Math.abs(e.clientY - drag.y) > 4) drag.moved = true;
          }
        });
        canvas.addEventListener("pointercancel", function () { cancelLongPress(); drag = null; if (tempPath && tempPath.parentNode) tempPath.parentNode.removeChild(tempPath); tempPath = null; });
        canvas.addEventListener("pointerup", function (e) {
          cancelLongPress();
          if (longPressFired) { longPressFired = false; drag = null; return; }
          if (!drag) return;
          var g = mapActiveGraph();
          if (drag.type === "port") {
            if (tempPath && tempPath.parentNode) tempPath.parentNode.removeChild(tempPath);
            tempPath = null;
            /* A tap on a port (no drag) arms a click-click connection
               (BPIC): the next tap on another node or port completes
               it. A tap on a node's left or top dot with nothing
               pending shows that line's + and x instead. */
            if (!drag.moved) {
              var tapNode = drag.nodeId, tapPort = drag.port;
              var wasPending = MB.pendingPort;
              drag = null;
              if (wasPending && wasPending.nodeId !== tapNode) {
                mapConnectNodes(wasPending.nodeId, wasPending.port, tapNode, tapPort);
                MB.pendingPort = null;
                renderMapBuilder();
                return;
              }
              if (wasPending && wasPending.nodeId === tapNode && wasPending.port === tapPort) {
                MB.pendingPort = null;
                renderMapBuilder();
                return;
              }
              if (tapPort === "left" || tapPort === "top") {
                var incoming = null;
                for (var ii = 0; ii < g.edges.length; ii++) if (g.edges[ii].to === tapNode) { incoming = g.edges[ii]; break; }
                if (incoming) {
                  MB.selEdge = MB.selEdge === incoming.id ? null : incoming.id;
                  MB.selNode = null;
                  renderMapBuilder();
                  return;
                }
              }
              MB.pendingPort = { nodeId: tapNode, port: tapPort };
              renderMapBuilder();
              return;
            }
            var pt = mapCanvasPoint(e.clientX, e.clientY);
            var targetId = resolveDropTarget(pt, g.nodes, MB.heights, drag.nodeId);
            var src = mapNodeById(g, drag.nodeId);
            if (src && targetId) {
              mapConnectNodes(src.id, drag.port, targetId, null);
            } else if (src) {
              var step = mapNewStep();
              var node = mapNewTaskNode(step, pt.x, pt.y);
              var sh2 = MB.heights[src.id] || PLACEMENT_NODE_HEIGHT[src.kind] || 96;
              var toPort2 = resolveDropPort(src, node, sh2, PLACEMENT_NODE_HEIGHT.task);
              g.steps.push(step);
              g.nodes.push(node);
              g.edges.push({ id: mapUid("e"), from: src.id, to: node.id, fromPort: drag.port, toPort: toPort2 });
              MB.dirty = true;
            }
            drag = null;
            renderMapBuilder();
            return;
          }
          if (drag.type === "node") {
            var wasMoved = drag.moved;
            var tappedNodeId = drag.nodeId;
            drag = null;
            /* A tap on a node completes a pending click-click
               connection from another node (BPIC). */
            if (!wasMoved && MB.pendingPort && MB.pendingPort.nodeId !== tappedNodeId) {
              mapConnectNodes(MB.pendingPort.nodeId, MB.pendingPort.port, tappedNodeId, null);
              MB.pendingPort = null;
              renderMapBuilder();
              return;
            }
            if (wasMoved) { MB.dirty = true; renderMapBuilder(); }
            return;
          }
          if (drag.type === "edge") {
            var edgeId = drag.edgeId;
            var wasClick = !drag.moved;
            drag = null;
            if (wasClick) { MB.menu = null; MB.inspector = { kind: "edge", id: edgeId, x: e.clientX, y: e.clientY }; renderMapBuilder(); }
            return;
          }
          var panDrag = drag;
          drag = null;
          mapClampPan();
          if (panDrag.hadOverlay) renderMapBuilder();
        });
        canvas.addEventListener("contextmenu", function (e) {
          e.preventDefault();
          var nodeEl = e.target.closest ? e.target.closest(".map-node") : null;
          var edgeEl = e.target.closest ? e.target.closest(".map-edge-hit") : null;
          mapContextMenuAt(e.clientX, e.clientY, nodeEl, edgeEl);
        });
        canvas.addEventListener("wheel", function (e) {
          e.preventDefault();
          if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
            MB.pan.x -= e.deltaX;
            mapClampPan();
            return;
          }
          var rect = canvas.getBoundingClientRect();
          var mx = e.clientX - rect.left, my = e.clientY - rect.top;
          var before = { x: (mx - MB.pan.x) / MB.zoom, y: (my - MB.pan.y) / MB.zoom };
          MB.zoom = Math.max(0.15, Math.min(2, MB.zoom * Math.exp(-e.deltaY * 0.001)));
          MB.pan.x = mx - before.x * MB.zoom;
          MB.pan.y = my - before.y * MB.zoom;
          mapClampPan();
        }, { passive: false });
        canvas.addEventListener("keydown", function (e) {
          var tag = (e.target.tagName || "").toLowerCase();
          if (tag === "input" || tag === "textarea" || tag === "select") return;
          var portEl = e.target.closest ? e.target.closest(".map-port") : null;
          var nodeEl = e.target.closest ? e.target.closest(".map-node") : null;
          if (e.key === "Escape") {
            if (MB.pendingPort || MB.inspector || MB.menu) { MB.pendingPort = null; MB.inspector = null; MB.menu = null; renderMapBuilder(); }
            return;
          }
          /* KEYBOARD (Stream 3, BPIC): Tab reaches nodes and ports
             (ports are focusable buttons now). Enter or Space on a
             port arms a connection; Enter on another node or port
             completes it. Enter on a node with nothing pending opens
             its Inspector. Arrow keys move the selected node on the
             10px grid (Shift: 50px), live, without a re-render so
             focus stays put. Delete removes the selected step or
             connection. */
          if ((e.key === "Enter" || e.key === " ") && portEl) {
            e.preventDefault();
            var pNodeId = portEl.getAttribute("data-node"), pPort = portEl.getAttribute("data-port");
            if (MB.pendingPort && MB.pendingPort.nodeId !== pNodeId) {
              mapConnectNodes(MB.pendingPort.nodeId, MB.pendingPort.port, pNodeId, pPort);
              MB.pendingPort = null;
              renderMapBuilder();
            } else if (MB.pendingPort && MB.pendingPort.nodeId === pNodeId && MB.pendingPort.port === pPort) {
              MB.pendingPort = null;
              renderMapBuilder();
            } else {
              MB.pendingPort = { nodeId: pNodeId, port: pPort };
              renderMapBuilder();
              var np = canvas.querySelector('[data-node="' + pNodeId + '"][data-port="' + pPort + '"]');
              if (np) np.focus();
            }
            return;
          }
          if (e.key === "Enter" && MB.pendingPort && nodeEl) {
            e.preventDefault();
            var tNodeId = nodeEl.getAttribute("data-node");
            if (tNodeId !== MB.pendingPort.nodeId) {
              mapConnectNodes(MB.pendingPort.nodeId, MB.pendingPort.port, tNodeId, null);
              MB.pendingPort = null;
              renderMapBuilder();
            }
            return;
          }
          if ((e.key === "Delete" || e.key === "Backspace") && (MB.selNode || MB.selEdge)) {
            e.preventDefault();
            if (MB.selEdge) mapDeleteEdge(MB.selEdge);
            else mapDeleteNode(MB.selNode);
            return;
          }
          if (e.key === "Enter" && MB.selNode) {
            var el = canvas.querySelector('[data-node="' + MB.selNode + '"]');
            var r = el ? el.getBoundingClientRect() : canvas.getBoundingClientRect();
            MB.inspector = { kind: "node", id: MB.selNode, x: r.left + r.width / 2, y: r.top + r.height / 2 };
            renderMapBuilder();
            return;
          }
          if (e.key.indexOf("Arrow") === 0 && MB.selNode) {
            e.preventDefault();
            var g = mapActiveGraph();
            var n = mapNodeById(g, MB.selNode);
            if (!n) return;
            var step = e.shiftKey ? 50 : 10;
            var dx = e.key === "ArrowLeft" ? -step : e.key === "ArrowRight" ? step : 0;
            var dy = e.key === "ArrowUp" ? -step : e.key === "ArrowDown" ? step : 0;
            n.x = Math.max(0, Math.min(2200, Math.round((n.x + dx) / 10) * 10));
            n.y = Math.max(0, Math.min(750, Math.round((n.y + dy) / 10) * 10));
            var nel = canvas.querySelector('[data-node="' + n.id + '"]');
            if (nel) { nel.style.left = n.x + "px"; nel.style.top = n.y + "px"; }
            MB.dirty = true;
            drawMapEdges();
            return;
          }
        });
      }
      function mapPortPoint(node, port, h) {
        var w = nodeWidth(node);
        if (port === "left") return { x: node.x, y: node.y + h / 2 };
        if (port === "right") return { x: node.x + w, y: node.y + h / 2 };
        if (port === "top") return { x: node.x + w / 2, y: node.y };
        return { x: node.x + w / 2, y: node.y + h };
      }
      function mapInspectorHtml() {
        var ins = MB.inspector;
        if (!ins) return "";
        var g = mapActiveGraph();
        var pos = clampContextMenuPosition(ins.x, ins.y, 300, 560, window.innerWidth, window.innerHeight);
        var body = "";
        if (ins.kind === "edge") {
          var e = mapEdgeById(g, ins.id);
          if (!e) return "";
          body = "<h3>Connection</h3>" +
            '<label class="map-f-lbl">Label<input class="map-f" id="mapEdgeLabel" type="text" value="' + esc(e.label || "") + '" placeholder="e.g. Approved"></label>' +
            '<button type="button" class="btn map-danger" id="mapEdgeDelete">Delete connection</button>';
        } else {
          var n = mapNodeById(g, ins.id);
          if (!n) return "";
          if (n.kind === "task") {
            var step = mapStepForNode(g, n);
            var linkDbOpts = '<option value="">No linked database</option>' + allDatabases().map(function (db) { return '<option value="' + db.dbKey + '"' + (step && step.linkDbKey === db.dbKey ? " selected" : "") + ">" + esc(db.module + " · " + db.label) + "</option>"; }).join("");
            var linkRecs = step && step.linkDbKey ? recordsForTarget(step.linkDbKey) : [];
            var linkRecOpts = '<option value="">Whole database (' + linkRecs.length + ' records)</option>' + linkRecs.map(function (x) { return '<option value="' + x.id + '"' + (step && step.linkRecordId === x.id ? " selected" : "") + ">" + esc(x.name) + "</option>"; }).join("");
            body = "<h3>Step</h3>" +
              '<label class="map-f-lbl">Title<input class="map-f" id="mapNodeTitle" type="text" value="' + esc(n.title) + '"></label>' +
              '<label class="map-f-lbl">Role<input class="map-f" id="mapStepRole" type="text" value="' + esc(step ? step.role : "") + '" placeholder="Who does this step"></label>' +
              '<label class="map-f-lbl">Minutes per run<input class="map-f" id="mapStepMinutes" type="number" min="0" step="1" value="' + (step ? Number(step.minutesPerRun) || 0 : 0) + '"></label>' +
              '<label class="map-f-lbl">Runs per month<input class="map-f" id="mapStepRuns" type="number" min="0" step="1" value="' + (step ? Number(step.timesPerMonth) || 0 : 0) + '"></label>' +
              '<label class="map-f-lbl">Hourly rate ($)<input class="map-f" id="mapStepRate" type="number" min="0" step="1" value="' + (step ? Number(step.hourlyRate) || 0 : 0) + '"></label>' +
              '<label class="map-f-lbl">Linked database<select class="map-f" id="mapStepLinkDb">' + linkDbOpts + "</select></label>" +
              '<label class="map-f-lbl">Linked record<select class="map-f" id="mapStepLinkRec"' + (step && step.linkDbKey ? "" : " disabled") + ">" + linkRecOpts + "</select></label>" +
              '<p class="map-cost">Cost: <strong>' + money(step ? mapStepCost(step) : 0) + '/mo</strong></p>' +
              '<button type="button" class="btn map-danger" id="mapNodeDelete">Delete step</button>';
          } else if (n.kind === "gateway-if") {
            body = "<h3>Decision</h3>" +
              '<label class="map-f-lbl">Title<input class="map-f" id="mapNodeTitle" type="text" value="' + esc(n.title) + '"></label>' +
              '<p class="result-note">One path is taken. The two branch steps rejoin at a Merge.</p>' +
              '<button type="button" class="btn map-danger" id="mapNodeDelete">Remove branch</button>';
          } else if (n.kind === "sub-process") {
            var opts = '<option value="">No linked map</option>' + mapLinkOptions(n.subMapId);
            body = "<h3>Sub-process</h3>" +
              '<label class="map-f-lbl">Title<input class="map-f" id="mapNodeTitle" type="text" value="' + esc(n.title) + '"></label>' +
              '<label class="map-f-lbl">Linked map<select class="map-f" id="mapNodeLink">' + opts + "</select></label>" +
              (n.subMapId ? '<button type="button" class="btn" id="mapNodeOpenLink">Open linked map</button>' : "") +
              '<button type="button" class="btn map-danger" id="mapNodeDelete">Delete block</button>';
          } else if (n.kind === "gateway-merge") {
            body = "<h3>Merge</h3><p class=\"result-note\">Branches rejoin here, one path out.</p>" +
              '<button type="button" class="btn map-danger" id="mapNodeDelete">Remove branch</button>';
          } else {
            body = "<h3>" + (n.kind === "start" ? "Start" : "End") + "</h3>" +
              '<label class="map-f-lbl">Title<input class="map-f" id="mapNodeTitle" type="text" value="' + esc(n.title) + '"></label>' +
              '<p class="result-note">Start and End stay on the process tree.</p>';
          }
        }
        return '<div class="map-inspector" id="mapInspector" style="left:' + pos.left + "px;top:" + pos.top + 'px">' +
          '<button type="button" class="map-inspector-x" id="mapInspectorX" aria-label="Close">✕</button>' + body + "</div>";
      }
      function mapLinkOptions(selectedId) {
        var opts = "";
        var ids = [];
        for (var id in MAPS) {
          /* ENTITY SCOPING (Stream 3): a sub-process links only to a
             tree in the same entity. */
          if (mapEntity(MAPS[id]) !== state.activeEntity) continue;
          ids.push(id);
        }
        var sd = SEED["workflows:process-maps"];
        if (sd) for (var i = 0; i < sd.rows.length; i++) {
          if (ids.indexOf(sd.rows[i][0]) === -1 && (cellText(sd.rows[i][5]) || "Entity 1") === state.activeEntity) ids.push(sd.rows[i][0]);
        }
        for (var j = 0; j < ids.length; j++) {
          var mid = ids[j];
          if (MB.map.id === mid) continue;
          opts += '<option value="' + mid + '"' + (selectedId === mid ? " selected" : "") + ">" + esc(mapTitle(mid)) + "</option>";
        }
        return opts;
      }
      function mapMenuHtml() {
        var mn = MB.menu;
        var pos = clampContextMenuPosition(mn.x, mn.y, 180, 240, window.innerWidth, window.innerHeight);
        var items = [["start", "Start"], ["task", "Task"], ["sub-process", "Sub-process"], ["gateway-if", "Decision"], ["end", "End"]];
        var btns = items.map(function (it) {
          return '<button type="button" class="map-menu-item" data-shape="' + it[0] + '">' + it[1] + "</button>";
        }).join("");
        return '<div class="map-menu" id="mapMenu" style="left:' + pos.left + "px;top:" + pos.top + 'px" role="menu">' + btns + "</div>";
      }
      function bindMapOverlay() {
        var ix = $("mapInspectorX");
        if (ix) ix.addEventListener("click", function () { MB.inspector = null; renderMapBuilder(); });
        var nt = $("mapNodeTitle");
        if (nt) nt.addEventListener("change", function () {
          var g = mapActiveGraph();
          var n = mapNodeById(g, MB.inspector.id);
          if (!n) return;
          n.title = nt.value.trim() || n.title;
          var step = mapStepForNode(g, n);
          if (step) step.title = n.title;
          MB.dirty = true;
          renderMapBuilder();
        });
        var role = $("mapStepRole");
        if (role) role.addEventListener("change", function () {
          var g = mapActiveGraph();
          var step = mapStepForNode(g, mapNodeById(g, MB.inspector.id));
          if (!step) return;
          step.role = role.value.trim();
          MB.dirty = true;
          renderMapBuilder();
        });
        var linkDb = $("mapStepLinkDb");
        if (linkDb) linkDb.addEventListener("change", function () {
          var g = mapActiveGraph();
          var step = mapStepForNode(g, mapNodeById(g, MB.inspector.id));
          if (!step) return;
          step.linkDbKey = linkDb.value;
          step.linkRecordId = "";
          MB.dirty = true;
          renderMapBuilder();
        });
        var linkRec = $("mapStepLinkRec");
        if (linkRec) linkRec.addEventListener("change", function () {
          var g = mapActiveGraph();
          var step = mapStepForNode(g, mapNodeById(g, MB.inspector.id));
          if (!step) return;
          step.linkRecordId = linkRec.value;
          MB.dirty = true;
          renderMapBuilder();
        });
        [["mapStepMinutes", "minutesPerRun"], ["mapStepRuns", "timesPerMonth"], ["mapStepRate", "hourlyRate"]].forEach(function (pair) {
          var el = $(pair[0]);
          if (!el) return;
          el.addEventListener("change", function () {
            var g = mapActiveGraph();
            var step = mapStepForNode(g, mapNodeById(g, MB.inspector.id));
            if (!step) return;
            step[pair[1]] = Math.max(0, Number(el.value) || 0);
            MB.dirty = true;
            renderMapBuilder();
          });
        });
        var el2 = $("mapEdgeLabel");
        if (el2) el2.addEventListener("change", function () {
          var g = mapActiveGraph();
          var e = mapEdgeById(g, MB.inspector.id);
          if (!e) return;
          e.label = el2.value.trim();
          if (!e.label) delete e.label;
          MB.dirty = true;
          renderMapBuilder();
        });
        var link = $("mapNodeLink");
        if (link) link.addEventListener("change", function () {
          var g = mapActiveGraph();
          var n = mapNodeById(g, MB.inspector.id);
          if (!n) return;
          n.subMapId = link.value || null;
          MB.dirty = true;
          renderMapBuilder();
        });
        var openLink = $("mapNodeOpenLink");
        if (openLink) openLink.addEventListener("click", function () {
          var g = mapActiveGraph();
          var n = mapNodeById(g, MB.inspector.id);
          if (n && n.subMapId) openMap(n.subMapId);
        });
        var nd = $("mapNodeDelete");
        if (nd) nd.addEventListener("click", function () { mapDeleteNode(MB.inspector.id); });
        var ed = $("mapEdgeDelete");
        if (ed) ed.addEventListener("click", function () { mapDeleteEdge(MB.inspector.id); });
        Array.prototype.forEach.call(document.querySelectorAll("[data-shape]"), function (b) {
          b.addEventListener("click", function () {
            var mn = MB.menu;
            MB.menu = null;
            mapAddShape(b.getAttribute("data-shape"), mn.canvasX, mn.canvasY);
            renderMapBuilder();
          });
        });
      }
      function mapAddShape(kind, cx, cy) {
        var g = mapActiveGraph();
        if (kind === "start" || kind === "end") {
          if (g.nodes.some(function (n) { return n.kind === kind; })) {
            toast("This process tree already has a " + (kind === "start" ? "Start" : "End") + ".");
            return;
          }
          var tl = placementTopLeft(kind, { x: cx, y: cy });
          g.nodes.push({ id: mapUid("n"), kind: kind, title: kind === "start" ? "Start" : "End", x: tl.x, y: tl.y });
          MB.dirty = true;
          return;
        }
        if (kind === "task") {
          var step = mapNewStep();
          g.steps.push(step);
          g.nodes.push(mapNewTaskNode(step, cx, cy));
          MB.dirty = true;
          return;
        }
        if (kind === "sub-process") {
          var tl2 = placementTopLeft("sub-process", { x: cx, y: cy });
          g.nodes.push({ id: mapUid("n"), kind: "sub-process", title: "Sub-process", x: tl2.x, y: tl2.y, subMapId: null });
          MB.dirty = true;
          return;
        }
        if (kind === "gateway-if") {
          mapAddDecision(cx, cy);
          return;
        }
      }
      /* Decision auto-build: the diamond lands at the click point, its
         two branch steps land one slot past it (one above, one below),
         and a Merge rejoins them. The section is built before End: the
         line into End is split, the Merge carries it on to End, and
         End shifts right to make room. The branches leave the diamond
         top and bottom and enter the branch steps' left ports; both
         branch steps exit right into the Merge. */
      function mapAddDecision(cx, cy) {
        var g = mapActiveGraph();
        var end = null;
        for (var i = 0; i < g.nodes.length; i++) if (g.nodes[i].kind === "end") end = g.nodes[i];
        var edgeIn = null;
        if (end) {
          for (var j = 0; j < g.edges.length; j++) if (g.edges[j].to === end.id) { edgeIn = g.edges[j]; break; }
        }
        var gwSlot = DECISION_NODE_W + 30;
        var gw = placementTopLeft("gateway-if", { x: cx, y: cy });
        var hits = function (a, b) {
          return a.x < b.x + nodeWidth(b) && b.x < a.x + nodeWidth(a) && Math.abs(a.y - b.y) < 110;
        };
        var buildBoxes = function (ax) {
          return [
            { id: "gw", kind: "gateway-if", title: "", x: ax, y: gw.y },
            { id: "a", kind: "task", title: "", x: ax + gwSlot, y: Math.max(0, gw.y - 140) },
            { id: "b", kind: "task", title: "", x: ax + gwSlot, y: gw.y + 140 },
            { id: "m", kind: "gateway-merge", title: "", x: ax + gwSlot + 230, y: gw.y },
          ];
        };
        var anchorX = gw.x;
        var boxes = buildBoxes(anchorX);
        var guard = 0;
        while (guard++ < 12) {
          var clash = g.nodes.some(function (n) {
            if (end && n.id === end.id) return false;
            return boxes.some(function (m) { return hits(n, m); });
          });
          if (!clash) break;
          anchorX += 230;
          boxes = buildBoxes(anchorX);
        }
        var gatewayId = mapUid("n"), mergeId = mapUid("n");
        var stepA = mapNewStep(), stepB = mapNewStep();
        var nodeA = { id: mapUid("n"), kind: "task", title: stepA.title, x: boxes[1].x, y: boxes[1].y, stepId: stepA.id };
        var nodeB = { id: mapUid("n"), kind: "task", title: stepB.title, x: boxes[2].x, y: boxes[2].y, stepId: stepB.id };
        var gateway = { id: gatewayId, kind: "gateway-if", title: GATEWAY_LABELS["gateway-if"], x: boxes[0].x, y: boxes[0].y };
        var merge = { id: mergeId, kind: "gateway-merge", title: GATEWAY_LABELS["gateway-merge"], x: boxes[3].x, y: boxes[3].y };
        if (end) end.x = boxes[3].x + 230;
        g.steps.push(stepA, stepB);
        g.nodes.push(gateway, nodeA, nodeB, merge);
        g.edges = g.edges.filter(function (e) { return edgeIn ? e.id !== edgeIn.id : true; });
        if (edgeIn) g.edges.push({ id: mapUid("e"), from: edgeIn.from, to: gatewayId, fromPort: edgeIn.fromPort });
        g.edges.push(
          { id: mapUid("e"), from: gatewayId, to: nodeA.id, fromPort: "top", toPort: "left", share: 50 },
          { id: mapUid("e"), from: gatewayId, to: nodeB.id, fromPort: "bottom", toPort: "left", share: 50 },
          { id: mapUid("e"), from: nodeA.id, to: mergeId, fromPort: "right" },
          { id: mapUid("e"), from: nodeB.id, to: mergeId, fromPort: "right" }
        );
        if (end) g.edges.push({ id: mapUid("e"), from: mergeId, to: end.id });
        MB.dirty = true;
      }
      function mapDeleteNode(id) {
        var g = mapActiveGraph();
        var n = mapNodeById(g, id);
        if (!n) return;
        if (n.kind === "start" || n.kind === "end") {
          toast("Start and End stay on the process tree.");
          return;
        }
        if (n.kind === "gateway-if" || n.kind === "gateway-merge") {
          mapRemoveBranch(id);
          return;
        }
        var incoming = g.edges.filter(function (e) { return e.to === id; });
        var outgoing = g.edges.filter(function (e) { return e.from === id; });
        g.nodes = g.nodes.filter(function (x) { return x.id !== id; });
        if (n.stepId) g.steps = g.steps.filter(function (s) { return s.id !== n.stepId; });
        g.edges = g.edges.filter(function (e) { return e.from !== id && e.to !== id; });
        if (incoming.length === 1 && outgoing.length === 1) {
          g.edges.push({ id: mapUid("e"), from: incoming[0].from, to: outgoing[0].to });
        }
        MB.selNode = null; MB.inspector = null; MB.dirty = true;
        renderMapBuilder();
      }
      function mapRemoveBranch(id) {
        var g = mapActiveGraph();
        var gateway = mapNodeById(g, id);
        if (!gateway) return;
        if (gateway.kind === "gateway-merge") {
          var intoMerge = g.edges.filter(function (e) { return e.to === id; });
          var found = null;
          for (var i = 0; i < intoMerge.length; i++) {
            var task = mapNodeById(g, intoMerge[i].from);
            if (!task) continue;
            var intoTask = g.edges.filter(function (e) { return e.to === task.id; })[0];
            if (intoTask) { found = mapNodeById(g, intoTask.from); break; }
          }
          if (!found || found.kind !== "gateway-if") return;
          gateway = found;
        }
        var branchTasks = g.edges.filter(function (e) { return e.from === gateway.id; }).map(function (e) { return mapNodeById(g, e.to); }).filter(Boolean);
        var merge = null;
        for (var j = 0; j < branchTasks.length; j++) {
          var out = g.edges.filter(function (e) { return e.from === branchTasks[j].id; })[0];
          if (out) { var m = mapNodeById(g, out.to); if (m && m.kind === "gateway-merge") merge = m; }
        }
        var inEdge = g.edges.filter(function (e) { return e.to === gateway.id; })[0] || null;
        var outEdge = merge ? g.edges.filter(function (e) { return e.from === merge.id; })[0] || null : null;
        var removeIds = {};
        removeIds[gateway.id] = true;
        if (merge) removeIds[merge.id] = true;
        var stepIds = {};
        for (var k = 0; k < branchTasks.length; k++) {
          removeIds[branchTasks[k].id] = true;
          if (branchTasks[k].stepId) stepIds[branchTasks[k].stepId] = true;
        }
        g.nodes = g.nodes.filter(function (x) { return !removeIds[x.id]; });
        g.steps = g.steps.filter(function (s) { return !stepIds[s.id]; });
        g.edges = g.edges.filter(function (e) { return !removeIds[e.from] && !removeIds[e.to]; });
        if (inEdge && outEdge) g.edges.push({ id: mapUid("e"), from: inEdge.from, to: outEdge.to });
        MB.selNode = null; MB.inspector = null; MB.dirty = true;
        renderMapBuilder();
      }
      function mapDeleteEdge(id) {
        var g = mapActiveGraph();
        g.edges = g.edges.filter(function (e) { return e.id !== id; });
        MB.selEdge = null; MB.inspector = null; MB.dirty = true;
        renderMapBuilder();
      }

      /* ================= Full-page workflow builder (Stream 3) ================
         Clicking a workflow opens the workflow itself, at
         #/workflows/workflows/:id, a full page: its fields, its linked
         process tree, and its steps. The tree link stays inside the
         builder; the row never jumps to the tree. Edit workflow opens
         this page too, never the record side panel. A workflow's steps
         are the task blocks of its linked tree: editing a step here
         edits that tree (and saves it), so the builder and the canvas
         can never disagree. */
      function openWorkflow(id) {
        var row = seedRow("workflows", "workflows", id);
        if (!row) { toast("That workflow does not exist."); return; }
        if (!seedRowVisible("workflows:workflows", row)) { toast("You do not have access to that entity's records."); return; }
        closePanel();
        state.notFound = null; state.page = null;
        state.module = "workflows"; state.selected = "workflows"; state.sub = "workflows";
        state.mapId = null; state.workflowId = id; state.websitePageId = null;
        state.query = ""; state.groupFilter = "all";
        closeSidebarMobile(); renderPage();
      }
      /* The saved tree behind a workflow, materialized when needed: a
         tree that has never been opened has no graph in the maps
         database yet, so its recorded steps are placed (exactly like
         the first open of the tree) and saved before the builder
         shows its steps. */
      function materializeTree(mapId) {
        if (MAPS[mapId]) return MAPS[mapId];
        var map = { id: mapId, title: mapTitle(mapId), seedKey: mapId, seedSteps: mapSeedSteps(mapId), current: mapDefaultGraph(), afterA: null, afterB: null, afterC: null, updatedAt: "", entity: mapEntityFromSeed(mapId) };
        MAPS[mapId] = map;
        if ((map.seedSteps || 0) > 0) {
          var prevMB = MB;
          MB = { map: JSON.parse(JSON.stringify(map)), phase: "current", zoom: 1, pan: { x: 0, y: 0 }, heights: {}, selNode: null, selEdge: null, inspector: null, menu: null, notice: "", dirty: false, fitDone: true, autoPlace: false, pendingPort: null };
          mapPlaceSeedSteps();
          var placed = MB.map;
          MB = prevMB;
          placed.updatedAt = new Date().toISOString().slice(0, 10);
          MAPS[mapId] = placed;
          api.saveMap(placed);
        }
        return MAPS[mapId];
      }
      /* Persist a tree edited from the workflow builder, keeping the
         in-memory copy in step so the canvas shows the same steps. */
      function wfSaveTree(mp) {
        mp.updatedAt = new Date().toISOString().slice(0, 10);
        var saved = JSON.parse(JSON.stringify(mp));
        api.saveMap(mp).then(function (res) {
          if (!res || res.error) return;
          MAPS[mp.id] = saved;
        });
      }
      function renderWorkflowBuilder() {
        var wfId = state.workflowId;
        var sd = seedDb("workflows", "workflows");
        var row = seedRow("workflows", "workflows", wfId);
        if (!sd || !row) {
          $("pageInner").innerHTML = '<div class="placeholder-box"><h2>That workflow does not exist</h2><p>No workflow with id <strong>' + esc(wfId) + '</strong>. Pick one from the Workflows table.</p><p><a class="btn btn-primary" href="#/workflows/workflows">Back to Workflows</a></p></div>';
          return;
        }
        var dbKey = "workflows:workflows";
        var readOnly = !canEditDb(dbKey);
        var dis = readOnly ? " disabled" : "";
        var name = cellText(row[1]), trigger = cellText(row[2]), runs = cellText(row[3]), status = cellText(row[4]), due = cellText(row[5]), role = cellText(row[6]), entity = cellText(row[7]) || "Entity 1";
        var owner = String(seedCustomValue(dbKey, "owner", wfId) || "");
        var mapId = String(seedCustomValue(dbKey, "map", wfId) || "");
        var mp = mapId ? materializeTree(mapId) : null;
        var g = mp ? mp.current : null;
        var taskNodes = g ? g.nodes.filter(function (n) { return n.kind === "task"; }) : [];
        var total = g ? mapPhaseTotal(g) : 0;
        var entityOpts = entityList().map(function (e) { return '<option value="' + esc(e.tag) + '"' + (entity === e.tag ? " selected" : "") + ">" + esc(e.tag + " · " + e.legalName) + "</option>"; }).join("");
        var stepsHtml = "";
        if (!mp) {
          stepsHtml = '<p class="result-note">No process tree linked yet. Pick one above: the workflow\'s steps are the task blocks on its tree.</p>';
        } else if (!taskNodes.length) {
          stepsHtml = '<p class="result-note">This tree has no steps on its canvas yet. <button type="button" class="btn btn-small" id="wfOpenTree2">Open the process tree</button> and place its recorded steps, or add the first step below.</p>';
        } else {
          stepsHtml = '<div class="wf-steps">' + taskNodes.map(function (n, i) {
            var step = mapStepForNode(g, n);
            var cost = step ? mapStepCost(step) : 0;
            return '<div class="wf-step" data-step-row="' + esc(n.stepId || "") + '">' +
              '<span class="wf-step-num">' + (i + 1) + '</span>' +
              '<input class="wf-step-title" data-wf-step="' + esc(n.stepId || "") + '" data-wf-field="title" type="text" value="' + esc(n.title) + '" aria-label="Step title"' + dis + '>' +
              '<input class="wf-step-role" data-wf-step="' + esc(n.stepId || "") + '" data-wf-field="role" type="text" value="' + esc(step ? step.role : "") + '" placeholder="Role" aria-label="Step role"' + dis + '>' +
              '<label class="wf-step-lbl">Min/run<input data-wf-step="' + esc(n.stepId || "") + '" data-wf-field="minutesPerRun" type="number" min="0" step="1" value="' + (step ? Number(step.minutesPerRun) || 0 : 0) + '"' + dis + '></label>' +
              '<label class="wf-step-lbl">Runs/mo<input data-wf-step="' + esc(n.stepId || "") + '" data-wf-field="timesPerMonth" type="number" min="0" step="1" value="' + (step ? Number(step.timesPerMonth) || 0 : 0) + '"' + dis + '></label>' +
              '<label class="wf-step-lbl">Rate $/hr<input data-wf-step="' + esc(n.stepId || "") + '" data-wf-field="hourlyRate" type="number" min="0" step="1" value="' + (step ? Number(step.hourlyRate) || 0 : 0) + '"' + dis + '></label>' +
              '<span class="wf-step-cost" data-wf-cost="' + esc(n.stepId || "") + '">' + money(cost) + '/mo</span>' +
              '<span class="wf-step-btns">' +
              '<button type="button" class="btn btn-small" data-wf-move="-1" data-wf-step="' + esc(n.stepId || "") + '" aria-label="Move step up"' + dis + '>↑</button>' +
              '<button type="button" class="btn btn-small" data-wf-move="1" data-wf-step="' + esc(n.stepId || "") + '" aria-label="Move step down"' + dis + '>↓</button>' +
              '<button type="button" class="btn btn-small" data-wf-del-step="' + esc(n.stepId || "") + '" aria-label="Delete step"' + dis + '>×</button>' +
              '</span></div>';
          }).join("") + "</div>";
        }
        $("pageInner").innerHTML =
          '<div class="wf-wrap">' +
          '<div class="map-toolbar">' +
          '<button type="button" class="btn" id="wfBack">← Workflows</button>' +
          '<input id="wfTitleInput" class="map-title-input" type="text" value="' + esc(name) + '" aria-label="Workflow name"' + dis + '>' +
          '<span class="map-total">' + esc(status) + ' · ' + esc(runs) + ' runs</span>' +
          '<span class="spacer"></span>' +
          (mp ? '<button type="button" class="btn" id="wfOpenTree">Open process tree</button>' : "") +
          "</div>" +
          (readOnly ? '<p class="result-note role-readonly-note">Read-only for your role. You can view this workflow but not change it.</p>' : "") +
          '<div class="wf-fields">' +
          '<label class="map-f-lbl">Trigger<input class="map-f" id="wfTrigger" type="text" value="' + esc(trigger) + '"' + dis + '></label>' +
          '<label class="map-f-lbl">Status<select class="map-f" id="wfStatus"' + dis + '>' + ["Active", "Paused"].map(function (s) { return '<option value="' + s + '"' + (status === s ? " selected" : "") + ">" + s + "</option>"; }).join("") + "</select></label>" +
          '<label class="map-f-lbl">Due<input class="map-f" id="wfDue" type="date" value="' + esc(due) + '"' + dis + '></label>' +
          '<label class="map-f-lbl">Role<input class="map-f" id="wfRole" type="text" value="' + esc(role) + '"' + dis + '></label>' +
          '<label class="map-f-lbl">Owner<input class="map-f" id="wfOwner" type="text" value="' + esc(owner) + '" placeholder="Who owns this workflow"' + dis + '></label>' +
          '<label class="map-f-lbl">Entity<select class="map-f" id="wfEntity"' + dis + '>' + entityOpts + "</select></label>" +
          "</div>" +
          '<section class="wf-section"><h3>Process tree</h3>' +
          '<p class="result-note">The workflow\'s steps live on its tree. Open the tree to move blocks on the canvas; edit the steps below to change what they say and cost.</p>' +
          '<div class="wf-tree-row"><select class="map-f wf-tree-select" id="wfTreeSelect" aria-label="Linked process tree"' + dis + '><option value="">No process tree</option>' + mapSelectOptions(mapId) + "</select>" +
          (mp ? '<button type="button" class="btn" id="wfOpenTree3">Open process tree</button>' : "") +
          "</div></section>" +
          '<section class="wf-section"><h3>Steps' + (taskNodes.length ? " (" + taskNodes.length + ")" : "") + '</h3>' +
          (mp ? '<p class="result-note">Total cost: <strong id="wfTotal">' + money(total) + '/mo</strong> from the time and rate on each step.</p>' : "") +
          stepsHtml +
          (mp ? '<div class="meetings-actions" style="margin-top:10px"><button type="button" class="btn btn-primary" id="wfAddStep"' + dis + '>+ Add step</button></div>' : "") +
          "</section>" +
          "</div>";
        bindWorkflowBuilder(wfId, mp, g);
      }
      function bindWorkflowBuilder(wfId, mp, g) {
        var dbKey = "workflows:workflows";
        var sd = seedDb("workflows", "workflows");
        var row = seedRow("workflows", "workflows", wfId);
        function saveCell(idx, val) {
          if (!row) return;
          row[idx + 1] = val;
          api.saveSeedCell(dbKey, wfId, idx, val);
          renderCrumb();
        }
        var back = $("wfBack");
        if (back) back.addEventListener("click", function () { goToSub("workflows", "workflows"); });
        function openTree() { if (mp) openMap(mp.id); }
        ["wfOpenTree", "wfOpenTree2", "wfOpenTree3"].forEach(function (id) {
          var b = $(id);
          if (b) b.addEventListener("click", openTree);
        });
        var ti = $("wfTitleInput");
        if (ti) ti.addEventListener("change", function () { saveCell(0, ti.value.trim() || "Untitled workflow"); renderWorkflowBuilder(); toast("Saved. Every view now shows the update."); });
        var trg = $("wfTrigger");
        if (trg) trg.addEventListener("change", function () { saveCell(1, trg.value); toast("Saved."); });
        var st = $("wfStatus");
        if (st) st.addEventListener("change", function () { saveCell(3, st.value); renderWorkflowBuilder(); toast("Saved."); });
        var due = $("wfDue");
        if (due) due.addEventListener("change", function () { saveCell(4, due.value); toast("Saved."); });
        var role = $("wfRole");
        if (role) role.addEventListener("change", function () { saveCell(5, role.value); toast("Saved."); });
        var ent = $("wfEntity");
        if (ent) ent.addEventListener("change", function () { saveCell(6, ent.value); renderWorkflowBuilder(); toast("Saved."); });
        var own = $("wfOwner");
        if (own) own.addEventListener("change", function () {
          setSeedCustomValue(dbKey, "owner", wfId, own.value.trim());
          api.saveSeedCustomValue(dbKey, "owner", wfId, own.value.trim());
          toast("Saved.");
        });
        var tsel = $("wfTreeSelect");
        if (tsel) tsel.addEventListener("change", function () {
          setSeedCustomValue(dbKey, "map", wfId, tsel.value);
          api.saveSeedCustomValue(dbKey, "map", wfId, tsel.value);
          renderWorkflowBuilder();
          toast(tsel.value ? "Linked." : "Link cleared.");
        });
        if (!mp || !g) return;
        /* Step field edits save the tree in place: the cost cell and
           the total update without a re-render, so focus stays in
           the field being typed in. */
        Array.prototype.forEach.call(document.querySelectorAll("[data-wf-step][data-wf-field]"), function (el) {
          el.addEventListener("change", function () {
            var stepId = el.getAttribute("data-wf-step");
            var field = el.getAttribute("data-wf-field");
            var step = null;
            for (var i = 0; i < g.steps.length; i++) if (g.steps[i].id === stepId) step = g.steps[i];
            if (!step) return;
            if (field === "title") {
              step.title = el.value.trim() || step.title;
              var node = g.nodes.filter(function (n) { return n.stepId === stepId; })[0];
              if (node) node.title = step.title;
            } else if (field === "role") {
              step.role = el.value.trim();
            } else {
              step[field] = Math.max(0, Number(el.value) || 0);
            }
            wfSaveTree(mp);
            var costEl = document.querySelector('[data-wf-cost="' + stepId + '"]');
            if (costEl) costEl.textContent = money(mapStepCost(step)) + "/mo";
            var tot = $("wfTotal");
            if (tot) tot.textContent = money(mapPhaseTotal(g)) + "/mo";
            toast("Saved.");
          });
        });
        Array.prototype.forEach.call(document.querySelectorAll("[data-wf-move]"), function (b) {
          b.addEventListener("click", function () {
            var stepId = b.getAttribute("data-wf-step");
            var dir = Number(b.getAttribute("data-wf-move"));
            var idx = -1;
            for (var i = 0; i < g.steps.length; i++) if (g.steps[i].id === stepId) idx = i;
            var j = idx + dir;
            if (idx < 0 || j < 0 || j >= g.steps.length) return;
            var tmp = g.steps[idx]; g.steps[idx] = g.steps[j]; g.steps[j] = tmp;
            /* Keep the canvas order with the list order: the two
               blocks swap places. */
            var na = g.nodes.filter(function (n) { return n.stepId === g.steps[idx].id; })[0];
            var nb = g.nodes.filter(function (n) { return n.stepId === g.steps[j].id; })[0];
            if (na && nb) { var tx = na.x, ty = na.y; na.x = nb.x; na.y = nb.y; nb.x = tx; nb.y = ty; }
            wfSaveTree(mp);
            renderWorkflowBuilder();
          });
        });
        Array.prototype.forEach.call(document.querySelectorAll("[data-wf-del-step]"), function (b) {
          b.addEventListener("click", function () {
            var stepId = b.getAttribute("data-wf-del-step");
            var node = g.nodes.filter(function (n) { return n.stepId === stepId; })[0];
            if (!node) return;
            var incoming = g.edges.filter(function (e) { return e.to === node.id; });
            var outgoing = g.edges.filter(function (e) { return e.from === node.id; });
            g.nodes = g.nodes.filter(function (x) { return x.id !== node.id; });
            g.steps = g.steps.filter(function (s) { return s.id !== stepId; });
            g.edges = g.edges.filter(function (e) { return e.from !== node.id && e.to !== node.id; });
            if (incoming.length === 1 && outgoing.length === 1) {
              g.edges.push({ id: mapUid("e"), from: incoming[0].from, to: outgoing[0].to });
            }
            wfSaveTree(mp);
            renderWorkflowBuilder();
            toast("Step deleted.");
          });
        });
        var add = $("wfAddStep");
        if (add) add.addEventListener("click", function () {
          var step = mapNewStep();
          g.steps.push(step);
          var tasks = g.nodes.filter(function (n) { return n.kind === "task"; });
          var startNode = g.nodes.filter(function (n) { return n.kind === "start"; })[0];
          var endNode = g.nodes.filter(function (n) { return n.kind === "end"; })[0];
          var from = tasks[tasks.length - 1] || startNode;
          var node;
          if (from) {
            node = mapNewTaskNode(step, from.x + 220 + 100, from.y + 52);
            g.nodes.push(node);
            if (endNode) {
              var hadEndEdge = g.edges.some(function (e) { return e.from === from.id && e.to === endNode.id; });
              g.edges = g.edges.filter(function (e) { return !(e.from === from.id && e.to === endNode.id); });
              g.edges.push({ id: mapUid("e"), from: from.id, to: node.id });
              if (hadEndEdge) {
                g.edges.push({ id: mapUid("e"), from: node.id, to: endNode.id });
                endNode.x = node.x + 220;
                endNode.y = node.y;
              }
            } else {
              g.edges.push({ id: mapUid("e"), from: from.id, to: node.id });
            }
          } else {
            node = mapNewTaskNode(step, 380, ALIGN_ROW_MIDDLE);
            g.nodes.push(node);
          }
          wfSaveTree(mp);
          renderWorkflowBuilder();
          toast("Step added to the process tree.");
        });
      }

      window.addEventListener("hashchange", function () {
        if (suppressHashChange) { suppressHashChange = false; return; }
        if (!stateFromHash()) {
          var h = hashForState();
          lastHash = h; history.replaceState(null, "", h);
          return;
        }
        /* Sync lastHash to the hash just navigated to (Back/forward or a
           bookmarked link): if the guard in renderPage redirects a hidden
           page to the first page that is on, applyHash must see the
           redirect target as different from this hash, or it returns
           early and the address bar keeps showing the hidden page while
           the content already moved. Without this, Back to a hidden
           page left a stale hash behind. */
        lastHash = location.hash;
        state.query = ""; state.groupFilter = "all";
        closePanel();
        /* PAGE BACK (Stream 3): a browser Back/forward navigation
           moves along history instead of adding to the in-app stack. */
        pageNavFromHash = true;
        renderPage();
        pageNavFromHash = false;
      });

      stateFromHash();
      renderPage();
      renderTopSearch(); /* GLOBAL SEARCH (Dec 8, 2026): the top-bar input; rendered once, at boot */
      /* FLOW AUTOMATION: the time-based tick no longer runs on page load
         (Dec 9, 2026): POST /api/automations/tick is now a CRON_SECRET
         guarded cron route, so the tick runs on Vercel Cron instead of
         once per app load. */
      recurAutoCheck();
}
