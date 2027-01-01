// Inline cards of the bridge backend through the real store (ADR-103 VP-2).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const rootDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const outDir = mkdtempSync(path.join(os.tmpdir(), "r4-store-asks-"));
const bundlePath = path.join(outDir, "store.cjs");
execFileSync(
  path.join(rootDir, "node_modules", "esbuild", "bin", "esbuild"),
  ["webview-ui/src/state/store.tsx", "--bundle", "--platform=node", "--format=cjs", "--loader:.tsx=tsx", `--outfile=${bundlePath}`],
  { stdio: "inherit", cwd: rootDir },
);
const { applyEventForTest, initialStateForTest } = createRequire(import.meta.url)(bundlePath);
rmSync(outDir, { recursive: true, force: true });

const SID = "s-1";
const drive = (events) => events.reduce((state, event) => applyEventForTest(state, event), initialStateForTest());
const approval = (id, extra = {}) => ({
  type: "approvalRequest", sessionId: SID, id, tool: "file_edit", description: "edit", fenced: false, options: ["once", "reject"], ...extra,
});

test("approval cards queue per session and close one by one", () => {
  const state = drive([approval(1), approval(2, { diff: "-a\n+b" }), approval(1, { description: "again" })]);
  assert.deepEqual(state.asks.approvals[SID].map((a) => [a.id, a.description]), [[2, "edit"], [1, "again"]], "a repeated id replaces its card");
  assert.equal(state.asks.approvals[SID][0].diff, "-a\n+b");
  const after = applyEventForTest(state, { type: "approvalResolved", sessionId: SID, id: 2, decision: "once" });
  assert.deepEqual(after.asks.approvals[SID].map((a) => a.id), [1]);
});

test("question cards open and close", () => {
  const state = drive([{ type: "askUserRequest", sessionId: SID, id: "q", question: "Which?", options: ["a"] }]);
  assert.deepEqual(state.asks.questions[SID], [{ id: "q", question: "Which?", options: ["a"] }]);
  assert.deepEqual(applyEventForTest(state, { type: "askUserResolved", sessionId: SID, id: "q" }).asks.questions[SID], []);
});

test("the plan question closes on the next message even though the stream group claims that event", () => {
  const state = drive([{ type: "planConfirm", sessionId: SID, request: "refactor" }]);
  assert.deepEqual(state.asks.planConfirm[SID], { request: "refactor", plan: "" });
  const next = applyEventForTest(state, { type: "userMessage", sessionId: SID, text: "go" });
  assert.equal(SID in next.asks.planConfirm, false);
  assert.ok((next.transcripts[SID] ?? []).length > 0, "the stream group still recorded the message");
});

test("restoreDraft counts up so the composer sees each one", () => {
  const state = drive([
    { type: "restoreDraft", sessionId: SID, text: "hello" },
    { type: "restoreDraft", sessionId: SID, text: "hello" },
  ]);
  assert.deepEqual(state.asks.restoreDraft, { sessionId: SID, text: "hello", seq: 2, force: false });
});

test("events that are not asks leave the slice untouched", () => {
  const start = initialStateForTest();
  const next = applyEventForTest(start, { type: "status", status: "ready" });
  assert.equal(next.asks, start.asks);
});

// Review 2026-12-30, D3 (vscode-acp-rubric-01, vscode-bridge-rubric-08).
test("a draft handed back without a session is kept for whatever view is open", () => {
  const state = drive([{ type: "restoreDraft", text: "my first question" }]);
  assert.deepEqual(state.asks.restoreDraft, { text: "my first question", seq: 1, force: false });
});

test("a session that replaces a lost one keeps the earlier conversation and hands the prompt back", () => {
  const before = drive([
    { type: "sessionSelected", session: { id: "fx-22310-old", name: "Old" }, fresh: true, messages: [] },
    { type: "userMessage", sessionId: "fx-22310-old", text: "first question" },
    { type: "turnOpened", sessionId: "fx-22310-old", turnId: "t-1" },
    { type: "assistantComplete", sessionId: "fx-22310-old", text: "first answer" },
    { type: "userMessage", sessionId: "fx-22310-old", text: "second question in flight" },
    { type: "assistantDelta", sessionId: "fx-22310-old", text: "partial rep" },
    { type: "error", sessionId: "fx-22310-old", message: "bridge exited" },
  ]);
  const after = applyEventForTest(before, {
    type: "sessionSelected",
    session: { id: "new-1", name: "New" },
    fresh: true,
    messages: [],
    replaced: { from: "fx-22310-old", lostPrompt: "second question in flight" },
  });
  assert.equal(after.currentId, "new-1");
  const rows = after.transcripts["new-1"];
  const texts = rows.map((row) => row.text);
  assert.match(texts[0], /^Earlier conversation \(session fx-22310\)/);
  assert.deepEqual(texts.slice(1, 4), ["first question", "first answer", "second question in flight"]);
  assert.match(texts[4], /^partial rep[^]*interrupted/, "the cut reply stays, marked");
  assert.equal(texts[5], "bridge exited", "what happened stays under it");
  assert.match(texts.at(-1), /could not reopen session fx-22310\. This is a new session: the agent does not remember the conversation above\. Your last message was not answered: it is back in the composer/);
  assert.equal(rows.some((row) => row.turnId), false, "the kept rows cannot be edited, forked or saved");
  assert.equal("new-1" in after.streaming, false);
  assert.deepEqual(after.asks.restoreDraft, { sessionId: "new-1", text: "second question in flight", seq: 1, force: false });
});

// Repair round 1: a second restart keeps one heading and one closing line.
test("a second replacement does not nest the first one's heading or keep its closing line", () => {
  const first = drive([
    { type: "sessionSelected", session: { id: "aaaaaaaa-1", name: "A" }, fresh: true, messages: [] },
    { type: "userMessage", sessionId: "aaaaaaaa-1", text: "question one" },
    { type: "assistantComplete", sessionId: "aaaaaaaa-1", text: "answer one" },
    { type: "userMessage", sessionId: "aaaaaaaa-1", text: "question two" },
    { type: "sessionSelected", session: { id: "bbbbbbbb-2", name: "B" }, fresh: true, messages: [], replaced: { from: "aaaaaaaa-1", lostPrompt: "question two" } },
    { type: "userMessage", sessionId: "bbbbbbbb-2", text: "question three" },
    { type: "assistantComplete", sessionId: "bbbbbbbb-2", text: "answer three" },
  ]);
  const second = applyEventForTest(first, {
    type: "sessionSelected",
    session: { id: "cccccccc-3", name: "C" },
    fresh: true,
    messages: [],
    replaced: { from: "bbbbbbbb-2" },
  });
  const texts = second.transcripts["cccccccc-3"].map((row) => row.text);
  assert.deepEqual(texts.slice(1, -1), ["question one", "answer one", "question two", "question three", "answer three"]);
  assert.match(texts[0], /^Earlier conversations \(before R4 restarted\), kept to read$/);
  assert.match(texts.at(-1), /could not reopen session bbbbbbbb\. This is a new session/);
  assert.equal(texts.filter((text) => /kept to read/.test(text)).length, 1, "one heading");
  assert.equal(texts.filter((text) => /could not reopen/.test(text)).length, 1, "one closing line");
  assert.equal(texts.some((text) => /back in the composer/.test(text)), false, "the first restart's stale advice is gone");
});

test("a replaced session with nothing to keep still says what happened; a plain fresh one stays empty", () => {
  const replaced = drive([
    { type: "sessionSelected", session: { id: "new-1", name: "New" }, fresh: true, messages: [], replaced: { from: "gone-1234-5678" } },
  ]);
  assert.equal(replaced.transcripts["new-1"].length, 1);
  assert.match(replaced.transcripts["new-1"][0].text, /could not reopen session gone-123\. This is a new session/);
  assert.equal(replaced.asks.restoreDraft, undefined);
  const fresh = drive([{ type: "sessionSelected", session: { id: "new-2", name: "New" }, fresh: true, messages: [] }]);
  assert.deepEqual(fresh.transcripts["new-2"], []);
});
