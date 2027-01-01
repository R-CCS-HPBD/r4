import assert from "node:assert/strict";
import { test } from "node:test";
import { canSubmit } from "../webview-ui/src/lib/composer-submit.ts";

test("a disconnected composer keeps a draft out of the dead bridge until ready", () => {
  const draft = "preserve this draft";
  assert.equal(canSubmit(draft, false, true, "disconnected"), false);
  assert.equal(canSubmit(draft, true, true, "disconnected"), false, "a dead bridge cannot queue a turn");
  assert.equal(canSubmit(draft, false, true, "connecting"), false);
  assert.equal(canSubmit(draft, false, true, "ready"), true);
});

test("the ready guard retains empty, running, queueing, and slash-command rules", () => {
  assert.equal(canSubmit("", false, true, "ready"), false);
  assert.equal(canSubmit("hello", false, false, "ready"), true);
  assert.equal(canSubmit("/help", false, true, "ready"), true, "local slash handling stays available");
  assert.equal(canSubmit("hello", true, true, "ready"), true, "the bridge queues a message");
  assert.equal(canSubmit("hello", true, false, "ready"), false, "ACP does not queue");
  assert.equal(canSubmit("/help", true, true, "ready"), false, "ordinary slash commands wait");
  assert.equal(canSubmit("/stop", true, true, "ready"), true);
  assert.equal(canSubmit("/btw side question", true, true, "ready"), true);
  assert.equal(canSubmit("/stop", true, false, "ready"), false);
});
