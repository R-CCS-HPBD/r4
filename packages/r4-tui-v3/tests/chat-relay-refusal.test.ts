/**
 * D-37/C-6b: an R4 route refusal is an actionable answer, not an offline
 * prompt for a generated demo reply. The interpreter is a hermetic Bun shim
 * which speaks the same -c/stdin/stdout protocol as the real Python client.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { R4CliDataSource } from "../src/adapters/r4-cli";
import type { ChatStreamChunk } from "../src/adapters/types";
import { actions, resetWorkspace, setWorkspace, workspace } from "../src/stores";
import { setDemoMode } from "../src/lib/console-mode";
import { stopBackendPoller } from "../src/hooks/useBackend";
import { stopKnowledgePoller } from "../src/hooks/useKnowledge";
import { resetResolvedPythonCache } from "../src/lib/resolve-python";

const REFUSAL =
  "Public inference route 'bedrock' refused: the provider key must be sealed on the server. " +
  "Seal it with `r4 source push bedrock`, then retry.";

const FAKE_INTERPRETER = `#!${process.execPath}
const mode = process.env.FAKE_R4_CHAT_MODE;
const refusal = ${JSON.stringify(REFUSAL)};
const script = process.argv[3] ?? "";
if (script.includes("client.chat_stream")) {
  if (mode === "success") {
    process.stdout.write(JSON.stringify({ delta: "live " }) + "\\n");
    process.stdout.write(JSON.stringify({ delta: "answer" }) + "\\n");
    process.stdout.write(JSON.stringify({ done: true }) + "\\n");
  } else if (mode === "partial") {
    process.stdout.write(JSON.stringify({ delta: "partial answer" }) + "\\n");
    process.stdout.write(JSON.stringify({ error: refusal }) + "\\n");
    process.exit(1);
  } else if (mode === "unavailable") {
    process.stdout.write(JSON.stringify({ error: "empty stream" }) + "\\n");
    process.exit(1);
  } else {
    process.stdout.write(JSON.stringify({ error: refusal }) + "\\n");
    process.exit(1);
  }
} else if (script.includes("client.chat")) {
  if (mode === "success") process.stdout.write("live answer");
  else if (mode === "unavailable") {
    process.stderr.write("No module named 'r4'\\n");
    process.exit(1);
  }
  else {
    process.stderr.write("R4 client chat failed: " + refusal + "\\n");
    process.exit(1);
  }
} else {
  process.stderr.write("unexpected adapter script\\n");
  process.exit(2);
}
`;

let fakeDir = "";
const savedPython = process.env.R4_TUI_PYTHON;
const savedMode = process.env.FAKE_R4_CHAT_MODE;

beforeAll(() => {
  fakeDir = mkdtempSync(join(tmpdir(), "r4-chat-relay-refusal-"));
  const python = join(fakeDir, "python");
  writeFileSync(python, FAKE_INTERPRETER);
  chmodSync(python, 0o755);
  process.env.R4_TUI_PYTHON = python;
  resetResolvedPythonCache();
});

beforeEach(() => {
  process.env.FAKE_R4_CHAT_MODE = "refusal";
  resetResolvedPythonCache();
});

afterAll(() => {
  if (savedPython === undefined) delete process.env.R4_TUI_PYTHON;
  else process.env.R4_TUI_PYTHON = savedPython;
  if (savedMode === undefined) delete process.env.FAKE_R4_CHAT_MODE;
  else process.env.FAKE_R4_CHAT_MODE = savedMode;
  resetResolvedPythonCache();
  rmSync(fakeDir, { recursive: true, force: true });
});

async function collect(stream: AsyncGenerator<ChatStreamChunk>, chunks: ChatStreamChunk[]): Promise<void> {
  for await (const chunk of stream) chunks.push(chunk);
}

describe("R4 CLI relay refusals", () => {
  it("returns non-streaming chat with the refusal instead of a local reply", async () => {
    const source = new R4CliDataSource();
    await expect(source.chat("hello", [], "bedrock")).resolves.toContain(REFUSAL);
  });

  it("surfaces a refusal before the first stream delta as an error outcome", async () => {
    const source = new R4CliDataSource();
    const chunks: ChatStreamChunk[] = [];
    await collect(source.chatStream("hello", [], "bedrock"), chunks);
    expect(chunks).toEqual([
      { model: "bedrock" },
      { delta: REFUSAL, model: "offline", fallback: true },
      { done: true },
    ]);
  });

  it("keeps partial deltas and reports a later refusal as incomplete", async () => {
    process.env.FAKE_R4_CHAT_MODE = "partial";
    const source = new R4CliDataSource();
    const chunks: ChatStreamChunk[] = [];
    await collect(source.chatStream("hello", [], "bedrock"), chunks);
    expect(chunks).toEqual([
      { model: "bedrock" },
      { delta: "partial answer" },
      { roundBreak: true },
      { delta: REFUSAL, model: "offline", fallback: true },
      { done: true },
    ]);
  });

  it("retains successful non-streaming and delta/done stream behavior", async () => {
    process.env.FAKE_R4_CHAT_MODE = "success";
    const source = new R4CliDataSource();
    await expect(source.chat("hello", [], "bedrock")).resolves.toBe("live answer");

    const chunks: ChatStreamChunk[] = [];
    await collect(source.chatStream("hello", [], "bedrock"), chunks);
    expect(chunks).toEqual([
      { model: "bedrock" },
      { delta: "live " },
      { delta: "answer" },
      { done: true },
    ]);
  });

  it("keeps fallback for an unavailable local interpreter or empty stream", async () => {
    process.env.FAKE_R4_CHAT_MODE = "unavailable";
    const source = new R4CliDataSource();
    await expect(source.chat("hello", [], "bedrock")).resolves.toMatch(/^\[Offline\]/);

    const chunks: ChatStreamChunk[] = [];
    await collect(source.chatStream("hello", [], "bedrock"), chunks);
    expect(chunks.at(-1)).toEqual({ done: true });
    expect(chunks.some((chunk) => chunk.fallback)).toBe(true);
    expect(chunks.map((chunk) => chunk.delta ?? "").join("")).not.toContain(REFUSAL);
  });
});

describe("TUI relay refusal consumer", () => {
  beforeEach(() => {
    stopBackendPoller();
    stopKnowledgePoller();
    setDemoMode(false);
    resetWorkspace();
  });

  afterEach(() => {
    setWorkspace("chatBackend", null);
    resetWorkspace();
  });

  it("closes a partial row and keeps the complete refusal visible", async () => {
    process.env.FAKE_R4_CHAT_MODE = "partial";
    actions.setChatBackend(new R4CliDataSource());
    actions.sendChatMessage("hello");

    const deadline = Date.now() + 2000;
    while (workspace.chatStreaming && Date.now() < deadline) await Bun.sleep(10);
    expect(workspace.chatStreaming).toBe(false);

    const partial = workspace.chatMessages.find((message) => message.content === "partial answer");
    const refusal = workspace.chatMessages.find((message) => message.content.includes(REFUSAL));
    expect(partial?.streaming).toBe(false);
    expect(refusal?.content).toContain("Seal it with `r4 source push bedrock`, then retry.");
    expect(refusal?.content).not.toContain("[Chat unavailable]");
    expect(refusal?.fallback).toBe(true);
  });
});
