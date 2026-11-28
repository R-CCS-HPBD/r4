const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vscode = require("vscode");

const { SESSION, writeStubPython } = require("./stub-companion.cjs");

/** Poll `check` until it returns a truthy value or `ms` passes (`what` may be
 * a function, read when the wait times out). */
async function eventually(check, what, ms = 30_000) {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${typeof what === "function" ? what() : what}`);
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

function readLog(file) {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
}

/** The index of the first line after `from` that `match`es (-1 when none). */
function indexAfter(lines, from, match) {
  const at = lines.slice(from + 1).findIndex(match);
  return at < 0 ? -1 : from + 1 + at;
}

/** argv, initialize, the inbox-woken turn, then the host's after-turn refresh. */
function turnCompleted(lines) {
  const spawn = lines.findIndex((l) => Array.isArray(l.argv));
  const init = indexAfter(lines, spawn, (l) => l.method === "initialize");
  const turn = indexAfter(lines, init, (l) => l.method === "send_message");
  const after = indexAfter(lines, turn, (l) => l.method === "get_session_changes");
  return spawn >= 0 && init > 0 && turn > 0 && after > 0 ? { spawn: lines[spawn], turn: lines[turn] } : null;
}

function tabLabels() {
  return vscode.window.tabGroups.all.flatMap((group) => group.tabs.map((tab) => tab.label));
}

function isChatTab(tab) {
  return tab.input instanceof vscode.TabInputWebview && tab.input.viewType.endsWith("r4.chatTab");
}

/** Every label a chat tab (`r4.chatTab` webview) took, in order. */
function watchChatTabLabels() {
  const seen = [];
  const keep = (tab) => {
    if (isChatTab(tab)) seen.push(tab.label);
  };
  const sub = vscode.window.tabGroups.onDidChangeTabs((e) => [...e.opened, ...e.changed].forEach(keep));
  return { seen, dispose: () => sub.dispose() };
}

/** Lines after the woken turn's send_message (null until it was sent). */
function afterTurnSent(lines) {
  const turn = lines.findIndex((l) => l.method === "send_message");
  return turn < 0 ? null : lines.slice(turn + 1);
}

/**
 * Open a chat tab on `scenario`, put an editor in front of it (so the tab is
 * in the background, where its title shows `!` for an error or a card), then
 * let the stub wake the turn. Returns the wire log path and the label watch.
 */
async function backgroundTabTurn(scratch, scenario) {
  const log = path.join(scratch, `${scenario}.jsonl`);
  const gate = path.join(scratch, `${scenario}.gate`);
  Object.assign(process.env, {
    R4_STUB_COMPANION_LOG: log,
    R4_STUB_COMPANION_SCENARIO: scenario,
    R4_STUB_COMPANION_WAKE_GATE: gate,
    R4_STUB_COMPANION_TURN_MS: "400",
  });
  await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  const labels = watchChatTabLabels();
  await vscode.commands.executeCommand("r4.tab.new");
  await eventually(() => readLog(log).some((l) => l.method === "list_slash_commands"), "the tab's bridge to initialize");
  await vscode.window.showTextDocument(await vscode.workspace.openTextDocument({ content: "" }), { preview: false });
  const chat = vscode.window.tabGroups.all.flatMap((group) => group.tabs).find(isChatTab);
  assert.ok(chat && !chat.isActive, "the chat tab is in the background");
  fs.writeFileSync(gate, "");
  return { log, labels };
}

const MARKED = { running: `● ${SESSION.name}`, attention: `! ${SESSION.name}` };

// S-VP2f (DEC-VP3C): the real extension, in a real extension host, on the
// bridge backend against the stub companion (test/stub-companion.cjs, no LLM).
// The webviews load for real and send `ready`; the turn is the one an
// ADR-114 session_inbox line wakes, since a test cannot type into a webview.
// The approval card round trip (an answer given on the card) is pinned by
// test/bridge-turn-acceptance.test.mjs over the same host classes and the
// same stub process.
// Review 2026-11-24: the wire log alone cannot tell a finished turn from a
// failed one (the host's after-turn refresh runs after both), so the sidebar
// test proves spawn and the send_message round trip only. The chat-tab tests
// read what the user sees instead, the tab's title (tab-title.ts: `●` while a
// turn runs, `!` for an error or a card in a background tab). A finished turn
// in a background tab ends on the bare name; a failed one ends on `! name`
// (red with finishTurn replaced by a throw). The card test sees `! name`
// while the turn still waits, with no answer and no after-turn refresh on
// the wire. First in this file: the sidebar view must resolve while the
// backend setting says `bridge`.
suite("R4 bridge backend in the extension host (S-VP2f)", function () {
  this.timeout(60_000);
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "r4-ext-host-bridge-"));
  const config = () => vscode.workspace.getConfiguration("r4");
  const stubEnv = ["LOG", "SCENARIO", "WAKE_GATE", "TURN_MS"].map((key) => `R4_STUB_COMPANION_${key}`);
  let labels = null;

  suiteSetup(async function () {
    if (process.platform === "win32") this.skip();
    process.env.R4_STUB_COMPANION_SCENARIO = "wake";
    delete process.env.R4_SESSION_BUS_WAKE;
    await config().update("pythonPath", writeStubPython(scratch), vscode.ConfigurationTarget.Global);
    await config().update("agent.backend", "bridge", vscode.ConfigurationTarget.Global);
  });

  teardown(() => labels?.dispose());

  suiteTeardown(async () => {
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    await config().update("pythonPath", undefined, vscode.ConfigurationTarget.Global);
    await config().update("agent.backend", undefined, vscode.ConfigurationTarget.Global);
    for (const key of stubEnv) delete process.env[key];
    fs.rmSync(scratch, { recursive: true, force: true });
  });

  test("the sidebar agent view runs a turn through the companion bridge", async () => {
    const log = path.join(scratch, "sidebar.jsonl");
    process.env.R4_STUB_COMPANION_LOG = log;
    const extension = vscode.extensions.getExtension("mnagaso.r4-platform");
    await extension.activate();
    await vscode.commands.executeCommand("r4.focusAgent");

    const seen = await eventually(() => turnCompleted(readLog(log)), "the sidebar's turn through the stub companion");
    assert.deepEqual(seen.spawn.argv.slice(0, 3), ["-m", "r4.companion.ui.bridge_server", "--fs-root"]);
    assert.match(seen.turn.params.text, /session_inbox/, "the inbox wake turn reached the companion");
  });

  test("a chat tab finishes a background turn and takes the session's name", async () => {
    const run = await backgroundTabTurn(scratch, "wake");
    labels = run.labels;
    const saw = () => labels.seen.join(" | ");

    await eventually(() => turnCompleted(readLog(run.log)), "the chat tab's turn through the stub companion");
    const ran = () => labels.seen.indexOf(MARKED.running);
    await eventually(() => ran() >= 0 && labels.seen.slice(ran()).includes(SESSION.name), () => `● then the bare name (saw ${saw()})`);
    assert.ok(!labels.seen.includes(MARKED.attention), `the turn ended without an error (saw ${saw()})`);
    assert.ok(tabLabels().includes(SESSION.name), `a tab titled "${SESSION.name}" (have ${tabLabels().join(", ")})`);
  });

  test("a background chat tab shows the woken turn's approval card", async () => {
    const run = await backgroundTabTurn(scratch, "wake-approval");
    labels = run.labels;

    const wire = () => readLog(run.log).map((line) => line.method || Object.keys(line)[0]);
    const saw = () => `"${MARKED.attention}" (saw ${labels.seen.join(" | ")}; wire ${wire().join(", ")})`;
    await eventually(() => labels.seen.includes(MARKED.attention), saw);
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    const after = afterTurnSent(readLog(run.log));
    assert.ok(after, "the woken turn reached the companion");
    const moves = after.filter((line) => line.method || line.approval_response || line.cancel_turn);
    assert.deepEqual(moves, [], "the turn waits on its card: no answer, no after-turn refresh");
  });
});


suite("R4 extension host", () => {
  test("activates and registers the Agent view command", async () => {
    const extension = vscode.extensions.getExtension("mnagaso.r4-platform");
    assert.ok(extension, "R4 extension is installed in the test host");

    await extension.activate();

    assert.equal(extension.isActive, true);
    const commands = await vscode.commands.getCommands(true);
    assert.ok(commands.includes("r4.focusAgent"));
    await vscode.commands.executeCommand("r4.focusAgent");
  });
});
