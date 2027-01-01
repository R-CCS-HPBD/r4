/**
 * The type-ahead guard of a card that took the keys by itself (UX review
 * 2026-12-30, findings rubric-01 / persona-01, decision D1): `wait, ` typed
 * 0.2 s after `fx approve typeahead` approved the command (its `a`), and
 * `hello there` vanished. Keys typed as a card appears are the composer's.
 */

import { describe, expect, it } from "bun:test";
import { BURST_MS, GUARD_MS, guardKey, guardMsOf, guardStart, guardedKey } from "../../src/shell2/dock/guard";
import { CONFIRM_HINT, GUARD_HINT, NOTE_EMPTY_HINT, chooseHint } from "../../src/shell2/dock/hint";
import type { DockPorts } from "../../src/shell2/dock/types";
import { DockController } from "../../src/shell2/state/dock";
import { approval, viewWith } from "./helpers";

const T = 1_000_000;

describe("guardKey", () => {
  it("a key within GUARD_MS of the card is not an answer; one after it is", () => {
    const guard = guardStart(T);
    expect(guardKey(guard, T).guarded).toBe(true);
    expect(guardKey(guard, T + GUARD_MS - 1).guarded).toBe(true);
    expect(guardKey(guard, T + GUARD_MS).guarded).toBe(false);
  });

  it("a run of typing that began before the card goes on past GUARD_MS", () => {
    // A key 100 ms before the card, then keys every 300 ms.
    let guard = guardStart(T, T - 100);
    expect(guard.burst).toBe(true);
    for (const at of [T + 200, T + 500, T + 800, T + 1_100]) {
      const verdict = guardKey(guard, at);
      expect(verdict.guarded).toBe(true);
      guard = verdict.guard;
    }
    // A pause ends the run, for good.
    const paused = guardKey(guard, T + 1_100 + BURST_MS);
    expect(paused.guarded).toBe(false);
    expect(guardKey(paused.guard, T + 1_100 + BURST_MS + 10).guarded).toBe(false);
  });

  it("an old key before the card is no run", () => {
    const guard = guardStart(T, T - BURST_MS);
    expect(guard.burst).toBe(false);
    expect(guardKey(guard, T + GUARD_MS).guarded).toBe(false);
  });

  it("a guard of 0 is switched off", () => {
    expect(guardKey(guardStart(T, T - 1), T, 0).guarded).toBe(false);
  });
});

describe("guardedKey", () => {
  it("typed characters go to the composer, digits included", () => {
    for (const chord of ["w", "a", "y", "n", "1", "2", ",", "space", "é"]) expect(guardedKey(chord)).toBe("compose");
  });

  it("Enter, Esc, Tab and Backspace are dropped", () => {
    for (const chord of ["enter", "escape", "tab", "backspace", "shift+tab"]) expect(guardedKey(chord)).toBe("drop");
  });

  it("arrows and shell chords pass", () => {
    for (const chord of ["up", "down", "pageup", "pagedown", "f1", "ctrl+g", "alt+enter"]) expect(guardedKey(chord)).toBe("pass");
  });
});

describe("guardMsOf", () => {
  it("600 ms by default; R4_CARD_GUARD_MS wins; 0 under a test runner", () => {
    expect(guardMsOf({})).toBe(GUARD_MS);
    expect(GUARD_MS).toBe(600);
    expect(guardMsOf({ NODE_ENV: "production" })).toBe(GUARD_MS);
    expect(guardMsOf({ NODE_ENV: "test" })).toBe(0);
    expect(guardMsOf({ NODE_ENV: "test", R4_CARD_GUARD_MS: "600" })).toBe(600);
    expect(guardMsOf({ R4_CARD_GUARD_MS: "0" })).toBe(0);
    expect(guardMsOf({ R4_CARD_GUARD_MS: "soon" })).toBe(GUARD_MS);
  });

  it("the caller's own length wins over the environment", () => {
    expect(guardMsOf({ NODE_ENV: "test" }, 600)).toBe(600);
    expect(guardMsOf({ R4_CARD_GUARD_MS: "900" }, 0)).toBe(0);
    expect(guardMsOf({ R4_CARD_GUARD_MS: "900" }, undefined)).toBe(900);
  });
});

interface Rig {
  dock: DockController;
  log: string[];
  clock: { now: number; lastKey?: number };
  draft: () => string;
  view: ReturnType<typeof viewWith>;
}

function rig(ports: Partial<DockPorts> = {}): Rig {
  const log: string[] = [];
  const clock: Rig["clock"] = { now: T };
  let draft = "";
  const dock = new DockController({
    answerApproval: (id, decision) => void log.push(`approval:${id}:${decision}`),
    answerQuestion: () => undefined,
    submit: (text) => void log.push(`submit:${text}`),
    toast: (text) => void log.push(`toast:${text}`),
    clearToast: (text) => void log.push(`clear:${text}`),
    setDraft: (text) => void (draft = text),
    draft: () => draft,
    now: () => clock.now,
    lastKeyAt: () => clock.lastKey,
    ...ports,
  });
  const view = viewWith({ asks: [approval()] });
  return { dock, log, clock, draft: () => draft, view };
}

function type(play: Rig, chords: readonly string[], stepMs: number): void {
  for (const chord of chords) {
    play.clock.now += stepMs;
    // What the app does: a key the dock leaves alone is the composer's.
    if (!play.dock.key(play.view, chord)) play.dock["ports"].setDraft?.(`${play.draft()}${chord === "space" ? " " : chord}`);
    play.dock.sync(play.view, { typing: play.draft() !== "" });
  }
}

describe("DockController: a card that just arrived", () => {
  it("`wait, ` typed as the card appears lands in the composer; nothing is approved", () => {
    const play = rig();
    play.dock.sync(play.view, { typing: false });
    expect(play.dock.hasFocus()).toBe(true);
    type(play, ["w", "a", "i", "t", ",", "space"], 60);
    expect(play.log).toEqual([]);
    expect(play.draft()).toBe("wait, ");
    // The card gave the keys back and is the one row; ^G opens it.
    expect(play.dock.hasFocus()).toBe(false);
    expect(play.dock.face(play.view).mode).toBe("row");
    expect(play.dock.next(play.view)).toBe(true);
    expect(play.dock.hasFocus()).toBe(true);
  });

  it("a burst in one frame is kept whole: the composer has no focus until the next frame", () => {
    const play = rig();
    play.dock.sync(play.view, { typing: false });
    play.clock.now += 200;
    // No sync between the keys: they arrived in one chunk of the terminal.
    const used = ["w", "a", "i", "t", ",", "space", "enter", "1"].map((chord) => play.dock.key(play.view, chord));
    expect(used).toEqual([true, true, true, true, true, true, true, true]);
    expect(play.dock.takesKeys()).toBe(true);
    expect(play.draft()).toBe("wait, 1");
    expect(play.log).toEqual([]);
    expect(play.dock.key(play.view, "ctrl+c")).toBe(false);
    // The next frame: the composer has the keys.
    play.dock.sync(play.view, { typing: true });
    expect(play.dock.takesKeys()).toBe(false);
    expect(play.dock.key(play.view, "x")).toBe(false);
  });

  it("a digit typed as the card appears is text too, not option 1", () => {
    const play = rig();
    play.dock.sync(play.view, { typing: false });
    type(play, ["1"], 100);
    expect(play.log).toEqual([]);
    expect(play.draft()).toBe("1");
  });

  it("Enter, Esc and Tab as the card appears do nothing but say so", () => {
    const play = rig();
    play.dock.sync(play.view, { typing: false });
    type(play, ["enter", "escape", "tab"], 100);
    expect(play.log).toEqual([`toast:${GUARD_HINT}`, `toast:${GUARD_HINT}`, `toast:${GUARD_HINT}`]);
    expect(play.dock.face(play.view)).toMatchObject({ mode: "card", stage: "choose", selected: 0 });
  });

  it("after the guard the named keys answer", () => {
    const play = rig();
    play.dock.sync(play.view, { typing: false });
    type(play, ["1"], 700);
    expect(play.log).toEqual(["approval:7:once"]);
  });

  it("a run of typing that began before the card is kept past the guard", () => {
    const play = rig();
    play.clock.lastKey = T - 150; // the Enter that sent the message
    play.dock.sync(play.view, { typing: false });
    // Enter 200 ms later (dropped), then `y` 350 ms after that: 550 ms… and on.
    type(play, ["enter"], 200);
    type(play, ["down"], 350);
    type(play, ["y"], 350);
    // The card gave the keys back: its hint goes with it.
    expect(play.log).toEqual([`toast:${GUARD_HINT}`, `clear:${GUARD_HINT}`]);
    expect(play.draft()).toBe("y");
  });

  it("a card the user opened with Ctrl+G has no guard", () => {
    const play = rig();
    play.dock.sync(play.view, { typing: true });
    expect(play.dock.hasFocus()).toBe(false);
    play.dock.next(play.view);
    type(play, ["1"], 10);
    expect(play.log).toEqual(["approval:7:once"]);
  });

  it("no clock port, or a guard of 0: no guard", () => {
    const play = rig({ now: undefined });
    play.dock.sync(play.view, { typing: false });
    type(play, ["1"], 10);
    expect(play.log).toEqual(["approval:7:once"]);
  });

  it("a key for a card whose Ask closed is kept as text, never an answer", () => {
    const play = rig();
    play.dock.sync(play.view, { typing: false });
    play.clock.now += 5_000;
    expect(play.dock.key(viewWith(), "y")).toBe(true);
    expect(play.draft()).toBe("y");
    expect(play.log).toEqual([]);
  });
});

// Review of slice 1 (2026-12-30): a paste was outside the guard and the
// hint: on a card it vanished without a sign.
describe("DockController: a paste on a card", () => {
  it("as the card appears it is typed text: it joins the draft and the card gives the keys back", () => {
    const play = rig();
    play.dock.sync(play.view, { typing: false });
    play.clock.now += 200;
    expect(play.dock.paste("wait, check the data", play.view)).toBe(true);
    expect(play.draft()).toBe("wait, check the data");
    expect(play.log).toEqual([]);
    expect(play.dock.hasFocus()).toBe(false);
    // The composer has no focus until the next frame: a second paste is kept too.
    expect(play.dock.paste(" first", play.view)).toBe(true);
    expect(play.draft()).toBe("wait, check the data first");
    play.dock.sync(play.view, { typing: true });
    expect(play.dock.paste("x", play.view)).toBe(false);
  });

  it("on the choices after the guard: nothing is answered, a line names the keys", () => {
    const play = rig();
    play.dock.sync(play.view, { typing: false });
    play.clock.now += 5_000;
    expect(play.dock.paste("1", play.view)).toBe(true);
    expect(play.draft()).toBe("");
    expect(play.log).toEqual([`toast:${chooseHint(approval())}`]);
    expect(play.dock.face(play.view)).toMatchObject({ mode: "card", stage: "choose" });
  });

  it("on a confirm: the confirm's hint; in a note: the note takes it", () => {
    const play = rig();
    play.dock.next(play.view);
    play.dock.key(play.view, "escape");
    expect(play.dock.paste("yes", play.view)).toBe(true);
    expect(play.log).toEqual([`toast:${CONFIRM_HINT}`]);
    play.dock.key(play.view, "escape");
    play.dock.key(play.view, "tab");
    play.dock.paste("only\nonce", play.view);
    expect(play.dock.face(play.view)).toMatchObject({ stage: "note", note: "only once" });
  });

  it("on the rewind card it starts the message, as a typed character does", () => {
    const play = rig({ rewindTo: () => Promise.resolve("") });
    expect(play.dock.openRewind(play.view)).toBe(true);
    expect(play.dock.paste("another question", play.view)).toBe(true);
    expect(play.draft()).toBe("another question");
    expect(play.dock.hasFocus()).toBe(false);
  });
});

// Review of slice 1: `enter confirms · esc goes back` stayed on the footer
// after Esc, over the keys of the choices; a hint is true for one stage.
describe("DockController: a hint goes when its stage is over", () => {
  it("a wrong key in the confirm, then Esc: the confirm's hint is taken back", () => {
    const play = rig();
    play.dock.next(play.view);
    play.dock.key(play.view, "escape");
    play.dock.key(play.view, "y");
    expect(play.log).toEqual([`toast:${CONFIRM_HINT}`]);
    play.dock.key(play.view, "escape");
    expect(play.log).toEqual([`toast:${CONFIRM_HINT}`, `clear:${CONFIRM_HINT}`]);
    // Nothing to take back twice.
    play.dock.key(play.view, "down");
    expect(play.log.length).toBe(2);
  });

  it("the hint stays while the stage it describes does", () => {
    const play = rig();
    play.dock.next(play.view);
    play.dock.key(play.view, "x");
    play.dock.key(play.view, "down");
    play.dock.sync(play.view, { typing: false });
    expect(play.log).toEqual([`toast:${chooseHint(approval())}`]);
  });

  it("`type the note first` goes with the first character of the note; an answer takes the hint with it", () => {
    const play = rig();
    play.dock.next(play.view);
    play.dock.key(play.view, "tab");
    play.dock.key(play.view, "enter");
    play.dock.key(play.view, "o");
    expect(play.log).toEqual([`toast:${NOTE_EMPTY_HINT}`, `clear:${NOTE_EMPTY_HINT}`]);
    play.dock.key(play.view, "escape");
    play.dock.key(play.view, "x");
    // 2027-01-01: a digit at typing speed after a letter is text (see
    // refused.ts), so an arrow, an explicit choice, comes between.
    play.dock.key(play.view, "up");
    play.dock.key(play.view, "1");
    expect(play.log.slice(2)).toEqual([`toast:${chooseHint(approval())}`, "approval:7:once", `clear:${chooseHint(approval())}`]);
  });
});

// Review of slice 1: the Tasks list's digit of `always`.
describe("DockController.open with a standing grant", () => {
  it("opens the card on the grant's question: Enter confirms, Esc shows the choices", () => {
    const play = rig();
    play.dock.sync(play.view, { typing: true });
    expect(play.dock.open(play.view, "approval:7", "always")).toBe(true);
    expect(play.dock.face(play.view)).toMatchObject({ mode: "card", stage: "confirm", pending: "always", selected: 1 });
    expect(play.log).toEqual([]);
    play.dock.key(play.view, "escape");
    expect(play.dock.face(play.view)).toMatchObject({ stage: "choose", selected: 1 });
    expect(play.dock.open(play.view, "approval:7", "always")).toBe(true);
    play.dock.key(play.view, "enter");
    expect(play.log).toEqual(["approval:7:always"]);
  });

  it("an option that is no standing grant, or none: the choices", () => {
    const play = rig();
    play.dock.sync(play.view, { typing: true });
    play.dock.open(play.view, "approval:7", "once");
    expect(play.dock.face(play.view)).toMatchObject({ stage: "choose", selected: 0 });
    expect(play.dock.open(play.view, "approval:9", "always")).toBe(false);
  });
});
