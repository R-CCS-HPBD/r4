// "R4: Focus Agent", its alias `r4.focusChat` (Cmd+Escape) and a click on a
// Research Companion row land in the R4 Agent view's composer, never in VS
// Code's own Chat (review 2026-12-30, vscode-bridge-persona-02: the next
// thing typed went to another vendor's chat and its sign-in). Signed out,
// the tree views show the sign-in welcome. The Agent view's side of the
// focus request is driven through the real provider in agent-view.test.mjs.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { bundleWebviewModule } from "./webview-lib-bundle.mjs";

const rootDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const vscodeStubPath = path.join(rootDir, "test", "vscode-stub.cjs");
const outDir = mkdtempSync(path.join(os.tmpdir(), "r4-focus-agent-"));
process.on("exit", () => rmSync(outDir, { recursive: true, force: true }));

const require = createRequire(import.meta.url);
const Module = require("node:module");
const originalResolve = Module._resolveFilename;
Module._resolveFilename = function (request, parent, isMain, options) {
  if (request === "vscode") return vscodeStubPath;
  return originalResolve.call(this, request, parent, isMain, options);
};

function bundle(entry, name) {
  const out = path.join(outDir, `${name}.cjs`);
  execFileSync(
    path.join(rootDir, "node_modules", "esbuild", "bin", "esbuild"),
    [entry, "--bundle", "--platform=node", "--format=cjs", `--outfile=${out}`, "--external:vscode"],
    { stdio: "inherit", cwd: rootDir },
  );
  return require(out);
}

const focus = bundle("src/focus-agent.ts", "focus-agent");
const companion = bundle("src/views/companion.ts", "companion");

function hostSources() {
  const files = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (full.endsWith(".ts")) files.push(full);
    }
  };
  walk(path.join(rootDir, "src"));
  assert.ok(files.length > 20);
  return files.map((file) => [path.relative(rootDir, file), readFileSync(file, "utf8")]);
}

/** A command registry like `vscode.commands`, recording what is run. */
function registry() {
  const handlers = new Map();
  const steps = [];
  const commands = {
    registerCommand(id, handler) {
      handlers.set(id, handler);
      return { dispose() {} };
    },
    async executeCommand(command, ...args) {
      steps.push(["command", command, ...args]);
    },
  };
  const view = { focusComposer: (draft) => steps.push(draft === undefined ? ["focusComposer"] : ["focusComposer", draft]) };
  return { commands, handlers, steps, view };
}

/** The Research Companion rows a signed-in user sees. */
async function companionRows() {
  const provider = new companion.CompanionTreeProvider(() => ({}));
  const [header] = await provider.getChildren();
  return provider.getChildren(header);
}

test("focusing the chat runs the R4 Agent view's focus command, then puts the caret in its composer", async () => {
  const { commands, steps, view } = registry();
  await focus.focusAgentComposer(commands.executeCommand, view);
  assert.deepEqual(steps, [["command", "r4.agent.focus"], ["focusComposer"]]);
});

test("R4: Focus Agent and its alias r4.focusChat are one handler: the R4 Agent view's composer", async () => {
  const { commands, handlers, steps, view } = registry();
  const disposables = focus.registerAgentFocusCommands(commands, view);
  assert.deepEqual([...handlers.keys()].sort(), ["r4.companionChat", "r4.focusAgent", "r4.focusChat"]);
  assert.equal(disposables.length, 3);
  for (const id of ["r4.focusAgent", "r4.focusChat"]) {
    steps.length = 0;
    await handlers.get(id)();
    assert.deepEqual(steps, [["command", "r4.agent.focus"], ["focusComposer"]], id);
  }
});

test("a click on a Research Companion row goes to the R4 Agent view with the row's opening line", async () => {
  const rows = await companionRows();
  assert.equal(rows.length, 5);
  for (const row of rows) {
    const { commands, handlers, steps, view } = registry();
    focus.registerAgentFocusCommands(commands, view);
    // What VS Code runs on a click: the row's own command and arguments.
    assert.equal(row.command.command, "r4.companionChat");
    await handlers.get(row.command.command)(...row.command.arguments);
    assert.equal(steps.length, 2, row.label);
    assert.deepEqual(steps[0], ["command", "r4.agent.focus"]);
    const [, starter] = steps[1];
    assert.match(starter, /^[A-Z][^@/]{15,}: $/, "a sentence to finish, not a command of another chat");
    assert.ok(!steps.some((step) => String(step[1]).startsWith("workbench.action.chat")), "never VS Code's own Chat");
    assert.match(row.command.title, /R4 Agent view/);
  }
  assert.equal(new Set(rows.map((row) => row.capability.starter)).size, 5, "each row has its own line");
  // Run without a row (it is hidden from the palette): nothing happens.
  const { commands, handlers, steps, view } = registry();
  focus.registerAgentFocusCommands(commands, view);
  await handlers.get("r4.companionChat")();
  assert.deepEqual(steps, []);
});

test("no command that goes to the R4 chat opens VS Code's own Chat, and the extension registers the three from one place", () => {
  const sources = hostSources();
  // One use is left, and it is not a way to the chat: choosing an R4 model
  // for VS Code's own model picker (chat-model.ts), asked for by name.
  const opens = sources.filter(([, text]) => text.includes("workbench.action.chat.open")).map(([file]) => file);
  assert.deepEqual(opens, [path.join("src", "chat-model.ts")]);
  const extension = sources.find(([file]) => file === path.join("src", "extension.ts"))[1];
  assert.ok(extension.includes("registerAgentFocusCommands("));
  for (const id of ["r4.focusAgent", "r4.focusChat", "r4.companionChat"]) {
    assert.ok(!extension.includes(`registerCommand("${id}"`), `${id} is not registered a second time`);
  }
});

test("a focus request made before the webview is ready is held, then sent once when it is", () => {
  const posts = [];
  const gate = new focus.ComposerFocus((draft) => posts.push(draft));
  // The R4 side bar was never opened: the view is created by the request itself.
  gate.viewCreated();
  gate.request();
  assert.equal(posts.length, 0, "nothing listens yet: a post now would be dropped");
  gate.viewReady();
  assert.equal(posts.length, 1, "sent when the view mounted");
  gate.viewReady();
  assert.equal(posts.length, 1, "not repeated on a later ready");
  // A mounted view gets it at once, every time.
  gate.request();
  gate.request();
  assert.equal(posts.length, 3);
  // The view was re-created (moved to another container): held again.
  gate.viewCreated();
  gate.request();
  assert.equal(posts.length, 3);
  gate.viewReady();
  assert.equal(posts.length, 4);
  assert.deepEqual(posts, [undefined, undefined, undefined, undefined]);
});

test("an opening line asked for before the webview is ready is kept with the held request", () => {
  const posts = [];
  const gate = new focus.ComposerFocus((draft) => posts.push(draft));
  gate.viewCreated();
  gate.request("Help me analyze these results: ");
  // Cmd+Escape while it still loads does not drop the line.
  gate.request();
  gate.viewReady();
  assert.deepEqual(posts, ["Help me analyze these results: "]);
  gate.request();
  assert.deepEqual(posts, ["Help me analyze these results: ", undefined], "the line is offered once");
});

test("the webview runs the composer's focus on the host's focusComposer message only", () => {
  const listeners = [];
  const had = Object.getOwnPropertyDescriptor(globalThis, "window");
  globalThis.window = { addEventListener: (type, listener) => listeners.push([type, listener]) };
  try {
    const bridge = bundleWebviewModule("webview-ui/src/lib/acp-bridge.ts");
    let focused = 0;
    const stop = bridge.onHostFocusRequest(() => {
      focused += 1;
    });
    bridge.initBridge("token");
    const [type, deliver] = listeners[0];
    assert.equal(type, "message");
    deliver({ data: { type: "restoreDraft", text: "x" } });
    assert.equal(focused, 0);
    deliver({ data: { type: "focusComposer" } });
    assert.equal(focused, 1);
    stop();
    deliver({ data: { type: "focusComposer" } });
    assert.equal(focused, 1, "not after the composer is gone");
  } finally {
    if (had) Object.defineProperty(globalThis, "window", had);
    else delete globalThis.window;
  }
});

test("no host text names a control by the ↺ or ⟳ sign: the bar shows words", () => {
  for (const [file, text] of hostSources()) assert.doesNotMatch(text, /[↺⟳]/, file);
});

test("the signed-in state is published as the context key the welcome reads", () => {
  const calls = [];
  const run = (...args) => {
    calls.push(args);
    return Promise.resolve();
  };
  focus.publishSignedIn(run, false);
  focus.publishSignedIn(run, true);
  assert.deepEqual(calls, [["setContext", "r4.signedIn", false], ["setContext", "r4.signedIn", true]]);
});

test("signed out, each tree view has no rows, so its welcome (Sign in to R4) is what shows", async () => {
  const providers = [
    ["src/views/endpoints.ts", "EndpointTreeProvider"],
    ["src/views/jobs.ts", "JobTreeProvider"],
    ["src/views/models.ts", "ModelTreeProvider"],
    ["src/views/mcp.ts", "MCPTreeProvider"],
    ["src/views/workflows.ts", "WorkflowTreeProvider"],
    ["src/views/companion.ts", "CompanionTreeProvider"],
  ];
  for (const [entry, exported] of providers) {
    const mod = bundle(entry, `signed-out-${path.basename(entry, ".ts")}`);
    const Provider = mod[exported];
    assert.equal(typeof Provider, "function", `${entry} exports ${exported}`);
    const provider = new Provider(() => undefined, { get: () => undefined, update: async () => {} });
    const rows = await provider.getChildren();
    assert.deepEqual(rows, [], entry);
  }
});
