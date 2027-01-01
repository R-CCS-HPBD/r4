// Execution trace reads use the console's row formatter and the existing
// bridge RPC, without requiring the VS Code host bundle or esbuild.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

// ops-verbs.ts is bundled by esbuild in the full extension tests. Resolve its
// extensionless imports here so this focused test stays dependency-free.
registerHooks({
  resolve(specifier, context, nextResolve) {
    const extensionless = specifier === "../../../packages/r4-tui-v3/src/lib/ops-text"
      || specifier === "../../../r4-console-core/src/render/safe";
    const resolved = extensionless ? `${specifier}.ts` : specifier;
    return nextResolve(resolved, context);
  },
});

const {
  TRACES_USAGE,
  tracesExecutionText,
  tracesRowLine,
} = await import("../../packages/r4-tui-v3/src/lib/ops-text.ts");
const { OpsVerbs } = await import("../src/bridge/ops-verbs.ts");

function host(result) {
  const requests = [];
  const outputs = [];
  const verbs = new OpsVerbs({
    async request(method, params, timeoutMs) {
      requests.push({ method, params, timeoutMs });
      return typeof result === "function" ? result() : result;
    },
    output(command, lines) {
      outputs.push({ command, lines });
    },
  });
  return { requests, outputs, verbs };
}

test("execution trace text renders every row with the console formatter", () => {
  const payload = {
    traces: [
      {
        trace_id: "trace-prepare",
        step_name: "prepare",
        status: "succeeded",
        started_at: "2026-01-02T03:04:05.000Z",
        ended_at: "2026-01-02T03:04:06.250Z",
      },
      { trace_id: "trace-solve", step_name: "solve", status: "running" },
    ],
  };
  assert.equal(
    tracesExecutionText("exec-42", payload),
    "traces for execution exec-42 (2):\n" +
      "  trace-prepare · succeeded · prepare · 2026-01-02T03:04:05 · 2026-01-02T03:04:06\n" +
      "  trace-solve · running · solve",
  );
});

test("execution trace text has an explicit empty state and safe malformed rows", () => {
  assert.equal(tracesExecutionText("exec-empty", { traces: [] }), "traces — none for execution exec-empty");
  assert.equal(tracesExecutionText("exec-missing", {}), "traces — none for execution exec-missing");

  const malformed = { trace_id: 7, step_name: "broken", status: null, started_at: false };
  assert.equal(
    tracesExecutionText("exec-malformed", { traces: [malformed] }),
    `traces for execution exec-malformed (1):\n${tracesRowLine(malformed)}`,
  );
  assert.equal(tracesRowLine(malformed), "  ? · broken");
});

test("/traces execution requests only execution_id and renders the reply", async () => {
  const { requests, outputs, verbs } = host({ traces: [{ trace_id: "trace-1", step_name: "solve", status: "succeeded" }] });
  await verbs.traces("execution exec-42");

  assert.deepEqual(requests, [
    { method: "traces.execution", params: { execution_id: "exec-42" }, timeoutMs: 15_000 },
  ]);
  assert.deepEqual(outputs, [
    {
      command: "/traces execution exec-42",
      lines: [{ kind: "info", text: "traces for execution exec-42 (1):\n  trace-1 · succeeded · solve" }],
    },
  ]);
});

test("/traces execution keeps usage, error cards, and existing lookups", async () => {
  assert.equal(TRACES_USAGE, "usage: /traces [get <trace-id>|execution <execution-id>|<job-id>]");

  const missing = host({});
  await missing.verbs.traces("execution");
  assert.deepEqual(missing.requests, []);
  assert.deepEqual(missing.outputs[0].lines, [{ kind: "error", text: "usage: /traces execution <execution-id>" }]);

  const failed = host(() => {
    throw new Error("bridge unavailable");
  });
  await failed.verbs.traces("execution exec-42");
  assert.deepEqual(failed.outputs[0].lines, [{ kind: "error", text: "traces: bridge unavailable" }]);

  const existing = host({ traces: [] });
  await existing.verbs.traces("get trace-7");
  await existing.verbs.traces("job-9");
  assert.deepEqual(existing.requests.map(({ method, params }) => ({ method, params })), [
    { method: "traces.get", params: { trace_id: "trace-7" } },
    { method: "traces.job", params: { job_id: "job-9" } },
  ]);
});
