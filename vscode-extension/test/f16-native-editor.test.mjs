// F-16: composer drafts use a native untitled editor, never a terminal editor.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks, stripTypeScriptTypes } from "node:module";
import path from "node:path";
import { beforeEach, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const rootDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const saveListeners = new Set();
const closeListeners = new Set();
const opened = [];
const shown = [];

function documentEvent(listeners) {
  return (listener) => {
    listeners.add(listener);
    return { dispose: () => listeners.delete(listener) };
  };
}

function makeDocument(options) {
  return {
    text: options.content,
    languageId: options.language,
    isUntitled: true,
    getText() { return this.text; },
  };
}

let openDocument = async (options) => makeDocument(options);
let showDocument = async (document) => ({ document });
const vscode = {
  workspace: {
    openTextDocument: async (options) => {
      const document = await openDocument(options);
      opened.push(document);
      return document;
    },
    onDidSaveTextDocument: documentEvent(saveListeners),
    onDidCloseTextDocument: documentEvent(closeListeners),
    registerTextDocumentContentProvider: () => ({ dispose() {} }),
  },
  window: {
    showTextDocument: async (document, options) => {
      shown.push({ document, options });
      return showDocument(document, options);
    },
  },
  commands: { executeCommand: async () => undefined },
  Uri: { from: (value) => value },
};
globalThis.__r4NativeEditorVscode = vscode;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "vscode") return { url: "r4-test:vscode", shortCircuit: true };
    return nextResolve(specifier, context);
  },
  load(specifier, context, nextLoad) {
    if (specifier === "r4-test:vscode") {
      return {
        format: "module",
        shortCircuit: true,
        source: "const value = globalThis.__r4NativeEditorVscode;\n"
          + "export const workspace = value.workspace;\n"
          + "export const window = value.window;\n"
          + "export const commands = value.commands;\n"
          + "export const Uri = value.Uri;",
      };
    }
    if (specifier.endsWith(".ts")) {
      return {
        format: "module",
        shortCircuit: true,
        source: stripTypeScriptTypes(readFileSync(fileURLToPath(specifier), "utf8"), { mode: "transform" }),
      };
    }
    return nextLoad(specifier, context);
  },
});

const {
  openComposerDraftEditor,
  parseComposerEditorRequest,
} = await import(pathToFileURL(path.join(rootDir, "src/bridge/editor-hooks.ts")).href);

beforeEach(() => {
  opened.length = 0;
  shown.length = 0;
  saveListeners.clear();
  closeListeners.clear();
  openDocument = async (options) => makeDocument(options);
  showDocument = async (document) => ({ document });
});

function listenerCount() {
  return saveListeners.size + closeListeners.size;
}

test("a multiline draft is seeded exactly and saved once from a non-preview editor", async () => {
  const draft = "first line\nsecond line\n\nlast line\n";
  const results = [];
  await openComposerDraftEditor(
    { requestId: 7, text: draft, sessionId: "session-1" },
    (result) => results.push(result),
  );

  assert.equal(opened.length, 1);
  assert.equal(opened[0].isUntitled, true);
  assert.equal(opened[0].languageId, "markdown");
  assert.equal(opened[0].getText(), draft);
  assert.deepEqual(shown, [{ document: opened[0], options: { preview: false } }]);
  assert.deepEqual(results, []);

  const unrelated = makeDocument({ content: "unrelated", language: "markdown" });
  saveListeners.forEach((listener) => listener(unrelated));
  closeListeners.forEach((listener) => listener(unrelated));
  assert.deepEqual(results, []);
  assert.equal(listenerCount(), 2);

  const edited = "edited first line\nnew line\n\nlast line\n";
  opened[0].text = edited;
  saveListeners.forEach((listener) => listener(opened[0]));
  assert.deepEqual(results, [{ requestId: 7, status: "saved", text: edited }]);
  assert.equal(listenerCount(), 0);

  saveListeners.forEach((listener) => listener(opened[0]));
  closeListeners.forEach((listener) => listener(opened[0]));
  assert.equal(results.length, 1);
});

test("closing without saving cancels once and ignores unrelated documents", async () => {
  const results = [];
  await openComposerDraftEditor({ requestId: 0, text: "keep this draft" }, (result) => results.push(result));
  const unrelated = makeDocument({ content: "other", language: "markdown" });
  closeListeners.forEach((listener) => listener(unrelated));
  assert.deepEqual(results, []);

  closeListeners.forEach((listener) => listener(opened[0]));
  assert.deepEqual(results, [{ requestId: 0, status: "cancelled" }]);
  assert.equal(listenerCount(), 0);
  saveListeners.forEach((listener) => listener(opened[0]));
  closeListeners.forEach((listener) => listener(opened[0]));
  assert.equal(results.length, 1);
});

test("open failure returns one error without registering listeners", async () => {
  openDocument = async () => { throw new Error("open failed"); };
  const results = [];
  await openComposerDraftEditor({ requestId: 9, text: "draft" }, (result) => results.push(result));

  assert.deepEqual(results, [{ requestId: 9, status: "error", message: "open failed" }]);
  assert.equal(shown.length, 0);
  assert.equal(listenerCount(), 0);
});

test("show failure returns one error, disposes listeners, and ignores a later close", async () => {
  let lateClose;
  showDocument = async () => {
    lateClose = [...closeListeners][0];
    throw new Error("show failed");
  };
  const results = [];
  await openComposerDraftEditor({ requestId: 10, text: "draft" }, (result) => results.push(result));

  assert.deepEqual(results, [{ requestId: 10, status: "error", message: "show failed" }]);
  assert.equal(listenerCount(), 0);
  assert.equal(typeof lateClose, "function");
  lateClose(opened[0]);
  assert.equal(results.length, 1);
});

test("the request parser rejects malformed payloads without opening an editor", () => {
  assert.deepEqual(
    parseComposerEditorRequest({ requestId: Number.MAX_SAFE_INTEGER, text: "", sessionId: "session-1" }),
    { requestId: Number.MAX_SAFE_INTEGER, text: "", sessionId: "session-1" },
  );
  const invalid = [
    undefined,
    null,
    [],
    {},
    { requestId: 1 },
    { requestId: 1, text: null },
    { text: "draft" },
    { requestId: -1, text: "draft" },
    { requestId: 1.5, text: "draft" },
    { requestId: Number.MAX_SAFE_INTEGER + 1, text: "draft" },
    { requestId: Number.POSITIVE_INFINITY, text: "draft" },
    { requestId: "1", text: "draft" },
    { requestId: 1, text: "draft", sessionId: "" },
    { requestId: 1, text: "draft", sessionId: "   " },
    { requestId: 1, text: "draft", sessionId: null },
    { requestId: 1, text: "draft", sessionId: 1 },
  ];
  for (const value of invalid) assert.equal(parseComposerEditorRequest(value), undefined);
  assert.deepEqual(parseComposerEditorRequest({ requestId: 0, text: "" }), { requestId: 0, text: "" });
  assert.equal(opened.length, 0);
  assert.equal(shown.length, 0);
});

test("the native lifecycle has no terminal, process, or environment-editor path", () => {
  const source = readFileSync(path.join(rootDir, "src/bridge/editor-hooks.ts"), "utf8");
  assert.doesNotMatch(source, /node:child_process|\bcreateTerminal\b|\bspawn(?:Sync)?\s*\(|process\.env\.(?:EDITOR|VISUAL)/);
});
