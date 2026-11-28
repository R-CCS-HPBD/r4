import { describe, expect, test } from "vitest";

import { composerInput, composerKey, emptyComposer, takeQueued } from "../../src/model/composer";
import { type ComposerEnv, type ComposerState, ESC_ESC_MS, HISTORY_MAX, type KeyPress } from "../../src/types";

const idle: ComposerEnv = { running: false };
const busy: ComposerEnv = { running: true };
const k = (key: string, mods: Partial<KeyPress> = {}): KeyPress => ({ key, ...mods });

function withText(text: string, fields: Partial<ComposerState> = {}): ComposerState {
  return { ...emptyComposer(), text, ...fields };
}

describe("emptyComposer and composerInput", () => {
  test("empty", () => {
    const state = emptyComposer();
    expect(state).toEqual({ text: "", queued: [], history: [], draft: "" });
    expect("browsing" in state).toBe(false);
  });

  test("typing replaces the text and ends browsing", () => {
    const state = withText("old", { history: ["a"], browsing: 0, draft: "d", queued: ["q"] });
    const next = composerInput(state, "new");
    expect(next).toEqual({ text: "new", history: ["a"], draft: "d", queued: ["q"] });
    expect("browsing" in next).toBe(false);
    expect(state.text).toBe("old");
  });
});

describe("Enter", () => {
  test("sends the trimmed text when idle and records it", () => {
    const r = composerKey(withText("  fit the residuals \n"), k("Enter"), idle);
    expect(r.used).toBe(true);
    expect(r.effect).toEqual({ kind: "send", text: "fit the residuals" });
    expect(r.state).toEqual({ text: "", queued: [], history: ["fit the residuals"], draft: "" });
  });

  test("queues while a turn runs", () => {
    const r = composerKey(withText("also plot it", { queued: ["first"] }), k("Enter"), busy);
    expect(r.effect).toEqual({ kind: "queued", text: "also plot it" });
    expect(r.state.queued).toEqual(["first", "also plot it"]);
    expect(r.state.history).toEqual(["also plot it"]);
    expect(r.state.text).toBe("");
  });

  test("blank text is used and does nothing", () => {
    const state = withText("   \n ");
    const r = composerKey(state, k("Enter"), idle);
    expect(r).toEqual({ state, used: true });
    expect(r.state).toBe(state);
  });

  test("Shift+Enter is the browser's newline", () => {
    const state = withText("line one");
    const r = composerKey(state, k("Enter", { shift: true }), idle);
    expect(r).toEqual({ state, used: false });
    expect(r.state).toBe(state);
  });

  test("history skips a repeat of the last entry and keeps HISTORY_MAX", () => {
    const again = composerKey(withText("same", { history: ["same"] }), k("Enter"), idle);
    expect(again.state.history).toEqual(["same"]);
    const full = Array.from({ length: HISTORY_MAX }, (_, i) => `m${i}`);
    const r = composerKey(withText("new", { history: full }), k("Enter"), idle);
    expect(r.state.history).toHaveLength(HISTORY_MAX);
    expect(r.state.history[0]).toBe("m1");
    expect(r.state.history[HISTORY_MAX - 1]).toBe("new");
  });

  test("sending ends browsing and clears the draft", () => {
    const r = composerKey(withText("old", { history: ["old"], browsing: 0, draft: "typed" }), k("Enter"), idle);
    expect("browsing" in r.state).toBe(false);
    expect(r.state.draft).toBe("");
  });
});

describe("ArrowUp and ArrowDown", () => {
  test("Up on an empty composer takes back the last queued message", () => {
    const r = composerKey(withText("", { queued: ["one", "two"], history: ["h"] }), k("ArrowUp"), busy);
    expect(r.used).toBe(true);
    expect(r.state.text).toBe("two");
    expect(r.state.queued).toEqual(["one"]);
    expect("browsing" in r.state).toBe(false);
  });

  test("Up walks the history back and stops at the oldest", () => {
    let state = withText("", { history: ["a", "b", "c"] });
    const texts: string[] = [];
    for (let i = 0; i < 4; i += 1) {
      const r = composerKey(state, k("ArrowUp"), idle);
      expect(r.used).toBe(true);
      state = r.state;
      texts.push(state.text);
    }
    expect(texts).toEqual(["c", "b", "a", "a"]);
    expect(state.browsing).toBe(0);
  });

  test("Down walks forward and gives the draft back past the newest", () => {
    let state = withText("", { history: ["a", "b"] });
    state = composerKey(state, k("ArrowUp"), idle).state;
    state = composerKey(state, k("ArrowUp"), idle).state;
    expect(state.text).toBe("a");
    state = composerKey(state, k("ArrowDown"), idle).state;
    expect(state.text).toBe("b");
    const last = composerKey(state, k("ArrowDown"), idle);
    expect(last.used).toBe(true);
    expect(last.state.text).toBe("");
    expect("browsing" in last.state).toBe(false);
  });

  test("Up with text and not browsing moves the caret (unused)", () => {
    const state = withText("multi\nline", { history: ["a"] });
    expect(composerKey(state, k("ArrowUp"), idle)).toEqual({ state, used: false });
  });

  test("Up with nothing to take back or browse is unused", () => {
    const state = emptyComposer();
    const r = composerKey(state, k("ArrowUp"), idle);
    expect(r).toEqual({ state, used: false });
  });

  test("Down when not browsing is unused", () => {
    const state = withText("", { history: ["a"] });
    expect(composerKey(state, k("ArrowDown"), idle)).toEqual({ state, used: false });
  });

  test("browsing starts by saving the current text as the draft", () => {
    let state = withText("", { history: ["a"], draft: "stale" });
    state = composerKey(state, k("ArrowUp"), idle).state;
    expect(state.draft).toBe("");
    state = composerKey(state, k("ArrowDown"), idle).state;
    expect(state.text).toBe("");
  });
});

describe("Escape", () => {
  test("a second Escape soon after stops a running turn", () => {
    const state = emptyComposer();
    const r = composerKey(state, k("Escape"), { running: true, sinceEscapeMs: ESC_ESC_MS - 1 });
    expect(r).toEqual({ state, used: true, effect: { kind: "stop" } });
  });

  test("a single, late or idle Escape is not used", () => {
    const state = emptyComposer();
    expect(composerKey(state, k("Escape"), { running: true })).toEqual({ state, used: false });
    expect(composerKey(state, k("Escape"), { running: true, sinceEscapeMs: ESC_ESC_MS })).toEqual({ state, used: false });
    expect(composerKey(state, k("Escape"), { running: false, sinceEscapeMs: 10 })).toEqual({ state, used: false });
  });
});

describe("other keys", () => {
  test("chords and letters are unused, state kept", () => {
    const state = withText("abc");
    for (const press of [k("a"), k("Enter", { ctrl: true }), k("Enter", { alt: true }), k("k", { meta: true }), k("Tab")]) {
      const r = composerKey(state, press, idle);
      expect(r).toEqual({ state, used: false });
      expect(r.state).toBe(state);
    }
  });
});

describe("takeQueued", () => {
  test("the oldest queued message leaves first", () => {
    const state = withText("draft", { queued: ["one", "two"] });
    const r = takeQueued(state);
    expect(r.text).toBe("one");
    expect(r.state.queued).toEqual(["two"]);
    expect(r.state.text).toBe("draft");
    expect(state.queued).toEqual(["one", "two"]);
  });

  test("nothing queued", () => {
    const state = emptyComposer();
    const r = takeQueued(state);
    expect(r.state).toBe(state);
    expect("text" in r).toBe(false);
  });
});
