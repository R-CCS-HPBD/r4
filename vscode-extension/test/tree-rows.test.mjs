// Review 2026-12-30 (vscode-acp-rubric-21, vscode-acp-rubric-22): what the
// sidebar tree rows say. A list that could not be loaded is one plain row
// with a retry (no raw server text, no job action); a row is named by the
// thing, its status a word and an icon, never `$(icon)` text.
import assert from "node:assert/strict";
import { test } from "node:test";
import { bundleHost, serverError, stub } from "./host-bundle.mjs";

const rows = bundleHost("src/views/tree-rows.ts");
const { JobTreeProvider } = bundleHost("src/views/jobs.ts");
const { MCPTreeProvider } = bundleHost("src/views/mcp.ts");
const { WorkflowTreeProvider } = bundleHost("src/views/workflows.ts");
const companion = bundleHost("src/views/companion.ts");

const RAW = "Gateway GET /gw/jobs returned 503: fixture gateway: service unavailable (fail mode)";
const NOW = Date.parse("2026-12-30T04:00:00Z");

function platformClient(methods) {
  return { isPublic: () => false, ...methods };
}

test("a list that cannot be loaded: plain words in the row, the raw answer only in the hover, a retry", () => {
  const row = rows.errorRow("job", "jobs", serverError(503, RAW));
  assert.equal(row.label, "Cannot reach the R4 server");
  assert.equal(row.description, "The server answered 503: try again");
  assert.ok(!/Gateway|\/gw\/|fixture/.test(row.label + row.description), "no raw server text in the row");
  assert.ok(row.tooltip.includes(RAW), "the raw answer is in the hover");
  assert.equal(row.contextValue, "job-error");
  assert.deepEqual(row.command, { command: "r4.retryView", title: "Retry" });
  assert.match(row.accessibleLabel, /Cannot reach the R4 server.*retry/);
});

test("the sentence follows what happened: no answer, signed out, not allowed", () => {
  assert.equal(rows.errorRow("job", "jobs", new Error("connect ECONNREFUSED")).description, "The server does not answer: try again");
  const expired = rows.errorRow("model", "models", serverError(401, "x"));
  assert.equal(expired.label, "Could not load models");
  assert.equal(expired.description, "Your sign-in has expired: sign in again");
  assert.equal(rows.errorRow("model", "models", serverError(403, "x")).description, "Your account is not allowed to see this");
  // Several sources polled: the one that failed is named.
  assert.equal(rows.errorRow("endpoint", "endpoints", serverError(503, "x"), "fixture-b").label, "Cannot reach fixture-b");
});

test("the Jobs view in fail mode: one error row that retries, and the status bar is told", async () => {
  const outcomes = [];
  const provider = new JobTreeProvider(() => platformClient({ listJobs: async () => { throw serverError(503, RAW); } }), (o) => outcomes.push(o));
  const [row, ...rest] = await provider.getChildren();
  assert.equal(rest.length, 0);
  assert.equal(row.label, "Cannot reach the R4 server");
  assert.ok(!String(row.description).includes("Gateway"));
  assert.equal(row.contextValue, "job-error");
  assert.equal(row.command.command, "r4.retryView");
  assert.equal(row.jobId, undefined, "not a job: no job action can act on it");
  assert.deepEqual(outcomes, [{ ok: false, status: 503 }]);
});

test("job rows are named by the job, told apart when they share a name, and announced with the full id", async () => {
  const jobs = [
    { id: "fx-job-0001-running", type: "fx-train-job", status: "running", created_at: "2026-12-30T01:00:00Z" },
    { id: "fx-job-0003-queued", type: "fx-train-job", status: "queued", created_at: "2026-12-30T03:58:00Z" },
    { id: "fx-job-0002-failed", type: "fx-eval-job", status: "failed", created_at: "2026-12-29T01:00:00Z", error: "fixture: exit code 1" },
  ];
  const specs = rows.jobRows(jobs, NOW);
  assert.deepEqual(specs.map((s) => s.label), ["fx-train-job #0001", "fx-train-job #0003", "fx-eval-job"]);
  assert.ok(specs.every((s) => !s.label.includes("…")), "no shortened id as the name");
  assert.deepEqual(specs.map((s) => s.description), ["running · 3 h ago", "queued · 2 min ago", "failed · 1 d ago"]);
  assert.equal(specs[2].accessibleLabel, "fx-eval-job, failed, 1 d ago, job fx-job-0002-failed, error: fixture: exit code 1");
  assert.ok(specs[0].tooltip.includes("Job fx-job-0001-running"));
  // Ids with no shared start, and ids whose first part repeats: still told apart.
  assert.deepEqual(rows.idMarks(["3f2a9c1e-7b10", "a81d00f2-7b10"]), ["3f2a9c1e", "a81d00f2"]);
  assert.deepEqual(rows.idMarks(["a-1", "a-2", "b-1"]), ["a-1", "a-2", "b-1"]);

  const outcomes = [];
  const provider = new JobTreeProvider(() => platformClient({ listJobs: async () => jobs }), (o) => outcomes.push(o));
  const items = await provider.getChildren();
  assert.equal(items[2].accessibilityInformation.label.startsWith("fx-eval-job, failed"), true);
  assert.equal(items[2].contextValue, "job-failed");
  assert.equal(items[2].command.command, "r4.jobLogs", "a click on a job opens its details");
  assert.equal(items[2].command.arguments[0], items[2]);
  assert.deepEqual(outcomes, [{ ok: true }]);
});

test("an empty Jobs list says so and is not an error", async () => {
  const provider = new JobTreeProvider(() => platformClient({ listJobs: async () => [] }));
  const [row] = await provider.getChildren();
  assert.equal(row.label, "No jobs yet");
  assert.equal(row.contextValue, "job-empty");
  assert.equal(row.command, undefined);
});

test("signed out, the views list nothing (the sign-in welcome is shown instead)", async () => {
  assert.deepEqual(await new JobTreeProvider(() => undefined).getChildren(), []);
  assert.deepEqual(await new MCPTreeProvider(() => undefined).getChildren(), []);
  assert.deepEqual(await new WorkflowTreeProvider(() => undefined).getChildren(), []);
});

test("an MCP server row shows its status as an icon and a word: no `$(` in the text", async () => {
  const provider = new MCPTreeProvider(() => platformClient({
    listMCPServers: async () => [{ name: "fx-server", status: "ready" }, { name: "down", status: "unhealthy" }, { name: "odd" }],
    listMCPTools: async () => [{ name: "t1", server: "fx-server", description: "d" }, { name: "t2", server: "fx-server", description: "d" }],
  }));
  const items = await provider.getChildren();
  const servers = items.filter((item) => item.contextValue === "mcp-server");
  assert.deepEqual(servers.map((s) => s.description), ["ready · 2 tools", "unhealthy · 0 tools", "unknown · 0 tools"]);
  assert.deepEqual(servers.map((s) => s.iconPath.id), ["pass", "error", "question"]);
  for (const s of servers) assert.ok(!`${s.label} ${s.description} ${s.accessibilityInformation.label}`.includes("$("));
  assert.equal(servers[0].accessibilityInformation.label, "fx-server, MCP server, ready, 2 tools");
  const apps = provider.getTreeItem(items[0]);
  assert.match(apps.tooltip, /MCP Apps: the live connection .*\nNot connected\. Click to connect\./);
});

test("the MCP view in fail mode: an error row, not a server", async () => {
  const provider = new MCPTreeProvider(() => platformClient({
    listMCPServers: async () => { throw serverError(503, RAW); },
    listMCPTools: async () => [],
  }));
  const items = await provider.getChildren();
  assert.equal(items.length, 1);
  assert.equal(items[0].contextValue, "mcp-error");
  assert.equal(items[0].iconPath.id, "warning");
  assert.ok(!String(items[0].description).includes("Gateway"));
});

test("a workflow is announced by its name; a click on a version runs that version", async () => {
  const provider = new WorkflowTreeProvider(() => platformClient({
    listWorkflows: async () => [{ workflow_id: "w1", name: "fx-residuals", description: "Residuals", tags: ["fixture"], version: "1.2.0", versions: ["1.2.0", "1.1.0"] }],
  }));
  const [row] = await provider.getChildren();
  assert.match(row.accessibilityInformation.label, /^fx-residuals, workflow, /);
  const versions = await provider.getChildren(row);
  assert.equal(versions[1].command.command, "r4.triggerWorkflow");
  assert.equal(versions[1].command.arguments[0].workflowVersion, "1.1.0");
  assert.match(versions[1].accessibilityInformation.label, /^fx-residuals@1\.1\.0, workflow version/);
});

test("the short words of a model row are spelled out in its hover", () => {
  const text = rows.modelTooltip({ name: "fx-model", scope: "system", model_type: "vlm", max_model_len: 131072 }, "128K", "fixture");
  assert.match(text, /vlm: vision model/);
  assert.match(text, /ctx 128K: context window of 128K tokens/);
  assert.match(text, /via fixture: the source that serves it/);
});

test("a Research Companion row is announced by its name, not by its description alone", async () => {
  const provider = new companion.CompanionTreeProvider(() => ({}));
  const [header] = await provider.getChildren();
  const items = await provider.getChildren(header);
  assert.equal(items[0].accessibilityInformation.label, "Literature Search: Search and summarize research papers");
  assert.ok(stub.TreeItem, "the stub serves the tree classes");
});

// Second review: one fail-mode screen named the same server two ways
// ("Cannot reach fixture" beside "Cannot reach the R4 server").
test("every list names the server in use as the status bar item does", async () => {
  const where = async () => "fixture";
  const failing = platformClient({
    listJobs: async () => { throw serverError(503, RAW); },
    listWorkflows: async () => { throw serverError(503, RAW); },
    listMCPServers: async () => { throw serverError(503, RAW); },
    listMCPTools: async () => [],
  });
  const labels = [];
  for (const Provider of [JobTreeProvider, WorkflowTreeProvider, MCPTreeProvider]) {
    const [row] = await new Provider(() => failing, undefined, where).getChildren();
    labels.push(row.label);
  }
  assert.deepEqual(labels, ["Cannot reach fixture", "Cannot reach fixture", "Cannot reach fixture"]);
});

const { EndpointTreeProvider } = bundleHost("src/views/endpoints.ts");
const { ModelTreeProvider } = bundleHost("src/views/models.ts");

function sourceAuth(configs = []) {
  return {
    listLlmSourceConfigs: () => configs,
    getGatewayUrl: async () => "http://127.0.0.1:64992",
    listCliSources: () => [{ name: "fixture", url: "http://127.0.0.1:64992" }],
    getActiveCliSource: async () => ({ name: "fixture", url: "http://127.0.0.1:64992" }),
    getActiveSourceName: async () => "fixture",
    isAdmin: async () => false,
  };
}

test("Endpoints and Models with one source: the error row names that source, and the status bar is told", async () => {
  const failing = platformClient({
    listEndpoints: async () => { throw serverError(503, RAW); },
    listModels: async () => { throw serverError(503, RAW); },
  });
  for (const Provider of [EndpointTreeProvider, ModelTreeProvider]) {
    const outcomes = [];
    const provider = Provider === EndpointTreeProvider
      ? new Provider(() => failing, sourceAuth(), undefined, (o) => outcomes.push(o))
      : new Provider(() => failing, sourceAuth(), (o) => outcomes.push(o));
    const rowsShown = await provider.getChildren();
    assert.deepEqual(rowsShown.map((row) => row.label), ["Cannot reach fixture"]);
    assert.match(rowsShown[0].contextValue, /-error$/);
    assert.deepEqual(outcomes, [{ ok: false, status: 503 }]);
  }
});

test("endpoint rows: terminal ones hidden, each announced by name and status, a missing model in the announcement", async () => {
  const outcomes = [];
  let reconciled = 0;
  const client = platformClient({
    listEndpoints: async () => [
      { job_id: "e1", model: "fx-model", status: "ready", backend: "vllm", host: "gpu001", litellm_url: "http://gpu001:4000" },
      { job_id: "e2", model: "fx-gone", status: "provisioning", backend: "vllm", detail: "probe #3: starting LiteLLM" },
      { job_id: "e3", model: "fx-old", status: "terminated", backend: "vllm" },
    ],
    listModels: async () => [{ name: "fx-model", id: "m1" }],
  });
  const provider = new EndpointTreeProvider(() => client, sourceAuth(), async () => { reconciled += 1; }, (o) => outcomes.push(o));
  const items = await provider.getChildren();
  assert.equal(reconciled, 1);
  assert.deepEqual(outcomes, [{ ok: true }]);
  assert.deepEqual(items.map((i) => [i.label, i.description, i.contextValue]), [
    ["fx-model", "gpu001", "endpoint-ready-user"],
    ["fx-gone", "fixture  poll #3: starting", "endpoint-provisioning-user"],
  ]);
  assert.equal(items[0].accessibilityInformation.label, "fx-model, endpoint, ready, gpu001");
  assert.equal(items[0].tooltip, "LiteLLM: http://gpu001:4000");
  assert.equal(items[0].command.command, "r4.useEndpoint");
  assert.equal(
    items[1].accessibilityInformation.label,
    'fx-gone, endpoint, provisioning, fixture, poll #3: starting, Model "fx-gone" not found in catalog — may have been deleted',
  );
  const none = new EndpointTreeProvider(() => platformClient({ listEndpoints: async () => [] }), sourceAuth());
  assert.deepEqual((await none.getChildren()).map((i) => i.label), ["No active endpoints"]);
});
