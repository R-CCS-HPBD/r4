/** lib/effects.ts (task ux-w2-06). */

import { describe, expect, test } from "vitest";

import { composerAction, createOutcome, documentTitle, drainQueue, panelAfter, taskAction } from "../../src/lib/effects";
import { type ComposerState, type ConsoleState, emptyComposer, initialConsole } from "../../src/ui";
import { Ops, fold } from "../helpers";

function consoleOf(...logs: Ops[]): ConsoleState {
  return { ...initialConsole(), view: fold(...logs) };
}

function queued(...texts: string[]): ComposerState {
  return { ...emptyComposer(), queued: texts };
}

/** s1: an open Ask of Task k1 (a1) and an open Ask of the session (a2),
 * and an answered one (a3). */
function asks(): ConsoleState {
  return consoleOf(
    new Ops("s1", { title: "Notes" })
      .task(1, { id: "k1", kind: "agent", title: "explorer", state: "waiting", steerable: false })
      .ask(2, "a1", "Child asks", { taskId: "k1" })
      .ask(3, "a2", "Main asks")
      .ask(4, "a3", "Old one")
      .resolve(5, "a3"),
  );
}

describe("effects", () => {
  test("composerAction", () => {
    expect(composerAction({ kind: "send", text: "hi" }, "s1")).toEqual({
      kind: "send",
      command: { kind: "turn.send", sid: "s1", text: "hi" },
    });
    expect(composerAction({ kind: "stop" }, "s1")).toEqual({ kind: "send", command: { kind: "turn.stop", sid: "s1" } });
    expect(composerAction({ kind: "queued", text: "later" }, "s1")).toEqual({ kind: "none" });
  });

  test("drainQueue sends the oldest queued message when the turn ends", () => {
    const composer = queued("one", "two");
    const drained = drainQueue(composer, true, false, "s1");
    expect(drained.command).toEqual({ kind: "turn.send", sid: "s1", text: "one" });
    expect(drained.state.queued).toEqual(["two"]);
  });

  test("drainQueue does nothing otherwise", () => {
    const composer = queued("one");
    for (const [was, now] of [
      [false, false],
      [true, true],
      [false, true],
    ] as const) {
      const drained = drainQueue(composer, was, now, "s1");
      expect(drained.state).toBe(composer);
      expect("command" in drained).toBe(false);
    }
    const empty = emptyComposer();
    const drained = drainQueue(empty, true, false, "s1");
    expect(drained.state).toBe(empty);
    expect("command" in drained).toBe(false);
  });

  test("taskAction: enter opens the Task's Thread", () => {
    expect(taskAction({ kind: "enter", sid: "s1", taskId: "k1" }, asks())).toEqual({
      kind: "navigate",
      route: { page: "task", sid: "s1", taskId: "k1" },
    });
  });

  test("taskAction: ask goes to the Thread that holds the Ask", () => {
    const state = asks();
    expect(taskAction({ kind: "ask", sid: "s1", askId: "a1" }, state)).toEqual({
      kind: "navigate",
      route: { page: "task", sid: "s1", taskId: "k1" },
    });
    expect(taskAction({ kind: "ask", sid: "s1", askId: "a2" }, state)).toEqual({
      kind: "navigate",
      route: { page: "session", sid: "s1" },
    });
    expect(taskAction({ kind: "ask", sid: "s1", askId: "nope" }, state)).toEqual({
      kind: "navigate",
      route: { page: "session", sid: "s1" },
    });
    expect(taskAction({ kind: "ask", sid: "zz", askId: "a1" }, state)).toEqual({
      kind: "navigate",
      route: { page: "session", sid: "zz" },
    });
  });

  test("taskAction: no effect of the Task tree answers an Ask (web-next-rubric-08)", () => {
    // The tree's digit on a Needs you row is the `ask` effect: it opens the card.
    const action = taskAction({ kind: "ask", sid: "s1", askId: "a1" }, asks());
    expect(action.kind).toBe("navigate");
    const stale = { kind: "answer", sid: "s1", askId: "a1", index: 1 } as unknown as Parameters<typeof taskAction>[0];
    expect(taskAction(stale, asks())).toEqual({ kind: "none" });
  });

  test("taskAction: close closes the Activity panel (web-next-rubric-06)", () => {
    expect(taskAction({ kind: "close" }, asks())).toEqual({ kind: "close" });
  });

  test("panelAfter: a Task opens the panel; a session closes it only when narrow", () => {
    const task = { page: "task" as const, sid: "s1", taskId: "k1" };
    const session = { page: "session" as const, sid: "s1" };
    expect(panelAfter(false, task, false)).toBe(true);
    expect(panelAfter(false, task, true)).toBe(true);
    expect(panelAfter(true, session, true)).toBe(false);
    expect(panelAfter(true, session, false)).toBe(true);
    expect(panelAfter(false, session, false)).toBe(false);
    expect(panelAfter(true, { page: "models" }, true)).toBe(true);
    expect(panelAfter(false, { page: "home" }, true)).toBe(false);
  });

  test("createOutcome", () => {
    expect(createOutcome({ ok: true, data: { session_id: "s9", name: "" } })).toEqual({
      ok: true,
      sid: "s9",
      route: { page: "session", sid: "s9" },
      start: { kind: "venue.start", sid: "s9" },
    });
    expect(createOutcome({ ok: false, error: "HTTP 403", status: 403 })).toEqual({ ok: false, error: "HTTP 403" });
    for (const data of [undefined, null, "s9", { session_id: "" }, { session_id: 9 }, { id: "s9" }]) {
      expect(createOutcome({ ok: true, data })).toEqual({ ok: false, error: "the server sent no session id" });
    }
  });

  test("documentTitle", () => {
    const quiet = consoleOf(new Ops("s2", { title: "Quiet" }), new Ops("s3", { title: "  " }));
    expect(documentTitle(quiet, { page: "home" })).toBe("R4");
    expect(documentTitle(quiet, { page: "missing", path: "/x" })).toBe("R4");
    expect(documentTitle(quiet, { page: "session", sid: "s2" })).toBe("Quiet · R4");
    expect(documentTitle(quiet, { page: "task", sid: "s2", taskId: "k" })).toBe("Quiet · R4");
    expect(documentTitle(quiet, { page: "session", sid: "s3" })).toBe("New conversation · R4");
    expect(documentTitle(asks(), { page: "home" })).toBe("(2) R4");
    expect(documentTitle(asks(), { page: "session", sid: "s1" })).toBe("(2) Notes · R4");
  });

  test("documentTitle: a session that is not on screen is not titled as a new one (web-next-rubric-04)", () => {
    const quiet = consoleOf(new Ops("s2", { title: "Quiet" }));
    const unknown = { page: "session", sid: "unknown" } as const;
    expect(documentTitle(quiet, unknown)).toBe("Loading · R4");
    const streams = (status: "connecting" | "open" | "retrying" | "closed") => ({ ...quiet, streams: { unknown: status } });
    expect(documentTitle(streams("connecting"), unknown)).toBe("Loading · R4");
    expect(documentTitle(streams("retrying"), unknown)).toBe("Reconnecting · R4");
    expect(documentTitle(streams("closed"), unknown)).toBe("Not loaded · R4");
    expect(documentTitle(streams("closed"), unknown, true)).toBe("Not loaded · R4");
    expect(documentTitle(streams("closed"), unknown, false)).toBe("Not found · R4");
    expect(documentTitle(streams("closed"), { page: "task", sid: "unknown", taskId: "k" }, false)).toBe("Not found · R4");
    // A session that is on screen keeps its title whatever its stream does.
    expect(documentTitle({ ...quiet, streams: { s2: "closed" } }, { page: "session", sid: "s2" }, false)).toBe("Quiet · R4");
    expect(documentTitle(asks(), { page: "home" })).toBe("(2) R4");
    expect(documentTitle(asks(), { page: "session", sid: "s1" })).toBe("(2) Notes · R4");
  });
});
