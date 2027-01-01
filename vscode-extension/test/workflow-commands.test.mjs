// Review 2026-12-30 (vscode-bridge-rubric-21): "R4: Run Workflow" from the
// palette offers the workflows the server lists (it opened an empty text
// box), names the action with one verb, and asks once before a run starts.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { bundleHost, stub } from "./host-bundle.mjs";

const handlers = new Map();
const seen = { picks: [], inputs: [], infos: [], warnings: [], executed: [], progress: [] };
let pickAnswers = [];
let inputAnswers = [];
let confirm = true;

stub.ProgressLocation = { Notification: 15 };
stub.commands.registerCommand = (name, fn) => { handlers.set(name, fn); return { dispose() {} }; };
stub.commands.executeCommand = async (...args) => { seen.executed.push(args); };
Object.assign(stub.window, {
  showQuickPick: async (items, options) => { seen.picks.push({ items, options }); return pickAnswers.shift()?.(items); },
  showInputBox: async (options) => { seen.inputs.push(options); return inputAnswers.shift(); },
  showInformationMessage: async (message) => { seen.infos.push(message); },
  showWarningMessage: async (message, ...rest) => {
    seen.warnings.push([message, ...rest]);
    return rest.find((entry) => entry?.title && Boolean(entry.isCloseAffordance) !== confirm) ?? rest.find((entry) => typeof entry === "string");
  },
  showErrorMessage: async () => undefined,
  withProgress: async (options, task) => { seen.progress.push(options.title); return task(); },
});

const workflows = bundleHost("src/commands/workflows.ts");
const manifest = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));

const LISTED = [
  { workflow_id: "w1", name: "fx-residuals", description: "Residuals", tags: ["fixture"], version: "1.2.0", versions: ["1.2.0", "1.1.0"] },
  { workflow_id: "w2", name: "fx-pipeline", version: "0.3.0", versions: ["0.3.0"] },
];

function setup(client = {}) {
  for (const list of Object.values(seen)) list.length = 0;
  pickAnswers = [];
  inputAnswers = [];
  confirm = true;
  const calls = [];
  const state = { refreshed: 0 };
  const full = client === null ? undefined : {
    listWorkflows: async () => LISTED,
    triggerWorkflow: async (name, parameters, version) => { calls.push([name, parameters, version]); return { execution_id: "ex-1", status: "running" }; },
    ...client,
  };
  workflows.registerWorkflowCommands({ getClient: () => full, refreshWorkflows: () => { state.refreshed += 1; } });
  return { calls, state, run: (item) => handlers.get("r4.triggerWorkflow")(item) };
}

test("from the palette the known workflows are offered; the last entry types a name", async () => {
  const ctx = setup();
  pickAnswers = [(items) => items[0], (items) => items[1]];
  inputAnswers = ['{"n": 3}'];
  await ctx.run();
  const first = seen.picks[0];
  assert.equal(first.options.title, "Run Workflow");
  assert.deepEqual(first.items.map((i) => i.label), ["fx-residuals", "fx-pipeline", "$(edit) Type a name…"]);
  assert.match(first.items[0].description, /1\.2\.0/);
  assert.equal(first.items[0].detail, "Tags: fixture");
  assert.equal(seen.picks[1].options.title, "Version of fx-residuals to run");
  assert.deepEqual(ctx.calls, [["fx-residuals", { n: 3 }, "1.1.0"]]);
  assert.equal(ctx.state.refreshed, 1);
});

test("a run starts only after one question that names the workflow, its version and the parameters", async () => {
  const ctx = setup();
  inputAnswers = ['{"n": 3}'];
  await ctx.run({ workflowName: "fx-residuals", workflowVersion: "1.1.0" });
  const [message, options, go, stay] = seen.warnings[0];
  assert.equal(message, "Run workflow fx-residuals@1.1.0?");
  assert.equal(options.modal, true);
  assert.match(options.detail, /Parameters:\n\{\n {2}"n": 3\n\}/);
  assert.deepEqual([go.title, stay.title, stay.isCloseAffordance], ["Run workflow", "Don't run", true]);
  assert.deepEqual(ctx.calls, [["fx-residuals", { n: 3 }, "1.1.0"]]);
  assert.deepEqual(seen.progress, ["R4: Starting workflow fx-residuals@1.1.0…"]);
  assert.match(seen.infos[0], /^R4: Workflow fx-residuals@1\.1\.0.* is running \(run ex-1\)\.$/);

  const declined = setup();
  confirm = false;
  inputAnswers = [""];
  await declined.run({ workflowName: "fx-pipeline" });
  assert.match(seen.warnings[0][1].detail, /^Parameters: none\./);
  assert.deepEqual(declined.calls, [], "declined: nothing runs");
  assert.equal(declined.state.refreshed, 0);
});

test("closing the parameters box starts nothing (it used to run with no parameters)", async () => {
  const ctx = setup();
  inputAnswers = [undefined];
  await ctx.run({ workflowName: "fx-pipeline" });
  assert.deepEqual(ctx.calls, []);
  assert.equal(seen.warnings.length, 0);
});

test("a mistake in the parameters is said while the text is still in the box", () => {
  assert.equal(workflows.parametersProblem(""), undefined);
  assert.equal(workflows.parametersProblem('{"a": 1}'), undefined);
  assert.match(workflows.parametersProblem('{"a": '), /^Not valid JSON: /);
  assert.match(workflows.parametersProblem("[1]"), /JSON object/);
});

test("a typed name: Enter on the empty box is answered, name@version runs that version", async () => {
  const ctx = setup();
  pickAnswers = [(items) => items.at(-1)];
  inputAnswers = ["fx-pipeline@0.3.0", ""];
  await ctx.run();
  const box = seen.inputs[0];
  assert.match(box.validateInput("  "), /Type a workflow name/);
  assert.equal(box.validateInput("x"), undefined);
  assert.deepEqual(ctx.calls, [["fx-pipeline", {}, "0.3.0"]]);
});

test("signed out, the command offers the sign-in instead of failing", async () => {
  const ctx = setup(null);
  await ctx.run();
  assert.deepEqual(seen.warnings, [["R4: Sign in first to run a workflow.", "Sign in"]]);
  assert.deepEqual(seen.executed, [["r4.login"]]);
});

test("one verb names the action: the palette, the view's button and the messages say Run", async () => {
  const titles = Object.fromEntries(manifest.contributes.commands.map((c) => [c.command, c.title]));
  assert.equal(titles["r4.triggerWorkflow"], "R4: Run Workflow");
  const source = await readFile(new URL("../src/commands/workflows.ts", import.meta.url), "utf8");
  const texts = source.split("\n").filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line) && !/triggerWorkflow|registerCommand/.test(line)).join("\n");
  assert.ok(!/trigger/i.test(texts), "no 'trigger' in what the command says");
});
