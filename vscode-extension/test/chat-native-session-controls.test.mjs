// Native /new and /stop use the same session controls as the webview (F-16).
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

const SESSION = { id: "s-1", name: "Session one", model: "m", interaction_mode: "chat" };

class FakeBridge extends EventEmitter {
  constructor(handlers = {}) {
    super();
    this.handlers = handlers;
    this.initResult = { session: SESSION, bridge_protocol: 1 };
    this.calls = [];
    this.cancels = 0;
    this.reconnects = 0;
    this.pendingTurns = 0;
    this.started = false;
  }

  get turnInFlight() {
    return this.pendingTurns > 0;
  }

  async ensureStarted() {
    this.started = true;
  }

  async reconnect() {
    this.reconnects++;
    this.started = true;
  }

  async request(method, params = {}) {
    this.calls.push([method, params]);
    if (method === "send_message") this.pendingTurns++;
    try {
      if (this.handlers[method]) return await this.handlers[method](params);
      if (method === "initialize") return this.initResult;
      if (method === "list_sessions") return { sessions: [SESSION] };
      if (method === "dispatch_slash_command") {
        return { handled: true, output: [], state: { session: SESSION } };
      }
      return {};
    } finally {
      if (method === "send_message") this.pendingTurns--;
    }
  }

  cancelTurn() {
    this.cancels++;
  }
}

function makeHost(handlers = {}) {
  const bridge = new FakeBridge(handlers);
  const posts = [];
  const host = new BridgeAgentHost(bridge, (message) => posts.push(message), {});
  return { bridge, host, posts };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));
const calls = (bridge, method) => bridge.calls.filter(([name]) => name === method);

test("bare /new invokes the native newSession path once without dispatch or a turn", async () => {
  const { bridge, host } = makeHost();
  await host.initialize();
  const nativeNew = host.newSession.bind(host);
  let newSessions = 0;
  host.newSession = async () => {
    newSessions++;
    await nativeNew();
  };

  await host.send("/new");

  assert.equal(newSessions, 1);
  assert.equal(bridge.reconnects, 1, "the native new-session path reconnects once");
  assert.equal(calls(bridge, "dispatch_slash_command").length, 0);
  assert.equal(calls(bridge, "send_message").length, 0);
});

test("bare /stop invokes native cancel once while a turn is active", async () => {
  let releaseTurn;
  const { bridge, host, posts } = makeHost({
    send_message: () => new Promise((resolve) => {
      releaseTurn = () => resolve({ response: "", cancelled: true });
    }),
  });
  await host.initialize();
  const nativeCancel = host.cancel.bind(host);
  let cancels = 0;
  host.cancel = () => {
    cancels++;
    nativeCancel();
  };
  const turn = host.send("work");
  while (bridge.pendingTurns === 0) await tick();

  await host.send("/stop");

  assert.equal(cancels, 1);
  assert.equal(bridge.cancels, 1);
  assert.equal(calls(bridge, "dispatch_slash_command").length, 0);
  assert.equal(calls(bridge, "send_message").length, 1, "only the original agent turn");
  assert.equal(posts.some((post) => post.type === "error" && /A turn is running/.test(post.message)), false);
  releaseTurn();
  await turn;
  assert.equal(posts.filter((post) => post.type === "cancelled").length, 1);
});

test("busy /stop cancels before applying a model deferred during the turn", async () => {
  let releaseTurn;
  const { bridge, host } = makeHost({
    send_message: () => new Promise((resolve) => {
      releaseTurn = () => resolve({ response: "", cancelled: true });
    }),
  });
  await host.initialize();
  const cancelTurn = bridge.cancelTurn.bind(bridge);
  bridge.cancelTurn = () => {
    bridge.calls.push(["cancelTurn", {}]);
    cancelTurn();
  };
  const turn = host.send("work");
  while (bridge.pendingTurns === 0) await tick();
  await host.setModel("next-model");

  await host.send("/stop");

  const controlCalls = () => bridge.calls.map(([method]) => method).filter((method) => method === "set_model" || method === "cancelTurn");
  assert.deepEqual(controlCalls(), ["cancelTurn"]);
  releaseTurn();
  await turn;
  assert.deepEqual(controlCalls(), ["cancelTurn", "set_model"], "the deferred choice still applies after the turn");
});

test("only bare forms are native; argument forms retain bridge dispatch", async () => {
  const { bridge, host } = makeHost();
  await host.initialize();
  let newSessions = 0;
  let cancels = 0;
  host.newSession = async () => { newSessions++; };
  host.cancel = () => { cancels++; };

  await host.send("/new later");
  await host.send("/stop later");

  assert.equal(newSessions, 0);
  assert.equal(cancels, 0);
  assert.deepEqual(calls(bridge, "dispatch_slash_command").map(([, params]) => params.command), ["/new later", "/stop later"]);
  assert.equal(calls(bridge, "send_message").length, 0);
});

test("only bare /stop bypasses the busy-slash guard", async () => {
  let releaseTurn;
  const { bridge, host, posts } = makeHost({
    send_message: () => new Promise((resolve) => {
      releaseTurn = () => resolve({ response: "", cancelled: true });
    }),
  });
  await host.initialize();
  let newSessions = 0;
  host.newSession = async () => { newSessions++; };
  const turn = host.send("work");
  while (bridge.pendingTurns === 0) await tick();

  await host.send("/new");
  await host.send("/new later");
  await host.send("/stop later");

  assert.equal(newSessions, 0);
  assert.equal(calls(bridge, "dispatch_slash_command").length, 0);
  assert.equal(posts.filter((post) => post.type === "error" && /A turn is running/.test(post.message)).length, 3);
  releaseTurn();
  await turn;
});

test("/help new and /help stop describe the native controls", async () => {
  const { bridge, host, posts } = makeHost();
  await host.initialize();

  await host.send("/help new");
  await host.send("/help stop");

  const help = posts.filter((post) => post.type === "slashOutput");
  const newHelp = help.find((post) => post.command === "/help new")?.lines[0].text;
  const stopHelp = help.find((post) => post.command === "/help stop")?.lines[0].text;
  assert.match(newHelp, /^\/new .*native/i);
  assert.match(stopHelp, /^\/stop .*native/i);
  assert.match(stopHelp, /mid-turn/i);
  assert.equal(calls(bridge, "dispatch_slash_command").length, 0);
});

test("parity evidence names the native host controls, not generic dispatch", () => {
  const parity = JSON.parse(readFileSync(path.join(rootDir, "parity", "console-parity.json"), "utf8"));
  const newRow = parity.rows.find((row) => row.id === "slash:/new");
  const stopRow = parity.rows.find((row) => row.id === "interaction:esc-ladder");
  assert.equal(newRow.evidence, "vscode-extension/src/bridge/bridge-agent-host.ts");
  assert.match(newRow.note, /native bare \/new/);
  assert.doesNotMatch(newRow.note, /rides dispatch_slash_command/);
  assert.equal(stopRow.evidence, "vscode-extension/src/bridge/bridge-agent-host.ts");
  assert.match(stopRow.note, /native bare \/stop/);
  assert.match(stopRow.note, /BridgeAgentHost\.cancel/);
});
