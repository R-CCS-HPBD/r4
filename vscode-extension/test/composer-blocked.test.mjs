// The composer and the footer while the agent is not ready (verification of
// the 2026-12-30 review on main, 2027-01-01; vscode-acp-rubric-01 and -09).
// Task F-16 (f16-composer-disconnected.test.mjs) keeps a draft out of a dead
// bridge; that rule stands in canSubmit. Here: the box stays writable, every
// text is true in its state, Enter and Send answer a blocked draft, Restart
// is answered at once, and a short or narrow pane keeps Restart and Send.
import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { readStylesheet } from "./css-rules.mjs";
import { bundleWebviewModule } from "./webview-lib-bundle.mjs";
import { bundleWebviewRenderer } from "./webview-render.mjs";

const rootDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const { declared } = readStylesheet(path.join(rootDir, "webview-ui/src/index.css"));
const { submitStep, canSubmit, sendBlock } = bundleWebviewModule("webview-ui/src/lib/send-gate.ts");
const { composerHint } = bundleWebviewModule("webview-ui/src/lib/slash-enter.ts");
const ui = bundleWebviewRenderer();

const CAUSE = "The R4 agent is not running (R4 ACP output closed). Press Restart agent in the status line at the bottom.";
const drive = (events, state = ui.initialStateForTest()) => events.reduce((s, e) => ui.applyEventForTest(s, e), state);
const status = (value) => ({ type: "status", status: value });
const fail = [{ type: "error", message: CAUSE }, status("disconnected")];
const acp = (events) => drive([{ type: "backendInfo", backend: "acp" }, ...events]);

test("the text box is writable in every state, and its words are true in each", () => {
  const box = (value) => ui.renderComposer(acp([status(value)])).match(/<textarea[^>]*>/)[0];
  for (const value of ["ready", "connecting", "disconnected"]) assert.doesNotMatch(box(value), /\sdisabled/, value);
  assert.match(box("ready"), /placeholder="Ask the R4 agent…"/);
  assert.match(box("connecting"), /placeholder="The agent is starting\. You can write here;/);
  assert.doesNotMatch(box("connecting"), /not running/);
  assert.match(box("disconnected"), /placeholder="The agent is not running\. You can write here; to send, press Restart agent first\."/);
});

test("the hint says starting while it starts and names Restart when it is not running", () => {
  const hint = (value) => ui.renderComposer(acp([status(value)])).match(/class="r4-hint">([^<]*)</)[1];
  assert.match(hint("connecting"), /^The agent is starting: you can write/);
  assert.match(hint("disconnected"), /not running: you can write · Restart agent/);
  const plain = { blocked: true, running: false, queueing: false, slash: null, offered: false, escArmed: false, rewindOffer: false };
  assert.equal(composerHint(plain, ""), sendBlock("disconnected").hint, "no state given: the not-running line");
});

test("Enter and Send answer a blocked draft with the notice; nothing is posted until ready (F-16)", () => {
  for (const value of ["connecting", "disconnected"]) {
    for (const running of [false, true]) {
      assert.equal(submitStep("my words", running, true, value), "notice", value);
      assert.equal(canSubmit("my words", running, true, value), false, "F-16's rule");
    }
    assert.equal(submitStep("", false, true, value), "nothing", "an empty box has nothing to keep");
    assert.match(sendBlock(value).notice, /^Not sent: .*Your text is kept\./);
  }
  assert.equal(submitStep("my words", false, true, "ready"), "send");
  assert.equal(submitStep("my words", true, false, "ready"), "nothing", "a running reply on acp holds it back, as before");
});

test("Restart says starting at once, drops the stale cause, then asks the host", () => {
  const order = [];
  globalThis.acquireVsCodeApi = () => ({ postMessage: (message) => order.push(message.type) });
  globalThis.window = { addEventListener: () => undefined };
  ui.initBridge("token");
  let state = acp(fail);
  assert.match(ui.renderStatusBar(state), /Restart agent/);
  ui.restartAgent((event) => {
    order.push("shown");
    state = drive([event], state);
  });
  delete globalThis.acquireVsCodeApi;
  delete globalThis.window;
  assert.deepEqual(order, ["shown", "restart"]);
  const footer = ui.renderStatusBar(state);
  assert.match(footer, />Agent \(acp\): starting…</);
  assert.ok(!footer.includes("not running") && !footer.includes("Press Restart"), "the cause belonged to the process that is gone");
});

test("a start ends in ready, or in not running with the new cause and a count that changes", () => {
  const starts = (n) => Array.from({ length: n }, () => [status("connecting"), ...fail]).flat();
  const shown = (state) => ui.renderStatusBar(state).match(/data-testid="status-live"[^>]*>([^<]*)</)[1];
  assert.equal(shown(acp(starts(1))), "Agent (acp): not running (start failed)");
  const twice = acp(starts(2));
  assert.equal(shown(twice), "Agent (acp): not running (2 starts failed)", "a start that fails at once still changes the footer");
  assert.ok(ui.renderStatusBar(twice).includes(CAUSE));
  const back = drive([status("connecting"), status("ready")], twice);
  assert.equal(shown(back), "Agent (acp): ready");
  assert.equal(shown(drive(fail, back)), "Agent (acp): not running", "it stopped: no start failed");
});

test("Restart stands right after the state, before anything that could push it off; the cause has its full text", () => {
  const footer = ui.renderStatusBar(acp(fail));
  const at = (mark) => footer.indexOf(mark);
  assert.ok(at("status-live") < at("r4-status-restart") && at("r4-status-restart") < at("r4-status-permission"));
  assert.match(footer, /class="r4-status-restart"[^>]*aria-label="Restart agent"/);
  assert.ok(footer.includes(`class="r4-status-error" title="${CAUSE}"`));
  assert.match(footer, /data-state="not running"/);
});

test("a short pane keeps Send beside the text and Restart in the footer's one line", () => {
  const SHORT = "(max-height: 200px)";
  const SHORT_NARROW = "(max-height: 200px) and (max-width: 420px)";
  assert.equal(declared(".r4-composer", "display", SHORT), "grid");
  assert.equal(declared(".r4-composer > .r4-composer-input", "grid-column", SHORT), "1");
  assert.equal(declared(".r4-composer > .r4-composer-actions", "grid-column", SHORT), "2");
  const order = (name) => Number(declared(`.r4-composer > .r4-composer-${name}`, "order", SHORT));
  assert.ok(order("input") < order("notice") && order("actions") < order("notice"), "the notice cannot push Send out");
  assert.match(ui.renderComposer(acp(fail)), /class="r4-composer-row r4-composer-input"/);
  // The copy of Restart in the notice gives way to the footer's, which stays.
  assert.match(ui.renderNotice("Not sent", true), /data-footer-action=""[^>]*><span[^>]*title="Not sent"/);
  assert.doesNotMatch(ui.renderNotice("Rewind?", false), /data-footer-action/);
  assert.equal(declared(".r4-composer-notice[data-footer-action] > .r4-btn", "display", SHORT), "none");
  const down = ".r4-statusbar[data-agent='disconnected']";
  assert.equal(declared(`${down} > .r4-status-restart`, "display", SHORT_NARROW), undefined);
  assert.equal(declared(`${down} > .r4-status-agent::before`, "content", SHORT_NARROW), "attr(data-state)");
  assert.ok(Number.parseFloat(declared(`${down} > .r4-status-error`, "min-width", SHORT_NARROW)) > 0, "the cause is never zero width");
});

test("a narrow tall pane wraps the cause instead of cutting it after one line", () => {
  const TALL = "(max-width: 420px) and (min-height: 201px)";
  assert.equal(declared(".r4-statusbar > .r4-status-error", "white-space", TALL), "normal");
  assert.ok(Number(declared(".r4-statusbar > .r4-status-error", "-webkit-line-clamp", TALL)) >= 4);
});
