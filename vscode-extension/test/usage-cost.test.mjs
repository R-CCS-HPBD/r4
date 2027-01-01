// Native /usage cards render only the server's optional USD estimates.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks, stripTypeScriptTypes } from "node:module";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const rootDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith(".") && !path.extname(specifier)) {
      try {
        return nextResolve(`${specifier}.ts`, context);
      } catch {
        // The package's own resolver handles other extensionless imports.
      }
    }
    return nextResolve(specifier, context);
  },
  load(specifier, context, nextLoad) {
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

const { ChatVerbs } = await import(pathToFileURL(
  path.join(rootDir, "src/bridge/chat-verbs.ts"),
).href);

function usageHost(rows) {
  const output = [];
  const calls = [];
  const verbs = new ChatVerbs({
    request: async (method, params, timeout) => {
      calls.push({ method, params, timeout });
      return { user_id: "user-a", group_by: "model", rows };
    },
    post() {},
    sessionId() { return "session-a"; },
    output(command, lines) { output.push({ command, lines }); },
    isRemote() { return false; },
    adoptState() {},
  });
  return { calls, output, verbs };
}

test("/usage appends priced estimates and preserves unpriced token rows", async () => {
  const { calls, output, verbs } = usageHost([
    {
      model: "priced-model",
      request_count: 2,
      total_prompt_tokens: 30,
      total_completion_tokens: 12,
      total_tokens: 42,
      estimated_cost_usd: 0.0123456,
      cost_breakdown: { total_cost: 0.0123456 },
    },
    {
      model: "unpriced-model",
      request_count: 1,
      total_prompt_tokens: 10,
      total_completion_tokens: 20,
      total_tokens: 30,
    },
    {
      model: "old-server-model",
      request_count: 1,
      total_prompt_tokens: 1,
      total_completion_tokens: 2,
      total_tokens: 3,
      estimated_cost_usd: "not-numeric",
    },
  ]);

  await verbs.usage();

  assert.deepEqual(calls, [{ method: "usage.me", params: {}, timeout: 15_000 }]);
  assert.deepEqual(output, [{
    command: "/usage",
    lines: [{
      kind: "info",
      text: "usage — user-a (model):\n" +
        "  priced-model · requests 2 · prompt 30 · completion 12 · total 42 · est. cost $0.012346\n" +
        "  unpriced-model · requests 1 · prompt 10 · completion 20 · total 30\n" +
        "  old-server-model · requests 1 · prompt 1 · completion 2 · total 3",
    }],
  }]);
});
