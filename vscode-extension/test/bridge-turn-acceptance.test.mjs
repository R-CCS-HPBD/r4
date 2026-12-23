// S-VP2f (DEC-VP3C): the bridge backend end to end against a stub companion,
// the automated gate that replaces the maintainer's manual try before the
// default backend flips to `bridge` (S-VP3c).
//
// Everything below the webview is the extension's own code: the webview's
// messages go through `routeBridgeViewMessage` to `BridgeAgentHost`, which
// drives `CompanionBridge`, which spawns a REAL child process
// (`<python> -m r4.companion.ui.bridge_server --fs-root <ws>`; the "python" is
// test/stub-companion.cjs behind a shell launcher) and speaks the JSONL wire
// over its pipes. No LLM, no gateway, no r4 Python. The same stub runs inside
// a real VS Code extension host in test/extension-host.test.cjs.
//
// Fails when the approval round trip breaks (no card, a card without its
// options, the answer never reaching the companion, the wrong decision on
// the wire) or the turn does not complete (no streamed text, no
// assistantComplete, the session left running, a stop that never ends it).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.join(testDir, "..");
// realpath: macOS tmpdir is a symlink (/var -> /private/var) and the stub reports its real cwd.
const scratch = realpathSync(mkdtempSync(path.join(os.tmpdir(), "r4-bridge-turn-")));
const outDir = path.join(scratch, "bundle");
execFileSync(
  path.join(rootDir, "node_modules", "esbuild", "bin", "esbuild"),
  [
    "src/bridge/companion-bridge.ts",
    "src/bridge/bridge-agent-host.ts",
    "src/bridge/bridge-view-router.ts",
    "--bundle",
    "--platform=node",
    "--format=cjs",
    "--out-extension:.js=.cjs",
    `--outdir=${outDir}`,
  ],
  { stdio: "inherit", cwd: rootDir },
);
const require = createRequire(import.meta.url);
const { CompanionBridge } = require(path.join(outDir, "companion-bridge.cjs"));
const { BridgeAgentHost } = require(path.join(outDir, "bridge-agent-host.cjs"));
const { routeBridgeViewMessage } = require(path.join(outDir, "bridge-view-router.cjs"));
const { APPROVAL, SESSION, TURN_ID, writeStubPython } = require(path.join(testDir, "stub-companion.cjs"));

const python = writeStubPython(scratch);
const skip = process.platform === "win32" ? "the stub launcher is a POSIX shell script" : false;
const bridges = [];

after(async () => {
  for (const bridge of bridges) await bridge.shutdown();
  rmSync(scratch, { recursive: true, force: true });
});

/** The webview's side: what the host posted, and the messages it sends. */
class ViewDriver {
  constructor(name, scenario = "approval") {
    this.log = path.join(scratch, `${name}.jsonl`);
    this.workspace = path.join(scratch, `${name}-ws`);
    mkdirSync(this.workspace);
    this.posts = [];
    this.waiters = [];
    this.bridge = new CompanionBridge({
      python,
      workspace: this.workspace,
      env: { R4_STUB_COMPANION_LOG: this.log, R4_STUB_COMPANION_SCENARIO: scenario },
      killGraceMs: 200,
      initTimeoutMs: 10_000,
    });
    bridges.push(this.bridge);
    this.host = new BridgeAgentHost(this.bridge, (message) => this.onPost(message));
  }

  onPost(message) {
    this.posts.push(message);
    this.waiters = this.waiters.filter((w) => !w(message));
  }

  /** The webview sends one message (nonce-checked upstream, as in the view). */
  send(message) {
    return routeBridgeViewMessage(this.host, message, { afterReady: async () => {} });
  }

  /** The first post of `type` (already posted or still to come). */
  waitFor(type, timeoutMs = 10_000) {
    const seen = this.posts.find((p) => p.type === type);
    if (seen) return Promise.resolve(seen);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`no ${type} post within ${timeoutMs} ms; got ${this.types().join(",")}`)), timeoutMs);
      this.waiters.push((message) => {
        if (message.type !== type) return false;
        clearTimeout(timer);
        resolve(message);
        return true;
      });
    });
  }

  of(type) {
    return this.posts.filter((p) => p.type === type);
  }

  types() {
    return this.posts.map((p) => p.type);
  }

  /** The lines the companion received, in order (argv first). */
  received() {
    if (!existsSync(this.log)) return [];
    return readFileSync(this.log, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  }

  approvalAnswers() {
    return this.received().filter((l) => l.approval_response).map((l) => l.approval_response);
  }
}

/** `promise`, or a clear failure after `ms` (a broken round trip hangs the turn). */
function within(promise, what, ms = 10_000) {
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} did not finish within ${ms} ms`)), ms);
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

/** ready → the stub's session; then a message whose turn asks for approval.
 * `turn` settles when the webview's `send` has run the whole turn. */
async function turnAwaitingApproval(name) {
  const view = new ViewDriver(name);
  await view.send({ type: "ready" });
  const sent = view.send({ type: "send", text: "write the notes" });
  const card = await view.waitFor("approvalRequest");
  return { view, turn: within(sent, "the turn"), card };
}

function lastSessionState(view) {
  return view.of("sessionState").at(-1)?.state;
}

test("ready spawns the companion with the console's argv and selects its session", { skip, timeout: 30_000 }, async () => {
  const view = new ViewDriver("ready");
  await view.send({ type: "ready" });
  const [spawn, init] = view.received();
  assert.deepEqual(spawn.argv, ["-m", "r4.companion.ui.bridge_server", "--fs-root", view.workspace]);
  assert.equal(spawn.cwd, view.workspace);
  assert.equal(init.method, "initialize");
  assert.equal(view.of("backendInfo")[0].backend, "bridge");
  assert.equal(view.of("sessionSelected")[0].session.id, SESSION.id);
  assert.equal(view.of("status").at(-1).status, "ready");
  assert.deepEqual(view.of("error"), []);
});

test("approve once: the card, the answer on the wire, the turn completes", { skip, timeout: 30_000 }, async () => {
  const { view, turn, card } = await turnAwaitingApproval("once");
  assert.equal(card.sessionId, SESSION.id);
  assert.equal(card.tool, APPROVAL.tool);
  assert.equal(card.description, APPROVAL.description);
  assert.deepEqual(card.options, ["once", "always", "reject"], "the card offers the companion's options");
  assert.equal(lastSessionState(view), "running", "the turn waits on the human");
  assert.deepEqual(view.approvalAnswers(), [], "nothing answers the ask by itself");

  await view.send({ type: "approvalDecision", id: card.id, decision: "once" });
  await turn;

  assert.deepEqual(view.approvalAnswers(), [{ id: card.id, decision: "once" }]);
  assert.deepEqual(view.of("approvalResolved").map((p) => p.decision), ["once"]);
  assert.equal(view.of("turnOpened")[0].turnId, TURN_ID);
  assert.equal(view.of("assistantDelta").map((p) => p.text).join(""), "wrote notes.md (once)");
  assert.equal(view.of("assistantComplete")[0].text, "wrote notes.md (once)");
  assert.equal(lastSessionState(view), "idle");
  assert.deepEqual(view.of("error"), []);
  assert.ok(view.received().some((l) => l.method === "get_session_changes"), "the host refreshed after the turn");
});

test("reject: the companion hears no, the turn still completes", { skip, timeout: 30_000 }, async () => {
  const { view, turn, card } = await turnAwaitingApproval("reject");
  await view.send({ type: "approvalDecision", id: card.id, decision: "reject" });
  await turn;
  assert.deepEqual(view.approvalAnswers(), [{ id: card.id, decision: "reject" }]);
  assert.equal(view.of("assistantComplete")[0].text, "the user rejected write_file; nothing was written");
  assert.equal(lastSessionState(view), "idle");
});

test("always (this session): the companion hears always, the turn completes", { skip, timeout: 30_000 }, async () => {
  const { view, turn, card } = await turnAwaitingApproval("always");
  await view.send({ type: "approvalDecision", id: card.id, decision: "always" });
  await turn;
  assert.deepEqual(view.approvalAnswers(), [{ id: card.id, decision: "always" }]);
  assert.equal(view.of("assistantComplete")[0].text, "wrote notes.md (always)");
  assert.equal(lastSessionState(view), "idle");
});

test("an answer the wire does not know goes out as reject; a second answer is dropped", { skip, timeout: 30_000 }, async () => {
  const { view, turn, card } = await turnAwaitingApproval("unknown");
  await view.send({ type: "approvalDecision", id: card.id, decision: "always-project" });
  await turn;
  await view.send({ type: "approvalDecision", id: card.id, decision: "once" });
  assert.deepEqual(view.approvalAnswers(), [{ id: card.id, decision: "reject" }]);
  assert.match(view.of("assistantComplete")[0].text, /rejected/);
});

test("stop while the card is open: the turn ends cancelled and the card expires", { skip, timeout: 30_000 }, async () => {
  const { view, turn, card } = await turnAwaitingApproval("stop");
  await view.send({ type: "cancel" });
  await turn;
  assert.ok(view.received().some((l) => l.cancel_turn === true), "the stop reached the companion");
  assert.deepEqual(view.approvalAnswers(), []);
  assert.equal(view.of("cancelled").length, 1);
  assert.deepEqual(view.of("approvalResolved"), [{ type: "approvalResolved", sessionId: SESSION.id, id: card.id, decision: "expired" }]);
  assert.equal(lastSessionState(view), "idle");
});

test("the extension-host scenario: an inbox line wakes a turn that completes without a card", { skip, timeout: 30_000 }, async () => {
  const saved = process.env.R4_SESSION_BUS_WAKE;
  delete process.env.R4_SESSION_BUS_WAKE;
  try {
    const view = new ViewDriver("wake", "wake");
    await view.send({ type: "ready" });
    const done = await view.waitFor("assistantComplete");
    assert.match(done.text, /^read the inbox: /);
    await eventuallyIdle(view);
    const methods = view.received().map((l) => l.method).filter(Boolean);
    const turn = methods.indexOf("send_message");
    assert.ok(turn > methods.indexOf("initialize"), "the woken turn ran after initialize");
    assert.ok(methods.indexOf("get_session_changes", turn) > turn, "the after-turn refresh the extension-host test waits for");
    assert.deepEqual(view.of("approvalRequest"), []);
    assert.deepEqual(view.of("error"), []);
  } finally {
    if (saved !== undefined) process.env.R4_SESSION_BUS_WAKE = saved;
  }
});

async function eventuallyIdle(view) {
  for (let i = 0; i < 100 && !view.received().some((l) => l.method === "get_session_plan"); i++) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.equal(lastSessionState(view), "idle");
}
