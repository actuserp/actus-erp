// Channel deep link retry loop (Dec 14, 2026).
//
// refreshChannels kept a pending pick that matched no channel and
// re-queued itself on every response, so a deep link to a deleted,
// renamed, or other-business channel re-requested the channel list
// immediately and indefinitely, even after leaving the Channels
// page. The pick now gets at most two immediate retries (enough for
// a just-created channel on a stale list), then clears and falls
// back to the first channel. Leaving the page clears it at once.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const app = fs.readFileSync(path.join(root, "src/app/erp/crm-app.js"), "utf8");

function extractFn(src, name) {
  const start = src.indexOf("      function " + name + "(");
  assert.ok(start !== -1, "missing function " + name);
  const next = src.indexOf("\n      function ", start + 10);
  assert.ok(next !== -1, "unterminated function " + name);
  return src.slice(start, next);
}

const GENERAL = { id: "ch-general", name: "general", archived: false };
const WINS = { id: "ch-wins", name: "wins", archived: false };

// Build the real client functions over stubbed transport and render.
function harness({ lists, onChannelsPage = true, activeId = "ch-wins" }) {
  const state = onChannelsPage
    ? { module: "channels", sub: "team-channels", page: null, activeEntity: "Entity 8" }
    : { module: "crm", sub: null, page: null, activeEntity: "Entity 8" };
  const CH = {
    entity: "Entity 8",
    channels: [GENERAL, WINS],
    team: [],
    unreadTotal: 0,
    activeId,
    pendingId: null,
    pendingAttempts: 0,
    messages: [],
    messagesChannelId: activeId,
    refreshQueued: false,
    threadParent: null,
    threadMessages: [],
    searchResults: null,
    conn: "polling",
    loading: false,
  };
  let fetches = 0;
  const chGet = () => {
    const channels = lists[Math.min(fetches, lists.length - 1)];
    fetches += 1;
    return Promise.resolve({ channels, team: [], unreadTotal: 0, realtime: null });
  };
  const body = [
    extractFn(app, "channelsPageOpen"),
    extractFn(app, "chSetPending"),
    extractFn(app, "chClearPending"),
    extractFn(app, "chActive"),
    extractFn(app, "refreshChannels"),
    "return { chSetPending, refreshChannels };",
  ].join("\n");
  const fns = new Function(
    "state", "CH", "chGet", "effectiveUserName", "chEnsureRealtime",
    "renderSidebar", "refreshChannelMessages",
    body,
  )(
    state, CH, chGet,
    () => "Brendan Steele",
    () => {},
    () => {},
    () => Promise.resolve(),
  );
  return { state, CH, fetches: () => fetches, ...fns };
}

test("dead deep link retries twice, then clears and falls back to first channel", async () => {
  const h = harness({ lists: [[GENERAL, WINS]] });
  h.chSetPending("deleted-channel");
  await h.refreshChannels();
  assert.equal(h.fetches(), 3, "initial fetch plus two bounded retries");
  assert.equal(h.CH.pendingId, null);
  assert.equal(h.CH.pendingAttempts, 0);
  assert.equal(h.CH.refreshQueued, false);
  assert.equal(h.CH.activeId, "ch-general", "falls back to the first channel");
  await h.refreshChannels();
  assert.equal(h.fetches(), 4, "later polls fetch once, no immediate loop");
});

test("just-created channel appearing on a retry is still picked", async () => {
  const fresh = { id: "ch-fresh", name: "fresh", archived: false };
  const h = harness({ lists: [[GENERAL, WINS], [GENERAL, WINS, fresh]] });
  h.chSetPending("ch-fresh");
  await h.refreshChannels();
  assert.equal(h.fetches(), 2);
  assert.equal(h.CH.activeId, "ch-fresh");
  assert.equal(h.CH.pendingId, null);
  assert.equal(h.CH.pendingAttempts, 0);
});

test("leaving the Channels page clears the pick with no retry", async () => {
  const h = harness({ lists: [[GENERAL, WINS]], onChannelsPage: false });
  h.chSetPending("other-business-channel");
  await h.refreshChannels();
  assert.equal(h.fetches(), 1, "no immediate retry off the Channels page");
  assert.equal(h.CH.pendingId, null);
  assert.equal(h.CH.pendingAttempts, 0);
  assert.equal(h.CH.activeId, "ch-wins", "active channel left alone off-page");
  await h.refreshChannels();
  assert.equal(h.fetches(), 2, "background polls stay one fetch each");
});

test("a new pick resets the retry budget", () => {
  const h = harness({ lists: [[GENERAL, WINS]] });
  h.chSetPending("first-pick");
  h.CH.pendingAttempts = 2;
  h.chSetPending("second-pick");
  assert.equal(h.CH.pendingId, "second-pick");
  assert.equal(h.CH.pendingAttempts, 0);
});

test("every pending pick goes through the budget-resetting helper", () => {
  const direct = app.match(/CH\.pendingId =/g) || [];
  assert.equal(direct.length, 2, "only chSetPending and chClearPending assign pendingId");
  assert.match(app, /chSetPending\(parts\[2\]\)/, "deep link sets the pick");
  assert.match(app, /chSetPending\(channelId\)/, "openChannelsPage sets the pick");
  assert.match(app, /chSetPending\(res\.channel\.id\)/, "create channel sets the pick");
  assert.match(app, /CH\.pendingAttempts < 2/, "retry budget is two");
});

test("Channels sidebar drops the tab-customization buttons, other modules keep them", () => {
  const sidebar = extractFn(app, "renderSubSidebar");
  assert.match(sidebar, /group === "channels" \|\| group === "widgets" \? "" :/);
  assert.match(sidebar, /id="subAddTabBtn"/, "Add sub-tab still renders for other modules");
  assert.match(sidebar, /id="subCustomizeBtn"/, "Add or hide tabs still renders for other modules");
  // Customization stays reachable elsewhere.
  assert.match(app, /item\("customize", "sliders", "Add or hide tabs"/, "Account customization entry stays");
  assert.match(app, /id="overviewAddSubBtn"/, "module overview Add sub-tab stays");
  assert.match(app, /id="customAddSubBtn"/, "custom main tab Add sub-tab stays");
});

test("Slack layout: channel list in the sidebar, messages in the main pane", () => {
  const sidebar = extractFn(app, "renderSubSidebar");
  assert.match(sidebar, /group === "channels" \? chSidebarHtml\(\)/);
  assert.match(sidebar, /bindChannelSidebar\(el\)/);
  const side = extractFn(app, "chSidebarHtml");
  assert.match(side, /id="chNewBtn">New channel/);
  assert.match(side, /id="chListSearch"/);
  assert.match(side, /id="chShowArchived"/);
  assert.match(side, /chChannelListHtml\(\)/);
  const page = extractFn(app, "renderChannelsPage");
  assert.doesNotMatch(page, /ch-sidebar|chListSearch|chShowArchived|chChannelListHtml/);
  assert.match(page, /class="ch-main"/);
  assert.match(page, /chComposerHtml\("main"/);
  const bind = extractFn(app, "bindChannelSidebar");
  assert.match(bind, /createChannelFlow\(null\)/);
  assert.match(bind, /chOpenChannel\(btn\.getAttribute\("data-ch-open"\)\)/);
  const open = extractFn(app, "chOpenChannel");
  assert.match(open, /closeSidebarMobile\(\)/, "mobile drawer closes on pick");
  assert.match(open, /goToSub\("channels", "team-channels"\)/);
  const overview = extractFn(app, "renderModuleOverview");
  assert.match(overview, /m\.id === "channels"[\s\S]{0,300}renderChannelsPage\(\)/);
  const list = extractFn(app, "chChannelListHtml");
  assert.match(list, /c\.id === CH\.activeId \? " active"/, "selected state");
  assert.match(list, /ch-unread/, "unread badge");
  assert.match(list, /Loading channels/, "loading state before first fetch");
});

test("Slack layout styles: sidebar list, collapsed strip, mobile drawer", () => {
  const css = fs.readFileSync(path.join(root, "src/app/erp/crm.css"), "utf8");
  assert.match(css, /\.ch-side \{/);
  assert.doesNotMatch(css, /\.ch-sidebar/);
  assert.match(css, /~ \.subsidebar \.ch-side/);
  assert.match(css, /@media \(max-width: 760px\)[\s\S]{0,600}\.subsidebar\.open/);
  assert.match(css, /@media \(max-width: 980px\)[\s\S]{0,200}\.ch-layout \{ flex-direction: column; \}/);
});
