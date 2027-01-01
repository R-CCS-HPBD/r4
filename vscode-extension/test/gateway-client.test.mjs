import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const rootDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const vscodeStubPath = path.join(rootDir, "test", "vscode-stub.cjs");
const outDir = mkdtempSync(path.join(os.tmpdir(), "r4-gateway-client-"));
process.on("exit", () => rmSync(outDir, { recursive: true, force: true }));

const require = createRequire(import.meta.url);
const Module = require("node:module");
const originalResolve = Module._resolveFilename;
Module._resolveFilename = function (request, parent, isMain, options) {
  if (request === "vscode") return vscodeStubPath;
  return originalResolve.call(this, request, parent, isMain, options);
};

const bundlePath = path.join(outDir, "gateway-client.cjs");
execFileSync(
  path.join(rootDir, "node_modules", "esbuild", "bin", "esbuild"),
  [
    "src/gateway-client.ts",
    "--bundle",
    "--platform=node",
    "--format=cjs",
    "--external:vscode",
    `--outfile=${bundlePath}`,
  ],
  { stdio: "inherit", cwd: rootDir },
);
const { GatewayClient, describeErrorBody, extractStreamDelta, fallbackContextWindow, sseLines } = require(bundlePath);

const ACTIVE_PATH = "/gw/endpoints";
const FULL_LIFECYCLE_PATH = "/gw/endpoints?include_stopped=true";

function lifecycleClient(pages) {
  const remaining = [...pages];
  const client = new GatewayClient({
    baseUrl: "https://gw.example",
    token: "test-token",
    kind: "platform",
  });
  const calls = [];
  client.request = async (method, requestPath) => {
    calls.push({ method, path: requestPath });
    // Model UMRS's contract: the default discovery route omits lifecycle rows;
    // only the explicit full-lifecycle query exposes PENDING and FAILED.
    if (requestPath !== FULL_LIFECYCLE_PATH) return { endpoints: [] };
    const rows = remaining.length > 1 ? remaining.shift() : remaining[0];
    return { endpoints: rows ?? [] };
  };
  return { client, calls };
}

async function withoutPollingDelays(operation) {
  const originalSetTimeout = globalThis.setTimeout;
  globalThis.setTimeout = (callback, _delay, ...args) => {
    callback(...args);
    return 0;
  };
  try {
    return await operation();
  } finally {
    globalThis.setTimeout = originalSetTimeout;
  }
}

test("endpoint listing stays active-only by default and opts into the full lifecycle", async () => {
  const rows = [
    { job_id: "pending-1", model: "m", status: "PENDING", backend: "slurm" },
    { job_id: "failed-1", model: "m", status: "FAILED", backend: "slurm" },
  ];
  const { client, calls } = lifecycleClient([rows]);

  assert.deepEqual(await client.listEndpoints(), []);
  assert.deepEqual(await client.listEndpoints(true), rows);
  assert.deepEqual(calls, [
    { method: "GET", path: ACTIVE_PATH },
    { method: "GET", path: FULL_LIFECYCLE_PATH },
  ]);
});

test("readiness polls expose PENDING before returning a READY row", async () => {
  const pending = { job_id: "job-1", model: "m", status: "PENDING", backend: "slurm" };
  const ready = { job_id: "job-1", model: "m", status: "READY", backend: "slurm" };
  const { client, calls } = lifecycleClient([[pending], [ready]]);
  const progress = [];

  const result = await withoutPollingDelays(() =>
    client.waitForEndpointReady("m", "job-1", 1_000, (endpoint) => {
      progress.push(endpoint.status);
    }),
  );

  assert.equal(result, ready);
  assert.deepEqual(progress, ["PENDING", "READY"]);
  assert.deepEqual(calls, [
    { method: "GET", path: FULL_LIFECYCLE_PATH },
    { method: "GET", path: FULL_LIFECYCLE_PATH },
  ]);
});

test("readiness rejects FAILED immediately instead of polling until timeout", async () => {
  const failed = {
    job_id: "job-1",
    model: "m",
    status: "FAILED",
    backend: "slurm",
    error_message: "CUDA out of memory",
  };
  const { client, calls } = lifecycleClient([[failed]]);
  const originalSetTimeout = globalThis.setTimeout;
  globalThis.setTimeout = () => {
    throw new Error("a FAILED endpoint must not schedule another polling delay");
  };

  try {
    await assert.rejects(
      client.waitForEndpointReady("m", "job-1", 1_000),
      /Endpoint provisioning failed: FAILED — CUDA out of memory/,
    );
  } finally {
    globalThis.setTimeout = originalSetTimeout;
  }

  assert.deepEqual(calls, [{ method: "GET", path: FULL_LIFECYCLE_PATH }]);
});

function replyingClient(reply) {
  const client = new GatewayClient({ baseUrl: "https://gw.example", token: "t", kind: "platform" });
  client.request = async () => reply;
  return client;
}

test("MCP lists are read from UMRS's bare arrays and from keyed replies", async () => {
  const row = { name: "platform", description: "d" };
  assert.deepEqual(await replyingClient([row]).listMCPTools(), [row]);
  assert.deepEqual(await replyingClient([row]).listMCPServers(), [row]);
  assert.deepEqual(await replyingClient({ tools: [row] }).listMCPTools(), [row]);
});

test("jobs map UMRS's job_id and job_type", async () => {
  const jobs = [{ job_id: "j1", job_type: "endpoint_provision", status: "queued", attempts: null }];
  const [job] = await replyingClient({ jobs }).listJobs();
  assert.equal(job.id, "j1");
  assert.equal(job.type, "endpoint_provision");
});

test("the job report names each attempt, its reason and its log", async () => {
  const attempts = [{ attempt_no: 1, status: "failed", exit_reason: "OOM", log_uri: "s3://b/log" }];
  const report = await replyingClient({ job_id: "j1", job_type: "t", status: "failed", attempts }).getJobReport("j1");
  assert.match(report, /Attempt 1: failed/);
  assert.match(report, /exit reason: OOM/);
  // Not a web address: named as a location, so it does not read as a link.
  assert.match(report, /log location \(on the platform, not a web link\): s3:\/\/b\/log/);
  const web = await replyingClient({ job_id: "j1", job_type: "t", status: "failed", attempts: [{ attempt_no: 1, log_uri: "https://logs.example/j1" }] }).getJobReport("j1");
  assert.match(web, /^  log: https:\/\/logs\.example\/j1$/m);
});

test("a character split across two network chunks stays whole", async () => {
  const bytes = Buffer.from('data: {"t":"日本語"}\n');
  async function* chunks() {
    for (const byte of bytes) yield Buffer.from([byte]);
  }
  const lines = [];
  for await (const line of sseLines(chunks())) lines.push(line);
  assert.deepEqual(lines, ['data: {"t":"日本語"}']);
});

test("a stream chunk keeps its text beside usage; an error event throws", () => {
  const usage = { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 };
  const line = "data: " + JSON.stringify({ usage, choices: [{ delta: { content: "hi" } }] });
  assert.deepEqual(extractStreamDelta(line), { content: "hi", usage });
  assert.throws(() => extractStreamDelta('data: {"error":{"message":"engine died","code":500}}'), /engine died/);
  assert.equal(extractStreamDelta("data: [DONE]"), null);
  assert.equal(extractStreamDelta("data: {broken"), undefined);
});

test("error bodies give their reason", () => {
  assert.equal(describeErrorBody('{"detail":"no account"}'), "no account");
  assert.equal(describeErrorBody('{"detail":{"code":"x","message":"link it"}}'), "link it");
  assert.equal(describeErrorBody('{"detail":[{"msg":"field required"}]}'), "field required");
  assert.equal(describeErrorBody("<html>"), "");
});

test("context windows of models whose gateway reports none", () => {
  assert.equal(fallbackContextWindow("glm-5.3"), 1_048_576);
  assert.equal(fallbackContextWindow("kimi-k3.1-pro"), 1_048_576);
  assert.equal(fallbackContextWindow("DeepSeek-V4.1"), 1_048_576);
  assert.equal(fallbackContextWindow("unknown"), undefined);
});
