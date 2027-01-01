/**
 * Lane UX-S7 (task ux-s7-02): plain mode's transcript is the core
 * renderer's Thread. Acceptance: "plain output equals the text goldens".
 */

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { SPINNER_FRAMES, STATE_GLYPHS, renderLines, rowText } from "../../../r4-console-core/src/render/index";
import { GOLDEN, WIDTHS } from "../../../r4-console-core/tests/render/fixtures";
import { PLAIN_EXIT, PLAIN_EXIT_NEXT, plainTurns } from "../../src/shell2/plain/transcript";
import type { PlainTurn } from "../../src/shell2/plain/types";

const GOLDEN_DIR = resolve(import.meta.dir, "..", "..", "..", "r4-console-core", "tests", "golden", "thread");
/** Fixtures whose every turn has ended. */
const FINISHED = ["idle-finished", "idle-finished-detail", "error", "error-detail", "error-bridge-exit", "approval-approved", "approval-rejected"];

function fixture(name: string) {
  return (GOLDEN[name] as (typeof GOLDEN)[string])();
}

/** The turns as plain mode prints them: one empty line between two. */
function joined(turns: readonly PlainTurn[]): string[] {
  return turns.flatMap((turn, index) => (index === 0 ? turn.lines : ["", ...turn.lines]));
}

function goldenThread(name: string, width: number, count: number): string[] {
  const text = readFileSync(join(GOLDEN_DIR, `${name}.${width}.txt`), "utf8");
  // Row 0 is the header; the Thread follows it.
  return text.split("\n").slice(1, 1 + count).map((line) => line.trimEnd());
}

/** The one row plain mode words for itself (UX review 2026-12-30,
 * rubric-18): the full screen's `enter restarts · /log details` names a
 * key and a command plain mode does not have. */
function plainRemedy(row: string): string {
  return row.replace(/R4 bridge exited( \([^)]*\))? — enter restarts · \/log details$/u, (_all, detail?: string) => `${PLAIN_EXIT}${detail ?? ""}. ${PLAIN_EXIT_NEXT}`);
}

describe("plainTurns (ux-s7-02)", () => {
  test("UX review 2026-12-30 (rubric-18): an agent that stopped is not answered with a key or a command plain mode lacks", () => {
    const { view, ui } = fixture("error-bridge-exit");
    const text = joined(plainTurns(view, 80, ui)).join("\n");
    expect(text).toContain("✗ the local agent stopped (code 1). The next message you send starts it again");
    // One name per thing: the full screen says `the local agent`, never `bridge`.
    expect(text).not.toContain("bridge");
    expect(text).not.toContain("/log");
    expect(text).not.toContain("enter restarts");
  });

  for (const name of FINISHED) {
    for (const width of WIDTHS) {
      test(`${name} at ${width}: the Thread rows of the golden file`, () => {
        const { view, ui } = fixture(name);
        const got = joined(plainTurns(view, width, ui));
        const rendered = renderLines(view, width, ui)
          .filter((row) => row.region === "thread")
          .map((row) => rowText(row).trimEnd());
        expect(got).toEqual(rendered.map(plainRemedy));
        expect(got).toEqual(goldenThread(name, width, got.length).map(plainRemedy));
      });
    }
  }

  test("one entry per turn, with the turn's id and status", () => {
    const { view, ui } = fixture("idle-finished");
    const turns = plainTurns(view, 80, ui);
    expect(turns.map((turn) => [turn.id, turn.status])).toEqual([["t1", "done"]]);
  });

  test("the user's message comes first, then the blocks, then the footer", () => {
    const { view, ui } = fixture("idle-finished");
    const [turn] = plainTurns(view, 80, ui) as [PlainTurn];
    expect(turn.userCount).toBeGreaterThan(0);
    expect(turn.lines.slice(0, turn.userCount).join("\n")).toContain("fit the residuals");
    expect(turn.lines.slice(turn.userCount).join("\n")).not.toContain("› fit the residuals");
    expect((turn.lines.at(-1) ?? "").trimStart().startsWith("└")).toBe(true);
  });

  test("no line has trailing blanks", () => {
    const { view, ui } = fixture("idle-finished");
    for (const turn of plainTurns(view, 120, ui)) for (const line of turn.lines) expect(line).toBe(line.trimEnd());
  });

  test("a running turn never spins: the static mark, whatever the frame", () => {
    const { view, ui } = fixture("streaming");
    const turns = plainTurns(view, 80, { ...ui, spinnerFrame: 3 });
    expect(turns.at(-1)?.status).toBe("running");
    const text = turns.flatMap((turn) => turn.lines).join("\n");
    for (const frame of SPINNER_FRAMES) expect(text).not.toContain(frame);
    expect(text).toContain(STATE_GLYPHS.runningStatic);
  });

  test("the ASCII set when asked", () => {
    const { view, ui } = fixture("idle-finished");
    const text = plainTurns(view, 80, { ...ui, ascii: true }).flatMap((turn) => turn.lines).join("\n");
    expect(text).not.toContain(STATE_GLYPHS.done);
    expect(text).toContain("+ ");
  });

  test("the screen height, the child Thread and the open card are ignored", () => {
    const { view, ui } = fixture("idle-finished");
    const plain = plainTurns(view, 80, ui);
    expect(plainTurns(view, 80, { ...ui, height: 5, taskId: "k-rev", focus: "t1/fit", answering: "a1" })).toEqual(plain);
  });

  test("a session with no turn: no entry", () => {
    const { view, ui } = fixture("idle-new");
    expect(plainTurns(view, 80, ui)).toEqual([]);
  });
});
