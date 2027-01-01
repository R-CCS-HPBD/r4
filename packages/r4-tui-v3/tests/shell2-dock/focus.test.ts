/**
 * Who has the keys (lane UX-S3, task s3-01): an Ask takes the focus only
 * when it arrives on the Thread on screen while the user is not typing.
 */

import { describe, expect, it } from "bun:test";
import { dockFace, focusAsk, focusNext, syncDock } from "../../src/shell2/dock/focus";
import { type DockState, initialDock } from "../../src/shell2/dock/types";
import { approval, focusedOn, freeQuestion, frozen, question } from "./helpers";

const IDLE = { typing: false };
const TYPING = { typing: true };

describe("syncDock", () => {
  it("an Ask that arrives while the user is not typing takes the focus", () => {
    const next = syncDock(initialDock(), [approval()], IDLE);
    expect(next).toEqual({ focus: "approval:7", automatic: true, stage: "choose", selected: 0, note: "", seen: ["approval:7"] });
  });

  it("an Ask that arrives while the user types takes no focus, and is seen", () => {
    const next = syncDock(initialDock(), [approval()], TYPING);
    expect(next.focus).toBeUndefined();
    expect(next).toEqual({ stage: "choose", selected: 0, note: "", seen: ["approval:7"] });
  });

  it("composer typing releases an automatic card focus", () => {
    const automatic = syncDock(initialDock(), [approval()], IDLE);
    const typing = syncDock(automatic, [approval()], TYPING);
    expect(typing.focus).toBeUndefined();
    expect(typing).toEqual({ stage: "choose", selected: 0, note: "", seen: ["approval:7"] });
    const later = syncDock(typing, [approval()], IDLE);
    expect(later.focus).toBeUndefined();
    expect(later).toBe(typing);
  });

  it("an Ask that was seen never takes the focus later, when the draft is empty again", () => {
    const seen = syncDock(initialDock(), [approval()], TYPING);
    const later = syncDock(seen, [approval()], IDLE);
    expect(later.focus).toBeUndefined();
    expect(later).toBe(seen);
  });

  it("an Ask of another Thread takes no focus by itself", () => {
    const next = syncDock(initialDock(), [approval({ taskId: "rev" })], IDLE);
    expect(next.focus).toBeUndefined();
    expect(next.seen).toEqual(["approval:7"]);
  });

  it("on the Thread of a Task, the Ask of that Task takes the focus; the session's own does not", () => {
    const mine = approval({ taskId: "rev" });
    const other = question();
    const next = syncDock(initialDock(), [other, mine], { typing: false, taskId: "rev" });
    expect(next.focus).toBe("approval:7");
    expect(next.seen).toEqual(["question:3", "approval:7"]);
  });

  it("an Ask with no option opens in the note stage", () => {
    const next = syncDock(initialDock(), [freeQuestion()], IDLE);
    expect(next.focus).toBe("question:4");
    expect(next.stage).toBe("note");
    expect(Object.hasOwn(next, "pending")).toBe(false);
  });

  it("a second Ask does not take the focus from the first", () => {
    const first = syncDock(initialDock(), [approval()], IDLE);
    const both = syncDock({ ...first, selected: 2 }, [approval(), question()], IDLE);
    expect(both.focus).toBe("approval:7");
    expect(both.selected).toBe(2);
    expect(both.seen).toEqual(["approval:7", "question:3"]);
  });

  it("the focused Ask closed: the focus is released; a seen Ask does not take it", () => {
    const state: DockState = { focus: "approval:7", stage: "note", selected: 1, pending: "always", note: "x", seen: ["approval:7", "question:3"] };
    const next = syncDock(state, [question()], IDLE);
    expect(next).toEqual({ stage: "choose", selected: 0, note: "", seen: ["question:3"] });
  });

  it("the focused Ask closed and a new one arrived in the same change: the new one takes the focus", () => {
    const next = syncDock(focusedOn(approval()), [question()], IDLE);
    expect(next).toEqual({ focus: "question:3", automatic: true, stage: "choose", selected: 0, note: "", seen: ["question:3"] });
  });

  it("the focused Ask closed and typing is true: a new Ask takes no focus", () => {
    const next = syncDock(focusedOn(approval()), [question()], TYPING);
    expect(next.focus).toBeUndefined();
    expect(next.seen).toEqual(["question:3"]);
  });

  it("the oldest new Ask of this Thread takes the focus when two arrive at once", () => {
    const next = syncDock(initialDock(), [approval({ taskId: "rev" }), question(), freeQuestion()], IDLE);
    expect(next.focus).toBe("question:3");
    expect(next.seen).toEqual(["approval:7", "question:3", "question:4"]);
  });

  it("nothing changed: the same object comes back", () => {
    const empty = initialDock();
    expect(syncDock(empty, [], IDLE)).toBe(empty);
    const state = focusedOn(approval(), { stage: "note", pending: "once", note: "abc" });
    expect(syncDock(state, [approval()], IDLE)).toBe(state);
    expect(syncDock(state, [approval()], TYPING)).toBe(state);
  });

  it("typing keeps deliberate Ctrl+G, click, and Tasks-list focus", () => {
    const deliberate = { ...initialDock(), seen: [approval().id] };
    const ctrlG = focusNext(deliberate, [approval()]);
    const tasks = focusAsk(deliberate, [approval()], approval().id);
    const click = focusedOn(approval());
    for (const state of [ctrlG, tasks, click]) {
      expect(state.automatic).toBeUndefined();
      expect(syncDock(state, [approval()], TYPING)).toBe(state);
    }
  });

  it("all Asks closed with no focus: seen is emptied", () => {
    const state: DockState = { ...initialDock(), seen: ["approval:7"] };
    expect(syncDock(state, [], IDLE)).toEqual(initialDock());
  });

  it("does not change its arguments", () => {
    const state = frozen(focusedOn(approval()));
    const open = frozen([question()]);
    expect(() => syncDock(state, open, IDLE)).not.toThrow();
  });
});

describe("focusNext (Ctrl+G)", () => {
  const open = [approval(), question(), freeQuestion()];

  it("no open Ask: the same object", () => {
    const state = initialDock();
    expect(focusNext(state, [])).toBe(state);
  });

  it("no focus: the oldest Ask takes it, whatever its Thread", () => {
    const state: DockState = { ...initialDock(), seen: ["approval:7"] };
    const next = focusNext(state, [approval({ taskId: "rev" }), question()]);
    expect(next).toEqual({ focus: "approval:7", stage: "choose", selected: 0, note: "", seen: ["approval:7"] });
  });

  it("the next Ask takes the focus and starts fresh", () => {
    const state = focusedOn(approval(), { stage: "note", selected: 2, pending: "reject", note: "use the venv", seen: ["approval:7", "question:3", "question:4"] });
    const next = focusNext(state, open);
    expect(next).toEqual({ focus: "question:3", stage: "choose", selected: 0, note: "", seen: ["approval:7", "question:3", "question:4"] });
  });

  it("an Ask with no option starts in the note stage", () => {
    const next = focusNext(focusedOn(question()), open);
    expect(next.focus).toBe("question:4");
    expect(next.stage).toBe("note");
  });

  it("after the last Ask the focus is released: the composer has the keys again", () => {
    const state = focusedOn(freeQuestion(), { stage: "note", note: "KMI", seen: ["approval:7", "question:3", "question:4"] });
    expect(focusNext(state, open)).toEqual({ stage: "choose", selected: 0, note: "", seen: ["approval:7", "question:3", "question:4"] });
  });

  it("one open Ask: Ctrl+G toggles between its card and the composer", () => {
    const on = focusNext(initialDock(), [approval()]);
    expect(on.focus).toBe("approval:7");
    const off = focusNext(on, [approval()]);
    expect(off.focus).toBeUndefined();
    expect(focusNext(off, [approval()]).focus).toBe("approval:7");
  });

  it("a focus on an Ask that is not open any more: the oldest takes it", () => {
    const next = focusNext(focusedOn(approval({ id: "approval:1" })), open);
    expect(next.focus).toBe("approval:7");
  });

  it("does not change its arguments", () => {
    expect(() => focusNext(frozen(focusedOn(approval())), frozen(open))).not.toThrow();
  });
});

describe("dockFace", () => {
  it("no open Ask: nothing to draw", () => {
    expect(dockFace(focusedOn(approval()), [])).toEqual({ mode: "none", stage: "choose", selected: 0, note: "", more: 0 });
  });

  it("no focus: the oldest open Ask as one row", () => {
    const first = approval();
    const state: DockState = { ...initialDock(), stage: "note", selected: 2, note: "left over", seen: ["approval:7", "question:3"] };
    const drawn = dockFace(state, [first, question()]);
    expect(drawn).toEqual({ mode: "row", ask: first, stage: "choose", selected: 0, note: "", more: 1 });
  });

  it("the focused Ask as a card, with the stage, the selection and the note of the state", () => {
    const second = question();
    const state = focusedOn(second, { stage: "note", selected: 1, pending: "3-D local", note: "with topography" });
    const drawn = dockFace(state, [approval(), second, freeQuestion()]);
    expect(drawn).toEqual({ mode: "card", ask: second, stage: "note", selected: 1, pending: "3-D local", note: "with topography", more: 2 });
  });

  it("no pending in the state: no pending key in the face", () => {
    const drawn = dockFace(focusedOn(approval()), [approval()]);
    expect(Object.hasOwn(drawn, "pending")).toBe(false);
    expect(drawn.mode).toBe("card");
    expect(drawn.more).toBe(0);
  });

  it("the selection is clamped to the options of the Ask", () => {
    expect(dockFace(focusedOn(approval(), { selected: 9 }), [approval()]).selected).toBe(2);
    expect(dockFace(focusedOn(approval(), { selected: -4 }), [approval()]).selected).toBe(0);
    expect(dockFace(focusedOn(freeQuestion(), { stage: "note", selected: 3 }), [freeQuestion()]).selected).toBe(0);
  });

  it("a focus on an Ask that is not open: a row for the oldest", () => {
    const first = question();
    expect(dockFace(focusedOn(approval()), [first])).toEqual({ mode: "row", ask: first, stage: "choose", selected: 0, note: "", more: 0 });
  });
});
