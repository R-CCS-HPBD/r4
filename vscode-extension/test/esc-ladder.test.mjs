// The composer's Esc ladder (review 2026-12-30, D5, vscode-bridge-rubric-11):
// Esc Esc never sends /rewind; it offers it, and only Enter there rewinds.
import assert from "node:assert/strict";
import { test } from "node:test";
import { bundleWebviewModule } from "./webview-lib-bundle.mjs";

const { escStep, rewindOfferKey, ESC_DOUBLE_MS } = bundleWebviewModule("webview-ui/src/lib/esc-ladder.ts");

const idle = { running: false, empty: true, canRewind: true, armedAt: 0, now: 1_000 };

test("one Esc on an empty composer only arms; a second one in the window offers a rewind", () => {
  const first = escStep(idle);
  assert.deepEqual(first, { action: "arm", armedAt: 1_000 });
  const second = escStep({ ...idle, armedAt: first.armedAt, now: 1_150 });
  assert.deepEqual(second, { action: "offer-rewind", armedAt: 0 });
});

test("no path of the ladder returns an action that rewinds by itself", () => {
  const seen = new Set();
  for (const running of [true, false]) for (const empty of [true, false]) for (const canRewind of [true, false]) {
    for (const armedAt of [0, 900]) seen.add(escStep({ running, empty, canRewind, armedAt, now: 1_000 }).action);
  }
  assert.deepEqual([...seen].sort(), ["arm", "none", "offer-rewind", "stop"]);
});

test("a slow second Esc arms again; text, a running reply or no bridge change the ladder", () => {
  assert.equal(escStep({ ...idle, armedAt: 1_000, now: 1_000 + ESC_DOUBLE_MS + 1 }).action, "arm");
  assert.equal(escStep({ ...idle, empty: false, armedAt: 900 }).action, "none");
  assert.equal(escStep({ ...idle, canRewind: false, armedAt: 900 }).action, "none");
  assert.equal(escStep({ ...idle, running: true, armedAt: 900 }).action, "stop");
});

test("while the rewind question shows, only Enter rewinds", () => {
  assert.equal(rewindOfferKey("Enter"), "rewind");
  assert.equal(rewindOfferKey("Enter", true), "dismiss");
  assert.equal(rewindOfferKey("Escape"), "cancel");
  for (const key of ["a", " ", "Tab", "y", "ArrowUp"]) assert.equal(rewindOfferKey(key), "dismiss", key);
});
