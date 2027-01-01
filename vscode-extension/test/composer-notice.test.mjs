// The line under the composer and the Help overlay's composer rows (review
// 2026-12-30 repair round 1: D6 the blocked notice carries the host's cause
// and answers a Restart click; D2 a slash notice goes when the highlight
// moves; D8 help says one thing per backend).
import assert from "node:assert/strict";
import { test } from "node:test";
import { bundleWebviewModule } from "./webview-lib-bundle.mjs";

const { blockedNoticeText, visibleNotice } = bundleWebviewModule("webview-ui/src/lib/composer-notice.ts");
const { sendBlock } = bundleWebviewModule("webview-ui/src/lib/send-gate.ts");
const { composerHelpRows } = bundleWebviewModule("webview-ui/src/lib/composer-help.ts");

const PYTHON = "No Python that can import r4 was found. Set r4.pythonPath. Then press Restart.";

test("the blocked notice repeats the host's cause, where it wraps instead of being clipped in the footer", () => {
  assert.equal(blockedNoticeText("disconnected", PYTHON, false), `Not sent: your text is kept. ${PYTHON}`);
  assert.equal(blockedNoticeText("disconnected", "spawn r4 ENOENT", false), "Not sent: your text is kept. spawn r4 ENOENT.");
  assert.match(blockedNoticeText("disconnected", undefined, false), /^Not sent: the agent is not running\. Your text is kept\. Restart the agent/);
  assert.match(blockedNoticeText("connecting", PYTHON, false), /still starting/);
});

test("a Restart click is answered on the notice: starting, then still not running with the cause", () => {
  assert.equal(blockedNoticeText("connecting", PYTHON, true), "Starting the agent… Your text is kept.");
  assert.equal(blockedNoticeText("disconnected", PYTHON, true), `Still not running. ${PYTHON} Your text is kept.`);
  assert.equal(blockedNoticeText("disconnected", "", true), "Still not running. The agent did not start. Your text is kept.");
  assert.notEqual(blockedNoticeText("disconnected", PYTHON, true), blockedNoticeText("disconnected", PYTHON, false), "the click changes what is on screen");
});

test("a notice goes with its draft, with the agent coming back, and with the highlight moving", () => {
  const blocked = { forText: "hello", text: "x", blocked: true };
  const down = sendBlock("disconnected");
  assert.equal(visibleNotice(blocked, "hello", down, false), blocked);
  assert.equal(visibleNotice(blocked, "hello", down, true), blocked, "not a slash notice: the highlight does not matter");
  assert.equal(visibleNotice(blocked, "hello!", down, false), null);
  assert.equal(visibleNotice(blocked, "hello", null, false), null);
  const bare = { forText: "/", text: "Type a command name, or choose one with ↑↓ and press Enter." };
  assert.equal(visibleNotice(bare, "/", null, false), bare);
  assert.equal(visibleNotice(bare, "/", null, true), null, "the user is choosing: the advice is taken");
  const offer = { forText: "/wor", text: "Did you mean /workflow?", offer: "workflow" };
  assert.equal(visibleNotice(offer, "/wor", null, true), null, "the offer was for the option highlighted then");
  assert.equal(visibleNotice(null, "", null, false), null);
});

test("the Help overlay's composer rows do not contradict each other on either backend", () => {
  const bridge = composerHelpRows("bridge").map(([, text]) => text).join("\n");
  assert.match(bridge, /Slash commands run here/);
  assert.doesNotMatch(bridge, /natural language|plain text|companion terminal/);
  assert.match(bridge, /Esc Esc/);
  const acp = composerHelpRows("").map(([, text]) => text).join("\n");
  assert.match(acp, /sent to the agent as plain text/);
  assert.doesNotMatch(acp, /runs an exact command|Esc Esc/, "no slash dispatch and no rewind on this backend");
  assert.deepEqual(composerHelpRows("bridge").map(([key]) => key), ["/… text", "Enter", "Esc"]);
});
