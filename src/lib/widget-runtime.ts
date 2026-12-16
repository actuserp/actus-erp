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
// - Replies are accepted only from the parent window, and every
//   request carries an id the reply must echo, so a stale or
//   unrelated message cannot resolve a save.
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
  "function saveEntries(entry, form, status) {",
  "  if (!may('data:write-own')) {",
  "    entries.unshift(entry); drawLists();",
  "    if (form) form.reset();",
  "    if (status) status.textContent = 'Saved.';",
  "    return;",
  "  }",
  "  var next = [entry].concat(entries);",
  "  var req = send('data-set', { key: 'entries', value: next });",
  "  pendingSaves[req] = { entry: entry, form: form || null, status: status || null };",
  "  if (status) status.textContent = 'Saving...';",
  "}",
  "BLOCKS.forEach(function (b, i) {",
  "  if (b.type === 'calculator') {",
  "    calc(i);",
  "    document.querySelectorAll('[data-calc=\"' + i + '\"]').forEach(function (el) {",
  "      el.addEventListener('input', function () { calc(i); });",
  "    });",
  "  }",
  "  if (b.type === 'chart' && b.source) send('record-counts', { index: i, source: b.source });",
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
  "  form.addEventListener('submit', function (ev) {",
  "    ev.preventDefault();",
  "    var data = {}; new FormData(form).forEach(function (v, k) { data[k] = String(v).trim(); });",
  "    var status = form.querySelector('[data-widget-status]');",
  "    if (data.url !== undefined && !isHttpsUrl(data.url)) {",
  "      if (status) status.textContent = 'Enter an https audio URL.';",
  "      return;",
  "    }",
  "    if (data.title !== undefined && !data.title) {",
  "      if (status) status.textContent = 'Enter a title.';",
  "      return;",
  "    }",
  "    saveEntries(data, form, status);",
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
  "    if (d.ok) {",
  "      entries.unshift(pending.entry); drawLists();",
  "      if (pending.form) pending.form.reset();",
  "      if (pending.status) pending.status.textContent = 'Saved.';",
  "    } else if (pending.status) {",
  "      pending.status.textContent = d.error || 'Save failed. Your entry is still here; try again.';",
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
                return `<label>${esc(f.label)} <select name="${esc(f.key)}">${(f.options || [])
                  .map((o) => `<option>${esc(o)}</option>`)
                  .join("")}</select></label>`;
              }
              return `<label>${esc(f.label)} <input name="${esc(f.key)}" type="${f.kind === "number" ? "number" : f.kind === "date" ? "date" : "text"}"></label>`;
            })
            .join("");
          return `<section><h3>${esc(b.title || "Form")}</h3><form data-widget-form="${i}">${fields}<button type="submit">Save</button><p data-widget-status role="status" class="muted"></p></form></section>`;
        }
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
