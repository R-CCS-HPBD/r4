// Agent view layout at side-bar widths (review 2026-12-30, D7: no control
// may become unreachable; vscode-acp-rubric-07/-09/-10/-16,
// vscode-bridge-rubric-14). Three kinds of check, none on source text:
//  - what can be decided wrongly is a pure function the components render
//    from (breakpoints, what shares line 1, where the More menu opens);
//  - what a component shows is read from its rendered markup at a given
//    view size and state (webview-render.mjs);
//  - the stylesheet is read one property of one rule at a time
//    (css-rules.mjs; node:test runs no CSS). The rendered sizes were checked
//    in a running VS Code at 200, 300 and 480 px and at the 120 px pane.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { readStylesheet } from "./css-rules.mjs";
import { bundleWebviewModule } from "./webview-lib-bundle.mjs";
import { atViewSize, bundleWebviewRenderer } from "./webview-render.mjs";

const rootDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const { declared, everyValue, rules } = readStylesheet(path.join(rootDir, "webview-ui/src/index.css"));

const {
  topbarLayout, menuMove, menuPosition, fitsOneLine, footerModeWord, topbarActionSpec,
  TOPBAR_ACTIONS, TOPBAR_CONTEXT_ACTION, TOPBAR_LINE1, TOPBAR_MORE_WORD_BELOW, TOPBAR_SHORT_BELOW, MENU_MARGIN, MENU_ITEM_HEIGHT,
} = bundleWebviewModule("webview-ui/src/lib/topbar-layout.ts");
const ui = bundleWebviewRenderer();

const SECONDARY = ["help", "reload", "restart"];
const NARROW = "(max-width: 640px)";
const SIDE_BAR = "(max-width: 420px)";
const SHORT = "(max-height: 200px)";
// Every footer chip but the stale-source warning, which is never hidden.
const OTHER_CHIPS = ".r4-status-chip:not(.r4-source-stale-badge)";

/** A state with one open chat in `mode`. */
function chatState(mode, extra = {}) {
  const session = { id: "s-1", name: "A chat with a rather long name", updated_at: new Date().toISOString() };
  let state = ui.applyEventForTest(ui.initialStateForTest(), { type: "sessions", sessions: [session], running: [] });
  state = ui.applyEventForTest(state, { type: "sessionSelected", session, fresh: false, messages: [] });
  return { ...state, status: "ready", modes: { "s-1": mode }, ...extra };
}

/** Index of `needle` in `markup`; fails with `what` when it is not there. */
function at(markup, needle, what = needle) {
  const index = markup.indexOf(needle);
  assert.ok(index >= 0, `${what} is rendered`);
  return index;
}

test("at every width each top-bar control is on the bar or in the More menu, and New chat is on the bar", () => {
  for (const width of [0, 120, 200, 300, 480, 559, 560, 899, 900, 1082, 2400]) {
    const layout = topbarLayout(width);
    assert.deepEqual(layout.primary, ["newChat"], `New chat on the bar at ${width}`);
    assert.ok(!layout.overflow.includes("newChat"));
    assert.deepEqual([...layout.inline, ...layout.overflow].sort(), [...SECONDARY].sort(), `nothing dropped at ${width}`);
    assert.equal(layout.inline.length === 0 || layout.overflow.length === 0, true, `no control twice at ${width}`);
  }
});

test("side-bar widths collapse Help, Reload and Restart into More; a chat tab keeps the full one-line bar", () => {
  for (const width of [200, 300, 480]) {
    const layout = topbarLayout(width);
    assert.deepEqual(layout.overflow, SECONDARY, `${width}`);
    assert.equal(layout.compact, true);
    assert.equal(layout.stacked, true, `project and mode take their own line at ${width}`);
  }
  const tab = topbarLayout(1082);
  assert.deepEqual(tab.inline, SECONDARY);
  assert.deepEqual(tab.overflow, []);
  assert.equal(tab.stacked, false);
  // A width not measured yet is laid out as the narrowest: nothing clips.
  assert.equal(topbarLayout(Number.NaN).compact, true);
});

test("in a pane too short for the bar's second line, project and mode are reached from the More menu", () => {
  // VS Code's smallest pane (seven views expanded) is 120 px high.
  for (const height of [120, 160, TOPBAR_SHORT_BELOW - 1]) {
    for (const width of [200, 300, 480, 700, 899]) {
      const layout = topbarLayout(width, height);
      assert.equal(layout.contextInMenu, true, `${width}x${height}`);
      assert.equal(layout.compact, true, "there is a More menu to carry it, also at 560 to 900 px");
      assert.deepEqual(layout.overflow, ["context", ...SECONDARY], `${width}x${height}`);
    }
    // On a one-line bar project and mode are part of line 1: nothing to carry.
    const wide = topbarLayout(1082, height);
    assert.equal(wide.contextInMenu, false);
    assert.deepEqual(wide.inline, SECONDARY);
  }
  for (const height of [TOPBAR_SHORT_BELOW, 400, Number.NaN]) {
    assert.equal(topbarLayout(300, height).contextInMenu, false, `${height}`);
    assert.deepEqual(topbarLayout(300, height).overflow, SECONDARY);
  }
  assert.equal(topbarActionSpec("context"), TOPBAR_CONTEXT_ACTION);
  assert.equal(TOPBAR_CONTEXT_ACTION.label, "Project and mode");
  assert.equal(topbarActionSpec("help").label, "Help");
});

test("the rendered bar: project and mode on line 2 in a tall pane; in a short one the More button names them", () => {
  const state = chatState("agent");
  const tall = atViewSize(297, 600, () => ui.renderTopBar(state));
  assert.ok(at(tall, 'aria-label="Active research project"') > at(tall, "New chat"), "second line: after line 1");
  assert.match(tall, /aria-pressed="true"[^>]*>Auto</);
  assert.match(tall, /aria-label="More actions: Help, Reload, Restart agent"/);

  const short = atViewSize(297, 120, () => ui.renderTopBar(state));
  assert.ok(!short.includes('aria-label="Active research project"'), "no second line at 120 px");
  assert.match(short, /aria-label="More actions: Project and mode, Help, Reload, Restart agent"/);
  at(short, "New chat");

  // A wide, short pane (the bottom panel): one line, project and mode on it.
  const panel = atViewSize(1082, 120, () => ui.renderTopBar(state));
  const project = at(panel, 'aria-label="Active research project"');
  assert.ok(project > at(panel, 'role="tablist"') && project < at(panel, "New chat"), "between the tabs and New chat");
  assert.ok(!panel.includes("r4-topbar-more-btn"));
  // The stylesheet does not hide what the bar renders.
  assert.equal(declared(".r4-topbar-context", "display", SHORT), undefined);
});

test("a short pane says the mode in the footer, in the words of the mode buttons", () => {
  assert.equal(footerModeWord("ready", "agent"), "mode: Auto");
  assert.equal(footerModeWord("ready", "plan"), "mode: Plan");
  assert.equal(footerModeWord("ready", "ask"), "mode: Ask");
  assert.equal(footerModeWord("ready", undefined), "", "no chat: no mode applies");
  assert.equal(footerModeWord("disconnected", "agent"), "");
  const footer = ui.renderStatusBar(chatState("agent"));
  assert.match(footer, /class="r4-status-mode"[^>]*>mode: Auto</);
  // Shown only where the mode buttons are not on the bar.
  assert.equal(declared(".r4-status-mode", "display"), "none");
  assert.equal(declared(".r4-statusbar > .r4-status-mode", "display", SHORT), "inline");
});

test("agent down: the footer has a Restart agent button beside the state word, before the cause", () => {
  const down = ui.renderStatusBar(chatState("ask", { status: "disconnected", lastError: "The R4 agent is not running (spawn r4 ENOENT)." }));
  const word = at(down, ">Agent: not running<");
  const button = at(down, ">Restart agent</button>");
  const cause = at(down, "The R4 agent is not running");
  assert.ok(word < button && button < cause);
  assert.ok(!down.includes("r4-status-mode"), "no mode while the agent is gone");
  // Not offered while the agent runs.
  assert.ok(!ui.renderStatusBar(chatState("ask")).includes("Restart agent"));
  assert.equal(declared(".r4-status-restart", "flex-shrink"), "0");
  assert.equal(declared(".r4-status-restart", "white-space"), "nowrap");
});

test("the More menu opens inside the view wherever its button wrapped to", () => {
  const menuWidth = 150;
  // 300 px side bar (297 px view), More wrapped to the start of line 2
  // (x 8..73): anchored by its right edge the menu was at x -77..73.
  const wrapped = menuPosition({ left: 8, right: 73, bottom: 56 }, menuWidth, 297);
  assert.equal(wrapped.left, MENU_MARGIN);
  assert.equal(wrapped.top, 58);
  // More at the right end of line 1: the menu hangs from its right edge.
  assert.deepEqual(menuPosition({ left: 261, right: 289, bottom: 28 }, menuWidth, 297), { top: 30, left: 139 });
  // A button past the right edge never pushes the menu out either.
  assert.equal(menuPosition({ left: 280, right: 345, bottom: 28 }, menuWidth, 297).left, 297 - menuWidth - MENU_MARGIN);
  // Whatever the button and the view, the whole menu is in the view when it can be.
  for (const view of [200, 297, 480, 559]) {
    for (let x = 0; x <= view; x += 7) {
      for (const width of [28, 65]) {
        const { left } = menuPosition({ left: x, right: x + width, bottom: 28 }, menuWidth, view);
        assert.ok(left >= MENU_MARGIN, `left edge in view (${view}, ${x})`);
        assert.ok(left + menuWidth <= view - MENU_MARGIN, `right edge in view (${view}, ${x})`);
      }
    }
  }
  // A view narrower than the menu: it starts at the left margin (CSS caps its width).
  assert.equal(menuPosition({ left: 8, right: 36, bottom: 28 }, menuWidth, 120).left, MENU_MARGIN);
  // In a 120 px pane the four-item menu ends inside the view (it scrolls).
  const capped = menuPosition({ left: 261, right: 289, bottom: 28 }, menuWidth, 297, 120);
  assert.equal(capped.top + capped.maxHeight, 120 - MENU_MARGIN);
  assert.equal(declared(".r4-topbar-menu", "overflow-y"), "auto");
  // Never less than one row, whatever the view.
  assert.equal(menuPosition({ left: 0, right: 30, bottom: 28 }, menuWidth, 297, 40).maxHeight, MENU_ITEM_HEIGHT);
});

test("at the default side-bar width tabs, New chat and More share line 1: More shows its sign only", () => {
  const { tabs, newChat, moreWord, moreSign } = TOPBAR_LINE1;
  // With the word, the three do not fit a 300 px side bar (More wrapped to line 2).
  assert.equal(fitsOneLine(297, [tabs, newChat, moreWord]), false);
  assert.equal(fitsOneLine(297, [tabs, newChat, moreSign]), true);
  assert.equal(topbarLayout(297).moreWord, false);
  assert.equal(topbarLayout(200).moreWord, false);
  // The word comes back exactly where it fits.
  assert.equal(topbarLayout(TOPBAR_MORE_WORD_BELOW).moreWord, true);
  assert.equal(fitsOneLine(TOPBAR_MORE_WORD_BELOW, [tabs, newChat, moreWord]), true);
  assert.equal(topbarLayout(480).moreWord, true);
  assert.equal(topbarLayout(Number.NaN).moreWord, false);
  // The sign-only button keeps its name; the word is rendered only when asked.
  const sign = ui.renderMore(false);
  const word = ui.renderMore(true);
  assert.match(sign, /aria-label="More actions: Help, Reload, Restart agent"/);
  assert.ok(!sign.includes(">More<"));
  assert.ok(word.includes(">More<"));
  assert.match(sign, /aria-haspopup="menu"/);
  assert.match(sign, /aria-expanded="false"/);
  assert.ok(atViewSize(297, 600, () => ui.renderTopBar(chatState("ask"))).includes("⋯") );
  assert.ok(!atViewSize(297, 600, () => ui.renderTopBar(chatState("ask"))).includes(">More<"));
  assert.ok(atViewSize(480, 600, () => ui.renderTopBar(chatState("ask"))).includes(">More<"));
});

test("the bar's groups are rendered in the order they are seen: no CSS order", () => {
  for (const selector of [".r4-topbar-context", ".r4-topbar-main > .r4-topbar-spacer", ".r4-topbar-new", ".r4-topbar-more"]) {
    assert.deepEqual(everyValue(selector, "order"), [], selector);
  }
  // One line: tabs, project and mode, New chat, then the actions with their words.
  const wide = atViewSize(1082, 600, () => ui.renderTopBar(chatState("ask")));
  const order = ['role="tablist"', 'aria-label="Active research project"', 'aria-label="Interaction mode"', "New chat", ">Help<", ">Reload<", ">Restart agent<"].map((needle) => at(wide, needle));
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
  // Stacked: line 1 first, then project and mode.
  const stacked = atViewSize(700, 600, () => ui.renderTopBar(chatState("ask")));
  assert.ok(at(stacked, ">Restart agent<") < at(stacked, 'aria-label="Active research project"'));
});

test("two different actions do not share one sign: each has its own words and name", () => {
  const labels = TOPBAR_ACTIONS.map((action) => action.label);
  assert.deepEqual(labels, ["Help", "Reload", "Restart agent"]);
  assert.equal(new Set(TOPBAR_ACTIONS.map((action) => action.name)).size, 3);
  for (const action of TOPBAR_ACTIONS) {
    assert.match(action.label, /[A-Za-z]{4,}/, "a word, not a glyph");
    assert.match(action.name, /[A-Za-z]{4,}/);
  }
  const glyphs = TOPBAR_ACTIONS.map((action) => action.glyph).filter(Boolean);
  assert.equal(new Set(glyphs).size, glyphs.length);
  assert.ok(!glyphs.includes("↺"), "the near-twin of ⟳ is gone");
});

test("the More menu moves with the arrow keys and wraps", () => {
  assert.equal(menuMove("ArrowDown", 0, 3), 1);
  assert.equal(menuMove("ArrowDown", 2, 3), 0);
  assert.equal(menuMove("ArrowUp", 0, 3), 2);
  assert.equal(menuMove("Home", 2, 3), 0);
  assert.equal(menuMove("End", 0, 3), 2);
  assert.equal(menuMove("a", 0, 3), null);
});

test("the top bar wraps instead of clipping, and no child shrinks below its label", () => {
  assert.equal(declared(".r4-topbar", "flex-wrap"), "wrap");
  assert.equal(declared(".r4-topbar", "flex-shrink"), "0", "the bar itself keeps its height");
  for (const group of [".r4-topbar-main > *", ".r4-topbar-context > *"]) {
    assert.equal(declared(group, "flex-shrink"), "0", group);
    assert.equal(declared(group, "white-space"), "nowrap", group);
  }
  assert.equal(declared(".r4-topbar-stacked .r4-topbar-context", "flex"), "1 0 100%");
  // 'New chat' is never narrower than its label (it was 26 px, drawn over '?').
  assert.equal(declared(".r4-btn-primary", "min-width"), "max-content");
  // No block takes the wrapping back.
  assert.ok(!everyValue(".r4-topbar", "flex-wrap").includes("nowrap"));
  assert.deepEqual(everyValue(".r4-topbar", "white-space"), []);
});

test("a session row gives its width to the name, and shows the full name as its tooltip", () => {
  assert.equal(declared(".r4-session", "display"), "grid");
  assert.equal(declared(".r4-session", "grid-template-columns"), "minmax(0, 1fr)");
  assert.equal(declared(".r4-session-name > .r4-session-label", "text-overflow"), "ellipsis");
  const list = ui.renderSessionList(chatState("ask"));
  assert.match(list, /class="r4-session-name" title="A chat with a rather long name"/);
  assert.match(list, /class="r4-session-label">A chat with a rather long name</);
  // Every action of the row has a name of its own.
  const actions = [...list.matchAll(/<button[^>]*class="[^"]*r4-session-action[^"]*"[^>]*>/g)].map((match) => match[0]);
  assert.ok(actions.length >= 3);
  for (const action of actions) assert.match(action, /aria-label="[A-Za-z]+ A chat with a rather long name[^"]*"/);
});

test("a row's actions take no room by default; the pointer lays them over the row, so no row moves", () => {
  const actions = ".r4-session-actionset";
  assert.equal(declared(actions, "max-height"), "0");
  assert.equal(declared(actions, "visibility"), "hidden");
  assert.deepEqual(everyValue(actions, "opacity"), [], "invisible-but-laid-out is what left the name zero width");
  // Pointer: out of the flow (the row keeps its height), and at once:
  // nothing appears under a pointer that has come to rest.
  const hover = ".r4-session:hover .r4-session-actionset";
  assert.equal(declared(hover, "position"), "absolute");
  assert.equal(declared(hover, "visibility"), "visible");
  assert.deepEqual(everyValue(hover, "transition"), []);
  assert.match(declared(hover, "max-width"), /100%/, "never wider than its row");
  assert.equal(declared(".r4-session", "position"), "relative", "placed from its own row");
  // The open row and a row reached by keyboard: a second line of their own.
  // (A click with the pointer does not match :focus-visible: no jump either.)
  for (const selector of [
    ".r4-session.r4-session-active .r4-session-actionset",
    ".r4-session:focus-visible .r4-session-actionset",
    ".r4-session:has(:focus-visible) .r4-session-actionset",
  ]) {
    assert.equal(declared(selector, "position"), "static", selector);
    assert.equal(declared(selector, "visibility"), "visible", selector);
  }
  assert.deepEqual(everyValue(".r4-session:focus-within .r4-session-actionset", "visibility"), []);
});

test("the session filters leave room for the chevron beside the label", () => {
  const padding = declared(".r4-session-filter", "padding").split(" ");
  assert.ok(Number.parseInt(padding[1], 10) >= 16, "right padding as wide as the chevron");
  assert.ok(Number.parseInt(declared(".r4-session-filter", "min-width"), 10) >= 10);
  assert.deepEqual(everyValue(".r4-session-filter", "max-width"), []);
});

test("with Studio or System open the body is never three columns at side-bar widths", () => {
  assert.equal(declared(".r4-body-detail > :not(.r4-detail-pane)", "display", NARROW), "none", "below 640 px the pane is alone");
  assert.equal(declared(".r4-body-detail > .r4-detail-pane", "width", NARROW), "100%");
  assert.equal(declared(".r4-body-detail > .r4-detail-pane", "min-width", NARROW), "0");
  assert.equal(declared(".r4-body-detail > .r4-sessions", "display", "(max-width: 900px)"), "none");
  assert.equal(declared(".r4-body:not(.r4-body-detail) > .r4-sessions", "max-height", "(max-width: 900px)"), "34%");
});

test("at side-bar widths the Studio and System cards stack at the view's width; no button is cut", () => {
  assert.equal(declared(".r4-studio-rail", "flex-direction", SIDE_BAR), "column");
  assert.equal(declared(".r4-studio-rail", "overflow", SIDE_BAR), "visible");
  assert.equal(declared(".r4-studio-card", "min-width", SIDE_BAR), "0");
  // System: a stacked column has no 240 px floor (at a 200 px side bar its
  // Reload buttons were out of view with nothing to scroll).
  assert.equal(declared(".r4-system-columns", "flex-direction", NARROW), "column");
  assert.equal(declared(".r4-system-column", "min-width", NARROW), "0");
  // Studio's two panel buttons wrap; "Knowledge & Loops" is not cut.
  assert.equal(declared(".r4-studio-tabs", "flex-wrap"), "wrap");
});

test("at small heights the status footer and Send stay; shortcuts give way first", () => {
  for (const kept of [".r4-composer", ".r4-statusbar"]) assert.equal(declared(kept, "flex-shrink"), "0", kept);
  const low = "(max-height: 260px)";
  for (const selector of [".r4-mgmt-chips", ".r4-model-row", ".r4-body > .r4-sessions"]) assert.equal(declared(selector, "display", low), "none", selector);
  for (const selector of [".r4-statusbar", ".r4-btn-send", ".r4-composer-actions"]) assert.equal(declared(selector, "display", low), undefined, selector);
});

test("the footer's state word and chips do not wrap inside themselves", () => {
  for (const selector of [".r4-statusbar > [data-testid='status-live']", ".r4-statusbar > .r4-status-chip"]) {
    assert.equal(declared(selector, "white-space"), "nowrap", selector);
  }
  assert.equal(declared(".r4-statusbar > [data-testid='status-live']", "flex-shrink"), "0");
  assert.equal(declared(".r4-statusbar > .r4-status-error", "min-width"), "0");
});

test("at side-bar widths an error has the footer's second line; the cause is never zero width", () => {
  assert.equal(declared(".r4-statusbar:has(> .r4-status-error)", "flex-wrap", SIDE_BAR), "wrap");
  // Slice 4 (two named connections): the platform's state takes the second
  // line when the first has no room, instead of reading "Platform: 2 mod…";
  // two lines at most (chips go below 260 px), one line in a short pane.
  assert.equal(declared(".r4-statusbar", "flex-wrap", SIDE_BAR), "wrap");
  assert.equal(declared(`.r4-statusbar > ${OTHER_CHIPS}`, "display", "(max-width: 260px)"), "none");
  assert.equal(declared(".r4-statusbar > .r4-status-meta", "text-overflow", SIDE_BAR), "ellipsis");
  assert.equal(declared(".r4-statusbar > .r4-status-error", "flex", SIDE_BAR), "0 0 100%");
  assert.equal(declared(".r4-statusbar > .r4-status-error", "max-width", SIDE_BAR), "100%");
  // Chips give way with an ellipsis, and altogether while an error is shown
  // in a view narrower than the state word, the button and a chip.
  assert.equal(declared(".r4-statusbar > .r4-status-chip", "text-overflow", SIDE_BAR), "ellipsis");
  assert.equal(declared(".r4-statusbar > .r4-status-chip", "flex-shrink", SIDE_BAR), "1");
  assert.equal(declared(`.r4-statusbar:has(> .r4-status-error) > ${OTHER_CHIPS}`, "display", "(max-width: 260px)"), "none");
});

test("the stale-source warning is not hidden with the chips in a narrow or a short pane", () => {
  // Task 5470's badge is a chip by class; the rules that hide chips exempt it.
  const hidesBadge = (selector) => selector.replaceAll(OTHER_CHIPS, "").match(/\.r4-status-chip(?![\w-])|\.r4-source-stale-badge/);
  for (const media of ["(max-width: 260px)", SHORT, SIDE_BAR, NARROW]) {
    const hiding = rules.filter((rule) => rule.media === media && rule.declarations.get("display") === "none").flatMap((rule) => rule.selectors).filter(hidesBadge);
    assert.deepEqual(hiding, [], `${media} hides the warning`);
  }
  // Where the words have no room it is its sign alone (the sentence stays its title), and it does not shrink away.
  const signOnly = "(max-width: 260px), (max-height: 200px) and (max-width: 420px)";
  assert.equal(declared(".r4-statusbar > .r4-source-stale-badge::before", "content", signOnly), "'⚠'");
  assert.equal(declared(".r4-statusbar > .r4-source-stale-badge", "flex-shrink", signOnly), "0");
});

test("at the 120 px pane height the footer is one line and the composer is what gives way", () => {
  assert.equal(declared(".r4-statusbar", "flex-wrap", SHORT), "nowrap");
  assert.equal(declared(".r4-statusbar:has(> .r4-status-error)", "flex-wrap", SHORT), "nowrap", "also with an error at side-bar widths");
  assert.equal(declared(".r4-statusbar", "white-space", SHORT), "nowrap");
  const height = Number.parseInt(declared(".r4-statusbar", "max-height", SHORT), 10);
  assert.ok(height > 0 && height <= 24, "the footer's share of 120 px");
  assert.equal(declared(".r4-statusbar > .r4-status-error", "flex", SHORT), "0 1 auto", "one line: the cause gives way with an ellipsis");
  // The composer shrinks (and scrolls); the footer and the bar do not.
  const middle = ".r4-app > :not(.r4-topbar):not(.r4-statusbar)";
  assert.equal(declared(middle, "flex-shrink", SHORT), "1");
  assert.equal(declared(middle, "min-height", SHORT), "0");
  assert.equal(declared(middle, "overflow-y", SHORT), "auto");
  // Chips and badges give way; the state word, Sign in, Restart and Send stay.
  for (const selector of [`.r4-statusbar ${OTHER_CHIPS}`, ".r4-statusbar .r4-budget-badge", ".r4-app > .r4-dock"]) {
    assert.equal(declared(selector, "display", SHORT), "none", selector);
  }
  for (const selector of [".r4-sign-in-btn", ".r4-status-restart", ".r4-btn-send", ".r4-composer-notice", ".r4-topbar-context"]) {
    assert.equal(declared(selector, "display", SHORT), undefined, selector);
  }
});

test("glyph buttons have names, and the mode buttons say which is chosen", () => {
  const bar = atViewSize(1082, 600, () => ui.renderTopBar(chatState("plan")));
  assert.match(bar, /aria-pressed="true"[^>]*>Plan</);
  assert.equal([...bar.matchAll(/aria-pressed="true"/g)].length, 1);
  assert.ok(!/[⟳↺]<\/button>/.test(bar));
  for (const action of TOPBAR_ACTIONS) assert.ok(bar.includes(`aria-label="${action.name}"`), action.name);
});

test("the per-message and pane glyph buttons are named in words", () => {
  const source = (file) => readFileSync(path.join(rootDir, "webview-ui/src/components", file), "utf8");
  for (const name of ["Retry", "Edit", "Fork from here", "Save to project knowledge"]) {
    assert.ok(source("MessageBubble.tsx").includes(`aria-label="${name}"`), name);
  }
  for (const file of ["Studio.tsx", "SystemTab.tsx", "KnowledgePanel.tsx"]) {
    for (const match of source(file).matchAll(/<button\b[^>]*>\s*⟳/g)) assert.ok(match[0].includes("aria-label="), `${file}: ${match[0].slice(0, 80)}`);
  }
});
