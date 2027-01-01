import { describe, expect, test } from "vitest";

import { composerInput, composerIntent, composerKey, editQueued, emptyComposer, removeQueued, takeQueued } from "../../src/model/composer";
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

describe("a /word is a command of the mount or is not sent (UX review 2026-12-30, web-next-rubric-05)", () => {
  const commands = ["help", "new", "stop"];

  test("an exact command runs and is never sent, also while a turn runs", () => {
    for (const env of [idle, busy]) {
      const r = composerKey(withText(" /help ", { history: ["h"] }), k("Enter"), { ...env, commands });
      expect(r.used).toBe(true);
      expect(r.effect).toEqual({ kind: "command", name: "help" });
      expect(r.state).toEqual({ text: "", queued: [], history: ["h"], draft: "" });
    }
    expect(composerKey(withText("/Stop"), k("Enter"), { ...busy, commands }).effect).toEqual({ kind: "command", name: "stop" });
  });

  test("a /word that is no command is not run as its nearest match, not sent, and stays in the input", () => {
    for (const env of [idle, busy]) {
      const state = withText("/hel");
      const r = composerKey(state, k("Enter"), { ...env, commands });
      expect(r).toEqual({ state, used: true, effect: { kind: "no-command", typed: "/hel" } });
      expect(r.state).toBe(state);
    }
  });

  test("a path or a sentence that starts with a slash is a message", () => {
    for (const text of ["/home/x is missing", "/help me with the fit", "/tmp/out.csv", "/ 2", "/"]) {
      expect(composerKey(withText(text), k("Enter"), { ...idle, commands }).effect).toEqual({ kind: "send", text });
    }
  });

  test("a mount without commands sends every text", () => {
    expect(composerKey(withText("/help"), k("Enter"), idle).effect).toEqual({ kind: "send", text: "/help" });
  });
});

describe("a queued message can be withdrawn or taken back (web-next-rubric-22)", () => {
  test("removeQueued takes one message out and keeps the rest in order", () => {
    const state = withText("draft", { queued: ["one", "two", "three"] });
    const next = removeQueued(state, 1);
    expect(next.queued).toEqual(["one", "three"]);
    expect(next.text).toBe("draft");
    expect(state.queued).toEqual(["one", "two", "three"]);
  });

  test("an index that names no message changes nothing", () => {
    const state = withText("", { queued: ["one"] });
    for (const index of [-1, 1, 0.5, Number.NaN]) {
      expect(removeQueued(state, index)).toBe(state);
      expect(editQueued(state, index)).toBe(state);
    }
  });

  test("editQueued puts the message into an empty input", () => {
    const next = editQueued(withText("  ", { queued: ["one", "two"] }), 0);
    expect(next.text).toBe("one");
    expect(next.queued).toEqual(["two"]);
  });

  test("editQueued keeps what was typed, after the message", () => {
    const next = editQueued(withText("typed since", { queued: ["one"] }), 0);
    expect(next.text).toBe("one\ntyped since");
    expect(next.queued).toEqual([]);
  });

  test("editQueued ends history browsing and keeps the draft, not the history entry", () => {
    const next = editQueued(withText("old message", { queued: ["one"], history: ["old message"], browsing: 0, draft: "mine" }), 0);
    expect(next.text).toBe("one\nmine");
    expect("browsing" in next).toBe(false);
  });
});

describe("the Escape window is long enough for a second deliberate press (web-next-persona-09)", () => {
  test("two Escapes 0.6 s apart stop the turn", () => {
    expect(ESC_ESC_MS).toBeGreaterThanOrEqual(1500);
    expect(composerKey(emptyComposer(), k("Escape"), { running: true, sinceEscapeMs: 600 }).effect).toEqual({ kind: "stop" });
  });
});

describe("what Enter does now, for the line under the input (decision D2: a hint must be true)", () => {
  const commands = ["help", "stop"];

  test("a message is sent, or queued while a turn runs; a blank input does nothing", () => {
    expect(composerIntent("fit it", idle)).toBe("send");
    expect(composerIntent("fit it", busy)).toBe("queue");
    expect(composerIntent("  \n ", idle)).toBe("none");
    expect(composerIntent("", { ...busy, commands })).toBe("none");
  });

  test("one /word with commands given is a command or nothing, never a message; else it is a message", () => {
    for (const env of [idle, busy]) {
      expect(composerIntent(" /help ", { ...env, commands })).toBe("command");
      expect(composerIntent("/STOP", { ...env, commands })).toBe("command");
      expect(composerIntent("/hel", { ...env, commands })).toBe("no-command");
    }
    expect(composerIntent("/help me", { ...idle, commands })).toBe("send");
    expect(composerIntent("/home/x is missing", { ...busy, commands })).toBe("queue");
    expect(composerIntent("/help", idle)).toBe("send");
  });

  test("it is what Enter does", () => {
    const effects: Record<string, string | undefined> = { send: "send", queue: "queued", command: "command", "no-command": "no-command", none: undefined };
    for (const text of ["", "fit it", "/help", "/hel", "/tmp/x"]) {
      for (const env of [idle, busy, { ...idle, commands }, { ...busy, commands }]) {
        const effect = composerKey(withText(text), k("Enter"), env).effect?.kind;
        expect(effect).toBe(effects[composerIntent(text, env)]);
      }
    }
  });
});
