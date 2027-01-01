// F-16: previous/next navigation uses only real user turns and existing rows.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  turnNavigationTarget,
  turnNavigationTargets,
} from "../webview-ui/src/lib/turn-navigation.ts";

const rootDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const entries = [
  { id: 1, kind: "msg", role: "You", turnId: "turn-a", text: "first" },
  { id: 2, kind: "msg", role: "R4 Agent", turnId: "turn-a", text: "answer" },
  { id: 3, kind: "output", turnId: "not-a-user-turn", text: "tool output" },
  { id: 4, kind: "msg", role: "You", turnId: "turn-a", text: "duplicate replay row" },
  { id: 5, kind: "msg", role: "You", turnId: "turn-b", text: "second" },
  { id: 6, kind: "event", turnId: "notice-turn", text: "notice" },
  { id: 7, kind: "msg", role: "R4 Agent", turnId: "turn-b", text: "answer" },
  { id: 8, kind: "msg", role: "You", turnId: "turn-c", text: "third" },
];

test("turn navigation targets only real user turns", () => {
  assert.deepEqual(turnNavigationTarget(entries, "turn-b", "previous"), { id: 1, turnId: "turn-a" });
  assert.deepEqual(turnNavigationTarget(entries, "turn-b", "next"), { id: 8, turnId: "turn-c" });
  assert.deepEqual(turnNavigationTargets(entries, "turn-b").current, { id: 5, turnId: "turn-b" });

  assert.equal(turnNavigationTarget(entries, "turn-a", "previous"), null);
  assert.deepEqual(turnNavigationTarget(entries, "turn-a", "next"), { id: 5, turnId: "turn-b" });
  assert.deepEqual(turnNavigationTarget(entries, "turn-c", "previous"), { id: 5, turnId: "turn-b" });
  assert.equal(turnNavigationTarget(entries, "turn-c", "next"), null);

  assert.deepEqual(turnNavigationTargets([], undefined), { current: null, previous: null, next: null });
  assert.deepEqual(
    turnNavigationTargets([{ id: 9, kind: "msg", role: "You", text: "no id" }], undefined),
    { current: null, previous: null, next: null },
  );
  assert.equal(turnNavigationTarget(entries, undefined, "next"), null, "the initial position is the latest turn");
  assert.deepEqual(turnNavigationTarget(entries, undefined, "previous"), { id: 5, turnId: "turn-b" });
});

test("the transcript wires bounded controls to existing anchors and records parity", () => {
  const transcript = readFileSync(path.join(rootDir, "webview-ui/src/components/Transcript.tsx"), "utf8");
  assert.match(transcript, /turnNavigationTargets/);
  assert.match(transcript, /aria-label="Previous turn"/);
  assert.match(transcript, /aria-label="Next turn"/);
  assert.match(transcript, /disabled=\{!targets\.previous\}/);
  assert.match(transcript, /disabled=\{!targets\.next\}/);
  assert.match(transcript, /data-own-row/);
  assert.match(transcript, /scrollIntoView/);

  const parity = JSON.parse(readFileSync(path.join(rootDir, "parity/console-parity.json"), "utf8"));
  const row = parity.rows.find((candidate) => candidate.id === "interaction:session-turn-navigation");
  assert.ok(row);
  assert.equal(row.status, "done");
  const evidence = `${row.evidence} ${row.note}`;
  assert.ok(evidence.includes("webview-ui/src/lib/turn-navigation.ts"));
  assert.ok(evidence.includes("webview-ui/src/components/Transcript.tsx"));
  assert.ok(evidence.includes("test/f16-turn-navigation.test.mjs"));
  assert.ok(!/turn navigation is missing/i.test(evidence));
});
