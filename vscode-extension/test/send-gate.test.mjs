// The composer's send gate (review 2026-12-30, D3/D4, vscode-acp-rubric-01
// and -12): no agent, no send, and the draft is kept.
import assert from "node:assert/strict";
import { test } from "node:test";
import { bundleWebviewModule } from "./webview-lib-bundle.mjs";

const { sendBlock, planSubmit, draftIsForView, canSubmit, runsDuringReply } = bundleWebviewModule("webview-ui/src/lib/send-gate.ts");

// Landing on main (task 5471 made bare /stop a native control that works
// while a reply runs): the composer must let it through, as /btw.
test("while a reply runs a slash command waits, except /stop and /btw", () => {
  assert.equal(canSubmit("", false, true), false);
  assert.equal(canSubmit("/help", false, true), true);
  assert.equal(canSubmit("hello", true, true), true, "the bridge queues a message");
  assert.equal(canSubmit("hello", true, false), false, "acp does not queue");
  assert.equal(canSubmit("/help", true, true), false);
  for (const line of ["/stop", "/STOP", "/btw what is this?", "/btw"]) assert.equal(canSubmit(line, true, true), true, line);
  for (const line of ["/stop now", "/stopx", "/btwx", "stop"]) assert.equal(runsDuringReply(line), false, line);
  assert.equal(canSubmit("/stop", true, false), false, "acp has no native /stop: the Stop button and Esc stop it");
});

test("a disconnected agent blocks the send, keeps the draft and names Restart", () => {
  const plan = planSubmit("disconnected");
  assert.equal(plan.post, false);
  assert.equal(plan.clear, false, "the typed text stays in the composer");
  assert.match(plan.notice, /^Not sent: the agent is not running\. Your text is kept\. Restart/);
  const block = sendBlock("disconnected");
  assert.equal(block.restart, true);
  assert.match(block.reason, /not running — press Restart agent/);
});

test("a starting agent blocks too, and says to wait rather than restart", () => {
  const plan = planSubmit("connecting");
  assert.deepEqual([plan.post, plan.clear], [false, false]);
  assert.match(plan.notice, /still starting/);
  assert.equal(sendBlock("connecting").restart, false);
});

test("a ready agent sends and clears", () => {
  assert.deepEqual(planSubmit("ready"), { post: true, clear: true });
  assert.equal(sendBlock("ready"), null);
});

test("a draft handed back belongs to the view when it names no session or the one on screen", () => {
  assert.equal(draftIsForView({ text: "x" }, undefined), true, "failed before a session existed");
  assert.equal(draftIsForView({ text: "x" }, "s-1"), true);
  assert.equal(draftIsForView({ sessionId: "s-1" }, "s-1"), true);
  assert.equal(draftIsForView({ sessionId: "s-2" }, "s-1"), false);
  assert.equal(draftIsForView(undefined, "s-1"), false);
});
