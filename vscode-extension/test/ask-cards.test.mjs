// Approval, question and plan cards; stopped and failed turns (review
// 2026-12-30: vscode-bridge-rubric-06, -15, -16, -17; decisions D1, D6, D7).
//  - what a key does on a card is a pure function (lib/ask-keys.ts);
//  - what the transcript records is read from the real store;
//  - what a card or a row shows is read from its rendered markup;
//  - the stylesheet is read one property of one rule at a time.
import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { readStylesheet } from "./css-rules.mjs";
import { bundleWebviewModule } from "./webview-lib-bundle.mjs";
import { bundleWebviewRenderer } from "./webview-render.mjs";

const rootDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const { declared } = readStylesheet(path.join(rootDir, "webview-ui/src/index.css"));
const keys = bundleWebviewModule("webview-ui/src/lib/ask-keys.ts");
const words = bundleWebviewModule("webview-ui/src/lib/ask-text.ts");
const clock = bundleWebviewModule("webview-ui/src/lib/typing-clock.ts");
const scroll = bundleWebviewModule("webview-ui/src/lib/transcript-scroll.ts");
const ui = bundleWebviewRenderer();

const SID = "s-1";
const ALL = ["once", "always", "reject"];
const PLAN = ["execute_ask", "keep_planning", "execute_auto"];
const LONG_COMMAND = Array.from({ length: 18 }, (_, i) => `echo long-cmd-line-${i + 1}`).join("\n");

/** A session on screen, then `events`. */
function chat(events = []) {
  const session = { id: SID, name: "A chat", updated_at: new Date().toISOString() };
  const start = [
    { type: "sessions", sessions: [session], running: [] },
    { type: "sessionSelected", session, fresh: false, messages: [] },
  ];
  return [...start, ...events].reduce((state, event) => ui.applyEventForTest(state, event), ui.initialStateForTest());
}
const then = (state, ...events) => events.reduce((next, event) => ui.applyEventForTest(next, event), state);
const rows = (state) => state.transcripts[SID] ?? [];
const texts = (state) => rows(state).map((row) => row.text);
const approval = (extra = {}) => ({
  type: "approvalRequest", sessionId: SID, id: 7, tool: "shell_exec", description: "Run shell command: echo fixture-approval-probe", fenced: false, options: ALL, ...extra,
});
const press = (spec, key, extra = {}) =>
  keys.askKey(spec, { key, modified: false, guarded: false, selected: spec.preselected, available: spec === keys.PLAN_KEYS ? PLAN : ALL, ...extra });

// ── D1: keys ────────────────────────────────────────────────────────────────

test("a key within the guard after a card appears is typing, not an answer; after it, it answers", () => {
  const guard = keys.startGuard(10_000, null);
  const early = keys.guardKey(guard, 10_300);
  assert.equal(early.guarded, true);
  assert.deepEqual(press(keys.APPROVAL_KEYS, "y", { guarded: early.guarded }), { kind: "typing" });
  assert.deepEqual(press(keys.APPROVAL_KEYS, "Enter", { guarded: true }), { kind: "typing" });
  const late = keys.guardKey(guard, 10_700);
  assert.equal(late.guarded, false);
  assert.deepEqual(press(keys.APPROVAL_KEYS, "y", { guarded: late.guarded }), { kind: "answer", option: "once" });
});

test("a typing burst that began before the card appeared is never an answer, however long it runs", () => {
  let guard = keys.startGuard(10_000, 9_800);
  assert.equal(guard.burst, true);
  for (const at of [10_200, 10_600, 11_000, 11_400, 11_800]) {
    const step = keys.guardKey(guard, at);
    assert.equal(step.guarded, true, `still typing at +${at - 10_000} ms`);
    guard = step.next;
  }
  const afterPause = keys.guardKey(guard, 11_800 + keys.ASK_GUARD_MS);
  assert.equal(afterPause.guarded, false, "a pause ends the burst");
  assert.equal(keys.guardKey(keys.startGuard(10_000, 9_000), 10_700).guarded, false, "typing that ended long before does not count");
});

test("the card stands back from the keyboard only while the composer is being typed in", () => {
  assert.equal(keys.wasTyping(10_000, 9_700), true);
  assert.equal(keys.wasTyping(10_000, 9_000), false);
  assert.equal(keys.wasTyping(10_000, null), false);
  clock.noteComposerKey("Enter", 5_000);
  assert.equal(clock.lastComposerKeyAt(), null, "Enter sends: it is not typing");
  clock.noteComposerKey("x", 6_000);
  clock.noteComposerKey("Shift", 7_000);
  assert.equal(clock.lastComposerKeyAt(), 6_000);
});

test("a standing grant is never one letter away: 'a' only selects, Enter then confirms", () => {
  assert.deepEqual(press(keys.APPROVAL_KEYS, "a"), { kind: "select", option: "always" });
  assert.deepEqual(press(keys.APPROVAL_KEYS, "A"), { kind: "select", option: "always" });
  assert.deepEqual(press(keys.APPROVAL_KEYS, "Enter", { selected: "always" }), { kind: "answer", option: "always" });
  assert.deepEqual(press(keys.PLAN_KEYS, "a"), { kind: "select", option: "execute_auto" });
  assert.deepEqual(press(keys.PLAN_KEYS, "Enter", { selected: "execute_auto" }), { kind: "answer", option: "execute_auto" });
  for (const spec of [keys.APPROVAL_KEYS, keys.PLAN_KEYS]) {
    for (const key of ["a", "b", "y", "m", "n", "p", "Escape", "Enter", " ", "1"]) {
      const result = press(spec, key);
      const granted = result.kind === "answer" && ["always", "execute_auto"].includes(result.option);
      assert.equal(granted, false, `one press of ${JSON.stringify(key)} grants nothing standing`);
    }
  }
});

test("the preselected choice is the narrowest one, and the narrow keys answer directly", () => {
  assert.deepEqual(press(keys.APPROVAL_KEYS, "Enter"), { kind: "answer", option: "once" });
  assert.deepEqual(press(keys.PLAN_KEYS, "Enter"), { kind: "answer", option: "execute_ask" });
  assert.deepEqual(press(keys.APPROVAL_KEYS, "n"), { kind: "answer", option: "reject" });
  assert.deepEqual(press(keys.APPROVAL_KEYS, "Escape"), { kind: "answer", option: "reject" });
  assert.deepEqual(press(keys.PLAN_KEYS, "m"), { kind: "answer", option: "execute_ask" });
  assert.deepEqual(press(keys.PLAN_KEYS, "n"), { kind: "answer", option: "keep_planning" });
  assert.deepEqual(press(keys.PLAN_KEYS, "Escape"), { kind: "answer", option: "keep_planning" });
});

test("an unassigned key gets a line naming every key that answers; focus and modifier keys are left alone", () => {
  assert.deepEqual(press(keys.APPROVAL_KEYS, "x"), { kind: "hint" });
  assert.deepEqual(press(keys.APPROVAL_KEYS, "a", { available: ["once", "reject"] }), { kind: "hint" }, "a fenced ask has no 'always'");
  const line = keys.askStateLine(keys.approvalKeysLine(ALL), undefined, "x");
  assert.match(line, /^"x" does not answer this\./);
  for (const named of ["Enter or y: allow once", "a, then Enter: always this session", "n or Esc: reject"]) assert.ok(line.includes(named), named);
  assert.equal(keys.approvalKeysLine(["once", "reject"]).includes("always"), false);
  for (const named of ["Enter or m", "n or Esc", "a, then Enter"]) assert.ok(keys.PLAN_KEYS_LINE.includes(named), named);
  assert.match(keys.askStateLine(keys.PLAN_KEYS_LINE, keys.SELECTED_LINE.execute_auto, null), /Press Enter to run without asking again/);
  for (const key of ["Tab", "Shift", "ArrowDown", "PageDown"]) assert.deepEqual(press(keys.APPROVAL_KEYS, key), { kind: "pass" });
  assert.deepEqual(press(keys.APPROVAL_KEYS, "y", { modified: true }), { kind: "pass" });
});

// Repair round 1: with a standing grant selected, a missed key used to bring
// back the line "Enter or y: allow once" while Enter granted the standing one.
test("a missed key never misstates what Enter does: with a standing grant selected the line still says so", () => {
  const approvalLine = keys.askStateLine(keys.approvalKeysLine(ALL), keys.SELECTED_LINE.always, "x");
  assert.match(approvalLine, /^"x" does not answer this\. Selected: always this session\. Press Enter to allow this tool for the rest of the session/);
  assert.equal(approvalLine.includes("Enter or y: allow once"), false);
  for (const named of ["y: once only", "n or Esc: reject"]) assert.ok(approvalLine.includes(named), named);
  const planLine = keys.askStateLine(keys.PLAN_KEYS_LINE, keys.SELECTED_LINE.execute_auto, "q");
  assert.match(planLine, /^"q" does not answer this\. Selected: run and auto-approve every tool\. Press Enter to run without asking again/);
  assert.equal(planLine.includes("Enter or m: run, asking for each tool"), false);
  for (const named of ["m: ask for each tool", "n or Esc: keep planning"]) assert.ok(planLine.includes(named), named);
  // What Enter does in that state is what the line says.
  assert.deepEqual(press(keys.APPROVAL_KEYS, "Enter", { selected: "always" }), { kind: "answer", option: "always" });
  assert.deepEqual(press(keys.APPROVAL_KEYS, "x", { selected: "always" }), { kind: "hint" }, "a missed key leaves the selection alone");
  // With the narrow choice still selected the line names every key, as before.
  assert.ok(keys.askStateLine(keys.approvalKeysLine(ALL), keys.SELECTED_LINE.once, "x").includes("Enter or y: allow once"));
});

// ── The cards as rendered ───────────────────────────────────────────────────

test("the approval card shows the command exactly, names the tool in plain words and every key on its buttons", () => {
  const markup = ui.renderAskCards(chat([approval({ description: `Run shell command: ${LONG_COMMAND}` })]));
  const shown = LONG_COMMAND.split("\n").slice(0, words.COMMAND_PREVIEW_LINES).join("\n");
  assert.ok(markup.includes(`class="r4-ask-command">${shown}</pre>`), "the command is in a <pre>, line breaks kept");
  assert.ok(markup.includes("Show all 18 lines"));
  assert.ok(markup.includes("Approve: Run a shell command"));
  assert.match(markup, /<code class="r4-ask-tool"> shell_exec<\/code>/);
  assert.equal(declared(".r4-ask-command", "white-space"), "pre");
  assert.equal(declared(".r4-ask-command", "overflow"), "auto");
  assert.match(declared(".r4-ask-command", "font-family"), /editor-font-family/);
  for (const label of ["Allow once (y)", "Always this session (a, Enter)", "Reject (n)"]) assert.ok(markup.includes(`aria-label="${label}"`), label);
  assert.ok(markup.includes("Enter or y: allow once · a, then Enter: always this session · n or Esc: reject"));
});

test("only the narrow choice is primary and marked selected; the mark is not colour alone", () => {
  const markup = ui.renderAskCards(chat([approval()]));
  const buttons = [...markup.matchAll(/<button type="button" class="([^"]*)" aria-pressed="(true|false)" aria-label="([^"]*)">(.*?)<\/button>/g)];
  const byLabel = Object.fromEntries(buttons.map((m) => [m[3], { cls: m[1], pressed: m[2], body: m[4] }]));
  assert.equal(byLabel["Allow once (y)"].pressed, "true");
  assert.match(byLabel["Allow once (y)"].cls, /r4-btn-primary/);
  assert.ok(byLabel["Allow once (y)"].body.includes("▸ "));
  const always = byLabel["Always this session (a, Enter)"];
  assert.equal(always.pressed, "false");
  assert.doesNotMatch(always.cls, /r4-btn-primary|r4-ask-selected/);
  assert.equal(always.body.includes("▸"), false);
  assert.match(markup, /role="alertdialog" aria-labelledby="[^"]+" aria-describedby="[^"]+"/);
  assert.match(markup, /class="r4-ask-keys" role="status" aria-live="polite"/);
});

test("narrow views shorten the words of a choice and keep its key", () => {
  const markup = ui.renderAskCards(chat([approval()]));
  assert.match(markup, /<span class="r4-ask-long">Always this session<\/span><span class="r4-ask-short">Always<\/span> <span class="r4-ask-key">\(a, Enter\)<\/span>/);
  assert.equal(declared(".r4-ask-short", "display"), "none");
  assert.equal(declared(".r4-ask-long", "display", "(max-width: 360px)"), "none");
  assert.equal(declared(".r4-ask-short", "display", "(max-width: 360px)"), "inline");
  assert.equal(declared(".r4-ask-key", "display"), undefined, "no rule ever hides the key");
  assert.equal(declared(".r4-ask-key", "display", "(max-width: 360px)"), undefined);
});

test("the plan card shows the plan, asks for each tool by default, and keeps auto-approve last and plain", () => {
  const state = chat([{ type: "planConfirm", sessionId: SID, request: "fx plan the study", plan: "1. Read the data\n2. Fit the model" }]);
  const markup = ui.renderAskCards(state);
  assert.ok(markup.includes("For your request: fx plan the study"));
  const plan = markup.slice(markup.indexOf('class="r4-ask-plan"'));
  assert.ok(plan.includes("Read the data") && plan.includes("Fit the model"), "the plan's text is on the card");
  const order = ["Run, ask for each tool (m)", "Keep planning (n)", "Run and auto-approve every tool (a, Enter)"].map((label) => markup.indexOf(`aria-label="${label}"`));
  assert.ok(order.every((at) => at >= 0) && order[0] < order[1] && order[1] < order[2], "ask-each first, auto-approve last");
  const auto = markup.slice(markup.lastIndexOf("<button", order[2]), order[2]);
  assert.match(auto, /class="r4-btn" aria-pressed="false"/);
  const ask = markup.slice(markup.lastIndexOf("<button", order[0]), order[0]);
  assert.match(ask, /class="r4-btn r4-btn-primary r4-ask-selected" aria-pressed="true"/);
  const bare = ui.renderAskCards(chat([{ type: "planConfirm", sessionId: SID, request: "x" }]));
  assert.ok(bare.includes("The plan is the agent&#x27;s last reply above.") && bare.includes("Show the plan"));
});

// Repair round 1: after a typed revision the card shows the latest reply and keeps the earlier plan.
test("a revised plan's card shows the latest reply, says what it is, and keeps the earlier plan one click away", () => {
  const revised = chat([{ type: "planConfirm", sessionId: SID, request: "plan it", plan: "1. Read\n2. Fit\n3. Plot", earlier: ["1. Read\n2. Fit"] }]);
  assert.deepEqual(revised.asks.planConfirm[SID], { request: "plan it", plan: "1. Read\n2. Fit\n3. Plot", earlier: ["1. Read\n2. Fit"] });
  const markup = ui.renderAskCards(revised);
  const latest = markup.indexOf("The agent&#x27;s latest reply (the revised plan, or its question about the plan):");
  const plan = markup.indexOf("Plot");
  const earlier = markup.indexOf('<details class="r4-ask-earlier"><summary>Earlier plan</summary>');
  assert.ok(latest >= 0 && latest < plan && plan < earlier, "label, then the latest reply, then the earlier plan");
  assert.equal(markup.slice(earlier).includes("Plot"), false, "the earlier plan is the one before the revision");
  assert.equal(words.earlierPlanLabel(3), "Earlier replies about this plan (3)");
  const first = ui.renderAskCards(chat([{ type: "planConfirm", sessionId: SID, request: "plan it", plan: "1. Read" }]));
  assert.equal(first.includes("latest reply") || first.includes("r4-ask-earlier"), false, "a plan not yet discussed has neither");
});

// ── What an answer leaves behind ────────────────────────────────────────────

test("an answered plan card closes and the transcript keeps the choice", () => {
  const open = chat([{ type: "planConfirm", sessionId: SID, request: "refactor", plan: "1. do it" }]);
  for (const [action, said] of [["keep_planning", /keep planning/], ["execute_ask", /asking before each tool/], ["execute_auto", /auto-approve every tool/]]) {
    const after = then(open, { type: "planResolved", sessionId: SID, action });
    assert.equal(SID in after.asks.planConfirm, false, `${action} closes the card`);
    assert.match(texts(after).at(-1), said);
    assert.equal(ui.renderAskCards(after), "");
  }
  const gone = then(open, { type: "planResolved", sessionId: SID });
  assert.equal(SID in gone.asks.planConfirm, false);
  assert.deepEqual(texts(gone), [], "a plan that went away by itself leaves no 'you chose' line");
  const kept = then(open, { type: "planResolved", sessionId: SID, action: "keep_planning" }, { type: "assistantComplete", sessionId: SID, text: "" });
  assert.equal(texts(kept).some((text) => /returned no content/.test(text)), false, "keep planning is not reported as an empty reply");
});

test("the transcript records what was allowed, refused or declined; a Stop's expiry records nothing", () => {
  const asked = chat([approval()]);
  const line = (decision) => texts(then(asked, { type: "approvalResolved", sessionId: SID, id: 7, decision })).at(-1);
  assert.equal(line("once"), "You allowed once: Run a shell command — echo fixture-approval-probe");
  assert.equal(line("reject"), "You refused: Run a shell command — echo fixture-approval-probe");
  assert.equal(line("always"), "You allowed for the rest of this session: Run a shell command — echo fixture-approval-probe");
  assert.equal(line("expired"), undefined);
  const long = then(chat([approval({ description: `Run shell command: ${LONG_COMMAND}` })]), { type: "approvalResolved", sessionId: SID, id: 7, decision: "reject" });
  assert.equal(texts(long).at(-1), "You refused: Run a shell command — echo long-cmd-line-1 … (18 lines)");
  assert.deepEqual(long.asks.approvals[SID], []);
});

test("a declined question is recorded and its ask_user call ends 'Declined', not 'Done'", () => {
  const call = (status) => ({ type: "toolCall", sessionId: SID, toolCallId: "t-1", name: "ask_user", status });
  const asked = chat([call("pending"), { type: "askUserRequest", sessionId: SID, id: "q", question: "Which file?", options: [] }]);
  const declined = then(asked, { type: "askUserResolved", sessionId: SID, id: "q", outcome: "declined" }, call("completed"));
  assert.equal(texts(declined).at(-1), "You declined to answer: Which file?");
  assert.equal(declined.toolCalls[SID][0].status, "declined");
  const answered = then(asked, { type: "askUserResolved", sessionId: SID, id: "q", outcome: "answered", answer: "a.txt" }, call("completed"));
  assert.equal(texts(answered).at(-1), 'You answered "a.txt" to: Which file?');
  assert.equal(answered.toolCalls[SID][0].status, "completed");
  const closed = then(asked, { type: "askUserResolved", sessionId: SID, id: "q" });
  assert.deepEqual(texts(closed), [], "a question a Stop closed is not the user's answer");
  const status = bundleWebviewModule("webview-ui/src/lib/tool-status.ts");
  assert.equal(status.toolStatusBadge("declined").label, "Declined");
  assert.equal(status.toolGroupCounts(["declined", "completed"]).pending, 0);
});

// ── Stopped and failed turns (D6) ───────────────────────────────────────────

const RATE = "Rate limit exceeded: 429 Too Many Requests (requests per minute)\n→ Rate limited — check /quota first (owner-scoped gauge), or switch models.";
const turn = [
  { type: "userMessage", sessionId: SID, text: "fx slow explain" },
  { type: "sessionState", sessionId: SID, state: "running" },
];

test("a stopped reply is marked in the transcript, once", () => {
  const cut = then(chat(turn), { type: "assistantDelta", sessionId: SID, text: "Half an ans" }, { type: "cancelled", sessionId: SID }, { type: "cancelled", sessionId: SID });
  assert.equal(rows(cut).at(-2).interrupted, "stopped");
  assert.equal(rows(cut).at(-1).text, "Stopped. The reply above is incomplete.");
  assert.equal(texts(cut).filter((text) => /^Stopped/.test(text)).length, 1);
  assert.match(ui.renderEntry(cut, rows(cut).at(-2), SID), /<span class="r4-msg-cut">stopped<\/span>/);
  const early = then(chat(turn), { type: "cancelled", sessionId: SID });
  assert.equal(texts(early).at(-1), "Stopped before the agent replied.");
  assert.equal(early.runStates[SID], "idle");
  const idle = then(chat(), { type: "cancelled", sessionId: SID });
  assert.deepEqual(texts(idle), [], "a cancel with no turn running stops nothing");
});

test("a failed turn is a row with one sentence, a next step that exists here, and the raw detail behind it", () => {
  const failed = then(chat(turn), { type: "assistantDelta", sessionId: SID, text: "Part" }, { type: "error", sessionId: SID, message: RATE, turn: true });
  const row = rows(failed).at(-1);
  assert.equal(row.text, RATE, "the full reason is kept");
  assert.equal(row.retryText, "fx slow explain");
  assert.equal(rows(failed).at(-2).interrupted, "failed");
  assert.equal(SID in failed.streaming, false, "the footer no longer says 'streaming'");
  const markup = ui.renderEntry(failed, row, SID);
  assert.ok(markup.includes('<div class="r4-turn-failed-head">The turn failed: Rate limit exceeded: 429 Too Many Requests (requests per minute)</div>'));
  assert.ok(markup.includes("Edit and send again"));
  assert.match(markup, /<details class="r4-turn-failed-detail"><summary>Details<\/summary><pre>Rate limited — check \/quota first/);
  assert.equal(markup.includes("→"), false);
  assert.deepEqual(words.failureParts("boom"), { headline: "The turn failed: boom", detail: "" });
  const other = then(chat(), { type: "error", sessionId: SID, message: "export failed: disk" });
  assert.equal(rows(other).at(-1).tag, undefined, "an error that is not a turn's stays a plain row");
});

test("the footer points at a failure shown in the chat instead of cutting it off, and drops it after the next good turn", () => {
  const failed = then(chat(turn), { type: "error", sessionId: SID, message: RATE, turn: true });
  const footer = ui.renderStatusBar(failed);
  assert.ok(footer.includes("Last turn failed: see the message in the chat"));
  assert.equal(footer.includes(">Rate limit exceeded"), false, "the long reason is the tooltip, not the text");
  assert.equal(failed.lastError, RATE);
  const next = then(failed, { type: "userMessage", sessionId: SID, text: "again" });
  assert.equal(next.lastError, undefined, "a new message ends the failure");
  const good = then(failed, { type: "assistantComplete", sessionId: SID, text: "fine" });
  assert.equal(good.lastError, undefined);
  assert.equal(ui.renderStatusBar(good).includes("r4-status-error"), false);
  const global = then(chat(), { type: "error", message: "R4 is not running" });
  assert.ok(ui.renderStatusBar(global).includes("R4 is not running"), "an error with no chat row is still shown in full");
});

// Repair round 1: every error with a chat row read "Last turn failed" in the footer.
test("the footer says a turn failed only when one did; another error in the chat is pointed at as an error", () => {
  const exportFailed = then(chat(), { type: "error", sessionId: SID, message: "export failed: disk full" });
  const footer = ui.renderStatusBar(exportFailed);
  assert.ok(footer.includes("Error: see the message in the chat"));
  assert.equal(footer.includes("Last turn failed"), false);
  assert.equal(exportFailed.lastErrorTurn, false);
  const failed = then(chat(turn), { type: "error", sessionId: SID, message: RATE, turn: true });
  assert.equal(failed.lastErrorTurn, true);
  assert.equal(words.footerErrorText({ lastError: "x", lastErrorSession: SID, lastErrorTurn: true }, "other"), "x", "another chat on screen: the error itself");
  assert.equal(words.footerErrorText({}, SID), undefined);
  assert.equal(then(failed, { type: "userMessage", sessionId: SID, text: "again" }).lastErrorTurn, undefined);
});

// Repair round 1: "Edit and send again" did nothing, silently, when the message box held text.
test("'Edit and send again' fills an empty message box, and says so instead of doing nothing when it holds a draft", () => {
  assert.equal(words.retryStep("", "fx fail"), "restore");
  assert.equal(words.retryStep("  \n", "fx fail"), "restore");
  assert.equal(words.retryStep("fx fail", "fx fail"), "focus", "already there: only the keyboard moves");
  assert.equal(words.retryStep("my new draft", "fx fail"), "busy", "a draft is never overwritten");
  assert.match(words.RETRY_BUSY_TEXT, /already has text: send or clear it first/);
  const failed = then(chat(turn), { type: "error", sessionId: SID, message: RATE, turn: true });
  const markup = ui.renderEntry(failed, rows(failed).at(-1), SID);
  assert.ok(markup.includes(`<span class="r4-turn-failed-hint" role="status">${words.RETRY_HINT_TEXT}</span>`));
});

// Repair round 1: the "New messages" pill was drawn over the row the view had just scrolled to.
test("no 'New messages' pill over a row the view just brought up; it comes back once the reader scrolls away", () => {
  // The failed row was centred at scrollTop 400 with a tall tool card below it (gap 300).
  assert.deepEqual(scroll.afterScroll({ gap: 300, top: 400 }, 400), { pinned: true, showJump: false, ownRowTop: 400 });
  assert.deepEqual(scroll.afterScroll({ gap: 301, top: 399 }, 400), { pinned: true, showJump: false, ownRowTop: 400 }, "sub-pixel rounding is the same place");
  assert.deepEqual(scroll.afterScroll({ gap: 500, top: 200 }, 400), { pinned: false, showJump: true, ownRowTop: null }, "the reader scrolled up");
  assert.deepEqual(scroll.afterScroll({ gap: 300, top: 400 }, null), { pinned: false, showJump: true, ownRowTop: null }, "the same place reached by the reader");
  assert.deepEqual(scroll.afterScroll({ gap: 10, top: 690 }, null), { pinned: true, showJump: false, ownRowTop: null });
  assert.deepEqual(scroll.afterScroll({ gap: 60, top: 640 }, null), { pinned: false, showJump: false, ownRowTop: null });
});

// Repair round 1: at 200 px the long approval's last button and the line under it fell below the stack's fold.
test("in the narrowest side bar the card's buttons share lines and what is asked about may shrink to one line", () => {
  const narrow = "(max-width: 260px)";
  assert.equal(declared(".r4-ask-actions", "flex-wrap"), "wrap");
  assert.equal(declared(".r4-ask-actions > .r4-btn", "padding", narrow), "1px 5px");
  assert.equal(declared(".r4-ask-actions > .r4-btn", "min-height", narrow), "22px");
  assert.equal(declared(".r4-ask-card > .r4-ask-command", "min-height", narrow), "1.6em");
  assert.equal(declared(".r4-ask-stack", "max-height", narrow), "62%");
  assert.equal(declared(".r4-ask-keys", "display", narrow), undefined, "the line that says how to reach the card is never hidden");
  // The session filters are one whole line there, kept while a card takes room from the body.
  assert.equal(declared(".r4-sessions-filter", "flex-wrap", narrow), "nowrap");
  assert.equal(declared(".r4-sessions-filter > .r4-session-filter", "min-width", narrow), "0");
  assert.equal(declared(".r4-sessions-filter > .r4-session-filter-archives", "flex", narrow), "0 0 auto");
  assert.equal(declared(".r4-app:has(> .r4-ask-stack) .r4-body:not(.r4-body-detail) > .r4-sessions", "min-height", narrow), "36px");
});

test("rows the user caused or must see pull the transcript to them", () => {
  const failed = then(chat(turn), { type: "error", sessionId: SID, message: RATE, turn: true });
  assert.equal(words.forcesScroll(rows(failed).at(-1)), true);
  assert.equal(words.forcesScroll(rows(chat(turn)).at(-1)), true, "the user's own message");
  assert.equal(words.forcesScroll(rows(then(chat(turn), { type: "cancelled", sessionId: SID })).at(-1)), true);
  assert.equal(words.forcesScroll({ kind: "msg", role: "R4 Agent", text: "streaming" }), false, "a reply does not pull a reader down");
  assert.equal(words.forcesScroll(undefined), false);
});

// ── D7: the card, the message and Send/Stop fit together ───────────────────

test("the card stack takes at most half the view and scrolls; the todos fold while a card waits", () => {
  assert.equal(declared(".r4-ask-stack", "max-height"), "50%");
  assert.equal(declared(".r4-ask-stack", "overflow-y"), "auto");
  assert.equal(declared(".r4-ask-stack", "min-height"), "0");
  assert.equal(declared(".r4-app:has(> .r4-ask-stack) > .r4-body", "min-height", "(min-height: 320px)"), "96px");
  const steps = [{ id: "1", title: "Read the data", status: "completed", depth: 0 }, { id: "2", title: "Fit", status: "pending", depth: 0 }];
  const withTodos = then(chat(), { type: "planState", sessionId: SID, steps });
  assert.match(ui.renderSessionDock(withTodos), /<details class="r4-dock-panel" open="">/);
  assert.match(ui.renderSessionDock(then(withTodos, approval())), /<details class="r4-dock-panel">/);
});

test("the composer's last row wraps: the usage chip shortens or moves down, Send and Stop keep their size", () => {
  assert.equal(declared(".r4-composer-actions", "flex-wrap"), "wrap");
  assert.equal(declared(".r4-composer-actions > .r4-usage-chip", "min-width"), "0");
  assert.equal(declared(".r4-composer-actions > .r4-usage-chip", "text-overflow"), "ellipsis");
  assert.equal(declared(".r4-composer-actions > .r4-btn", "flex-shrink"), "0");
  assert.equal(declared(".r4-composer-actions > .r4-usage-chip", "flex-basis", "(max-width: 360px)"), "100%");
});

// ── Repair round 2 ──────────────────────────────────────────────────────────

// A waiting card hid the message it is about once the chat held tool calls:
// the view scrolled to the bottom (the tool calls) and the user's bubble had no handle.
test("while a card waits the transcript brings up the user's last message; otherwise the last row the user caused", () => {
  const forces = words.forcesScroll;
  const you = { id: 1, kind: "msg", role: "You", text: "fx approve long" };
  const reply = { id: 2, kind: "msg", role: "R4 Agent", text: "I will run it" };
  const record = { id: 3, kind: "event", tag: words.TAG_ASK_RECORD, text: "You allowed once: …" };
  assert.deepEqual(scroll.ownRowTarget([you], true, forces), { id: 1, block: "nearest" });
  assert.deepEqual(scroll.ownRowTarget([you, reply], true, forces), { id: 1, block: "nearest" }, "a reply after it does not hide it");
  assert.deepEqual(scroll.ownRowTarget([you, reply, record], true, forces), { id: 1, block: "nearest" }, "a second card is about the same message");
  assert.deepEqual(scroll.ownRowTarget([{ ...you, id: 0 }, reply, you], true, forces), { id: 1, block: "nearest" }, "the last one");
  assert.deepEqual(scroll.ownRowTarget([reply], true, forces), null, "no message of the user's: the view follows the bottom");
  // No card: the last row, when the user caused it or must see it.
  assert.deepEqual(scroll.ownRowTarget([you, reply], false, forces), null);
  assert.deepEqual(scroll.ownRowTarget([you], false, forces), { id: 1, block: "center" });
  assert.deepEqual(scroll.ownRowTarget([you, reply, record], false, forces), { id: 3, block: "center" });
  assert.deepEqual(scroll.ownRowTarget([], true, forces), null);
});

test("the user's message is a row the transcript can find; a reply is not", () => {
  const state = then(chat(turn), { type: "assistantDelta", sessionId: SID, text: "Half" });
  const [mine, reply] = rows(state);
  assert.ok(ui.renderEntry(state, mine, SID).includes(`data-own-row="${mine.id}"`));
  assert.equal(ui.renderEntry(state, reply, SID).includes("data-own-row"), false);
});

// The key line stayed "Enter or y: allow once" after the message box was clicked, where Enter sends a message.
test("a card's key line is shown only while the card has the keyboard; elsewhere it says how to reach the card", () => {
  const state = keys.askStateLines(keys.approvalKeys(ALL), "once", null);
  assert.equal(keys.keyboardPlace({ inCard: true, first: true, typing: true }), "here");
  assert.equal(keys.keyboardPlace({ inCard: false, first: true, typing: true }), "typing");
  assert.equal(keys.keyboardPlace({ inCard: false, first: true, typing: false }), "away");
  assert.equal(keys.keyboardPlace({ inCard: false, first: false, typing: false }), "later", "Shift+Tab reaches the first card only");
  assert.equal(keys.keyboardPlace({ inCard: false, first: false, typing: true }), "later");
  assert.equal(keys.cardLine("here", false, state), state);
  assert.equal(keys.cardLine("here", true, state), keys.TOO_SOON_LINE);
  for (const place of ["typing", "away", "later"]) {
    const line = keys.cardLine(place, true, state);
    assert.equal(line, keys.AWAY_LINE[place]);
    for (const text of [line.long, line.short]) {
      assert.equal(/Enter|allow once|\by\b/.test(text), false, `${place}: no key is promised that would go elsewhere`);
      assert.match(text, /click/i, `${place}: says how to reach the card`);
    }
  }
  assert.match(keys.AWAY_LINE.typing.long, /^You are typing/);
  assert.equal(/You are typing/.test(keys.AWAY_LINE.away.long), false, "only a card that stood back for typing says so");
  for (const place of ["typing", "away"]) assert.match(keys.AWAY_LINE[place].short, /Shift\+Tab/);
  assert.equal(/Shift\+Tab/.test(keys.AWAY_LINE.later.long), false);
});

// At 200 px the line under the buttons was cut: it says how to reach the card or what Enter will do.
test("the narrowest side bar gets the line under the buttons in fewer words, with every key", () => {
  const approvalLine = keys.askStateLines(keys.approvalKeys(ALL), "once", null);
  assert.equal(approvalLine.long, keys.approvalKeysLine(ALL));
  assert.equal(approvalLine.short, "Enter/y: once · a, Enter: always · n/Esc: reject");
  assert.equal(keys.approvalKeys(["once", "reject"]).short, "Enter/y: once · n/Esc: reject");
  const planLine = keys.askStateLines(keys.PLAN_KEYS_BOTH, "execute_ask", null);
  assert.equal(planLine.long, keys.PLAN_KEYS_LINE);
  for (const named of ["Enter/m", "n/Esc", "a, Enter"]) assert.ok(planLine.short.includes(named), named);
  const auto = keys.askStateLines(keys.PLAN_KEYS_BOTH, "execute_auto", "q");
  assert.match(auto.long, /^"q" does not answer this\. Selected: run and auto-approve every tool\./);
  assert.match(auto.short, /^"q": not an answer\. Selected: auto-approve\. Enter: run, never ask · m: ask each · n\/Esc: keep planning$/);
  const always = keys.askStateLines(keys.approvalKeys(ALL), "always", null);
  assert.match(always.short, /^Selected: always\. Enter: allow for this session · y: once · n\/Esc: reject$/);
  for (const line of [approvalLine, planLine, auto, always, keys.TOO_SOON_LINE, keys.QUESTION_KEYS, ...Object.values(keys.AWAY_LINE)]) {
    assert.ok(line.short.length < line.long.length * 0.8, line.short);
  }
  const markup = ui.renderAskCards(chat([approval()]));
  assert.ok(markup.includes(`<span class="r4-ask-line-long">${approvalLine.long}</span><span class="r4-ask-line-short">${approvalLine.short}</span>`));
  const narrow = "(max-width: 260px)";
  assert.equal(declared(".r4-ask-line-short", "display"), "none");
  assert.equal(declared(".r4-ask-line-long", "display", narrow), "none");
  assert.equal(declared(".r4-ask-line-short", "display", narrow), "inline");
  // The request above the plan keeps to one line there; its full text stays reachable.
  const plan = ui.renderAskCards(chat([{ type: "planConfirm", sessionId: SID, request: "fx plan the study", plan: "1. Read" }]));
  assert.ok(plan.includes('<div class="r4-ask-agent r4-ask-request" title="fx plan the study">For your request: fx plan the study</div>'));
  assert.equal(declared(".r4-ask-request", "text-overflow", narrow), "ellipsis");
  assert.equal(declared(".r4-ask-request", "white-space", narrow), "nowrap");
  assert.equal(declared(".r4-ask-request", "white-space"), undefined, "wider views show the request in full");
});

// Enter in the answer box was not covered by the typing guard (only Esc was).
test("a question card's Enter and Esc do not answer inside the typing guard; Esc clears text before it declines", () => {
  const step = (key, guarded, text) => keys.questionKey({ key, guarded, text });
  assert.equal(step("Enter", true, "a message meant for the composer"), "too-soon");
  assert.equal(step("Escape", true, ""), "too-soon");
  assert.equal(step("Enter", false, "a.txt"), "send");
  assert.equal(step("Enter", false, "   "), "pass", "nothing typed: nothing is sent");
  assert.equal(step("Escape", false, "half an answer"), "clear");
  assert.equal(step("Escape", false, ""), "decline");
  assert.equal(step("x", true, ""), "pass", "typing in the answer box is typing");
  const guard = keys.startGuard(10_000, null);
  assert.equal(step("Enter", keys.guardKey(guard, 10_300).guarded, "hello"), "too-soon");
  assert.equal(step("Enter", keys.guardKey(guard, 10_700).guarded, "hello"), "send");
});

// After a typed reply the agent may answer with one line: the plan Enter would run sat collapsed.
test("when the latest reply is one short line the earlier plan is shown open; a real plan keeps it one click away", () => {
  assert.equal(words.earlierPlanOpen("Not sure whether to run the plan."), true);
  assert.equal(words.earlierPlanOpen("1. Read\n2. Fit\n3. Plot"), false);
  assert.equal(words.earlierPlanOpen("x".repeat(400)), false, "a long paragraph is a reply to read, not a notice");
  const event = (plan) => ({ type: "planConfirm", sessionId: SID, request: "plan it", plan, earlier: ["1. Read\n2. Fit"] });
  const notice = ui.renderAskCards(chat([event("Not sure whether to run the plan.")]));
  assert.ok(notice.includes('<details class="r4-ask-earlier" open=""><summary>Earlier plan</summary>'));
  assert.ok(notice.slice(notice.indexOf("r4-ask-earlier")).includes("Fit"));
  const revised = ui.renderAskCards(chat([event("1. Read\n2. Fit\n3. Plot")]));
  assert.ok(revised.includes('<details class="r4-ask-earlier"><summary>Earlier plan</summary>'));
});

// A failed run of a plan is retried on its card: the row does not offer to send the last typed message again.
test("a failed turn's row offers 'Edit and send again' unless the host says the next step is elsewhere", () => {
  const failed = then(chat(turn), { type: "error", sessionId: SID, message: "Rate limit exceeded: 429", turn: true, retry: false });
  const row = rows(failed).at(-1);
  assert.equal(row.tag, words.TAG_FAILED);
  assert.equal(row.retryText, undefined);
  assert.equal(ui.renderEntry(failed, row, SID).includes("Edit and send again"), false);
  const usual = then(chat(turn), { type: "error", sessionId: SID, message: "Rate limit exceeded: 429", turn: true });
  assert.equal(rows(usual).at(-1).retryText, "fx slow explain");
});
