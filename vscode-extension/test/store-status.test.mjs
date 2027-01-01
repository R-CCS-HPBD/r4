// Honest status (review 2026-12-30, D4; vscode-bridge-rubric-05,
// vscode-acp-rubric-03, -06, -18): the footer names two connections (the
// agent with its backend, the platform), a pane's failure stays in the
// pane, a failed turn is not "streaming", the model list gives its reason
// when it is empty, and a card sits where it was asked for.
import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { readStylesheet } from "./css-rules.mjs";
import { bundleWebviewModule } from "./webview-lib-bundle.mjs";
import { atViewSize, bundleWebviewRenderer } from "./webview-render.mjs";

const rootDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const { declared } = readStylesheet(path.join(rootDir, "webview-ui/src/index.css"));
const { agentStatusText, platformStatus, emptyModelReason } = bundleWebviewModule("webview-ui/src/lib/status-text.ts");
const { cardSlots, lastRowId } = bundleWebviewModule("webview-ui/src/lib/mgmt-card-order.ts");
const { slashNoMatchText } = bundleWebviewModule("webview-ui/src/lib/mgmt-slash.ts");
const ui = bundleWebviewRenderer();

const SID = "s-1";
const drive = (events, state = ui.initialStateForTest()) => events.reduce((s, e) => ui.applyEventForTest(s, e), state);

function chat(events = []) {
  const session = { id: SID, name: "A chat", updated_at: new Date().toISOString() };
  return drive([
    { type: "sessions", sessions: [session], running: [] },
    { type: "sessionSelected", session, fresh: false, messages: [] },
    { type: "status", status: "ready" },
    ...events,
  ]);
}

test("the agent's state names the program that runs the chat", () => {
  assert.equal(agentStatusText({ status: "ready", backend: "bridge", streaming: false }), "Agent (bridge): ready");
  assert.equal(agentStatusText({ status: "ready", backend: "acp", streaming: true }), "Agent (acp): replying…");
  assert.equal(agentStatusText({ status: "connecting", backend: "acp", streaming: false }), "Agent (acp): starting…");
  assert.equal(agentStatusText({ status: "disconnected", backend: "bridge", streaming: true }), "Agent (bridge): not running", "not replying when it is gone");
  assert.equal(agentStatusText({ status: "ready", backend: "", streaming: false }), "Agent: ready", "before the host said which");
});

test("the platform is a second, named connection: checking, not signed in, no model, models", () => {
  assert.deepEqual(
    [
      platformStatus({ loaded: false, connected: false, models: 0 }).text,
      platformStatus({ loaded: true, connected: false, models: 0 }).text,
      platformStatus({ loaded: true, connected: true, models: 0 }).text,
      platformStatus({ loaded: true, connected: true, models: 1 }).text,
      platformStatus({ loaded: true, connected: true, models: 2 }).text,
    ],
    ["Platform: checking…", "Platform: not signed in", "Platform: no model", "Platform: 1 model", "Platform: 2 models"],
  );
  assert.equal(platformStatus({ loaded: true, connected: false, models: 0 }).signIn, true);
  assert.equal(platformStatus({ loaded: false, connected: false, models: 0 }).signIn, false, "not offered before the answer");
});

test("the footer renders both, the backend label opening its setting; signed out it offers Sign in beside a ready agent", () => {
  const ready = chat([
    { type: "backendInfo", backend: "bridge" },
    { type: "inventory", endpoints: [{ id: "a", label: "a", status: "ready" }, { id: "b", label: "b", status: "ready" }], connected: true },
  ]);
  const footer = ui.renderStatusBar(ready);
  assert.match(footer, /<button[^>]*data-testid="status-live"[^>]*title="[^"]*r4\.agent\.backend"[^>]*>Agent \(bridge\): ready<\/button>/);
  assert.match(footer, />Platform: 2 models</);
  assert.ok(!footer.includes("endpoint(s)") && !footer.includes("Gateway offline"));
  assert.ok(!footer.includes(">Sign in<"));

  const signedOut = ui.renderStatusBar(chat([{ type: "backendInfo", backend: "bridge" }, { type: "inventory", endpoints: [], connected: false }]));
  assert.match(signedOut, />Agent \(bridge\): ready</);
  assert.match(signedOut, />Platform: not signed in</);
  assert.match(signedOut, /class="r4-sign-in-btn"[^>]*>Sign in<\/button>/);
  // The button is not inside the text that gives way with an ellipsis.
  assert.equal(declared(".r4-statusbar > .r4-sign-in-btn", "flex-shrink"), "0");

  const loading = ui.renderStatusBar(chat());
  assert.match(loading, />Platform: checking…</);
  assert.match(loading, />Agent: ready</);
});

test("the chat list does not say it is empty when it was never read", () => {
  const base = ui.initialStateForTest();
  assert.match(ui.renderSessionList({ ...base, status: "disconnected" }), /Chats not loaded: the agent is not running/);
  assert.match(ui.renderSessionList({ ...base, status: "ready" }), /No chats yet/);
  assert.match(ui.renderSessionList({ ...base, status: "connecting" }), /aria-busy="true"/);
});

test("a failed turn is not left reading as a reply in progress", () => {
  const failed = chat([
    { type: "backendInfo", backend: "bridge" },
    { type: "userMessage", sessionId: SID, text: "fx fail" },
    { type: "sessionState", sessionId: SID, state: "running" },
    { type: "assistantDelta", sessionId: SID, text: "partial" },
  ]);
  assert.match(ui.renderStatusBar(failed), />Agent \(bridge\): replying…</);
  const after = drive([{ type: "error", sessionId: SID, message: "quota exceeded", turn: true }, { type: "sessionState", sessionId: SID, state: "error" }], failed);
  assert.equal(after.streaming[SID], undefined);
  const footer = ui.renderStatusBar(after);
  assert.match(footer, />Agent \(bridge\): ready</);
  assert.ok(!footer.includes("replying") && !footer.includes("streaming"));
});

test("a pane's failure is kept for the pane: no footer error, no status change; Retry and a load clear it", () => {
  const before = chat();
  const state = drive([{ type: "paneError", pane: "studio", message: "Studio could not load: x. Retry." }], before);
  assert.equal(state.lastError, undefined);
  assert.equal(state.status, "ready");
  assert.deepEqual(state.extras.paneErrors.studio, { message: "Studio could not load: x. Retry.", notHere: false, action: false });
  assert.deepEqual(drive([{ type: "ui/paneRetry", pane: "studio" }], state).extras.paneErrors, {});
  const system = drive([{ type: "paneError", pane: "system", message: "no" }], before);
  assert.deepEqual(drive([{ type: "systemState", skills: [] }], system).extras.paneErrors, {});
});

test("System says a failure once with Retry, and stops saying Loading or UNKNOWN", () => {
  const loading = ui.renderSystemTab(chat());
  assert.match(loading, /Loading system overview…/);
  assert.ok(!loading.includes('aria-label="Readiness"'), "no readiness word before an answer");
  const failed = ui.renderSystemTab(chat([{ type: "paneError", pane: "system", message: "System could not load: the r4 program it reads (r4 acp) did not start. Check the setting r4.cliPath, then Retry." }]));
  assert.match(failed, /role="alert"[^>]*><span>System could not load/);
  assert.match(failed, />Retry<\/button>/);
  assert.ok(!failed.includes("Loading"), "not loading any more");
  assert.ok(!failed.includes('aria-label="Readiness"'));
  const tab = ui.renderSystemTab(chat([{ type: "paneError", pane: "system", message: "System is in the side bar's R4 Agent view. This tab carries one chat.", notHere: true }]));
  assert.match(tab, /role="note"/);
  assert.ok(!tab.includes(">Retry<"), "nothing to retry in a chat tab");
  const noOverview = ui.renderSystemTab(chat([{ type: "systemState", skills: [], errors: { overview: "x", mcpServers: "Not loaded: r4 acp did not start." } }]));
  assert.ok(!noOverview.includes('aria-label="Readiness"'), "no readiness word without an overview");
  assert.match(noOverview, /MCP server list unavailable: Not loaded: r4 acp did not start\./);
  const loaded = ui.renderSystemTab(chat([{ type: "systemState", skills: [], overview: { dashboard: { readiness: {} } } }]));
  assert.match(loaded, /aria-label="Readiness"[^>]*>unknown</, "unknown only when the answer has no readiness");
});

test("System's command card says where commands run, true for the backend", () => {
  const bridge = ui.renderSystemTab(chat([{ type: "backendInfo", backend: "bridge" }]));
  const acp = ui.renderSystemTab(chat([{ type: "backendInfo", backend: "acp" }]));
  for (const markup of [bridge, acp]) assert.ok(!/companion terminal|natural text/.test(markup));
  assert.match(bridge, /the list\s+there is the one that runs here/);
  assert.match(acp, /goes to the agent as plain\s+text/);
});

test("the Chat model list has no dead Default row; empty, it says why", () => {
  assert.equal(emptyModelReason(false, false), "Loading models…");
  assert.match(emptyModelReason(true, false), /sign in/);
  assert.match(emptyModelReason(true, true), /No model is ready/);
  const some = ui.renderModelSelect([{ id: "m@s", label: "m · s", status: "ready" }], "");
  assert.ok(!some.includes("Default model"));
  assert.match(some, /<option value="m@s">m · s<\/option>/);
  const none = ui.renderModelSelect([], emptyModelReason(true, false));
  assert.match(none, /<option value=""[^>]*>No model: sign in to R4/);
  const state = drive([{ type: "inventory", endpoints: [], connected: true }]);
  assert.equal(state.extras.inventoryLoaded, true);
});

test("a management card sits where it was asked for, not under newer output", () => {
  let state = chat([{ type: "userMessage", sessionId: SID, text: "hello" }, { type: "assistantComplete", sessionId: SID, text: "hi" }]);
  const rows = () => state.transcripts[SID];
  state = drive([{ type: "ui/mgmtCardQueued", requestId: "r1", sessionId: SID, kind: "workflow-list", at: "t" }], state);
  const anchor = lastRowId(rows());
  assert.equal(state.cards[SID][0].after, anchor);
  state = drive(
    [
      { type: "slashOutput", sessionId: SID, command: "/help", lines: [{ kind: "info", text: "help text" }] },
      { type: "mgmtCard", sessionId: SID, requestId: "r1", kind: "workflow-list", payload: {}, status: "ok", at: "t" },
    ],
    state,
  );
  assert.equal(state.cards[SID][0].after, anchor, "the answer keeps the place");
  const slots = cardSlots(rows().map((r) => r.id), state.cards[SID]);
  assert.deepEqual([...slots.after.keys()], [anchor]);
  assert.ok(anchor < lastRowId(rows()), "the /help block is a later row");
  assert.deepEqual(slots.rest, []);
  // Asked on an empty transcript: above the first row. Unknown place: at the end.
  const mixed = cardSlots([5, 6], [{ after: 0 }, { after: 99 }, {}]);
  assert.equal(mixed.lead.length, 1);
  assert.equal(mixed.rest.length, 2);
});

test("a /name that matches no command says so, and what Enter then does on this backend", () => {
  assert.equal(slashNoMatchText("/he", 0, "acp"), "No command matches /he. Enter sends it to the agent as plain text; / alone shows the commands answered here.");
  assert.equal(slashNoMatchText("/zz", 0, "bridge"), "No command matches /zz. Type / alone to see the list.");
  assert.equal(slashNoMatchText("/he", 2, "acp"), "", "there is a match");
  assert.equal(slashNoMatchText("/", 0, "acp"), "");
  assert.equal(slashNoMatchText("/workflow list", 0, "acp"), "", "past the name");
  assert.equal(slashNoMatchText("hello", 0, "acp"), "");
});

test("command output wraps inside its block at every width", () => {
  assert.equal(declared(".r4-output", "white-space"), "pre-wrap");
  assert.equal(declared(".r4-output", "overflow-wrap"), "anywhere");
  assert.equal(declared(".r4-output", "max-width"), "100%");
});

// ── Repair after review (slice 4, round 1) ──────────────────────────────────

test("signed in with no ready model, or with a platform that did not answer, is not told to sign in", () => {
  const footer = (platform, connected) =>
    ui.renderStatusBar(chat([{ type: "backendInfo", backend: "bridge" }, { type: "inventory", endpoints: [], connected, platform }]));
  const empty = footer("no-model", true);
  assert.match(empty, />Platform: no model</);
  assert.ok(!empty.includes(">Sign in<") && !empty.includes(">Reload<"));

  const down = footer("unreachable", false);
  assert.match(down, />Platform: not reachable</);
  assert.ok(!down.includes("not signed in") && !down.includes(">Sign in<"), "signing in is not the remedy");
  assert.match(down, /class="r4-sign-in-btn"[^>]*>Reload<\/button>/);

  const expired = footer("expired", false);
  assert.match(expired, />Platform: sign in again</);
  assert.match(expired, />Sign in<\/button>/);

  assert.match(footer("signed-out", false), />Platform: not signed in</);
  // A host that sends only `connected` reads as before.
  assert.equal(platformStatus({ loaded: true, connected: false, models: 0 }).text, "Platform: not signed in");
  assert.equal(platformStatus({ loaded: true, connected: false, models: 0, state: "unreachable" }).signIn, false);

  assert.match(emptyModelReason(true, false, "unreachable"), /did not answer.*Reload/);
  assert.match(emptyModelReason(true, false, "expired"), /sign in to R4 again/);
  assert.equal(emptyModelReason(true, true, "no-model"), "No model is ready: start an endpoint");
  assert.match(emptyModelReason(true, false, "signed-out"), /sign in to R4 \(/);
  assert.equal(drive([{ type: "inventory", endpoints: [], connected: false, platform: "unreachable" }]).extras.platform, "unreachable");
  assert.equal(drive([{ type: "inventory", endpoints: [], connected: true }]).extras.platform, "no-model");
});

test("when another program takes over the chat, the chips of the one before are not shown under its name", () => {
  const onBridge = chat([
    { type: "backendInfo", backend: "bridge" },
    { type: "policyState", sessionId: SID, sandboxChip: "sbx:on", web: "not chosen" },
    { type: "slashCatalog", commands: [{ name: "help", hint: "list" }] },
  ]);
  assert.match(ui.renderStatusBar(onBridge), /web: not chosen/);
  const same = drive([{ type: "backendInfo", backend: "bridge" }], onBridge);
  assert.match(ui.renderStatusBar(same), /web: not chosen/, "a restart on the same program keeps them");
  const onAcp = drive([{ type: "backendInfo", backend: "acp" }], onBridge);
  const footer = ui.renderStatusBar(onAcp);
  assert.match(footer, />Agent \(acp\): ready</);
  assert.ok(!footer.includes("web:") && !footer.includes("sbx:"));
  assert.deepEqual(onAcp.extras.slashCatalog, []);
});

test("a project that was not created is said beside the picker it was asked from", () => {
  const message = 'Project "uxproj" was not created: the r4 program that keeps projects (r4 acp) did not start. Check the setting r4.cliPath, then try again.';
  const failed = { type: "projectFailed", action: "create", projectId: "uxproj", message };
  const fromBar = chat([{ type: "ui/projectAsk", origin: "bar" }, failed]);
  assert.deepEqual(fromBar.extras.projectFailure, { origin: "bar", action: "create", projectId: "uxproj", message, seq: 1 });
  const bar = atViewSize(300, 600, () => ui.renderTopBar(fromBar));
  assert.match(bar, /class="r4-project-failure" role="alert">Project &quot;uxproj&quot; was not created/);
  assert.equal(ui.renderStudioProjectFailure(fromBar), "", "not repeated in Studio");
  assert.equal(drive([failed], fromBar).extras.projectFailure.seq, 2, "the same id failing again is a new failure");

  const fromStudio = chat([{ type: "ui/projectAsk", origin: "studio" }, failed]);
  assert.match(ui.renderStudioProjectFailure(fromStudio), /class="r4-project-failure" role="alert"/);
  assert.ok(!atViewSize(300, 600, () => ui.renderTopBar(fromStudio)).includes("r4-project-failure"));

  for (const moveOn of [{ type: "ui/projectFailureSeen" }, { type: "ui/projectAsk", origin: "bar" }]) {
    assert.equal(drive([moveOn], fromBar).extras.projectFailure, undefined);
  }
  assert.equal(declared(".r4-project-failure", "overflow-wrap"), "anywhere");
});

test("Studio says its failure first, above the cards; after a failed action the button says what it does", () => {
  const load = ui.renderStudioFrame(chat([{ type: "paneError", pane: "studio", message: "Studio could not load: x. Retry." }]));
  assert.ok(load.indexOf("r4-pane-error") > -1 && load.indexOf("r4-pane-error") < load.indexOf("Research projects"), "before the first card");
  assert.match(load, />Retry<\/button>/);
  const action = ui.renderStudioFrame(chat([{ type: "paneError", pane: "studio", message: "Studio could not do that: no such workflow.", action: true }]));
  assert.match(action, />Reload Studio<\/button>/);
  assert.ok(!action.includes(">Retry<"));
  assert.equal(declared(".r4-studio-pane", "flex-direction"), "column");
});

test("one line at a time about an unknown /name; a pasted path is not a command being typed", () => {
  assert.equal(slashNoMatchText("/workflw", 0, "bridge", true), "", "the did-you-mean line under the box already says it");
  assert.match(slashNoMatchText("/workflw", 0, "bridge", false), /No command matches \/workflw/);
  assert.equal(slashNoMatchText("/tmp/run-1/out.log", 0, "bridge"), "");
  assert.equal(slashNoMatchText("/a.b", 0, "acp"), "");
  assert.match(slashNoMatchText("/my-cmd", 0, "acp"), /No command matches \/my-cmd/);
});

// ── Second review of slice 4 ────────────────────────────────────────────────

const READY_MODEL = { id: "a", label: "a", status: "ready" };

test("the platform's state and its button stay beside a footer error", () => {
  const error = { type: "error", message: "Something else failed." };
  const expired = ui.renderStatusBar(chat([{ type: "backendInfo", backend: "bridge" }, { type: "inventory", endpoints: [], connected: false, platform: "expired" }, error]));
  assert.match(expired, /class="r4-status-error"[^>]*>Something else failed\.</);
  assert.match(expired, />Platform: sign in again</);
  assert.match(expired, /class="r4-sign-in-btn"[^>]*>Sign in<\/button>/);

  const unreachable = ui.renderStatusBar(chat([{ type: "inventory", endpoints: [], connected: false, platform: "unreachable" }, error]));
  assert.match(unreachable, />Platform: not reachable</);
  assert.match(unreachable, />Reload<\/button>/);
  assert.match(unreachable, /class="r4-status-error"/);
  // The error keeps a line to itself at side-bar widths, after the platform.
  assert.ok(unreachable.indexOf("r4-status-meta") < unreachable.indexOf("r4-status-error"));
});

test("the footer's copy of a project failure goes when the user moves on from it; another error stays", () => {
  const message = 'Project "uxproj" was not created: no reason was given. Try again, or choose another id.';
  const failed = chat([{ type: "ui/projectAsk", origin: "bar" }, { type: "projectFailed", action: "create", projectId: "uxproj", message }, { type: "error", message }]);
  assert.equal(failed.lastError, message);
  for (const moveOn of [{ type: "ui/projectFailureSeen" }, { type: "ui/projectAsk", origin: "bar" }]) {
    const after = drive([moveOn], failed);
    assert.equal(after.lastError, undefined, moveOn.type);
    assert.ok(!ui.renderStatusBar(after).includes("r4-status-error"));
  }
  const other = drive([{ type: "error", message: "The agent stopped." }, { type: "ui/projectFailureSeen" }], failed);
  assert.equal(other.lastError, "The agent stopped.");
});

test("one source answers and another refuses the sign-in: the models are counted and Sign in is still offered", () => {
  assert.equal(platformStatus({ loaded: true, connected: true, models: 1, state: "ready", reauth: 1 }).text, "Platform: 1 model · 1 source: sign in again");
  assert.equal(platformStatus({ loaded: true, connected: true, models: 0, state: "no-model", reauth: 2 }).text, "Platform: no model · 2 sources: sign in again");
  assert.equal(platformStatus({ loaded: true, connected: true, models: 1, state: "ready", reauth: 1 }).signIn, true);
  assert.equal(platformStatus({ loaded: true, connected: true, models: 1, state: "ready", reauth: 0 }).signIn, false);
  assert.equal(platformStatus({ loaded: true, connected: false, models: 0, state: "expired", reauth: 0 }).text, "Platform: sign in again", "none answered: as before");

  const state = chat([{ type: "inventory", endpoints: [READY_MODEL], connected: true, platform: "ready", reauth: 1 }]);
  const footer = ui.renderStatusBar(state);
  assert.match(footer, />Platform: 1 model · 1 source: sign in again</);
  assert.match(footer, />Sign in<\/button>/);
  const mended = drive([{ type: "inventory", endpoints: [READY_MODEL], connected: true, platform: "ready", reauth: 0 }], state);
  assert.ok(!ui.renderStatusBar(mended).includes(">Sign in<"), "gone when the source answers again");

  assert.equal(emptyModelReason(true, true, "no-model", 1), "No model is ready: sign in to R4 again (status line below), or start an endpoint");
  assert.equal(emptyModelReason(true, true, "no-model", 0), "No model is ready: start an endpoint");
});

test("when another program takes over, the chats, transcript and session panels of the one before go with it", () => {
  const onBridge = chat([
    { type: "backendInfo", backend: "bridge" },
    { type: "userMessage", sessionId: SID, text: "hello bridge" },
    { type: "planState", sessionId: SID, steps: [{ id: "1", text: "step", status: "completed" }] },
    { type: "filesChanged", sessionId: SID, files: [{ path: "a.py", added: 1, removed: 0 }] },
  ]);
  assert.equal(onBridge.sessions.length, 1);
  assert.ok(onBridge.transcripts[SID].length > 0);

  const same = drive([{ type: "backendInfo", backend: "bridge" }], onBridge);
  assert.equal(same.currentId, SID, "a restart of the same program keeps the chat on screen");
  assert.equal(same.extras.plan[SID].length, 1);

  const onAcp = drive([{ type: "backendInfo", backend: "acp" }], onBridge);
  assert.deepEqual(onAcp.sessions, []);
  assert.equal(onAcp.currentId, undefined);
  assert.deepEqual(onAcp.transcripts, {});
  assert.deepEqual([onAcp.extras.plan, onAcp.extras.files, onAcp.extras.citations], [{}, {}, {}]);
  assert.equal(ui.renderSessionDock(onAcp).includes("todos"), false);
  assert.ok(!ui.renderSessionList(onAcp).includes("A chat"));

  // The first program named (a fresh view) drops nothing.
  const fresh = drive([{ type: "backendInfo", backend: "acp" }], chat([{ type: "userMessage", sessionId: SID, text: "hi" }]));
  assert.equal(fresh.currentId, SID);
});

test("on acp the System pane does not offer session logs it cannot read", () => {
  const acp = ui.renderSystemTab(chat([{ type: "backendInfo", backend: "acp" }]));
  assert.match(acp, /Session logs are kept by the bridge program only\. To use it, run &quot;R4: Choose Agent Backend&quot;/);
  assert.ok(!acp.includes("Refresh session logs") && !acp.includes("Session logs (0)"));
  const bridge = ui.renderSystemTab(chat([{ type: "backendInfo", backend: "bridge" }]));
  assert.match(bridge, /Refresh session logs/);
  assert.match(bridge, /Session logs \(0\)/);
});
