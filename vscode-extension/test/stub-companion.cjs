// A stub companion bridge (S-VP2f, DEC-VP3C): a real child process that
// speaks the JSONL wire of `python -m r4.companion.ui.bridge_server` with
// scripted answers and no LLM. Used by test/bridge-turn-acceptance.test.mjs
// (node --test) and test/extension-host.test.cjs (the real extension host).
//
// The line shapes copy r4/src/r4/companion/ui/bridge_server.py: replies
// `{id, ok, result}`, one-way `{"event": {...}}`, the legacy
// `{"approval_request": {...}}` beside its canonical control envelope, a
// send_message result `{response, state, turn_id}` (`cancelled` on a stop),
// and the out-of-band `approval_response` / `cancel_turn` lines it reads.
//
// Env: R4_STUB_COMPANION_LOG, a file the spawn argv and every received line
// are appended to (JSONL);
// R4_STUB_COMPANION_SCENARIO, "approval" (default: a turn asks to approve a
// write_file call and waits for the answer), "wake" (after initialize, an
// ADR-114 session_inbox line wakes a turn that answers without asking) or
// "wake-approval" (the woken turn asks to approve write_file and waits);
// R4_STUB_COMPANION_WAKE_GATE, a file the wake waits for (polled), so a test
// can arrange the view before the turn starts;
// R4_STUB_COMPANION_TURN_MS, how long a turn that answers without asking
// runs before it answers (default 0).
"use strict";

const fs = require("node:fs");
const path = require("node:path");

const SESSION = { id: "stub-1", name: "Stub session", model: "stub-model", interaction_mode: "chat" };
const TURN_ID = "t-1";
const APPROVAL = {
  tool: "write_file",
  description: "write notes.md",
  agent: "",
  risk_tier: "risky",
  session_approval_allowed: true,
  fenced: false,
  fence_reason: "",
  options: ["once", "always", "reject"],
};
const APPROVES = new Set(["once", "always"]);

const scenario = process.env.R4_STUB_COMPANION_SCENARIO || "approval";
const logFile = process.env.R4_STUB_COMPANION_LOG || "";
let approvalSeq = 0;
let pendingTurn = null;
let woke = false;

function emit(line) {
  process.stdout.write(`${JSON.stringify(line)}\n`);
}

function reply(id, result) {
  emit({ id, ok: true, result });
}

function event(type, message, data = {}) {
  emit({ event: { type, message, data } });
}

function snapshot() {
  return { session: SESSION };
}

function finishTurn(text, extra = {}) {
  const turn = pendingTurn;
  if (!turn) return; // stopped while it ran
  pendingTurn = null;
  event("response_start", "");
  if (text) event("response_chunk", text);
  event("response_done", "");
  reply(turn.id, { response: text, state: snapshot(), turn_id: TURN_ID, ...extra });
}

function askApproval() {
  approvalSeq += 1;
  pendingTurn.approvalId = approvalSeq;
  const request = { id: approvalSeq, ...APPROVAL };
  emit({ type: "approval_request", payload: { request_id: approvalSeq, tool: APPROVAL.tool, session_id: SESSION.id } });
  emit({ approval_request: request });
}

function sendMessage(line) {
  pendingTurn = { id: line.id, text: String((line.params || {}).text || "") };
  event("turn_opened", "", { turn_id: TURN_ID });
  if (scenario.endsWith("approval")) return askApproval();
  const answer = `read the inbox: ${pendingTurn.text.slice(0, 40)}`;
  setTimeout(() => finishTurn(answer), Number(process.env.R4_STUB_COMPANION_TURN_MS || 0));
}

function wakeAfterInitialize() {
  if (!scenario.startsWith("wake") || woke) return;
  const gate = process.env.R4_STUB_COMPANION_WAKE_GATE || "";
  if (gate && !fs.existsSync(gate)) return void setTimeout(wakeAfterInitialize, 100);
  woke = true;
  emit({ session_inbox: { session_id: SESSION.id, unread: 1, latest: "msg-1", from: ["peer"] } });
}

const METHODS = {
  initialize: (line) => reply(line.id, { session: SESSION, bridge_protocol: 1 }),
  list_sessions: (line) => reply(line.id, { sessions: [{ id: SESSION.id, name: SESSION.name }] }),
  list_slash_commands: (line) => {
    reply(line.id, { commands: [] });
    wakeAfterInitialize();
  },
  send_message: sendMessage,
  shutdown: (line) => {
    reply(line.id, {});
    process.exit(0);
  },
};

function onApprovalResponse(response) {
  if (!pendingTurn || Number(response.id) !== pendingTurn.approvalId) return;
  const decision = String(response.decision || "");
  if (APPROVES.has(decision)) finishTurn(`wrote notes.md (${decision})`);
  else finishTurn("the user rejected write_file; nothing was written");
}

function onCancel() {
  if (!pendingTurn) return;
  const turn = pendingTurn;
  pendingTurn = null;
  emit({ turn_stopped: { ok: true } });
  reply(turn.id, { response: "", state: snapshot(), cancelled: true });
}

function handle(line) {
  if (line.approval_response) return onApprovalResponse(line.approval_response);
  if (line.cancel_turn) return onCancel();
  const method = METHODS[line.method];
  if (method) return method(line);
  return reply(line.id, {});
}

function onLine(raw) {
  if (!raw.trim()) return;
  if (logFile) fs.appendFileSync(logFile, `${raw.trim()}\n`);
  handle(JSON.parse(raw));
}

function serve() {
  // The argv the client spawned (`-m r4.companion.ui.bridge_server --fs-root …`).
  if (logFile) fs.appendFileSync(logFile, `${JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd() })}\n`);
  let buffer = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => {
    buffer += chunk;
    let nl;
    while ((nl = buffer.indexOf("\n")) !== -1) {
      const raw = buffer.slice(0, nl);
      buffer = buffer.slice(nl + 1);
      onLine(raw);
    }
  });
  process.stdin.on("end", () => process.exit(0));
}

/**
 * Write `<dir>/python`, the interpreter the extension is pointed at
 * (`r4.pythonPath`): `-c "import r4"` (resolve-python's probe) succeeds, and
 * `-m r4.companion.ui.bridge_server …` runs this stub under `node`, which
 * inside the extension host is Electron run as Node. POSIX only.
 */
function writeStubPython(dir, node = process.execPath) {
  const file = path.join(dir, "python");
  const script = [
    "#!/bin/sh",
    'if [ "$1" = "-c" ]; then exit 0; fi',
    `ELECTRON_RUN_AS_NODE=1 exec ${JSON.stringify(node)} ${JSON.stringify(__filename)} "$@"`,
    "",
  ].join("\n");
  fs.writeFileSync(file, script, { mode: 0o755 });
  return file;
}

if (require.main === module) serve();

module.exports = { SESSION, TURN_ID, APPROVAL, writeStubPython };
