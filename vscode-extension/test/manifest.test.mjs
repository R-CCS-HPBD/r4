import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const manifest = JSON.parse(
  await readFile(new URL("../package.json", import.meta.url), "utf8"),
);

test("routes BYOK utility requests through the selected agent model", () => {
  assert.equal(
    manifest.contributes.configurationDefaults["chat.byokUtilityModelDefault"],
    "mainAgent",
  );
  assert.equal(
    manifest.contributes.configuration.properties[
      "chat.byokUtilityModelDefault"
    ],
    undefined,
  );
  assert.equal(
    manifest.contributes.languageModelChatProviders[0].vendor,
    "r4",
  );
});

test("contributes the console-in-editor command and the bridge settings (ADR-103)", () => {
  assert.ok(manifest.contributes.commands.some((command) => command.command === "r4.openConsole"));
  const props = manifest.contributes.configuration.properties;
  assert.equal(props["r4.pythonPath"].default, "");
  assert.deepEqual(props["r4.agent.backend"].enum, ["acp", "bridge"]);
  assert.equal(props["r4.agent.backend"].default, "bridge");
});

test("contributes a dedicated R4 Agent webview without replacing Copilot surfaces", () => {
  const views = manifest.contributes.views["r4-platform"];
  assert.deepEqual(
    views.find((view) => view.id === "r4.agent"),
    { id: "r4.agent", name: "Agent", type: "webview", initialSize: 6 },
  );
  assert.ok(
    manifest.contributes.commands.some((command) => command.command === "r4.focusAgent"),
  );
  assert.ok(manifest.contributes.chatParticipants.some((participant) => participant.id === "r4.chat"));
  assert.ok(manifest.contributes.languageModelChatProviders.some((provider) => provider.vendor === "r4"));
  assert.ok(manifest.contributes.mcpServerDefinitionProviders.some((provider) => provider.id === "r4"));
});

// ── Review 2026-12-30: first open, one name per thing ────────────────────

const TREE_VIEWS = ["r4.endpoints", "r4.jobs", "r4.models", "r4.mcp", "r4.workflows", "r4.companion"];

function paletteHidden(commandId) {
  return manifest.contributes.menus.commandPalette.some(
    (entry) => entry.command === commandId && entry.when === "false",
  );
}

test("first open gives the height to the Agent view: the six tree views start collapsed", () => {
  const views = manifest.contributes.views["r4-platform"];
  assert.equal(views[0].id, "r4.agent", "the Agent view is first");
  assert.ok(views[0].initialSize > 1);
  assert.equal(views[0].visibility, undefined, "the Agent view starts open");
  for (const id of TREE_VIEWS) {
    assert.equal(views.find((view) => view.id === id)?.visibility, "collapsed", id);
  }
});

test("signed out, every tree view offers the sign-in control instead of a bare 'Not connected' row", () => {
  const welcome = manifest.contributes.viewsWelcome;
  for (const id of TREE_VIEWS) {
    const entry = welcome.find((item) => item.view === id);
    assert.ok(entry, `${id} has a welcome`);
    assert.match(entry.contents, /\[Sign in to R4\]\(command:r4\.login\)/);
    // Only when known to be signed out: an unset key (start-up) shows nothing.
    assert.equal(entry.when, "r4.signedIn == false");
  }
  assert.ok(manifest.contributes.commands.some((command) => command.command === "r4.login"));
});

test("no key and no palette entry leads to VS Code's own chat: Cmd+Escape focuses the R4 Agent view", () => {
  const keys = manifest.contributes.keybindings;
  const escape = keys.find((binding) => binding.mac === "cmd+escape");
  // The chord keeps the id main binds it to (chat-tab-keybindings.test.mjs);
  // that id is an alias of "R4: Focus Agent" with the same handler
  // (focus-agent.test.mjs), so the key lands in the R4 composer.
  assert.equal(escape.command, "r4.focusChat");
  assert.ok(keys.some((binding) => binding.command === "r4.focusAgent"), "R4: Focus Agent has a chord of its own");
  assert.ok(!keys.some((binding) => /^workbench\.action\.chat\./.test(binding.command)));
  // One palette name for "go to the R4 chat"; the alias and the tree-item
  // action that needs an argument are not listed.
  assert.ok(paletteHidden("r4.focusChat"));
  assert.ok(paletteHidden("r4.companionChat"));
  assert.ok(!paletteHidden("r4.focusAgent"));
});

test("every command the palette lists has its own title", () => {
  const listed = manifest.contributes.commands.filter((command) => !paletteHidden(command.command));
  const seen = new Map();
  for (const command of listed) {
    assert.equal(seen.get(command.title), undefined, `'${command.title}' names ${seen.get(command.title)} and ${command.command}`);
    seen.set(command.title, command.command);
  }
  // The pane-title '+' opens an editor tab; it is not the bar's "New chat".
  const tabNew = manifest.contributes.commands.find((command) => command.command === "r4.tab.new");
  assert.equal(tabNew.title, "R4: New Chat in Editor Tab");
});

// ── Review 2026-12-30: one prefix, the recovery commands, plain settings ──

test("every palette command is titled R4: … and none has another category", () => {
  for (const command of manifest.contributes.commands) {
    assert.equal(command.category, undefined, command.command);
    assert.match(command.title, /^R4: (?!R4:)/, command.command);
  }
});

test("the stuck state has palette entries: restart, settings, the backend, help", () => {
  const titles = Object.fromEntries(manifest.contributes.commands.map((command) => [command.command, command.title]));
  assert.equal(titles["r4.agent.restart"], "R4: Restart Agent");
  assert.equal(titles["r4.openSettings"], "R4: Open Settings");
  assert.equal(titles["r4.agent.chooseBackend"], "R4: Choose Agent Backend");
  assert.equal(titles["r4.showHelp"], "R4: Show Help");
  assert.equal(titles["r4.selectModel"], "R4: Choose Default Model");
  for (const id of ["r4.agent.restart", "r4.openSettings", "r4.agent.chooseBackend", "r4.showHelp"]) assert.ok(!paletteHidden(id), id);
});

test("settings are described in the user's words: no plan codes, and the backend says what each choice does", () => {
  const props = manifest.contributes.configuration.properties;
  for (const [key, prop] of Object.entries(props)) {
    const words = [prop.description, prop.markdownDescription, ...(prop.enumDescriptions ?? [])].filter(Boolean).join(" ");
    assert.ok(!/\bwave\b|VP-\d|ADR-\d|parity plan/i.test(words), key);
  }
  const backend = props["r4.agent.backend"];
  assert.match(backend.description, /bridge \(the default\)/);
  assert.match(backend.description, /R4: Restart Agent/);
  assert.ok(!/becomes the default/.test(backend.description));
  assert.equal(backend.enumDescriptions.length, backend.enum.length);
  assert.match(backend.enumDescriptions[backend.enum.indexOf("bridge")], /The default/);
  assert.match(props["r4.defaultModel"].description, /@r4/);
});

// ── Review 2026-12-30: tree rows, the status bar item, the job commands ──

/** A `viewItem =~ /…/` clause of a menu's `when`, as the regular expression VS Code builds. */
function viewItemPattern(when) {
  const source = /viewItem =~ \/(.+)\/(?: |$)/.exec(when)?.[1];
  assert.ok(source, when);
  return new RegExp(source);
}

test("a row that is not a job carries no job action; an error row carries Retry", () => {
  const menus = manifest.contributes.menus["view/item/context"];
  const details = viewItemPattern(menus.find((entry) => entry.command === "r4.jobLogs").when);
  for (const value of ["job-error", "job-empty", "job-unavailable"]) assert.ok(!details.test(value), value);
  for (const value of ["job-running", "job-failed", "job-completed", "job-queued"]) assert.ok(details.test(value), value);
  const retry = menus.find((entry) => entry.command === "r4.retryView");
  assert.equal(retry.group, "inline");
  const rows = viewItemPattern(retry.when);
  for (const value of ["job-error", "endpoint-error", "model-error", "mcp-error", "workflow-error"]) assert.ok(rows.test(value), value);
  assert.ok(!rows.test("job-failed"), "a failed job is a job, not a failed load");
  assert.ok(paletteHidden("r4.retryView"), "the row's retry is not a palette entry");
});

test("the status bar item exists from startup, and its menu and the run command are named", () => {
  assert.ok(manifest.activationEvents.includes("onStartupFinished"), "the item does not wait for a click on the R4 icon");
  const titles = Object.fromEntries(manifest.contributes.commands.map((command) => [command.command, command.title]));
  assert.equal(titles["r4.account"], "R4: Account and Source");
  assert.equal(titles["r4.triggerWorkflow"], "R4: Run Workflow");
  assert.ok(!Object.values(titles).some((title) => /Trigger/.test(title)), "one verb: Run");
});
