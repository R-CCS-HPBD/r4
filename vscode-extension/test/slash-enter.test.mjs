// Enter in the composer with the slash popup (review 2026-12-30, D2,
// vscode-bridge-rubric-01): Enter runs exactly what is typed or highlighted;
// a prefix or a mistyped name is never run as its nearest match.
import assert from "node:assert/strict";
import { test } from "node:test";
import { bundleWebviewModule } from "./webview-lib-bundle.mjs";

const { slashEnter, didYouMean, unknownSlash, withSlashName, composerHint, typedSlashName } = bundleWebviewModule("webview-ui/src/lib/slash-enter.ts");
const { filterSlashSuggestions, nearestSlash, slashNames } = bundleWebviewModule("webview-ui/src/lib/mgmt-slash.ts");

const LIVE = ["help", "models", "model", "infra", "bg", "source", "work", "workflows", "rewind"].map((name) => ({ name, hint: `${name} hint` }));
const matches = (text) => filterSlashSuggestions(text, LIVE);
const enter = (text, index = 0, moved = false) => slashEnter(text, matches(text), index, moved);

test("a command typed in full is sent, also when longer commands share its start", () => {
  for (const text of ["/help", "/models", "/infra", "/bg", "/source", "/model", "/workflow", "/work"]) {
    assert.deepEqual(enter(text), { kind: "send" }, text);
  }
  assert.ok(matches("/model").length > 1, "the popup still lists /models under /model");
});

test("a prefix is never completed to the first match by Enter: it is only offered", () => {
  const step = enter("/wor");
  assert.equal(step.kind, "suggest");
  assert.equal(step.name, matches("/wor")[0].name);
  assert.match(didYouMean("/wor", step.name), /^No command \/wor\. Did you mean \/workflow\? Tab completes it; Enter again sends \/wor as typed\.$/);
});

test("Enter completes the option the user moved to with the arrows", () => {
  const list = matches("/wor").map((m) => m.name);
  assert.deepEqual(enter("/wor", 1, true), { kind: "complete", name: list[1] });
  // Moving back onto the exact text is still that text: send.
  assert.deepEqual(enter("/work", matches("/work").findIndex((m) => m.name === "work"), true), { kind: "send" });
  // An exact command with the highlight moved to a longer one completes the highlight.
  const longer = matches("/work").findIndex((m) => m.name === "workflows");
  assert.deepEqual(enter("/work", longer, true), { kind: "complete", name: "workflows" });
});

test("a bare slash asks for a name instead of running the first command", () => {
  const step = enter("/");
  assert.equal(step.kind, "suggest");
  assert.match(didYouMean("/", step.name), /^Type a command name/);
});

test("a mistyped command is not sent: the nearest name is offered and Tab puts it in", () => {
  const names = slashNames(LIVE);
  assert.equal(unknownSlash("/workflw", names), "workflow");
  assert.equal(unknownSlash("/workflw list", names), "workflow");
  assert.equal(withSlashName("/workflw list", "workflow"), "/workflow list");
  assert.equal(withSlashName("/workflw", "workflow"), "/workflow ");
  assert.equal(unknownSlash("/help", names), null, "a known command goes through");
  assert.equal(unknownSlash("/help me", names), null);
  assert.equal(unknownSlash("hello /workflw", names), null, "not a slash line");
  assert.equal(unknownSlash("/zzzzzz", names), null, "nothing near: the host answers as before");
  assert.equal(unknownSlash("/workflw", []), null, "no catalog loaded: nothing is held back");
});

test("nearestSlash offers a prefix or a small typo, never something far", () => {
  const names = slashNames(LIVE);
  assert.equal(nearestSlash("hlp", names), "help");
  assert.equal(nearestSlash("modls", names), "models");
  assert.equal(nearestSlash("inf", names), "infra");
  assert.equal(nearestSlash("xy", names), null);
  assert.equal(nearestSlash("", names), null);
});

test("the hint under the composer names keys that work in each state", () => {
  const base = { blocked: false, running: false, queueing: true, slash: null, escArmed: false, rewindOffer: false };
  assert.equal(composerHint(base, "hello"), "Enter to send · Shift+Enter for a new line");
  assert.match(composerHint({ ...base, slash: enter("/help") }, "/help"), /^Enter runs \/help/);
  // Repair round 1: the hint says what Enter does on a prefix, before and after the question.
  assert.equal(composerHint({ ...base, slash: enter("/wor") }, "/wor"), "Enter: did you mean /workflow? · Tab completes it · ↑↓ choose · Esc closes the list");
  assert.equal(composerHint({ ...base, slash: enter("/wor"), offered: true }, "/wor"), "Enter sends /wor as typed · Tab completes /workflow");
  assert.match(composerHint({ ...base, slash: enter("/") }, "/"), /^↑↓ choose, then Enter · Tab completes \//);
  assert.doesNotMatch(composerHint({ ...base, slash: enter("/wor") }, "/wor"), /Enter to send/);
  assert.match(composerHint({ ...base, slash: enter("/wor", 1, true) }, "/wor"), /^Enter completes \/work\b/);
  assert.match(composerHint({ ...base, blocked: true }, "x"), /not running/);
  assert.match(composerHint({ ...base, running: true }, ""), /Enter queues/);
  assert.doesNotMatch(composerHint({ ...base, running: true, queueing: false }, ""), /Enter/);
  // Landing on main: while a reply runs, Enter runs /stop and /btw only; the hint says so.
  assert.match(composerHint({ ...base, running: true, slash: { kind: "send" } }, "/stop"), /^Enter runs \/stop/);
  assert.equal(composerHint({ ...base, running: true, slash: enter("/help") }, "/help"), "A reply is running: /help can run when it ends · Esc stops the reply");
  assert.match(composerHint({ ...base, running: true }, "/help me"), /^A reply is running: \/help can run when it ends/);
  assert.match(composerHint({ ...base, running: true, slash: enter("/wor") }, "/wor"), /^Enter: did you mean \/workflow\?/);
  assert.equal(composerHint({ ...base, running: true }, "/btw why?"), "Enter runs /btw now · Esc stops the reply");
  // Without a queue (acp) /stop cannot run now, and "when it ends" is not what is meant: the key that stops.
  assert.equal(composerHint({ ...base, running: true, queueing: false, slash: { kind: "send" } }, "/stop"), "A reply is running: Esc stops it");
  assert.equal(composerHint({ ...base, running: true, queueing: false }, "/stop"), "A reply is running: Esc stops it");
  assert.match(composerHint({ ...base, running: true, queueing: false }, "/help"), /^A reply is running: \/help can run when it ends/);
  assert.match(composerHint({ ...base, escArmed: true }, ""), /^Esc again: rewind/);
  assert.equal(composerHint({ ...base, rewindOffer: true }, ""), "Enter rewinds · Esc cancels");
  assert.equal(typedSlashName(" /Work list"), "work");
});
