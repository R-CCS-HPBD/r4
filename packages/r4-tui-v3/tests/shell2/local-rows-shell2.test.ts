/**
 * The rows only this shell knows (UX review 2026-12-30, findings tui-next
 * persona-06 and rubric-15): what the user answered to an approval that
 * has no tool row, and the result of a `!command` drawn as a shell result,
 * not as words the user typed. `src/shell2/thread/local-rows.ts`.
 */

import { describe, expect, it } from "bun:test";
import { rowText } from "../../../r4-console-core/src/render/index";
import { type SessionView, applyOps, emptyViewState, sessionView, turnsOf, userTurns } from "../../../r4-console-core/src/view/index";
import { formatShellForAgent } from "../../src/lib/shell-relay";
import { RUN_AGAIN, turnVerbs } from "../../src/shell2/menu/model";
import { initialObjectState, objectMenu, resolveObjectAction, threadObjects, updateObjectSelection } from "../../src/shell2/objects";
import { type TurnVerbPort, runTurnVerb } from "../../src/shell2/objects/turn-verbs";
import { joinQueued } from "../../src/shell2/state/runtime";
import { initialNav } from "../../src/shell2/state/nav";
import { OBJECT_THREAD_ROWS, type ScreenInput, composeScreen } from "../../src/shell2/state/screen";
import {
  answerBlockId,
  askedBlockId,
  isLocalBlock,
  isShellTurn,
  queuedLine,
  shellNotSent,
  takenBack,
  localExpand,
  parseShellRelay,
  seededExpand,
  shellBlockId,
  userLine,
  withLocalRows,
} from "../../src/shell2/thread/local-rows";
import { DockController } from "../../src/shell2/state/dock";

const SID = "s1";
const T0 = Date.UTC(2026, 11, 30, 9, 0, 0);
type Fields = Record<string, unknown>;

const SESSION = { id: SID, project: "example", title: "fit residuals", venue: "local", model: "glm-5.3", mode: "chat", state: "idle", ctxPct: 11, detail: "full" };

function viewOf(rows: readonly Fields[]): SessionView {
  const all = [{ op: "session.snapshot", session: SESSION, turns: [], tasks: [], asks: [], artifacts: [] }, ...rows];
  const ops = all.map((row, index) => ({ v: 1, sid: SID, seq: index + 1, at: T0 + index * 10, ...row }));
  return sessionView(applyOps(emptyViewState(), ops as never), SID) as SessionView;
}

const text = (id: string, turnId: string, body: string): Fields[] => [
  { op: "block.add", block: { id, turnId, kind: "text", body } },
  { op: "block.close", blockId: id, state: "ok" },
];

const PROBE = "Run shell command: echo fixture-approval-probe";
const approvalOpen = (id: string, fields: Fields = {}): Fields => ({
  op: "ask.open",
  ask: { id, kind: "approval", prompt: PROBE, preview: PROBE, allowNote: false, options: [{ id: "once", label: "Yes, once" }, { id: "always", label: "Yes, always" }, { id: "reject", label: "No" }], ...fields },
});

/** `fx approve`: a turn, an approval with no tool row, the answer, a reply. */
function approvalTurn(answer: Fields): SessionView {
  return viewOf([
    { op: "turn.open", turn: { id: "t1", user: "fx approve" } },
    ...text("t1/b0", "t1", "Let me run it."),
    approvalOpen("approval:7"),
    { op: "ask.resolve", askId: "approval:7", ...answer },
    ...text("t1/b1", "t1", "APPROVAL-TURN-END"),
    { op: "turn.close", turnId: "t1", status: "done" },
  ]);
}

function frame(view: SessionView, over: Partial<ScreenInput> = {}): string[] {
  const input: ScreenInput = { view, width: 80, height: 24, now: T0 + 60_000, spinnerFrame: 0, nav: initialNav(), queued: [], exceptions: [], ...over };
  return composeScreen(input).thread.map((row) => rowText(row).trimEnd());
}

describe("what the user answered (persona-06)", () => {
  it("the old view says nothing of the approval: the defect", () => {
    const rows = frame(approvalTurn({ answer: "reject" })).join("\n");
    expect(rows).not.toContain("echo fixture-approval-probe");
  });

  it("a refusal is a row where it was asked, in the warning style", () => {
    const view = withLocalRows(approvalTurn({ answer: "reject" }));
    const rows = frame(view);
    const at = rows.findIndex((row) => row.includes("you refused: Run shell command: echo fixture-approval-probe"));
    expect(at).toBeGreaterThan(0);
    // Between what the agent said before asking and what it said after.
    expect(rows[at - 1]).toContain("Let me run it.");
    expect(rows[at + 1]).toContain("APPROVAL-TURN-END");
    const block = turnsOf(view)[0]?.blocks.find((one) => one.id === answerBlockId("approval:7"));
    expect(block).toMatchObject({ kind: "notice", state: "blocked", turnId: "t1" });
    expect(view.blockTurn[answerBlockId("approval:7")]).toBe("t1");
  });

  it("an approval reads differently from a refusal", () => {
    const once = frame(withLocalRows(approvalTurn({ answer: "once" }))).join("\n");
    expect(once).toContain("you approved once: Run shell command: echo fixture-approval-probe");
    expect(once).not.toContain("you refused");
    const view = withLocalRows(approvalTurn({ answer: "once" }));
    expect(turnsOf(view)[0]?.blocks.find((one) => isLocalBlock(one.id))?.state).toBe("ok");
    const always = frame(withLocalRows(approvalTurn({ answer: "always" }))).join("\n");
    // One sentence (review of persona-06: "you approved, and every later call of …: Run" was not one).
    expect(always).toContain("you approved this and later calls of the tool this session: Run shell");
  });

  it("an approval that ended unanswered says so", () => {
    expect(frame(withLocalRows(approvalTurn({ state: "expired" }))).join("\n")).toContain("not answered: Run shell command: echo fixture-approval-probe");
    // 2027-01-01 (UX review 2026-12-30, web-next-rubric-12): a question the
    // person closed is not one that timed out.
    const dismissed = frame(withLocalRows(approvalTurn({ state: "expired", dismissed: true }))).join("\n");
    expect(dismissed).toContain("you dismissed: Run shell command: echo fixture-approval-probe");
    expect(dismissed).not.toContain("not answered");
  });

  it("an open approval has no row yet: the card shows it", () => {
    const open = viewOf([{ op: "turn.open", turn: { id: "t1", user: "fx approve" } }, approvalOpen("approval:7")]);
    expect(withLocalRows(open)).toBe(open);
  });

  it("the command of an approval whose prompt does not name it is on the row", () => {
    const view = viewOf([
      { op: "turn.open", turn: { id: "t1", user: "go" } },
      approvalOpen("approval:8", { prompt: "Run the reviewed fit pipeline?", preview: "python fit.py --all\necho done" }),
      { op: "ask.resolve", askId: "approval:8", answer: "once" },
    ]);
    const drawn = withLocalRows(view);
    expect(frame(drawn, { width: 120 }).join("\n")).toContain("you approved once: Run the reviewed fit pipeline? — python fit.py --all (+1 more line)");
    // The whole command is the row's detail.
    expect(turnsOf(drawn)[0]?.blocks[0]?.body).toBe("python fit.py --all\necho done");
  });

  it("a command of many lines is one row; the whole of it is the row's detail (`fx approve long`)", () => {
    const command = `Run shell command: ${Array.from({ length: 18 }, (_unused, index) => `echo long-cmd-line-${index + 1}`).join("\n")}`;
    const view = viewOf([
      { op: "turn.open", turn: { id: "t1", user: "fx approve long" } },
      approvalOpen("approval:5", { prompt: command, preview: command }),
      { op: "ask.resolve", askId: "approval:5", answer: "reject" },
      { op: "turn.close", turnId: "t1", status: "done" },
    ]);
    const drawn = withLocalRows(view);
    const rows = frame(drawn);
    expect(rows[1]).toBe("   ⊘ you refused: Run shell command: echo long-cmd-line-1 (+17 more lines)");
    // A warning row opens nothing, so it claims no detail: the 18 lines
    // that were refused are the detail of the row under it (review of
    // persona-06: 17 of them could not be reached).
    expect(turnsOf(drawn)[0]?.blocks[0]?.body).toBeUndefined();
    expect(rows[2]).toBe("   · what was asked · 18 lines");
    expect(rows[3]).toContain("└");
    const askedRow = turnsOf(drawn)[0]?.blocks[1];
    expect(askedRow).toMatchObject({ id: askedBlockId("approval:5"), kind: "notice", state: "ok", body: command });
    expect(drawn.blockTurn[askedBlockId("approval:5")]).toBe("t1");
    const open = frame(drawn, { objects: { ...initialObjectState(SID), expand: { [askedBlockId("approval:5")]: 1 } } }).join("\n");
    expect(open).toContain("echo long-cmd-line-1");
    expect(open).toContain("echo long-cmd-line-18");
    // A refusal that fits its row has no second row.
    expect(turnsOf(withLocalRows(approvalTurn({ answer: "reject" })))[0]?.blocks.filter((one) => isLocalBlock(one.id))).toHaveLength(1);
    const approved = withLocalRows(viewOf([
      { op: "turn.open", turn: { id: "t1", user: "fx approve long" } },
      approvalOpen("approval:5", { prompt: command, preview: command }),
      { op: "ask.resolve", askId: "approval:5", answer: "once" },
    ]));
    expect(turnsOf(approved)[0]?.blocks[0]?.body).toBe(command);
    // A refusal's row never folds its words away; one line of 2000 characters is cut.
    const wide = viewOf([
      { op: "turn.open", turn: { id: "t1", user: "go" } },
      approvalOpen("approval:6", { prompt: `Run shell command: ${"x".repeat(2000)}`, preview: undefined }),
      { op: "ask.resolve", askId: "approval:6", answer: "once" },
    ]);
    const summary = turnsOf(withLocalRows(wide))[0]?.blocks[0]?.summary ?? "";
    expect([...summary].length).toBeLessThan(200);
    expect(summary).toEndWith("…");
  });

  it("a tool row that shows the decision is not said twice (`fx approval diff`)", () => {
    const view = viewOf([
      { op: "turn.open", turn: { id: "t1", user: "fx approval diff" } },
      { op: "block.add", block: { id: "t1/tool", turnId: "t1", kind: "tool", state: "running", summary: "", tool: { name: "file_edit", primaryArg: "src/fit-policy.ts" } } },
      approvalOpen("approval:9", { blockId: "t1/tool" }),
      { op: "block.patch", blockId: "t1/tool", patch: { state: "waiting", ref: { askId: "approval:9" } } },
      { op: "ask.resolve", askId: "approval:9", answer: "reject" },
      { op: "block.close", blockId: "t1/tool", state: "blocked" },
      { op: "turn.close", turnId: "t1", status: "done" },
    ]);
    expect(withLocalRows(view)).toBe(view);
    expect(frame(view).join("\n")).toContain("file_edit src/fit-policy.ts (rejected)");
  });

  it("a question and a plan are left to their own rows", () => {
    const view = viewOf([
      { op: "turn.open", turn: { id: "t1", user: "fx plan" } },
      { op: "ask.open", ask: { id: `plan:${SID}`, kind: "plan", prompt: "Plan awaiting confirmation", allowNote: false, options: [{ id: "execute_ask", label: "run it" }] } },
      { op: "ask.resolve", askId: `plan:${SID}`, answer: "execute_ask" },
    ]);
    expect(withLocalRows(view)).toBe(view);
  });

  it("each answer is in the turn it was asked in, with an id of its own", () => {
    const view = viewOf([
      { op: "turn.open", turn: { id: "t1", user: "first" } },
      approvalOpen("approval:1"),
      { op: "ask.resolve", askId: "approval:1", answer: "reject" },
      { op: "turn.close", turnId: "t1", status: "done" },
      { op: "turn.open", turn: { id: "t2", user: "second" } },
      approvalOpen("approval:2"),
      approvalOpen("approval:3"),
      { op: "ask.resolve", askId: "approval:2", answer: "once" },
      { op: "ask.resolve", askId: "approval:3", answer: "reject" },
    ]);
    const drawn = withLocalRows(view);
    const [first, second] = turnsOf(drawn);
    expect(first?.blocks.map((block) => block.id)).toEqual([answerBlockId("approval:1")]);
    expect(second?.blocks.map((block) => block.id)).toEqual([answerBlockId("approval:2"), answerBlockId("approval:3")]);
  });

  it("the view it was given is not changed, and the same view gives the same object", () => {
    const view = approvalTurn({ answer: "reject" });
    const before = structuredClone(view);
    const drawn = withLocalRows(view);
    expect(view).toEqual(before);
    expect(drawn).not.toBe(view);
    expect(withLocalRows(view)).toBe(drawn);
    expect(turnsOf(view)[0]?.blocks.some((block) => isLocalBlock(block.id))).toBe(false);
  });

  it("the row is an object of the Thread: it can be focused, and it has no owner to call", () => {
    const view = withLocalRows(approvalTurn({ answer: "reject" }));
    const input: ScreenInput = { view, width: 80, height: 24, now: T0, spinnerFrame: 0, nav: initialNav(), queued: [], exceptions: [], objects: initialObjectState(SID) };
    const rows = composeScreen(input)[OBJECT_THREAD_ROWS] ?? [];
    const object = threadObjects({ screen: { thread: rows }, view }).find((one) => one.id === answerBlockId("approval:7"));
    expect(object).toMatchObject({ kind: "block" });
    expect(object?.ask).toBeUndefined();
    expect(object?.task).toBeUndefined();
  });
});

const failed = { command: "ls /nonexistent", exitCode: 1, stdout: "", stderr: "ls: /nonexistent: No such file or directory\n", durationMs: 70 };

function shellView(result = failed): SessionView {
  return viewOf([
    { op: "turn.open", turn: { id: "t1", user: formatShellForAgent(result as never) } },
    ...text("t1/b0", "t1", "FIXTURE-REPLY"),
    { op: "turn.close", turnId: "t1", status: "done" },
  ]);
}

describe("the result of a `!command` (rubric-15)", () => {
  it("the old view shows the text written for the model as the user's words: the defect", () => {
    const rows = frame(shellView());
    expect(rows[0]).toContain("› I ran `!ls /nonexistent` in the TUI's local shell");
  });

  it("is drawn as the command and a shell result with its output", () => {
    const rows = frame(withLocalRows(shellView()));
    expect(rows[0]).toMatch(/^ › !ls \/nonexistent/u);
    expect(rows[1]).toContain("shell result · exit 1 · 70ms · sent to R4");
    expect(rows[2]).toContain("│ ls: /nonexistent: No such file or directory");
    expect(rows[3]).toContain("FIXTURE-REPLY");
    const all = rows.join("\n");
    expect(all).not.toContain("I ran");
    expect(all).not.toContain("tool history");
    expect(all).not.toContain("Respond to the output below");
    expect(all).not.toContain("--- stdout ---");
  });

  it("both streams, and a command that printed nothing", () => {
    const both = withLocalRows(shellView({ command: "make", exitCode: 0, stdout: "built\nok\n", stderr: "warning: slow\n", durationMs: 2300 }));
    const rows = frame(both).join("\n");
    expect(rows).toContain("shell result · exit 0 · 2.3s · sent to R4");
    expect(rows).toContain("│ built");
    expect(rows).toContain("│ --- stderr ---");
    expect(rows).toContain("│ warning: slow");
    const quiet = frame(withLocalRows(shellView({ command: "true", exitCode: 0, stdout: "", stderr: "", durationMs: 4 }))).join("\n");
    expect(quiet).toContain("│ (no output)");
  });

  it("the relay text is parsed exactly as `formatShellForAgent` writes it", () => {
    expect(parseShellRelay(formatShellForAgent(failed as never))).toEqual({ command: "ls /nonexistent", exit: "1", ms: 70, stdout: "", stderr: "ls: /nonexistent: No such file or directory" });
    expect(parseShellRelay("I ran a marathon")).toBeUndefined();
    expect(parseShellRelay("fit the residuals")).toBeUndefined();
  });

  it("a prompt the user typed is never rewritten", () => {
    const view = viewOf([{ op: "turn.open", turn: { id: "t1", user: "I ran `!ls` in the TUI's local shell — what does that mean?" } }]);
    expect(withLocalRows(view)).toBe(view);
  });

  it("the session's own view keeps the text that was sent: rewind and retry act on it", () => {
    const view = shellView();
    const drawn = withLocalRows(view);
    expect(userTurns(view)[0]?.text).toStartWith("I ran `!ls /nonexistent`");
    expect(userTurns(drawn)[0]?.text).toBe("!ls /nonexistent");
    expect(turnsOf(view)[0]?.blocks).toHaveLength(1);
  });

  it("the rewind card lists the command, and brings the command back", async () => {
    const calls: string[] = [];
    const dock = new DockController({
      answerApproval: () => undefined,
      answerQuestion: () => undefined,
      submit: () => undefined,
      toast: () => undefined,
      setDraft: (draft) => void calls.push(draft),
      rewindTo: async () => formatShellForAgent(failed as never),
    });
    const view = shellView();
    expect(dock.openRewind(view)).toBe(true);
    expect(dock.face(view).ask?.options.map((option) => option.label)).toEqual(["!ls /nonexistent"]);
    dock.key(view, "1");
    dock.key(view, "enter");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(calls).toEqual(["!ls /nonexistent"]);
    expect(userLine("fit the residuals")).toBe("fit the residuals");
  });

  it("the result starts open, and a level the user chose wins", () => {
    const drawn = withLocalRows(shellView());
    const id = shellBlockId("t1");
    expect(localExpand(drawn)).toEqual({ [id]: 1 });
    expect(localExpand(shellView())).toEqual({});
    expect(seededExpand({}, drawn)).toEqual({ [id]: 1 });
    const chosen = { [id]: 0 };
    expect(seededExpand(chosen, drawn)).toBe(chosen);
    const closed = frame(drawn, { objects: { ...initialObjectState(SID), expand: chosen } }).join("\n");
    expect(closed).toContain("shell result · exit 1");
    expect(closed).not.toContain("│ ls: /nonexistent");
  });

  it("a turn nothing answered still reads `no reply`: the row is not counted as work", () => {
    const view = viewOf([
      { op: "turn.open", turn: { id: "t1", user: formatShellForAgent(failed as never) } },
      { op: "turn.close", turnId: "t1", status: "done" },
    ]);
    expect(frame(withLocalRows(view)).join("\n")).toContain("└ no reply");
  });
});

describe("a `!command` that ended while a turn runs waits in the queue (review of rubric-15)", () => {
  const relay = formatShellForAgent(failed as never);

  it("the queued row names the command and its exit code, not the message for the model", () => {
    expect(queuedLine(relay)).toBe("!ls /nonexistent · shell result, exit 1");
    expect(queuedLine("also plot the histogram")).toBe("also plot the histogram");
    const many = formatShellForAgent({ ...failed, command: "for f in *; do\n echo $f\ndone" } as never);
    expect(queuedLine(many)).toBe("!for f in *; do … · shell result, exit 1");
  });

  it("Up brings the command back and says its result was not sent; typed words come back as typed", () => {
    expect(takenBack(relay)).toEqual({ text: "!ls /nonexistent", toast: shellNotSent("!ls /nonexistent") });
    expect(shellNotSent("!ls /nonexistent")).toBe("!ls /nonexistent: its result is not sent to R4 · enter runs it again");
    expect(takenBack("also plot the histogram")).toEqual({ text: "also plot the histogram" });
  });

  it("Ctrl+Enter joins typed messages only: a waiting result stays a message of its own, in its place", () => {
    expect(joinQueued(["first", "second ", "third"])).toEqual(["first\n\nsecond\n\nthird"]);
    expect(joinQueued(["first", relay, "second", "third"])).toEqual(["first", relay, "second\n\nthird"]);
    expect(joinQueued([relay, "after"])).toEqual([relay, "after"]);
    expect(joinQueued([])).toEqual([]);
  });
});

describe("the verbs of a `!command`'s turn (review of rubric-15)", () => {
  function port(view: SessionView): { port: TurnVerbPort; calls: string[] } {
    const calls: string[] = [];
    return {
      calls,
      port: {
        view: () => view,
        rewindTo: async () => "",
        submit: (sent) => void calls.push(`submit:${sent}`),
        // As the app's port: a relayed result comes back as its command.
        setDraft: (draft) => void calls.push(`draft:${userLine(draft)}`),
        dispatch: () => undefined,
        disclose: () => undefined,
        toast: () => undefined,
      },
    };
  }

  it("`resend` does not send the old result as a new one: the command comes back to the composer", () => {
    const shell = port(shellView());
    runTurnVerb(shell.port, "t1", "retry");
    expect(shell.calls).toEqual(["draft:!ls /nonexistent"]);
    // A prompt the user typed is sent again as before.
    const typed = port(viewOf([{ op: "turn.open", turn: { id: "t1", user: "fit the residuals" } }, { op: "turn.close", turnId: "t1", status: "done" }]));
    runTurnVerb(typed.port, "t1", "retry");
    expect(typed.calls).toEqual(["submit:fit the residuals"]);
  });

  it("the menu says so, on the view the session holds and on the view as drawn", () => {
    const raw = turnsOf(shellView())[0];
    const drawn = turnsOf(withLocalRows(shellView()))[0];
    expect(isShellTurn(raw!)).toBe(true);
    expect(isShellTurn(drawn!)).toBe(true);
    expect(turnVerbs(drawn).find((verb) => verb.id === "retry")?.label).toBe(RUN_AGAIN);
    expect(turnVerbs(raw).find((verb) => verb.id === "retry")?.label).toBe(RUN_AGAIN);
    expect(turnVerbs({ status: "done", id: "t1", user: "fit the residuals", blocks: [] }).find((verb) => verb.id === "retry")?.label).toBe("resend");
  });

  it("a row only this shell draws offers no `copy id`: its id is internal", () => {
    const view = withLocalRows(shellView());
    const input: ScreenInput = { view, width: 80, height: 24, now: T0, spinnerFrame: 0, nav: initialNav(), queued: [], exceptions: [], objects: initialObjectState(SID) };
    const rows = composeScreen(input)[OBJECT_THREAD_ROWS] ?? [];
    const selection = updateObjectSelection(initialObjectState(SID), { view, screen: { thread: rows } });
    const id = shellBlockId("t1");
    expect(objectMenu(selection, id).map((item) => item.id)).toEqual(["copy_text"]);
    expect(resolveObjectAction(selection, "copy_id", id)).toMatchObject({ kind: "unavailable" });
    // The agent's own row keeps it.
    expect(objectMenu(selection, "t1/b0").map((item) => item.id)).toEqual(["copy_text", "copy_id"]);
  });
});
