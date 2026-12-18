// Widget iframe runtime (audit F20, Dec 15, 2026).
//
// The sandboxed document a widget runs in is built here, separately
// from the library page, so the iframe program can be compiled and
// executed in tests exactly as the browser receives it. Before this
// split the program lived inside a template literal in the page,
// where an escaped slash in the https check collapsed and turned
// the rest of the line into a comment: every built-in widget's
// script was invalid and nothing initialized.
//
// Rules this module keeps:
// - HTTPS checks use the URL parser (protocol === "https:"), never
//   a slash-escaped regular expression.
// - A form save is only committed (entry listed, form cleared)
//   after the parent confirms the save. A failed save keeps the
//   typed input and the previous entries exactly as they were.
// - Save is an explicit button action plus Enter in a field,
//   never a form submission (review G1): the sandbox has no
//   allow-forms, so Chrome blocks submission before any submit
//   handler runs and the entry was lost. One in-flight guard and
//   one idempotency key per form instance make click, Enter, and
//   retries save exactly once.
// - Replies are accepted only from the parent window, and every
//   request carries an id the reply must echo, so a stale or
//   unrelated message cannot resolve a save.
// - Entry saves run one at a time, in submission order. Each save
//   sends the whole replacement list, so two submissions before
//   the first reply (two forms, or a form and the timer) used to
//   build from the same old entries and the last write silently
//   dropped the other entry while both reported success (Codex
//   PR #42). A queued save builds its list only when dispatched,
//   from entries that include every confirmed save before it.
// - No console output on a clean init.

export type WidgetRuntimeBlock = {
  type: string;
  title?: string;
  body?: string;
  src?: string;
  series?: { label: string; value: number }[];
  source?: string;
  inputs?: { key: string; label: string; value: number }[];
  formula?: string;
  minutes?: number;
  fields?: { key: string; label: string; kind: string; options?: string[] }[];
  targetDb?: string;
  sourceDb?: string;
  processMapId?: string;
  eligibleStatuses?: string[];
  appKind?: string;
  thresholdCents?: number;
};

export type WidgetRuntimeManifest = {
  name: string;
  permissions: string[];
  blocks: WidgetRuntimeBlock[];
};

function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * The iframe program, as one standalone script. It is a plain
 * string constant (not interpolated into a template) so what tests
 * compile is byte-for-byte what the browser runs.
 */
export const WIDGET_RUNTIME_SCRIPT = [
  "var BLOCKS = window.__WIDGET_BLOCKS__ || [];",
  "var PERMISSIONS = window.__WIDGET_PERMISSIONS__ || [];",
  "var entries = [];",
  "var nextReq = 1;",
  "var pendingSaves = {};",
  "var saveQueue = [];",
  "var saveInFlight = false;",
  "var pendingCreates = {};",
  "var pendingApprovals = {};","var lastApprovalData = {};",,
  "function newKey() { return 'w' + Date.now().toString(36) + Math.floor(Math.random() * 1e9).toString(36); }",
  "function releaseForm(form) { if (!form) return; form.dataset.saving = ''; var b = form.querySelector('[data-widget-save]'); if (b) b.disabled = false; }",
  "function clearForm(form) { if (!form) return; form.querySelectorAll('[data-field]').forEach(function (el) { if (el.tagName === 'SELECT') el.selectedIndex = 0; else el.value = ''; }); form.dataset.idem = newKey(); }",
  "function may(p) { return PERMISSIONS.indexOf(p) >= 0; }",
  "function send(type, payload) {",
  "  var req = nextReq++;",
  "  var msg = { widget: true, type: type, req: req };",
  "  if (payload) { for (var k in payload) msg[k] = payload[k]; }",
  "  parent.postMessage(msg, '*');",
  "  return req;",
  "}",
  "function isHttpsUrl(value) {",
  "  var text = String(value || '').trim();",
  "  if (text.indexOf('https://') !== 0) return false;",
  "  try { return new URL(text).protocol === 'https:'; } catch (e) { return false; }",
  "}",
  "function escHtml(s) {",
  "  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\"/g, '&quot;');",
  "}",
  "function calc(i) {",
  "  var b = BLOCKS[i], vals = {};",
  "  document.querySelectorAll('[data-calc=\"' + i + '\"]').forEach(function (el) { vals[el.dataset.key] = Number(el.value) || 0; });",
  "  send('calculate', { index: i, formula: b.formula || '', inputs: vals });",
  "}",
  "function drawChart(i, series) {",
  "  var host = document.getElementById('chart' + i); if (!host) return;",
  "  var max = Math.max.apply(null, series.map(function (s) { return s.value; }).concat([1]));",
  "  host.innerHTML = series.map(function (s) {",
  "    return '<div class=\"bar\"><span style=\"width:110px\">' + escHtml(s.label) + '</span>' +",
  "      '<span class=\"fill\" style=\"width:' + Math.round(s.value / max * 55) + '%\"></span><strong>' + Number(s.value) + '</strong></div>';",
  "  }).join('') || 'No records yet.';",
  "}",
  "function drawLists() {",
  "  BLOCKS.forEach(function (b, i) {",
  "    if (b.type !== 'list') return;",
  "    var host = document.getElementById('list' + i); if (!host) return;",
  "    host.innerHTML = entries.map(function (e, idx) {",
  "      var label = e.title || e.note || JSON.stringify(e);",
  "      var play = e.url ? ' <button data-play=\"' + idx + '\">Play</button>' : '';",
  "      return '<li>' + escHtml(label) + play + '</li>';",
  "    }).join('') || '<li class=\"muted\">Nothing saved yet.</li>';",
  "    host.querySelectorAll('[data-play]').forEach(function (btn) {",
  "      btn.addEventListener('click', function () {",
  "        var e = entries[Number(btn.dataset.play)];",
  "        if (!e || !isHttpsUrl(e.url)) return;",
  "        BLOCKS.forEach(function (bb, bi) {",
  "          if (bb.type !== 'audio-player') return;",
  "          var a = document.getElementById('audio' + bi);",
  "          if (a) { a.src = e.url; var p = a.play(); if (p && p.catch) p.catch(function () {}); }",
  "          var now = document.getElementById('audioNow' + bi);",
  "          if (now) now.textContent = e.title || '';",
  "        });",
  "      });",
  "    });",
  "  });",
  "}",
  "function pumpSaves() {",
  "  if (saveInFlight || !saveQueue.length) return;",
  "  var job = saveQueue.shift();",
  "  saveInFlight = true;",
  "  var next = [job.entry].concat(entries);",
  "  var req = send('data-set', { key: 'entries', value: next });",
  "  pendingSaves[req] = job;",
  "}",
  "function saveEntries(entry, form, status) {",
  "  if (!may('data:write-own')) {",
  "    releaseForm(form);",
  "    if (status) status.textContent = 'This widget cannot save entries. It did not declare data:write-own.';",
  "    return;",
  "  }",
  "  saveQueue.push({ entry: entry, form: form || null, status: status || null });",
  "  if (status) status.textContent = 'Saving...';",
  "  pumpSaves();",
  "}",

  "function drawApprovals(i, data) {",
  "  var host = document.getElementById('approval' + i); if (!host) return;",
  "  if (data && data.bindingRequired) { host.innerHTML = '<p class=\"muted\">' + escHtml(data.bindingRequired) + '</p>'; return; }",
  "  if (data && data.followUps) {",
  "    var pager = data.totalPages > 1 ? '<p><button type=button data-follow-page=\"' + (data.page - 1) + '\"' + (data.hasPrev ? '' : ' disabled') + '>Previous</button> Page ' + data.page + ' of ' + data.totalPages + ' (' + data.total + ' claims) <button type=button data-follow-page=\"' + (data.page + 1) + '\"' + (data.hasNext ? '' : ' disabled') + '>Next</button></p>' : '';",
  "    host.innerHTML = '<ul class=list>' + (data.followUps.map(function(x,n){return '<li>' + escHtml(x.title) + ' \\u00b7 ' + escHtml(String(x.idleDays)) + ' idle days ' + (data.canCreateTask ? '<button type=button data-follow=' + n + '>Create task</button>' : '') + '</li>';}).join('') || '<li>No matching records.</li>') + '</ul>' + pager + '<p role=status>' + escHtml(data.message || '') + '</p>';",
  "    host.querySelectorAll('[data-follow-page]').forEach(function(btn){btn.onclick=function(){pendingApprovals[send('approval-list',{index:i,page:Number(btn.dataset.followPage)})]=i;};});",
  "    host.querySelectorAll('[data-follow]').forEach(function(btn){btn.onclick=function(){",
  "      if(!btn.dataset.confirm){btn.dataset.confirm='yes';btn.textContent='Confirm task for Returns';return;}",
  "      btn.disabled=true; pendingApprovals[send('follow-up-task',{index:i,orderId:data.followUps[Number(btn.dataset.follow)].id,confirmed:true,page:data.page || 1})]=i;",
  "    };}); return;",
  "  }",
  "  if (data && data.exceptions) { drawExceptions(host, i, data); return; }",
  "  var orders = (data && data.orders) || [], processes = (data && data.processes) || [];",
  "  var canDecide = !!(data && data.canDecide), canRequest = !!(data && data.canRequest);",
  "  var procSel = '';",
  "  if (processes.length) {",
  "    procSel = '<label>Process to start on approval <select id=\"approvalProcess' + i + '\">' + processes.map(function (p) { return '<option value=\"' + escHtml(p.mapId) + '\">' + escHtml(p.title) + ' (v' + p.versionNo + ')</option>'; }).join('') + '</select></label>';",
  "  } else {",
  "    procSel = '<p class=\"muted\">No published process yet. Publish a process, then approvals can start it.</p>';",
  "  }",
  "  var rows = orders.map(function (o) {",
  "    var meta = escHtml(o.status || '') + (o.customer ? ' · ' + escHtml(o.customer) : '') + (o.supplier ? ' · ' + escHtml(o.supplier) : '') + (o.staffing ? ' · staffing ' + escHtml(o.staffing) : '') + (o.amountCents != null ? ' · ' + escHtml(o.currency || 'USD') + ' ' + (Number(o.amountCents) / 100).toLocaleString(undefined, { minimumFractionDigits: 2 }) : (o.total != null ? ' · $' + Number(o.total).toLocaleString() : '')) + (o.due ? ' · due ' + escHtml(o.due) : '');",
  "    var action = '';",
  "    var a = o.approval;",
  "    if (a && a.status === 'pending') {",
  "      action = '<span class=\"muted\">Approval requested by ' + escHtml(a.requestedBy) + '.</span>';",
  "      if (canDecide) {",
  "        action += ' <input data-reason-for=\"' + escHtml(a.id) + '\" placeholder=\"Rejection reason\" aria-label=\"Rejection reason\">' +",
  "          ' <button type=\"button\" data-approval-approve=\"' + escHtml(a.id) + '\">Approve and start process</button>' +",
  "          ' <button type=\"button\" data-approval-reject=\"' + escHtml(a.id) + '\">Reject</button>';",
  "      } else {",
  "        action += ' <span class=\"muted\">Waiting for a manager.</span>';",
  "      }",
  "    } else if (a && a.status === 'approved') {",
  "      action = '<span>Approved by ' + escHtml(a.decidedBy) + (a.runId ? ' · process run ' + escHtml(a.runId) : '') + '.</span>';",
  "    } else {",
  "      if (a && a.status === 'rejected') action = '<span>Rejected by ' + escHtml(a.decidedBy) + ': ' + escHtml(a.reason) + '</span> ';",
  "      if (o.eligible && canRequest) action += '<button type=\"button\" data-approval-request=\"' + escHtml(o.id) + '\">Request approval</button>';",
  "      else if (!o.eligible) action += '<span class=\"muted\">Not eligible for dispatch.</span>';",
  "    }",
  "    return '<li><strong>' + escHtml(o.title) + '</strong> <span class=\"muted\">' + meta + '</span><br>' + action + '</li>';",
  "  }).join('');",
  "  host.innerHTML = procSel + '<ul class=\"list\">' + (rows || '<li class=\"muted\">No orders in this business yet.</li>') + '</ul>' +",
  "    '<p data-approval-status role=\"status\" class=\"muted\">' + escHtml((data && data.message) || '') + '</p>';",
  "  host.querySelectorAll('[data-approval-request]').forEach(function (btn) {",
  "    btn.addEventListener('click', function () {",
  "      if (btn.disabled) return; btn.disabled = true;",
  "      var sel = document.getElementById('approvalProcess' + i);",
  "      var req = send('approval-request', { index: i, orderId: btn.dataset.approvalRequest, processMapId: sel ? sel.value : '', idempotencyKey: newKey() });",
  "      pendingApprovals[req] = i;",
  "    });",
  "  });",
  "  host.querySelectorAll('[data-approval-approve],[data-approval-reject]').forEach(function (btn) {",
  "    btn.addEventListener('click', function () {",
  "      if (btn.disabled) return;",
  "      var approve = btn.hasAttribute('data-approval-approve');",
  "      var approvalId = approve ? btn.dataset.approvalApprove : btn.dataset.approvalReject;",
  "      var reasonEl = host.querySelector('[data-reason-for=\"' + approvalId + '\"]');",
  "      var reason = reasonEl ? reasonEl.value.trim() : '';",
  "      var status = host.querySelector('[data-approval-status]');",
  "      if (!approve && !reason) { if (status) status.textContent = 'Give a reason so the order can be fixed and resubmitted.'; return; }",
  "      btn.disabled = true;",
  "      var req = send('approval-decide', { index: i, approvalId: approvalId, approve: approve, reason: reason });",
  "      pendingApprovals[req] = i;",
  "    });",
  "  });",
  "}",
  "function drawExceptions(host, i, data) {",
  "  var rows = (data.exceptions || []).map(function (x, xi) {",
  "    var flags = (x.flags || []).map(function (f) { return '<br><span class=\"muted\">' + escHtml(f) + '</span>'; }).join('');",
  "    return '<li><strong>' + escHtml(x.client) + '</strong> <span class=\"muted\">' + escHtml(x.agreementId) + ' · week of ' + escHtml(x.weekStart) + ' · ' + x.approvedHours + ' approved hours · allocation ' + (x.allocationCents / 100).toFixed(2) + ' · labor ' + (x.laborCostCents / 100).toFixed(2) + ' · margin ' + (x.marginCents / 100).toFixed(2) + ' ' + escHtml(x.currency) + ' · source ' + escHtml(x.sourceLink) + '</span>' + flags + (data.canCreateTask ? '<br><button type=\"button\" data-retainer-task=\"' + xi + '\">Create follow-up task</button>' : '') + '</li>';",
  "  }).join('');",
  "  host.innerHTML = '<ul class=\"list\">' + (rows || '<li class=\"muted\">No retainer exceptions for the bound sources.</li>') + '</ul>' +",
  "    '<p data-approval-status role=\"status\" class=\"muted\">' + escHtml(data.message || 'Nothing is written until you confirm a follow-up task.') + '</p>';",
  "  host.querySelectorAll('[data-retainer-task]').forEach(function (btn) {",
  "    btn.addEventListener('click', function () {",
  "      var x = data.exceptions[Number(btn.dataset.retainerTask)];",
  "      if (btn.dataset.confirmed !== '1') { btn.dataset.confirmed = '1'; btn.textContent = 'Confirm: create one follow-up task'; return; }",
  "      if (btn.disabled) return; btn.disabled = true;",
  "      var req = send('retainer-task', { index: i, exception: x, confirmed: true, idempotencyKey: x.taskKey });",
  "      pendingApprovals[req] = i;",
  "    });",
  "  });",
  "}",
  "function formSave(form) {",
  "  if (!form || form.dataset.saving === '1') return;",
  "  var data = {};",
  "  form.querySelectorAll('[data-field]').forEach(function (el) { data[el.dataset.field] = String(el.value || '').trim(); });",
  "  var status = form.querySelector('[data-widget-status]');",
  "  if (data.url !== undefined && data.url && !isHttpsUrl(data.url)) { if (status) status.textContent = 'Enter an https audio URL.'; return; }",
  "  if (data.title !== undefined && !data.title && !data.name) { if (status) status.textContent = 'Enter a title.'; return; }",
  "  if (data.name !== undefined && !data.name && !data.title) { if (status) status.textContent = 'Enter a name.'; return; }",
  "  form.dataset.saving = '1';",
  "  var btn = form.querySelector('[data-widget-save]'); if (btn) btn.disabled = true;",
  "  if (!form.dataset.idem) form.dataset.idem = newKey();",
  "  if (form.dataset.targetDb) {",
  "    if (!may('records:create')) { releaseForm(form); if (status) status.textContent = 'This widget cannot create records. It did not declare records:create.'; return; }",
  "    var req = send('record-create', { values: data, idempotencyKey: form.dataset.idem });",
  "    pendingCreates[req] = { form: form, status: status || null };",
  "    if (status) status.textContent = 'Saving...';",
  "    return;",
  "  }",
  "  saveEntries(data, form, status);",
  "}",
  "BLOCKS.forEach(function (b, i) {",
  "  if (b.type === 'calculator') {",
  "    calc(i);",
  "    document.querySelectorAll('[data-calc=\"' + i + '\"]').forEach(function (el) {",
  "      el.addEventListener('input', function () { calc(i); });",
  "    });",
  "  }",
  "  if (b.type === 'chart' && b.source) send('record-counts', { index: i, source: b.source });",
  "  if (b.type === 'approval-queue' || b.type === 'record-queue' || b.type === 'exception-report') send('approval-list', { index: i });",
  "  if (b.type === 'chart' && b.series && b.series.length) drawChart(i, b.series);",
  "  if (b.type === 'audio-player') {",
  "    var pauseBtn = document.getElementById('audioPause' + i);",
  "    if (pauseBtn) pauseBtn.addEventListener('click', function () {",
  "      var a = document.getElementById('audio' + i); if (a) a.pause();",
  "    });",
  "  }",
  "});",
  "if (may('data:read-own')) send('data-get', {});",
  "else drawLists();",
  "document.querySelectorAll('[data-widget-form]').forEach(function (form) {",
  "  var btn = form.querySelector('[data-widget-save]');",
  "  if (btn) btn.addEventListener('click', function () { formSave(form); });",
  "  form.querySelectorAll('[data-field]').forEach(function (el) {",
  "    el.addEventListener('keydown', function (ev) {",
  "      if (ev.key === 'Enter') { ev.preventDefault(); formSave(form); }",
  "    });",
  "  });",
  "});",
  "var timers = {};",
  "document.querySelectorAll('[data-timer-start]').forEach(function (btn) {",
  "  btn.addEventListener('click', function () {",
  "    var i = btn.dataset.timerStart, left = Number(btn.dataset.minutes) * 60;",
  "    clearInterval(timers[i]);",
  "    timers[i] = setInterval(function () {",
  "      left--;",
  "      var el = document.getElementById('timer' + i);",
  "      if (el) el.textContent = String(Math.floor(left / 60)).padStart(2, '0') + ':' + String(left % 60).padStart(2, '0');",
  "      if (left <= 0) {",
  "        clearInterval(timers[i]);",
  "        saveEntries({ title: 'Focus block finished ' + new Date().toLocaleTimeString() }, null, null);",
  "      }",
  "    }, 1000);",
  "  });",
  "});",
  "document.querySelectorAll('[data-timer-reset]').forEach(function (btn) {",
  "  btn.addEventListener('click', function () { clearInterval(timers[btn.dataset.timerReset]); location.reload(); });",
  "});",
  "window.addEventListener('message', function (ev) {",
  "  if (ev.source !== parent) return;",
  "  var d = ev.data || {}; if (!d.widgetReply) return;",
  "  if (d.type === 'calculate') {",
  "    var out = document.getElementById('calcOut' + d.index);",
  "    if (out) out.textContent = '$' + Number(d.value).toLocaleString(undefined, { maximumFractionDigits: 2 });",
  "  }",
  "  if (d.type === 'record-counts') drawChart(d.index, d.series || []);",
  "  if (d.type === 'data-get') { entries = (d.data && d.data.entries) || []; drawLists(); }",
  "  if (d.type === 'data-set') {",
  "    var pending = pendingSaves[d.req];",
  "    if (!pending) return;",
  "    delete pendingSaves[d.req];",
  "    saveInFlight = false;",
  "    releaseForm(pending.form);",
  "    if (d.ok) {",
  "      entries.unshift(pending.entry); drawLists();",
  "      clearForm(pending.form);",
  "      if (pending.status) pending.status.textContent = 'Saved.';",
  "    } else if (pending.status) {",
  "      pending.status.textContent = d.error || 'Save failed. Your entry is still here; try again.';",
  "    }",
  "    pumpSaves();",
  "  }",
  "  if (d.type === 'record-create') {",
  "    var pc = pendingCreates[d.req];",
  "    if (!pc) return;",
  "    delete pendingCreates[d.req];",
  "    releaseForm(pc.form);",
  "    if (d.ok) {",
  "      clearForm(pc.form);",
  "      if (pc.status) pc.status.textContent = 'Saved. Deal created' + (d.recordId ? ' (' + d.recordId + ')' : '') + '.';",
  "    } else if (pc.status) {",
  "      pc.status.textContent = d.error || 'Save failed. Your entry is still here; try again.';",
  "    }",
  "  }",
  "  if (d.type === 'approval-list' || d.type === 'approval-request' || d.type === 'approval-decide' || d.type === 'retainer-task' || d.type === 'follow-up-task') {",
  "    var idx = pendingApprovals[d.req];",
  "    if (idx !== undefined) delete pendingApprovals[d.req];",
  "    var at = d.index != null ? d.index : idx;",
  "    if (d.ok === false && lastApprovalData[at]) {",
  "      // A failed request or decision keeps the queue on screen",
  "      // with the error named, instead of emptying it.",
  "      var kept = {}; for (var k2 in lastApprovalData[at]) kept[k2] = lastApprovalData[at][k2];",
  "      kept.message = (d.data && d.data.message) || d.error || 'That did not work. The queue is unchanged; try again.';",
  "      drawApprovals(at, kept);",
  "    } else {",
  "      if (d.data && d.data.orders) lastApprovalData[at] = d.data;",
  "      drawApprovals(at, d.data || { message: d.error || '' });",
  "    }",
  "  }",
  "});",
].join("\n");

/** Declarative blocks to a sandboxed document. No widget code runs. */
export function widgetDocument(manifest: WidgetRuntimeManifest): string {
  const blocks = manifest.blocks
    .map((b, i) => {
      switch (b.type) {
        case "heading":
          return `<h2>${esc(b.title || manifest.name)}</h2>`;
        case "text":
          return `<p>${esc(b.body || "")}</p>`;
        case "stat":
          return `<p class="stat">${esc(b.title || "")}</p>`;
        case "audio-player":
          return `<section><h3>${esc(b.title || "Audio")}</h3>
          <audio id="audio${i}" controls preload="none" ${b.src ? `src="${esc(b.src)}"` : ""} style="width:100%"></audio>
          <button type="button" id="audioPause${i}">Pause</button>
          <p id="audioNow${i}" class="muted">${b.src ? "" : "Pick a saved episode below, or save one with its audio URL."}</p></section>`;
        case "chart":
          return `<section><h3>${esc(b.title || "Chart")}</h3><div id="chart${i}" class="chart">Loading…</div></section>`;
        case "calculator": {
          const inputs = (b.inputs || [])
            .map(
              (inp) =>
                `<label>${esc(inp.label)} <input type="number" step="any" data-calc="${i}" data-key="${esc(inp.key)}" value="${inp.value}"></label>`
            )
            .join("");
          return `<section><h3>${esc(b.title || "Calculator")}</h3>${inputs}
          <p class="result" id="calcOut${i}"></p></section>`;
        }
        case "timer":
          return `<section><h3>${esc(b.title || "Timer")}</h3>
          <p class="timer" id="timer${i}">${String(b.minutes || 25).padStart(2, "0")}:00</p>
          <button data-timer-start="${i}" data-minutes="${b.minutes || 25}">Start</button>
          <button data-timer-reset="${i}">Reset</button></section>`;
        case "form": {
          const fields = (b.fields || [])
            .map((f) => {
              if (f.kind === "select") {
                return `<label>${esc(f.label)} <select data-field="${esc(f.key)}">${(f.options || [])
                  .map((o) => `<option>${esc(o)}</option>`)
                  .join("")}</select></label>`;
              }
              return `<label>${esc(f.label)} <input data-field="${esc(f.key)}" type="${f.kind === "number" ? "number" : f.kind === "date" ? "date" : "text"}"></label>`;
            })
            .join("");
          // G1: no <form> element. The sandbox blocks form
          // submission, so Save is an explicit button action and
          // Enter in a field calls the same handler.
          return `<section><h3>${esc(b.title || "Form")}</h3><div data-widget-form="${i}"${b.targetDb ? ` data-target-db="${esc(b.targetDb)}"` : ""}>${fields}<button type="button" data-widget-save>Save</button><p data-widget-status role="status" class="muted"></p></div></section>`;
        }
        case "approval-queue":
        case "record-queue":
        case "exception-report":
          return `<section><h3>${esc(b.title || "Queue")}</h3><div id="approval${i}"><p class="muted">Loading…</p></div></section>`;
        case "list":
          return `<section><h3>${esc(b.title || "List")}</h3><ul id="list${i}" class="list"></ul></section>`;
        default:
          return "";
      }
    })
    .join("\n");
  const spec = JSON.stringify(manifest.blocks).replace(/</g, "\\u003c");
  const permissions = JSON.stringify(manifest.permissions).replace(/</g, "\\u003c");
  return `<!DOCTYPE html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; media-src https:; img-src https: data:; connect-src 'none'; form-action 'none'">
<style>
body{font-family:system-ui,sans-serif;margin:0;padding:20px;color:#111827;background:#fff}
h2{margin:0 0 8px}h3{margin:20px 0 8px}label{display:block;margin:8px 0}
input,select{padding:8px;border:1px solid #d1d5db;border-radius:8px;margin-left:8px}
button{background:#16685a;color:#fff;border:0;border-radius:8px;padding:8px 16px;cursor:pointer;margin-right:8px}
.muted{color:#6b7280}.stat{background:#ecfdf5;padding:12px;border-radius:8px}
.result{font-size:28px;font-weight:700}.timer{font-size:44px;font-weight:700;margin:8px 0}
.chart .bar{display:flex;align-items:center;gap:8px;margin:4px 0}
.chart .fill{background:#279763;height:18px;border-radius:4px;min-width:2px}
.list li{margin:6px 0}.list button{background:#e5e7eb;color:#111827;padding:2px 10px}
</style></head><body>${blocks}
<script>window.__WIDGET_BLOCKS__=${spec};window.__WIDGET_PERMISSIONS__=${permissions};</script>
<script>
${WIDGET_RUNTIME_SCRIPT}
</script></body></html>`;
}
