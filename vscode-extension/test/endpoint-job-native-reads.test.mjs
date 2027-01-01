// Native endpoint and job reads use companion RPCs, not agent turns.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { registerHooks, stripTypeScriptTypes } from "node:module";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const rootDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith(".") && (!path.extname(specifier) || specifier.endsWith(".gen"))) {
      try {
        return nextResolve(`${specifier}.ts`, context);
      } catch {
        // The package's own resolver handles the other extensionless imports.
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

const { BridgeAgentHost } = await import(pathToFileURL(path.join(rootDir, "src/bridge/bridge-agent-host.ts")).href);
const SESSION = { id: "session-test", name: "Session", created_at: 1, updated_at: 1 };
const DASHBOARD = {
  dashboard: {
    endpoints: [{ id: "ep-1", model: "model-a", status: "ready", backend: "local", location: "local" }],
    jobs: [{ id: "job-1", type: "workflow", status: "running", attempts: 2 }],
  },
};

function makeHost(overrides = {}) {
  const requests = [];
  const posts = [];
  const bridge = new EventEmitter();
  bridge.sessionId = "session-test";
  bridge.initResult = { session: SESSION };
  bridge.ensureStarted = async () => {};
  const replies = {
    get_config: { session_id: "session-test" },
    list_sessions: { sessions: [] },
    list_models: { models: [], current: "" },
    list_slash_commands: { commands: [] },
    list_skills: { skills: [] },
    list_mcp_servers: { servers: [] },
    get_session_changes: { changes: [] },
    get_backend_dashboard: DASHBOARD,
    dispatch_slash_command: { handled: true, output: [{ kind: "info", text: "backend response" }], state: { session: SESSION } },
    ...overrides,
  };
  bridge.request = async (method, params = {}, timeoutMs) => {
    requests.push({ method, params, timeoutMs });
    const reply = replies[method];
    if (reply instanceof Error) throw reply;
    return typeof reply === "function" ? reply(params) : reply ?? {};
  };
  const host = new BridgeAgentHost(bridge, (message) => posts.push(message));
  return {
    host,
    posts,
    requests,
    async initialize() {
      await host.initialize();
      posts.length = 0;
      requests.length = 0;
    },
    calls(method) {
      return requests.filter((request) => request.method === method);
    },
    card() {
      return posts.filter((message) => message.type === "slashOutput").at(-1);
    },
    assertNoAgentTurn() {
      assert.equal(this.calls("dispatch_slash_command").length, 0);
      assert.equal(this.calls("send_message").length, 0);
      assert.equal(this.calls("confirm_plan").length, 0);
      assert.equal(posts.some((message) => message.type === "sessionState" && message.state === "running"), false);
    },
  };
}

test("/endpoint and /endpoint list render the dashboard summary natively", async () => {
  const ctx = makeHost();
  await ctx.initialize();
  for (const command of ["/endpoint", "/endpoint list"]) {
    await ctx.host.send(command);
    assert.deepEqual(ctx.card(), {
      type: "slashOutput",
      sessionId: "session-test",
      command,
      lines: [{ kind: "info", text: "endpoints (1) — /endpoint down <id>:\n  ep-1 · model-a · ready · local · local" }],
    });
    ctx.assertNoAgentTurn();
  }
  assert.equal(ctx.calls("get_backend_dashboard").length, 2);
});

test("/job and /job list render the dashboard summary natively", async () => {
  const ctx = makeHost();
  await ctx.initialize();
  for (const command of ["/job", "/job list"]) {
    await ctx.host.send(command);
    assert.deepEqual(ctx.card().lines, [{ kind: "info", text: "jobs (1) — /job describe|cancel|retry <id>:\n  job-1 · workflow · running · ×2" }]);
    ctx.assertNoAgentTurn();
  }
  assert.equal(ctx.calls("get_backend_dashboard").length, 2);
});

test("job detail aliases call get_job once and render a local row", async () => {
  const ctx = makeHost({
    get_job: {
      job: {
        id: "local-1",
        session_id: "s-1",
        pid: 42,
        status: "completed",
        started_at: "2026-01-01T00:00:00Z",
        ended_at: "2026-01-01T00:01:00Z",
        log_path: "/tmp/local-1.log",
        task_description: "train the model",
      },
    },
  });
  await ctx.initialize();
  for (const verb of ["show", "status", "describe", "get"]) {
    await ctx.host.send(`/job ${verb} local-1`);
    const text = ctx.card().lines[0].text;
    assert.match(text, /local-1/);
    assert.match(text, /completed/);
    assert.match(text, /train the model/);
    assert.match(text, /s-1/);
    assert.match(text, /42/);
    assert.match(text, /local-1\.log/);
    assert.equal(ctx.card().lines[0].kind, "info");
    ctx.assertNoAgentTurn();
  }
  assert.deepEqual(ctx.calls("get_job").map((call) => call.params), [
    { job_id: "local-1" },
    { job_id: "local-1" },
    { job_id: "local-1" },
    { job_id: "local-1" },
  ]);
});

test("a bare job id and durable detail render attempts without an agent turn", async () => {
  const ctx = makeHost({
    get_job: {
      job: {
        id: "durable-1",
        job_id: "durable-1",
        state: "running",
        status: "running",
        job_type: "workflow",
        project_id: "project-1",
        attempts: [{ attempt_id: "attempt-1", attempt_no: 1, status: "failed", backend: "slurm", started_at: "start", ended_at: "end", detail: "oom" }],
      },
    },
  });
  await ctx.initialize();
  await ctx.host.send("/job durable-1");
  const text = ctx.card().lines[0].text;
  assert.match(text, /durable-1/);
  assert.match(text, /workflow/);
  assert.match(text, /project-1/);
  assert.match(text, /attempt-1/);
  assert.match(text, /slurm/);
  assert.match(text, /oom/);
  assert.deepEqual(ctx.calls("get_job").map((call) => call.params), [{ job_id: "durable-1" }]);
  ctx.assertNoAgentTurn();
});

test("job detail bounds attempts and long text", async () => {
  const detail = `${"x".repeat(500)}\nignored`;
  const attempts = Array.from({ length: 1000 }, (_, index) => ({
    attempt_id: `attempt-${index + 1}`, attempt_no: index + 1, status: "failed", detail,
  }));
  const ctx = makeHost({ get_job: { job: {
    id: "durable-many", status: "failed", task_description: `${"t".repeat(500)}\nignored`, attempts,
  } } });
  await ctx.initialize();
  await ctx.host.send("/job show durable-many");
  const lines = ctx.card().lines[0].text.split("\n");
  const attemptRows = lines.filter((line) => line.startsWith("  attempt "));
  assert.ok(lines.includes("attempts (1000):"));
  assert.ok(lines.includes("  … 980 earlier attempts not shown"));
  assert.equal(attemptRows.length, 20);
  assert.ok(attemptRows[0].startsWith("  attempt 981:"));
  assert.ok(attemptRows.at(-1).startsWith("  attempt 1000:"));
  assert.ok(attemptRows.every((line) => line.length <= 200 && !line.includes("ignored")));
  assert.equal(lines.find((line) => line.startsWith("task: ")), `task: ${"t".repeat(120)}`);
  assert.equal(ctx.calls("get_job").length, 1);
});

test("missing job detail ids print usage without an RPC or agent turn", async () => {
  const ctx = makeHost();
  await ctx.initialize();
  for (const verb of ["show", "status", "describe", "get"]) {
    await ctx.host.send(`/job ${verb}`);
    assert.deepEqual(ctx.card().lines, [{ kind: "info", text: `usage: /job ${verb} <id>` }]);
    ctx.assertNoAgentTurn();
  }
  assert.deepEqual(ctx.calls("get_job"), []);
});

test("job detail renders not-found replies and RPC errors without an agent turn", async () => {
  const missing = makeHost({ get_job: { job: null } });
  await missing.initialize();
  await missing.host.send("/job show missing");
  assert.deepEqual(missing.card().lines, [{ kind: "error", text: "job show: job not found: missing" }]);
  missing.assertNoAgentTurn();

  const failed = makeHost({ get_job: new Error("job not found: missing") });
  await failed.initialize();
  await failed.host.send("/job status missing");
  assert.deepEqual(failed.card().lines, [{ kind: "error", text: "job status: job not found: missing" }]);
  failed.assertNoAgentTurn();
});

test("native read RPC failures are output-card errors without an agent turn", async () => {
  const endpoint = makeHost({ get_backend_dashboard: new Error("dashboard unavailable") });
  await endpoint.initialize();
  await endpoint.host.send("/endpoint");
  assert.deepEqual(endpoint.card().lines, [{ kind: "error", text: "endpoint: dashboard unavailable" }]);
  endpoint.assertNoAgentTurn();

  const job = makeHost({ get_backend_dashboard: new Error("dashboard unavailable") });
  await job.initialize();
  await job.host.send("/job");
  assert.deepEqual(job.card().lines, [{ kind: "error", text: "job: dashboard unavailable" }]);
  job.assertNoAgentTurn();

  const detail = makeHost({ get_job: new Error("gateway unavailable") });
  await detail.initialize();
  await detail.host.send("/job show job-1");
  assert.deepEqual(detail.card().lines, [{ kind: "error", text: "job show: gateway unavailable" }]);
  detail.assertNoAgentTurn();
});

test("endpoint and job mutations retain dispatch_slash_command routing", async () => {
  const ctx = makeHost();
  await ctx.initialize();
  for (const command of [
    "/endpoint up model-a",
    "/endpoint down ep-1",
    "/endpoint status",
    "/job cancel job-1",
    "/job retry job-1",
  ]) {
    await ctx.host.send(command);
  }
  assert.deepEqual(ctx.calls("dispatch_slash_command").map((call) => call.params), [
    { command: "/endpoint up model-a" },
    { command: "/endpoint down ep-1" },
    { command: "/endpoint status" },
    { command: "/job cancel job-1" },
    { command: "/job retry job-1" },
  ]);
  assert.deepEqual(ctx.calls("get_backend_dashboard"), []);
  assert.deepEqual(ctx.calls("get_job"), []);
  assert.equal(ctx.calls("send_message").length, 0);
});
