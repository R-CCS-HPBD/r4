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
const { GatewayClient } = require(bundlePath);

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
