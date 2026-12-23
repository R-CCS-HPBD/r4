/** The model provider behind Copilot's picker: what it lists and what it sends. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const rootDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const stub = path.join(rootDir, "test", "vscode-stub.cjs");
const outDir = mkdtempSync(path.join(os.tmpdir(), "r4-lm-provider-"));
const require = createRequire(import.meta.url);
const Module = require("node:module");
const resolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
  return request === "vscode" ? stub : resolve.call(this, request, ...rest);
};
const bundle = path.join(outDir, "lm-provider.cjs");
execFileSync(
  path.join(rootDir, "node_modules", "esbuild", "bin", "esbuild"),
  ["src/lm-provider.ts", "--bundle", "--platform=node", "--format=cjs", "--external:vscode", `--outfile=${bundle}`],
  { stdio: "inherit", cwd: rootDir },
);
const { R4LanguageModelProvider } = require(bundle);
const vscode = require(stub);
vscode.LanguageModelChatToolMode = { Auto: 1, Required: 2 };

const CATALOG = [
  { name: "seer", capabilities: { supports_vision: true } },
  {
    name: "thinker",
    capabilities: {
      supports_reasoning: true,
      reasoning_effort_levels: ["low", "high"],
      reasoning_effort_default: "low",
    },
  },
];
const STREAM = [
  { choices: [{ delta: { content: "ok" } }] },
  { choices: [], usage: { prompt_tokens: 5, completion_tokens: 1, total_tokens: 6 } },
];

/** A Gateway that records chat requests. */
function startGateway(models = ["seer", "thinker"]) {
  const chats = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      if (req.url.endsWith("/chat/completions")) {
        chats.push(JSON.parse(body));
        res.end(STREAM.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("") + "data: [DONE]\n\n");
        return;
      }
      const replies = {
        "/gw/llm/v1/models": { data: models.map((id) => ({ id, max_model_len: 40_000 })) },
        "/gw/models": { models: CATALOG },
        "/gw/endpoints": { endpoints: [] },
      };
      res.end(JSON.stringify(replies[req.url] ?? {}));
    });
  });
  return new Promise((ok) =>
    server.listen(0, "127.0.0.1", () =>
      ok({ chats, server, url: `http://127.0.0.1:${server.address().port}` }),
    ),
  );
}

const one = await startGateway();
const two = await startGateway();
after(() => {
  one.server.close();
  two.server.close();
  rmSync(outDir, { recursive: true, force: true });
});
const source = (name, gw) => ({ name, url: gw.url, token: "t", kind: "platform" });
const token = { isCancellationRequested: false, onCancellationRequested: () => ({ dispose() {} }) };
const makeProvider = (active = "one") =>
  new R4LanguageModelProvider(() => undefined, () => [source("one", one), source("two", two)], () => active);

async function ask(provider, name, options = {}, parts = [new vscode.LanguageModelTextPart("hi")]) {
  const list = await provider.provideLanguageModelChatInformation({ silent: true }, token);
  const reported = [];
  await provider.provideLanguageModelChatResponse(
    list.find((m) => m.name === name),
    [{ role: vscode.LanguageModelChatMessageRole.User, content: parts }],
    { tools: [], ...options },
    { report: (part) => reported.push(part) },
    token,
  );
  return { request: one.chats.at(-1), reported };
}

test("the thinking level picked in VS Code is sent", async () => {
  const { request } = await ask(makeProvider(), "thinker", { modelConfiguration: { reasoningEffort: "high" } });
  assert.equal(request.reasoning_effort, "high");
});

test("no level is sent when the user picked none", async () => {
  const { request } = await ask(makeProvider(), "thinker");
  assert.equal("reasoning_effort" in request, false);
});

test("a vision model gets the image itself, in one request", async () => {
  const before = one.chats.length;
  const image = new vscode.LanguageModelDataPart(Buffer.from("png"), "image/png");
  const { request } = await ask(makeProvider(), "seer", {}, [new vscode.LanguageModelTextPart("what?"), image]);
  assert.equal(one.chats.length, before + 1);
  assert.equal(request.messages[0].content[1].type, "image_url");
});

test("a picker entry kept from an earlier window still knows its traits", async () => {
  const [entry] = (await makeProvider().provideLanguageModelChatInformation({ silent: true }, token)).filter(
    (m) => m.name === "thinker",
  );
  await makeProvider().provideLanguageModelChatResponse(
    entry,
    [{ role: vscode.LanguageModelChatMessageRole.User, content: [new vscode.LanguageModelTextPart("hi")] }],
    { tools: [], modelConfiguration: { reasoningEffort: "high" } },
    { report() {} },
    token,
  );
  assert.equal(one.chats.at(-1).reasoning_effort, "high");
});

test("a model two sources serve goes to the active source", async () => {
  for (const active of ["one", "two"]) {
    const list = await makeProvider(active).provideLanguageModelChatInformation({ silent: true }, token);
    assert.deepEqual(list.map((m) => m.id).sort(), [`__r4_src:${active}:seer`, `__r4_src:${active}:thinker`]);
    assert.ok(list.every((m) => m.isUserSelectable));
  }
});

test("token usage is reported to the chat", async () => {
  const { reported } = await ask(makeProvider(), "seer");
  const part = reported.find((p) => p.mimeType === "usage");
  assert.equal(JSON.parse(Buffer.from(part.data).toString()).prompt_tokens, 5);
});
