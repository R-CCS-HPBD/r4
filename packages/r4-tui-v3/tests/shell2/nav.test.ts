/** The navigation store of shell2, and the composer's side of the seam as
 * the shell relies on it (the composer's own suite is tests/shell2-composer;
 * the keys that edit text are checked on the mounted shell, app.test.tsx):
 * keys → view state, effects and the seam's events. */

import { describe, expect, it } from "bun:test";
import { ESC_INTERRUPT_WINDOW_MS, escArmedHint } from "../../src/lib/esc-interrupt";
import { GLOBAL_CHORDS, QUIT_HINT, QUIT_WINDOW_MS, createComposerHarness, keyOf } from "../../src/shell2/composer";
import {
  EMPTY_DRAFT_KEYS,
  HISTORY_MAX,
  NEEDS_MAX_SCROLL,
  SHELL_KEYS,
  TOAST_MS,
  WHEEL_ROWS,
  type KeyContext,
  afterKey,
  afterSubmit,
  applyChord,
  entrySeverity,
  initialNav,
  noticeExceptions,
  noticesRead,
  severityOf,
  isErrorToast,
  keyId,
  scrollBy,
  toastAt,
  withToast,
} from "../../src/shell2/state/nav";

const T = 1_000_000;

function ctx(over: Partial<KeyContext> = {}): KeyContext {
  return { now: T, bridgeDown: false, page: 10, maxScroll: 25, ...over };
}

describe("keyId", () => {
  it("names a key with its modifiers", () => {
    expect(keyId({ name: "o", ctrl: true })).toBe("ctrl+o");
    expect(keyId({ name: "Enter" })).toBe("return");
    expect(keyId({ name: "return", meta: true })).toBe("alt+return");
    expect(keyId({})).toBe("");
  });
});

describe("view state is a toast, never a message", () => {
  it("Ctrl+O toggles detail and says so", () => {
    const on = applyChord(initialNav(), "ctrl+o", ctx());
    expect(on.nav.detail).toBe(true);
    expect(toastAt(on.nav, T)).toBe("detail on: every fold open");
    const off = applyChord(on.nav, "ctrl+o", ctx());
    expect(off.nav.detail).toBe(false);
    expect(toastAt(off.nav, T)).toBe("detail off");
  });

  it("a toast is over after two seconds", () => {
    const nav = withToast(initialNav(), "copied", T);
    expect(toastAt(nav, T + TOAST_MS - 1)).toBe("copied");
    expect(toastAt(nav, T + TOAST_MS)).toBe("");
  });

  // 2026-12-24 (chat audit C4, slash audit E): the two handlers that said
  // "not in this preview yet (lane UX-S6c)" could never run (the command
  // layer has Ctrl+P and F1) and named a lane to the user. They are gone.
  it("Ctrl+P and F1 are not this store's: no toast, and never a lane's name", () => {
    for (const chord of ["ctrl+p", "f1"]) {
      const start = initialNav();
      const result = applyChord(start, chord, ctx());
      expect(result.nav).toBe(start);
      expect(result.effect).toBeUndefined();
    }
  });

  it("a key the store does not know changes nothing", () => {
    const nav = initialNav();
    // Ctrl+G is the dock's (lane UX-S3, through tasks/controller.ts), Ctrl+T
    // the Tasks region's (lane UX-S4): not the store's.
    expect(applyChord(nav, "ctrl+g", ctx())).toEqual({ nav });
    expect(applyChord(nav, "ctrl+t", ctx())).toEqual({ nav });
    expect(applyChord(nav, "x", ctx())).toEqual({ nav });
    expect(applyChord(nav, "__proto__", ctx())).toEqual({ nav });
    // Ctrl+K is the shell's own key now (the Sessions inbox, lane UX-S5).
    expect(applyChord(nav, "ctrl+k", ctx())).toEqual({ nav });
  });
});

describe("scrolling and restart", () => {
  it("PgUp and PgDn move by a page inside the Thread", () => {
    const up = applyChord(initialNav(), "pageup", ctx());
    expect(up.nav.scroll).toBe(10);
    const top = applyChord({ ...up.nav, scroll: 20 }, "pageup", ctx());
    expect(top.nav.scroll).toBe(25);
    expect(applyChord(top.nav, "pagedown", ctx()).nav.scroll).toBe(15);
    expect(applyChord(initialNav(), "pagedown", ctx()).nav.scroll).toBe(0);
  });

  it("sending goes back to the tail", () => {
    expect(afterSubmit({ ...initialNav(), scroll: 12 }).scroll).toBe(0);
  });

  it("Enter restarts a bridge that is down, and only then", () => {
    const down = applyChord(initialNav(), "return", ctx({ bridgeDown: true }));
    expect(down.effect).toBe("restart");
    expect(toastAt(down.nav, T)).toBe("starting the agent again");
    expect(applyChord(initialNav(), "return", ctx()).effect).toBeUndefined();
  });

  it("the shell reads from the keyboard only what the composer leaves alone", () => {
    // Enter is the composer's alone: one press must not both restart and submit.
    expect([...SHELL_KEYS].sort()).toEqual(["ctrl+end", "ctrl+home", "pagedown", "pageup"]);
    for (const chord of GLOBAL_CHORDS) expect(SHELL_KEYS.has(chord)).toBe(false);
    // The composer has no use for the shell's keys, in a draft or without one.
    for (const draft of ["", "ab"]) {
      const h = createComposerHarness();
      h.type(draft);
      for (const chord of SHELL_KEYS) expect(h.model.key(keyOf(chord))).toBe(false);
      expect(h.text()).toBe(draft);
      expect(h.log).toEqual([]);
    }
  });
});

const ESC_HINT = escArmedHint(1);

describe("the composer: Esc Esc stops the running turn", () => {
  it("on an idle prompt Esc is the host's", () => {
    const h = createComposerHarness();
    h.press("escape");
    expect(h.log).toEqual(["escape"]);
  });

  it("arms on the first press and stops on the second", () => {
    const h = createComposerHarness({ state: { busy: true } });
    h.press("escape");
    expect(h.log).toEqual([`toast:${ESC_HINT}`]);
    h.advance(300);
    h.press("escape");
    expect(h.log).toEqual([`toast:${ESC_HINT}`, "stop"]);
  });

  it("a slow second press, or another key in between, arms again", () => {
    const late = createComposerHarness({ state: { busy: true } });
    late.press("escape");
    late.advance(ESC_INTERRUPT_WINDOW_MS + 1);
    late.press("escape");
    expect(late.log).toEqual([`toast:${ESC_HINT}`, `toast:${ESC_HINT}`]);

    const other = createComposerHarness({ state: { busy: true } });
    other.press("escape", "x");
    other.advance(100);
    other.press("escape");
    expect(other.log).toEqual([`toast:${ESC_HINT}`, `toast:${ESC_HINT}`]);
    expect(other.state.busy).toBe(true);
  });
});

describe("the composer: Ctrl+C clears the draft, twice quits", () => {
  it("clears a draft and does not arm the quit", () => {
    const h = createComposerHarness();
    h.type("draft text");
    h.press("ctrl+c");
    expect(h.text()).toBe("");
    expect(h.log).toEqual([]);
    h.press("ctrl+c");
    expect(h.log).toEqual([`toast:${QUIT_HINT}`]);
  });

  it("quits on the second press on an empty draft", () => {
    const h = createComposerHarness();
    h.press("ctrl+c");
    expect(h.log).toEqual([`toast:${QUIT_HINT}`]);
    h.advance(200);
    h.press("ctrl+c");
    expect(h.log).toEqual([`toast:${QUIT_HINT}`, "quit"]);

    const slow = createComposerHarness();
    slow.press("ctrl+c");
    slow.advance(QUIT_WINDOW_MS + 1);
    slow.press("ctrl+c");
    expect(slow.log).toEqual([`toast:${QUIT_HINT}`, `toast:${QUIT_HINT}`]);
  });

  it("another key in between arms again", () => {
    const h = createComposerHarness();
    h.press("ctrl+c", "left");
    h.advance(100);
    h.press("ctrl+c");
    expect(h.log).toEqual([`toast:${QUIT_HINT}`, `toast:${QUIT_HINT}`]);
  });
});

describe("the composer's side of the seam", () => {
  it("Enter offers the draft: an accepted send empties it; while a turn runs it queues", () => {
    const h = createComposerHarness();
    h.type("fx rich");
    h.press("enter");
    expect(h.log).toEqual(["send:fx rich"]);
    expect(h.text()).toBe("");

    const busy = createComposerHarness({ state: { busy: true } });
    busy.type("also plot");
    busy.press("enter");
    expect(busy.log).toEqual(["queue:also plot"]);
    expect(busy.text()).toBe("");
  });

  it("a refused send or queue keeps the draft, and the history does not note it", () => {
    const offered: string[] = [];
    const refuse = (text: string): boolean => {
      offered.push(text);
      return false;
    };
    const h = createComposerHarness({ events: { onSend: refuse, onQueue: refuse } });
    h.type("fx rich");
    h.press("enter");
    expect(offered).toEqual(["fx rich"]);
    expect(h.text()).toBe("fx rich");
    h.state.busy = true;
    h.press("enter");
    expect(offered).toEqual(["fx rich", "fx rich"]);
    expect(h.text()).toBe("fx rich");
    expect(h.history.list()).toEqual([]);
  });

  it("Enter on a draft with no text is its own event, not a send", () => {
    const log: string[] = [];
    const onEnterEmpty = () => void log.push("enter-empty");
    const h = createComposerHarness({ events: { onEnterEmpty } });
    h.type("  ");
    h.press("enter");
    expect(log).toEqual(["enter-empty"]);
    expect(h.text()).toBe("  ");
    expect(h.log).toEqual([]);

    const busy = createComposerHarness({ state: { busy: true }, events: { onEnterEmpty } });
    busy.press("enter");
    expect(log).toEqual(["enter-empty", "enter-empty"]);
    expect(busy.log).toEqual([]);
  });

  it("Up on an empty line asks for the last queued message", () => {
    const h = createComposerHarness({ state: { busy: true, queued: ["queued one"] } });
    h.type("typing");
    h.press("up");
    expect(h.log).toEqual([]);
    expect(h.text()).toBe("typing");
    h.press("ctrl+c", "up");
    expect(h.log).toEqual(["takeback:queued one"]);
    expect(h.text()).toBe("queued one");
  });

  it("a view key is handed to the shell by name and leaves the draft alone", () => {
    for (const chord of GLOBAL_CHORDS) {
      const h = createComposerHarness();
      h.type("ab");
      h.press(chord);
      expect(h.log).toEqual([`global:${chord}`]);
      expect(h.text()).toBe("ab");
    }
  });
});

// ── lane L4 2026-12-04: plans P8, P10, S16, M1 ──────────────────────────────

describe("notice history (plan P10, seam I10)", () => {
  it("a key hint is shown and not kept: `/log` is what happened (2026-12-25)", () => {
    for (const hint of [QUIT_HINT, "press Ctrl+D again to quit", escArmedHint(1), escArmedHint(2)]) {
      const nav = withToast(initialNav(), hint, 1_000);
      expect(nav.toast).toBe(hint);
      expect(nav.history).toEqual([]);
    }
  });

  it("keeps every toast with its time, the last 50, oldest first", () => {
    let nav = initialNav();
    expect(nav.history).toEqual([]);
    for (let n = 0; n < HISTORY_MAX + 5; n += 1) nav = withToast(nav, `toast ${n}`, T + n);
    expect(nav.history).toHaveLength(HISTORY_MAX);
    expect(nav.history[0]).toEqual({ at: T + 5, text: "toast 5", severity: "info" });
    expect(nav.history.at(-1)).toEqual({ at: T + HISTORY_MAX + 4, text: `toast ${HISTORY_MAX + 4}`, severity: "info" });
  });

  // 2026-12-24 (audit G12, IC-30): a notice keeps how loud it was.
  it("a notice keeps its severity: the sayer's own, else what its text says", () => {
    let nav = withToast(initialNav(), "Backend partly unreachable: fx-probe timed out", T, "warning");
    nav = withToast(nav, "✗ no such file", T + 1);
    nav = withToast(nav, "✓ job 468124 succeeded", T + 2);
    nav = withToast(nav, "⚠ search server not started", T + 3);
    nav = withToast(nav, "copied 12 chars", T + 4);
    expect(nav.history.map(entrySeverity)).toEqual(["warning", "error", "success", "warning", "info"]);
    expect(entrySeverity({ at: T, text: "teamup.cancel failed: unknown method" })).toBe("error");
    expect(severityOf("detail off")).toBe("info");
  });

  it("warnings and errors are counted until /log is opened; the one still on screen is not counted twice", () => {
    let nav = withToast(initialNav(), "copied", T);
    expect(noticeExceptions(nav, true)).toEqual([]);
    nav = withToast(nav, "✗ job j1 failed", T + 1);
    // On screen as a sticky toast: the footer does not also count it.
    expect(noticeExceptions(nav, true)).toEqual([]);
    nav = afterKey(nav);
    // 2026-12-30 (rubric-14): the count names the command that lists them.
    expect(noticeExceptions(nav, false)).toEqual(["/log: 1 notice"]);
    nav = afterKey(withToast(nav, "fx warning", T + 2, "warning"));
    nav = withToast(nav, "✓ done", T + 3);
    expect(noticeExceptions(nav, true)).toEqual(["/log: 2 notices"]);
    const read = noticesRead(nav);
    expect(noticeExceptions(read, false)).toEqual([]);
    expect(read.history).toHaveLength(4);
    expect(noticesRead(read)).toBe(read);
  });

  it("a warning stays until the next key, as an error does", () => {
    const nav = withToast(initialNav(), "the agent entered worktree fx-fit", T, "warning");
    expect(toastAt(nav, T + TOAST_MS * 10)).toBe("the agent entered worktree fx-fit");
    expect(toastAt(afterKey(nav), T)).toBe("");
  });

  it("a key toast (Ctrl+O) is in the history too; an empty text is not", () => {
    const on = applyChord(initialNav(), "ctrl+o", ctx());
    expect(on.nav.history.map((entry) => entry.text)).toEqual(["detail on: every fold open"]);
    expect(withToast(initialNav(), "", T).history).toEqual([]);
  });
});

describe("an error toast stays until the next key (plan S16)", () => {
  it("✗, Unknown slash command and failed are errors; a plain toast is not", () => {
    expect(isErrorToast("✗ no such file")).toBe(true);
    expect(isErrorToast("Unknown slash command: /hlep")).toBe(true);
    expect(isErrorToast("teamup.cancel failed: unknown method")).toBe(true);
    expect(isErrorToast("copied 12 chars")).toBe(false);
  });

  it("is still shown at t+10 s and goes after a key", () => {
    const nav = withToast(initialNav(), "Unknown slash command: /hlep", T);
    expect(toastAt(nav, T + 10_000)).toBe("Unknown slash command: /hlep");
    const after = afterKey(nav);
    expect(toastAt(after, T + 10_001)).toBe("");
    // A plain toast is not changed by a key: the same object.
    const plain = withToast(initialNav(), "detail off", T);
    expect(afterKey(plain)).toBe(plain);
    expect(toastAt(plain, T + TOAST_MS)).toBe("");
  });
});

describe("Home, End and the wheel move the Thread (plans P8, M1)", () => {
  it("Home goes to the top, End back to the tail; the Ctrl forms the same", () => {
    const top = applyChord(initialNav(), "home", ctx({ maxScroll: 40 }));
    expect(top.nav.scroll).toBe(40);
    expect(applyChord(top.nav, "end", ctx()).nav.scroll).toBe(0);
    expect(applyChord(initialNav(), "ctrl+home", ctx({ maxScroll: 7 })).nav.scroll).toBe(7);
    expect(applyChord(top.nav, "ctrl+end", ctx()).nav.scroll).toBe(0);
    expect(EMPTY_DRAFT_KEYS.has("home") && EMPTY_DRAFT_KEYS.has("end")).toBe(true);
    for (const chord of ["pageup", "home", "ctrl+home"]) expect(NEEDS_MAX_SCROLL.has(chord)).toBe(true);
  });

  it("End at the tail keeps the same state", () => {
    const nav = initialNav();
    expect(applyChord(nav, "end", ctx()).nav).toBe(nav);
  });

  it("scrollBy moves WHEEL_ROWS a notch, within 0 and the top", () => {
    const up = scrollBy(initialNav(), WHEEL_ROWS, 10);
    expect(up.scroll).toBe(3);
    expect(scrollBy(up, 30, 10).scroll).toBe(10);
    expect(scrollBy(up, -30, 10).scroll).toBe(0);
    const still = initialNav();
    expect(scrollBy(still, -3, 10)).toBe(still);
  });
});
