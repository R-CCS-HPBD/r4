// F-16: Ctrl+E edits the complete draft without sending or adopting stale text.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  createExternalEditorRequest,
  isExternalEditorKey,
  nextExternalEditorDraft,
  reduceExternalEditorResult,
} from "../webview-ui/src/lib/external-editor.ts";

const rootDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const draft = (text = "first line\nsecond line\n\nlast line", revision = 3) => ({
  text, sessionId: "session-a", revision,
});

test("Ctrl+E is the only external-editor key gesture", () => {
  assert.equal(isExternalEditorKey({ key: "e", ctrlKey: true, altKey: false, metaKey: false }), true);
  assert.equal(isExternalEditorKey({ key: "E", ctrlKey: true, altKey: false, metaKey: false }), true);
  assert.equal(isExternalEditorKey({ key: "e", ctrlKey: false, altKey: false, metaKey: false }), false);
  assert.equal(isExternalEditorKey({ key: "e", ctrlKey: true, altKey: true, metaKey: false }), false);
  assert.equal(isExternalEditorKey({ key: "e", ctrlKey: true, altKey: false, metaKey: true }), false);
  assert.equal(isExternalEditorKey({ key: "Enter", ctrlKey: true, altKey: false, metaKey: false }), false);
});

test("a request seeds every newline and a matching save returns full text only", () => {
  const original = draft();
  const { pending, message } = createExternalEditorRequest(17, original);
  assert.deepEqual(message, {
    type: "openExternalEditor", requestId: 17, text: original.text, sessionId: "session-a",
  });
  assert.equal(pending.revision, original.revision);

  const edited = "replacement first\nreplacement second\n\nreplacement last";
  const saved = reduceExternalEditorResult(pending, original, {
    requestId: 17, sessionId: "session-a", text: edited,
  });
  assert.deepEqual(saved, { pending: null, action: { type: "saved", text: edited } });
  assert.deepEqual(reduceExternalEditorResult(pending, original, {
    requestId: 17, sessionId: "session-a", text: "",
  }), { pending: null, action: { type: "saved", text: "" } });
  assert.equal(original.text, "first line\nsecond line\n\nlast line");
});

test("old requests, other sessions, and newer revisions cannot adopt text", () => {
  const original = draft();
  const { pending } = createExternalEditorRequest(8, original);
  const saved = { requestId: 8, sessionId: "session-a", text: "stale replacement" };

  assert.deepEqual(reduceExternalEditorResult(pending, original, { ...saved, requestId: 7 }), {
    pending, action: { type: "stale" },
  });
  assert.deepEqual(reduceExternalEditorResult(pending, original, { ...saved, sessionId: "session-b" }), {
    pending, action: { type: "stale" },
  });
  assert.deepEqual(reduceExternalEditorResult(pending, original, { ...saved, sessionId: "" }), {
    pending, action: { type: "stale" },
  });
  assert.deepEqual(reduceExternalEditorResult(pending, draft(original.text, original.revision), {
    ...saved, sessionId: undefined,
  }), { pending, action: { type: "stale" } });
  assert.deepEqual(reduceExternalEditorResult(pending, draft("newer draft", 4), saved), {
    pending: null, action: { type: "stale" },
  });
  assert.deepEqual(reduceExternalEditorResult(pending, draft(original.text, 4), saved), {
    pending: null, action: { type: "stale" },
  }, "editing back to the same text is still a newer revision");
  assert.deepEqual(reduceExternalEditorResult(pending, { ...original, sessionId: "session-b" }, saved), {
    pending, action: { type: "stale" },
  }, "the composer moved to another session");
});

test("draft revisions advance on changes but not on unchanged renders", () => {
  const initial = draft("one\ntwo", 0);
  assert.equal(nextExternalEditorDraft(initial, initial.text, initial.sessionId), initial);
  assert.deepEqual(nextExternalEditorDraft(initial, "one\ntwo\nthree", initial.sessionId), {
    ...initial, text: "one\ntwo\nthree", revision: 1,
  });
  assert.deepEqual(nextExternalEditorDraft(initial, initial.text, "session-b"), {
    ...initial, sessionId: "session-b", revision: 1,
  });
});

test("cancellation and error preserve the draft and finish only their request", () => {
  const original = draft("keep this\ntext");
  const { pending } = createExternalEditorRequest(4, original);
  assert.deepEqual(reduceExternalEditorResult(pending, original, {
    requestId: 4, sessionId: "session-a", cancelled: true,
  }), { pending: null, action: { type: "cancelled" } });
  assert.deepEqual(reduceExternalEditorResult(pending, original, {
    requestId: 4, sessionId: "session-a", error: "editor unavailable",
  }), { pending: null, action: { type: "error", message: "editor unavailable" } });
  assert.equal(original.text, "keep this\ntext");
});

test("Composer wiring posts the editor request and never submits its result", () => {
  const composer = readFileSync(path.join(rootDir, "webview-ui/src/components/Composer.tsx"), "utf8");
  const protocol = readFileSync(path.join(rootDir, "webview-ui/src/types/protocol.ts"), "utf8");
  assert.match(composer, /if \(isExternalEditorKey\(e\)\) return openExternalEditor;/);
  assert.match(composer, /createExternalEditorRequest\(\+\+externalEditorRequestSeq, draftSnapshot\.current\)/);
  assert.match(composer, /post\(request\.message\)/);
  assert.match(composer, /reduceExternalEditorResult\(editorRequest\.current, draftSnapshot\.current, event\)/);
  assert.match(composer, /setText\(result\.action\.text\)/);
  assert.match(composer, /e\.key === 'Enter' && !e\.shiftKey \? submit : null/);
  assert.match(protocol, /type: 'openExternalEditor'; requestId: number; text: string/);
  assert.match(protocol, /type: 'externalEditorResult'; requestId: number/);

  const start = composer.indexOf("function openExternalEditor");
  const end = composer.indexOf("/** The slash popup's keys", start);
  const openBody = composer.slice(start, end);
  assert.doesNotMatch(openBody, /\b(?:submit|sendMessage|setText)\s*\(/);
  const subscriptionStart = composer.indexOf("useEffect(() => subscribe");
  const subscriptionEnd = composer.indexOf("}), []);", subscriptionStart);
  const subscription = composer.slice(subscriptionStart, subscriptionEnd);
  assert.match(subscription, /setText\(result\.action\.text\)/);
  assert.doesNotMatch(subscription, /\b(?:submit|sendMessage)\s*\(/);
  const helper = readFileSync(path.join(rootDir, "webview-ui/src/lib/external-editor.ts"), "utf8");
  assert.doesNotMatch(helper, /sendMessage|submit\s*\(|spawn\s*\(|exec\s*\(|process\.env\.(?:EDITOR|VISUAL)/);
});
