/** The @r4 participant: tables, /stats, and which model a turn uses. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const rootDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const stub = path.join(rootDir, "test", "vscode-stub.cjs");
const outDir = mkdtempSync(path.join(os.tmpdir(), "r4-participant-"));
process.on("exit", () => rmSync(outDir, { recursive: true, force: true }));
const require = createRequire(import.meta.url);
const Module = require("node:module");
const resolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
  return request === "vscode" ? stub : resolve.call(this, request, ...rest);
};
const bundle = path.join(outDir, "chat-participant.cjs");
execFileSync(
  path.join(rootDir, "node_modules", "esbuild", "bin", "esbuild"),
  ["src/chat-participant.ts", "--bundle", "--platform=node", "--format=cjs", "--external:vscode", `--outfile=${bundle}`],
  { stdio: "inherit", cwd: rootDir },
);
const vscode = require(stub);
let handler;
vscode.chat = {
  createChatParticipant: (_id, fn) => {
    handler = fn;
    return { dispose() {} };
  },
};
vscode.Uri = { joinPath: (...parts) => parts.join("/") };
vscode.ChatRequestTurn = class {};
vscode.ChatResponseMarkdownPart = class {};
vscode.MarkdownString = class {
  constructor(value) {
    this.value = value;
  }
};
vscode.window.visibleTextEditors = [];
const { R4ChatParticipant, markdownTable, statsText } = require(bundle);

function fakeClient(label, asked) {
  return {
    isPublic: () => false,
    listEndpoints: async () => [{ job_id: "e1", model: "ready-model", status: "ready" }],
    listJobs: async () => [{ id: "j1", type: "build", status: "running" }],
    listMCPTools: async () => [],
    chatCompletionStream: async function* (req) {
      asked.push([label, req.model]);
      yield { content: "the answer" };
    },
  };
}

async function say(request) {
  const asked = [];
  const out = [];
  new R4ChatParticipant(
    () => fakeClient("active", asked),
    "ext",
    (id) => ({ client: fakeClient("picked", asked), modelId: id.split(":").pop() }),
  );
  await handler(
    { prompt: "hello", ...request },
    { history: [] },
    { markdown: (t) => out.push(t.value ?? t), progress() {}, button() {}, thinkingProgress() {} },
    { isCancellationRequested: false, onCancellationRequested: () => ({ dispose() {} }) },
  );
  return { asked, text: out.join("") };
}

test("tables are real markdown rows", async () => {
  assert.equal(markdownTable(["A", "B"], [["x|y", undefined]]), "| A | B |\n| --- | --- |\n| x\\|y | \u2014 |\n");
  for (const [command, row] of [["endpoints", "| e1 | ready-model | ready |\n"], ["jobs", "| j1 | running | build |\n"]]) {
    const { text } = await say({ command });
    assert.ok(text.includes(row), text);
    assert.equal(text.includes("\\n"), false);
  }
});

test("a turn uses the R4 model picked in VS Code, on that model's source", async () => {
  const { asked, text } = await say({ model: { vendor: "r4", id: "__r4_src:two:glm" } });
  assert.deepEqual(asked, [["picked", "glm"]]);
  assert.ok(text.includes("the answer"));
});

test("with another vendor's model picked, the first ready endpoint answers", async () => {
  const { asked } = await say({ model: { vendor: "copilot", id: "gpt" } });
  assert.deepEqual(asked, [["active", "ready-model"]]);
});

test("/stats gives numbers", async () => {
  const text = statsText([{ role: "user", content: "x".repeat(400) }], { name: "m", maxInputTokens: 1000 });
  assert.match(text, /Estimated tokens: 100/);
  assert.match(text, /10\.0% used/);
  assert.match((await say({ command: "stats" })).text, /Messages: 0/);
});
