// Review 2026-12-30 (vscode-bridge-persona-15, vscode-bridge-rubric-20):
// the job commands. From the palette they ask which job (they did nothing);
// Cancel and Retry ask once, naming the job in full; details open as a
// read-only `r4-job:` document, not as an unsaved "Untitled"; a failure is
// said in one plain sentence, the server's raw answer behind "Show details".
import assert from "node:assert/strict";
import { test } from "node:test";
import { bundleHost, stub } from "./host-bundle.mjs";

const handlers = new Map();
const seen = { picks: [], infos: [], warnings: [], errors: [], opened: [], shown: [], executed: [], channel: [] };
let pickAnswer = (items) => items[0];
let warningAnswer = (_message, ...rest) => rest.find((entry) => entry?.title && !entry.isCloseAffordance);

stub.Uri = {
  from: (parts) => ({ ...parts, toString: () => `${parts.scheme}:${parts.path}` }),
  parse: (value) => ({ value, toString: () => value }),
};
stub.Range = class { constructor(...at) { this.at = at; } };
stub.DocumentLink = class { constructor(range, target) { Object.assign(this, { range, target }); } };
stub.languages = { registerDocumentLinkProvider: () => ({ dispose() {} }) };
stub.commands.registerCommand = (name, fn) => { handlers.set(name, fn); return { dispose() {} }; };
stub.commands.executeCommand = async (...args) => { seen.executed.push(args); };
stub.workspace.registerTextDocumentContentProvider = () => ({ dispose() {} });
stub.workspace.openTextDocument = async (target) => { seen.opened.push(target); return { uri: target }; };
Object.assign(stub.window, {
  showTextDocument: async (doc) => { seen.shown.push(doc); },
  showQuickPick: async (items, options) => { seen.picks.push({ items, options }); return pickAnswer(items); },
  showInformationMessage: async (message) => { seen.infos.push(message); },
  showWarningMessage: async (message, ...rest) => { seen.warnings.push([message, ...rest]); return warningAnswer(message, ...rest); },
  showErrorMessage: async (message, ...buttons) => { seen.errors.push([message, ...buttons]); return buttons.at(-1); },
  createOutputChannel: () => ({ appendLine: (line) => seen.channel.push(line), show() {} }),
});

const jobs = bundleHost("src/commands/jobs.ts");
const { GatewayError } = bundleHost("src/gateway-client.ts");
const errors = bundleHost("src/gateway-error.ts");

const JOBS = [
  { id: "fx-job-0001-running", type: "fx-train-job", status: "running" },
  { id: "fx-job-0002-failed", type: "fx-eval-job", status: "failed" },
];

function setup(client) {
  for (const list of Object.values(seen)) list.length = 0;
  pickAnswer = (items) => items[0];
  warningAnswer = (_message, ...rest) => rest.find((entry) => entry?.title && !entry.isCloseAffordance);
  const calls = [];
  const state = { refreshed: 0 };
  const full = client === undefined ? undefined : {
    listJobs: async () => JOBS,
    getJobReport: async (id) => { calls.push(["report", id]); return `Job ${id}\n  log: https://logs.example/${id}\n  log location (on the platform, not a web link): fx://logs/1`; },
    cancelJob: async (id) => { calls.push(["cancel", id]); },
    retryJob: async (id) => { calls.push(["retry", id]); },
    ...client,
  };
  jobs.registerJobCommands({ getClient: () => full, refreshJobs: () => { state.refreshed += 1; } });
  return { calls, state, run: (name, item) => handlers.get(name)(item) };
}

test("View Job Details from the palette asks which job, then opens that job read-only", async () => {
  const ctx = setup({});
  pickAnswer = (items) => items[1];
  await ctx.run("r4.jobLogs");
  assert.equal(seen.picks.length, 1, "a job picker, not nothing");
  assert.equal(seen.picks[0].options.title, "R4: which job's details?");
  assert.deepEqual(seen.picks[0].items.map((i) => [i.label, i.description, i.detail]), [
    ["fx-train-job", "running", "fx-job-0001-running"],
    ["fx-eval-job", "failed", "fx-job-0002-failed"],
  ]);
  assert.deepEqual(ctx.calls, [["report", "fx-job-0002-failed"]]);
  assert.equal(seen.opened.length, 1);
  assert.equal(seen.opened[0].scheme, "r4-job", "a read-only scheme: no Untitled, nothing to save");
  assert.equal(seen.opened[0].path, "/fx-job-0002-failed/fx-eval-job.log");
  assert.equal(seen.opened[0].content, undefined, "not an untitled document made from content");
  assert.equal(seen.shown.length, 1);
});

test("with no job at all the palette command says so; signed out it offers the sign-in", async () => {
  const empty = setup({ listJobs: async () => [] });
  await empty.run("r4.jobLogs");
  assert.deepEqual(seen.infos, ["R4: There are no jobs to show."]);
  assert.equal(seen.picks.length, 0);

  const out = setup(undefined);
  warningAnswer = (_message, button) => button;
  await out.run("r4.jobCancel");
  assert.deepEqual(seen.warnings, [["R4: Sign in first to see your jobs.", "Sign in"]]);
  assert.deepEqual(seen.executed, [["r4.login"]]);
});

test("a row's details open without a question", async () => {
  const ctx = setup({});
  await ctx.run("r4.jobLogs", { jobId: "fx-job-0001-running", jobName: "fx-train-job" });
  assert.equal(seen.picks.length, 0);
  assert.equal(seen.opened[0].path, "/fx-job-0001-running/fx-train-job.log");
});

test("Cancel offers only jobs that can be cancelled and asks once, naming the job in full", async () => {
  const ctx = setup({});
  await ctx.run("r4.jobCancel");
  assert.deepEqual(seen.picks[0].items.map((i) => i.detail), ["fx-job-0001-running"]);
  const [message, options, go, keep] = seen.warnings[0];
  assert.equal(message, "Cancel job fx-train-job (fx-job-0001-running)?");
  assert.equal(options.modal, true);
  assert.match(options.detail, /stops running/);
  assert.deepEqual([go.title, keep.title, keep.isCloseAffordance], ["Cancel job", "Keep job", true]);
  assert.deepEqual(ctx.calls, [["cancel", "fx-job-0001-running"]]);
  assert.deepEqual(seen.infos, ["R4: Cancel requested for job fx-train-job (fx-job-0001-running)."]);
  assert.equal(ctx.state.refreshed, 1);
});

test("declining the question cancels nothing; Retry offers failed jobs only and asks too", async () => {
  const kept = setup({});
  warningAnswer = (_message, ...rest) => rest.find((entry) => entry?.isCloseAffordance);
  await kept.run("r4.jobCancel", { jobId: "fx-job-0001-running", jobName: "fx-train-job" });
  assert.deepEqual(kept.calls, []);
  assert.equal(kept.state.refreshed, 0);

  const ctx = setup({});
  await ctx.run("r4.jobRetry");
  assert.deepEqual(seen.picks[0].items.map((i) => i.detail), ["fx-job-0002-failed"]);
  assert.equal(seen.warnings[0][0], "Retry job fx-eval-job (fx-job-0002-failed)?");
  assert.deepEqual(ctx.calls, [["retry", "fx-job-0002-failed"]]);

  const none = setup({ listJobs: async () => [JOBS[0]] });
  await none.run("r4.jobRetry");
  assert.deepEqual(seen.infos, ["R4: No job has failed, so there is nothing to retry."]);
});

test("a failed retry is one plain sentence; the server's raw answer is behind Show details", async () => {
  const raw = '{"detail":"fixture gateway: POST /gw/jobs/fx-job-0002-failed/retry"}';
  const ctx = setup({ retryJob: async () => { throw new GatewayError("Gateway POST /gw/jobs/x/retry returned 404", 404, raw); } });
  await ctx.run("r4.jobRetry", { jobId: "fx-job-0002-failed", jobName: "fx-eval-job" });
  await new Promise((resolve) => setImmediate(resolve));
  const [message, ...buttons] = seen.errors[0];
  assert.equal(message, "R4: Could not retry the job: the server does not know it (it may be gone) (the server answered 404).");
  assert.ok(!/Gateway error|fixture|\/gw\//.test(message));
  assert.deepEqual(buttons, ["Show details"]);
  assert.ok(seen.channel.some((line) => line.includes(raw)), "the raw answer goes to the R4 output channel");
  assert.equal(ctx.state.refreshed, 0);
});

test("an expired sign-in offers 'Sign in again'; the extension's own refusals keep their words", () => {
  const expired = errors.gatewayErrorText(new GatewayError("Gateway GET /x returned 401", 401, "{}"), "load the job's details");
  assert.deepEqual([expired.message, expired.signIn], ["R4: Could not load the job's details: your sign-in has expired.", true]);
  const own = errors.gatewayErrorText(new GatewayError("Job retry is not available for public sources", 400), "retry the job");
  assert.equal(own.message, "R4: Could not retry the job: Job retry is not available for public sources.");
  assert.match(errors.gatewayErrorText(new GatewayError("x", 503, "boom"), "list the endpoints").message, /^R4: Could not list the endpoints: the server has a problem \(it answered 503\)/);
});

// Second review: the endpoint and tool commands said "Could not complete
// the request: the server answered 422"; the server's reason, which the old
// toast showed, was only behind "Show details".
test("a refusal with a reason of the server's keeps that reason in the sentence, and names the action", () => {
  const quota = new GatewayError("Gateway POST /gw/endpoints returned 409: GPU quota exceeded", 409, '{"detail":"GPU quota exceeded for project p1."}');
  const text = errors.gatewayErrorText(quota, "start an endpoint for fx-model");
  assert.equal(text.message, "R4: Could not start an endpoint for fx-model: GPU quota exceeded for project p1 (the server answered 409).");
  assert.ok(text.detail.includes('{"detail":"GPU quota exceeded for project p1."}'), "the raw answer stays in the details");
  const invalid = new GatewayError("x", 422, '{"detail":[{"loc":["body","gpus"],"msg":"value is not a valid integer"}]}');
  assert.equal(errors.gatewayErrorText(invalid, "call the tool fx-tool").message, "R4: Could not call the tool fx-tool: value is not a valid integer (the server answered 422).");
  // No reason in the body: the status in words; a very long reason is cut.
  assert.equal(errors.gatewayErrorText(new GatewayError("x", 409, "{}"), "tear down the endpoint").message, "R4: Could not tear down the endpoint: it is not in a state that allows this (the server answered 409).");
  const long = errors.gatewayErrorText(new GatewayError("x", 400, JSON.stringify({ detail: "a".repeat(400) })), "start an endpoint");
  assert.ok(long.message.length < 240 && long.message.includes("…"));
  // A 5xx body is the server's failure, not a reason; a plain error keeps its words once.
  assert.ok(!errors.gatewayErrorText(new GatewayError("x", 500, '{"detail":"Traceback"}'), "start an endpoint").message.includes("Traceback"));
  assert.equal(errors.gatewayErrorText(new Error("Provision timed out."), "start an endpoint").message, "R4: Could not start an endpoint: Provision timed out.");
});

test("every caller says which action failed: none says 'complete the request'", async () => {
  const { readFileSync, readdirSync } = await import("node:fs");
  const files = ["src/extension.ts", "src/gateway-error.ts", ...readdirSync("src/commands").map((name) => `src/commands/${name}`)];
  for (const file of files) {
    const source = readFileSync(file, "utf8");
    assert.ok(!source.includes("complete the request"), file);
    assert.ok(!/showGatewayError\(\w+\)/.test(source), `${file}: showGatewayError without an action`);
  }
});

test("two jobs of one name open under two tab titles", async () => {
  const twins = [
    { id: "fx-job-0001-running", type: "fx-train-job", status: "running" },
    { id: "fx-job-0004-running", type: "fx-train-job", status: "running" },
  ];
  const ctx = setup({ listJobs: async () => twins });
  await ctx.run("r4.jobLogs");
  pickAnswer = (items) => items[1];
  await ctx.run("r4.jobLogs");
  // A Jobs row: the tree item carries its label.
  await ctx.run("r4.jobLogs", { jobId: "fx-job-0004-running", jobName: "fx-train-job", label: "fx-train-job #0004" });
  assert.deepEqual(seen.opened.map((uri) => uri.path), [
    "/fx-job-0001-running/fx-train-job-0001.log",
    "/fx-job-0004-running/fx-train-job-0004.log",
    "/fx-job-0004-running/fx-train-job-0004.log",
  ]);
});

test("in the details a web log address is a link; any other location is not", () => {
  const report = "Job j1\nAttempt 1: failed\n  log: https://logs.example/j1\n  log location (on the platform, not a web link): fx://logs/1";
  assert.deepEqual(jobs.logLinks(report), [{ line: 2, start: 7, end: 30, url: "https://logs.example/j1" }]);
  const provider = new jobs.JobDetailsProvider();
  const uri = stub.Uri.from({ scheme: "r4-job", path: "/j1/job.log" });
  provider.set(uri, report);
  assert.equal(provider.provideTextDocumentContent(uri), report);
  assert.equal(provider.provideDocumentLinks({ getText: () => report }).length, 1);
});
