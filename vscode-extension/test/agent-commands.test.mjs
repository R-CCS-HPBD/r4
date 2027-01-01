// The palette's way out of a stuck Agent view (review 2026-12-30,
// vscode-acp-rubric-20, -18, -13): restart, settings, the backend choice,
// help; one model list; a missing r4 said before a terminal opens.
import assert from "node:assert/strict";
import { test } from "node:test";
import { bundleWebviewModule } from "./webview-lib-bundle.mjs";

const { registerAgentCommands, backendItems, defaultModelItems, SETTINGS_QUERY } = bundleWebviewModule("src/agent-commands.ts");
const { consoleCliProblem } = bundleWebviewModule("src/console-launch.ts");
const { paneOfMessage, paneErrorText, paneFailure, projectFailure, paneNotInTabText, planRequiredFailure, cancelAnswerText, BACKEND_CHOICES } = bundleWebviewModule("src/view-requests.ts");
const { platformStateOf, isAuthRejection } = bundleWebviewModule("src/platform-state.ts");
const { unknownCommandText } = bundleWebviewModule("src/bridge/unknown-command.ts");

function setup({ backend = "bridge", pick } = {}) {
  const handlers = new Map();
  const log = [];
  let current = backend;
  const deps = {
    commands: {
      registerCommand: (id, handler) => (handlers.set(id, handler), { dispose() {} }),
      executeCommand: async (...args) => void log.push(["run", ...args]),
    },
    view: {
      restartFromCommand: async () => (log.push(["restart"]), true),
      showHelp: () => log.push(["help"]),
    },
    backend: { get: () => current, set: async (value) => void ((current = value), log.push(["set", value])) },
    pick: async (items, title) => (log.push(["pick", title, items.map((i) => `${i.label}:${i.description}`)]), pick?.(items)),
  };
  registerAgentCommands(deps);
  return { handlers, log, backend: () => current };
}

test("R4: Restart Agent restarts and shows the view; R4: Open Settings opens R4's settings; R4: Show Help opens Help", async () => {
  const { handlers, log } = setup();
  assert.deepEqual([...handlers.keys()].sort(), ["r4.agent.chooseBackend", "r4.agent.restart", "r4.openSettings", "r4.showHelp"]);
  await handlers.get("r4.agent.restart")();
  assert.deepEqual(log, [["restart"], ["run", "r4.agent.focus"]]);
  log.length = 0;
  await handlers.get("r4.openSettings")();
  assert.deepEqual(log, [["run", "workbench.action.openSettings", SETTINGS_QUERY]]);
  assert.equal(SETTINGS_QUERY, "@ext:mnagaso.r4-platform");
  log.length = 0;
  await handlers.get("r4.showHelp")();
  assert.deepEqual(log, [["run", "r4.agent.focus"], ["help"]]);
});

test("R4: Choose Agent Backend marks the one in use, writes the choice and restarts; no change, no restart", async () => {
  const chosen = setup({ backend: "bridge", pick: (items) => items.find((i) => i.id === "acp") });
  await chosen.handlers.get("r4.agent.chooseBackend")();
  assert.deepEqual(chosen.log[0][2], ["bridge:in use", "acp:"]);
  assert.deepEqual(chosen.log.slice(1), [["set", "acp"], ["restart"], ["run", "r4.agent.focus"]]);
  assert.equal(chosen.backend(), "acp");
  for (const pick of [() => undefined, (items) => items.find((i) => i.id === "bridge")]) {
    const same = setup({ backend: "bridge", pick });
    await same.handlers.get("r4.agent.chooseBackend")();
    assert.equal(same.log.length, 1, "only the pick");
  }
  assert.deepEqual(backendItems("acp").map((i) => i.description), ["", "in use"]);
  for (const choice of BACKEND_CHOICES) assert.ok(!/wave|VP-\d|ADR-\d|parity/.test(choice.detail));
});

test("R4: Choose Default Model lists the Agent view's ready models by the same names, then the ones not running", () => {
  const ready = [
    { id: "fx-model-a@fixture", label: "fx-model-a · fixture" },
    { id: "fxb-model-z@fixture-b", label: "fxb-model-z · fixture-b" },
    { id: "fx-model-a@other", label: "fx-model-a · other" },
  ];
  const registered = [{ name: "fx-model-a", scope: "system" }, { name: "fx-model-vision", scope: "system" }, { name: "fx-model-staging" }];
  const items = defaultModelItems(ready, registered, "fx-model-vision");
  assert.deepEqual(
    items.map((i) => [i.label, i.model, i.description, i.kind]),
    [
      ["fx-model-a · fixture", "fx-model-a", "ready", undefined],
      ["fxb-model-z · fixture-b", "fxb-model-z", "ready", undefined],
      ["Not running", undefined, undefined, -1],
      ["fx-model-vision", "fx-model-vision", "current default · system", undefined],
      ["fx-model-staging", "fx-model-staging", "", undefined],
    ],
  );
  assert.deepEqual(defaultModelItems([], [], ""), [], "nothing to choose: the command says why instead");
  assert.equal(defaultModelItems(ready, [], "fx-model-a")[0].description, "current default · ready");
});

test("Open Console says a missing r4 instead of opening a terminal that closes", () => {
  const has = (...files) => (file) => files.includes(file);
  assert.equal(consoleCliProblem("/opt/r4/bin/r4", "/usr/bin", has("/opt/r4/bin/r4")), "");
  assert.match(consoleCliProblem("/nowhere/r4", "/usr/bin", has()), /r4 was not found at \/nowhere\/r4\. Set r4\.cliPath/);
  assert.equal(consoleCliProblem("r4", "/usr/bin:/home/u/bin", has("/home/u/bin/r4")), "");
  assert.match(consoleCliProblem("r4", "/usr/bin", has()), /"r4" is not on PATH.*r4\.cliPath/);
  assert.match(consoleCliProblem("r4", undefined, has()), /not on PATH/);
});

test("a view request belongs to a pane or to the chat; a pane's failure reads as one sentence with its next step", () => {
  assert.equal(paneOfMessage("refreshStudio"), "studio");
  assert.equal(paneOfMessage("describeWorkflow"), "studio");
  assert.equal(paneOfMessage("refreshSystem"), "system");
  assert.equal(paneOfMessage("catalogSearch"), "knowledge");
  for (const chat of ["send", "ready", "restart", "newSession", undefined, 3]) assert.equal(paneOfMessage(chat), undefined);
  assert.equal(
    paneErrorText("studio", "R4 ACP output closed", true),
    "Studio could not load: the r4 program it reads (r4 acp) did not start. R4 ACP output closed. Check the setting r4.cliPath, then Retry.",
  );
  assert.equal(paneErrorText("system", "skill not found", false), "System could not do that: skill not found.");
  assert.equal(paneNotInTabText("knowledge"), "Knowledge is in the side bar's R4 Agent view. This tab carries one chat.");
});

test("an unknown slash line names the nearest command and where the list is; it never runs it", () => {
  const names = ["workflow", "help", "model", "mode"];
  assert.equal(unknownCommandText("/workflw list", names), "There is no command /workflw. Did you mean /workflow? Type / to see the list.");
  assert.equal(unknownCommandText("/nosuchcommand", names), "There is no command /nosuchcommand. Type / to see the list.");
  assert.equal(unknownCommandText("/hlp", names), "There is no command /hlp. Did you mean /help? Type / to see the list.");
});

// ── Repair after review (slice 4, round 1) ──────────────────────────────────

test("Open Console finds r4.exe or r4.cmd on a Windows PATH", () => {
  const has = (...files) => (file) => files.includes(file);
  const win = { platform: "win32", pathExt: ".COM;.EXE;.BAT;.CMD" };
  assert.equal(consoleCliProblem("r4", "C:\\Windows;C:\\Tools", has("C:\\Tools\\r4.EXE"), win), "");
  assert.equal(consoleCliProblem("r4", "C:\\Tools", has("C:\\Tools\\r4.CMD"), { platform: "win32" }), "", "the default PATHEXT");
  assert.equal(consoleCliProblem("r4.exe", "C:\\Tools", has("C:\\Tools\\r4.exe"), win), "");
  assert.match(consoleCliProblem("r4", "C:\\Tools", has(), win), /not on PATH/);
  assert.match(consoleCliProblem("r4", "/usr/bin", has("/usr/bin/r4.EXE"), { platform: "linux" }), /not on PATH/, "no extensions elsewhere");
});

test("a project request is not a pane's; its failure names the project, the cause and the next step", () => {
  assert.equal(paneOfMessage("createProject"), undefined);
  assert.equal(paneOfMessage("switchProject"), undefined);
  assert.deepEqual(projectFailure({ type: "createProject", projectId: "uxproj" }, "R4 ACP output closed", true), {
    action: "create",
    projectId: "uxproj",
    message: 'Project "uxproj" was not created: the r4 program that keeps projects (r4 acp) did not start. R4 ACP output closed. Check the setting r4.cliPath, then try again.',
  });
  assert.equal(
    projectFailure({ type: "switchProject", projectId: "p2" }, "unknown project", false).message,
    'The project was not changed to "p2": unknown project. Try again, or choose another id.',
  );
  assert.equal(projectFailure({ type: "refreshStudio" }, "x", false), undefined);
});

test("a pane's failed load offers Retry; a failed action says the button only reloads", () => {
  assert.deepEqual(paneFailure("studio", "refreshStudio", "bad gateway", false), { message: "Studio could not load: bad gateway.", action: false });
  assert.deepEqual(paneFailure("studio", "runWorkflow", "no such workflow", false), { message: "Studio could not do that: no such workflow.", action: true });
  assert.equal(paneFailure("studio", "runWorkflow", "closed", true).action, false, "the helper is down: Retry starts it again");
});

test("a start refused for want of a plan is said as the server said it; any other failure is not this one", () => {
  const refused = (message, data) => Object.assign(new Error(message), { name: "AcpRequestError", data });
  const text = `Internal error: nothing was started. Plan first: \`r4 workflow plan NAME\`, then \`r4 workflow commit NAME --plan plan.json\` ${"x".repeat(600)}`;
  assert.deepEqual(planRequiredFailure(refused(text, { code: "workflows.plan_required" })), { message: `${text}.`, action: true });
  assert.equal(planRequiredFailure(refused("no such workflow", { code: "workflows.not_found" })), undefined);
  assert.equal(planRequiredFailure(refused("no such workflow")), undefined);
  assert.equal(planRequiredFailure(refused("odd", "workflows.plan_required")), undefined);
  assert.equal(planRequiredFailure({ data: { code: "workflows.plan_required" } }), undefined, "not an error: no message to show");
  assert.equal(planRequiredFailure(undefined), undefined);
});

test("a cancel answer's sentence is shown; an answer without one says nothing", () => {
  assert.equal(cancelAnswerText({ ok: true, cancel_state: "cancel_requested", message: "Cancel requested; the work may still be running." }), "Cancel requested; the work may still be running.");
  assert.equal(cancelAnswerText({ ok: true, status: "cancelled" }), undefined);
  assert.equal(cancelAnswerText({ message: "  " }), undefined);
  assert.equal(cancelAnswerText({ message: 7 }), undefined);
  assert.equal(cancelAnswerText(null), undefined);
});

test("what the platform answered: no source, refused, silent, empty and ready are five states", () => {
  const of = (sources, answered, rejected, ready) => platformStateOf({ sources, answered, rejected, ready });
  assert.equal(of(0, 0, 0, 0), "signed-out");
  assert.equal(of(2, 0, 0, 0), "unreachable");
  assert.equal(of(2, 0, 1, 0), "expired");
  assert.equal(of(2, 1, 1, 0), "no-model", "one source answered");
  assert.equal(of(1, 1, 0, 3), "ready");
  assert.equal(isAuthRejection({ status: 401 }), true);
  assert.equal(isAuthRejection({ status: 0 }), false);
  assert.equal(isAuthRejection(new Error("ECONNREFUSED")), false);
});
