/**
 * What the console leaves in the Thread (UX review 2026-12-30, finding
 * tui-next rubric-17): a started run is a line there, not only a toast.
 */

import { describe, expect, it } from "bun:test";
import { rowText } from "../../../r4-console-core/src/render/index";
import { turnsOf } from "../../../r4-console-core/src/view/index";
import { initialNav } from "../../src/shell2/state/nav";
import { SessionRuntime } from "../../src/shell2/state/runtime";
import { composeScreen } from "../../src/shell2/state/screen";
import { ConsoleNotes, NOTES_KEPT, isNoteBlock, noteBlockId, noteFooterKeys, noteOfBlock, withConsoleNotes } from "../../src/shell2/thread/console-notes";
import { isLocalBlock } from "../../src/shell2/thread/local-rows";
import { FakeBridge, initResult, settle } from "./helpers";

const T = Date.UTC(2026, 11, 30, 12, 0, 0);
const STARTED = "started fit-residuals · wf-fixture-01 · submitted · /workflow graph wf-fixture-01 follows it";

async function view() {
  const bridge = new FakeBridge();
  bridge.initResult = initResult();
  const runtime = new SessionRuntime({ bridge, now: () => T });
  await runtime.start();
  await settle();
  return runtime.view();
}

describe("ConsoleNotes", () => {
  it("keeps a session's notes in order, and only the newest", () => {
    const notes = new ConsoleNotes();
    expect(notes.of("s1")).toHaveLength(0);
    notes.add("s1", "one", T);
    notes.add("s2", "other", T);
    notes.add("s1", "two", T + 1);
    notes.add("", "nowhere", T);
    notes.add("s1", "  ", T);
    expect(notes.of("s1").map((one) => one.text)).toEqual(["one", "two"]);
    expect(notes.of("s2").map((one) => one.text)).toEqual(["other"]);
    for (let n = 0; n < NOTES_KEPT + 5; n += 1) notes.add("s3", `n${n}`, T);
    expect(notes.of("s3")).toHaveLength(NOTES_KEPT);
    expect(notes.of("s3").at(-1)?.text).toBe(`n${NOTES_KEPT + 4}`);
  });
});

describe("a selected note (2026-12-31, review of rubric-17)", () => {
  const KEYS = ["enter open", ". actions", "esc composer"];

  it("the footer names Enter only for a note Enter opens; another block keeps its keys", () => {
    const notes = new ConsoleNotes();
    notes.add("s1", STARTED, T, "/workflow graph wf-fixture-01");
    notes.add("s1", "started fit-residuals · submitted", T + 1);
    notes.add("s1", "nothing", T + 2, "");
    const [opens, plain, empty] = notes.of("s1");
    expect(opens?.open).toBe("/workflow graph wf-fixture-01");
    expect(plain?.open).toBeUndefined();
    expect(empty?.open).toBeUndefined();
    expect(noteFooterKeys(KEYS, "enter open", opens)).toEqual(KEYS);
    expect(noteFooterKeys(KEYS, "enter open", plain)).toEqual([". actions", "esc composer"]);
    expect(noteFooterKeys(KEYS, "enter open", undefined)).toEqual(KEYS);
  });

  it("a note is found by its block's id; a block of the session is no note", () => {
    const notes = new ConsoleNotes();
    notes.add("s1", STARTED, T, "/workflow graph wf-fixture-01");
    const [note] = notes.of("s1");
    expect(noteOfBlock(notes.of("s1"), noteBlockId(note!))).toBe(note);
    expect(noteOfBlock(notes.of("s1"), "local:note:99")).toBeUndefined();
    expect(noteOfBlock(notes.of("s1"), "t1:b1")).toBeUndefined();
    expect(noteOfBlock(notes.of("s1"), undefined)).toBeUndefined();
    expect(isNoteBlock("local:note:99")).toBe(true);
    expect(isNoteBlock("local:answer:1")).toBe(false);
  });
});

describe("withConsoleNotes", () => {
  it("a session with no note is drawn as it is", async () => {
    const base = await view();
    expect(withConsoleNotes(base, [])).toBe(base);
  });

  it("a note is a closed turn nobody typed, with one local notice; the runtime's view is not changed", async () => {
    const base = await view();
    const notes = new ConsoleNotes();
    notes.add(base.session.id, STARTED, T);
    const shown = withConsoleNotes(base, notes.of(base.session.id));
    expect(turnsOf(base)).toHaveLength(0);
    const [turn] = turnsOf(shown);
    expect(turn?.id.startsWith("note-")).toBe(true);
    expect(turn).toMatchObject({ user: "", status: "done" });
    expect(turn?.blocks[0]).toMatchObject({ kind: "notice", summary: STARTED });
    expect(isLocalBlock(turn?.blocks[0]?.id)).toBe(true);
    expect(shown.blockTurn[noteBlockId(notes.of(base.session.id)[0] as never)]).toBe(turn?.id);
    // The same frame is composed several times: one object.
    expect(withConsoleNotes(base, notes.of(base.session.id))).toBe(shown);
  });

  it("the Thread shows the line: the run's name and id stay on screen after the toast is gone", async () => {
    const base = await view();
    const notes = new ConsoleNotes();
    notes.add(base.session.id, STARTED, T);
    const input = { width: 110, height: 24, now: T + 60_000, spinnerFrame: 0, nav: initialNav(), queued: [], exceptions: [] };
    const before = composeScreen({ ...input, view: base }).thread.map(rowText).join("\n");
    const after = composeScreen({ ...input, view: withConsoleNotes(base, notes.of(base.session.id)) }).thread.map(rowText).join("\n");
    expect(before).not.toContain("wf-fixture-01");
    expect(after).toContain("started fit-residuals · wf-fixture-01 · submitted");
  });
});
