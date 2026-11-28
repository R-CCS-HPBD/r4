/**
 * UX-S2: slash entry in the composer (plan §2.7): inline completion, and
 * an exactly typed command wins over the highlighted completion.
 */
import { describe, expect, test } from "bun:test";

import {
  type SlashPort,
  type SlashSuggestion,
  createComposerHarness,
  listSlashPort,
} from "../../src/shell2/composer";

const COMMANDS: SlashSuggestion[] = [
  { name: "login", help: "sign in <token>", needsArgs: true },
  { name: "mode", help: "show or set the mode", needsArgs: false },
  { name: "models", help: "list models", needsArgs: false },
  { name: "status", help: "health", needsArgs: false },
  { name: "teamup", help: "team-ups", needsArgs: false },
  { name: "teamup list", help: "list team-ups", needsArgs: false },
  { name: "teamup run", help: "run <name> <goal>", needsArgs: true },
];

function harness(slash?: SlashPort) {
  return createComposerHarness({ commands: COMMANDS, ports: slash ? { slash } : undefined });
}

function dispatched(h: ReturnType<typeof harness>): string[] {
  return (h.slash as ReturnType<typeof listSlashPort>).dispatched;
}

describe("journey: a typed command is dispatched exactly", () => {
  test("typed `/teamup list` + Enter dispatches `/teamup list`, and nothing is sent as a message", () => {
    const h = harness();
    h.type("/teamup list");
    h.press("enter");
    expect(dispatched(h)).toEqual(["/teamup list"]);
    expect(h.sent).toEqual([]);
    expect(h.text()).toBe("");
  });

  test("the same while a turn runs: a command is never queued as a message", () => {
    const h = createComposerHarness({ commands: COMMANDS, state: { busy: true } });
    h.type("/teamup list");
    h.press("enter");
    expect(dispatched(h)).toEqual(["/teamup list"]);
    expect(h.state.queued).toEqual([]);
  });
});

describe("exactly typed wins", () => {
  test("`/mode` runs `/mode` although `/models` is highlighted", () => {
    const h = harness();
    h.type("/mode");
    h.press("down");
    expect(h.model.view().popup?.index).toBe(1);
    h.press("enter");
    expect(dispatched(h)).toEqual(["/mode"]);
  });

  test("a command the catalog has no row for runs as typed, never the top fuzzy row", () => {
    // `/undo` has a handler and no row; a fuzzy row walk ran `/bg` for it.
    const base = listSlashPort([{ name: "bg", help: "background", needsArgs: false }]);
    const slash: SlashPort = { ...base, suggest: () => base.suggest("/bg"), isExact: (name) => name === "undo" };
    const h = harness(slash);
    h.type("/undo");
    h.press("enter");
    expect(base.dispatched).toEqual(["/undo"]);
  });

  test("a full line with arguments goes out verbatim, token untouched", () => {
    const h = harness();
    h.type("/login eyJhbGciOi.payload.sig");
    h.press("enter");
    expect(dispatched(h)).toEqual(["/login eyJhbGciOi.payload.sig"]);
  });

  test("an unknown command is dispatched as typed (the dispatcher names it unknown)", () => {
    const h = harness();
    h.type("/zzz");
    h.press("enter");
    expect(dispatched(h)).toEqual(["/zzz"]);
  });

  test("Esc closed the popup: Enter runs what was typed, not a row", () => {
    const h = harness();
    h.type("/sta");
    h.press("escape", "enter");
    expect(dispatched(h)).toEqual(["/sta"]);
  });
});

describe("completion", () => {
  test("typing `/` lists the commands; the first row is highlighted", () => {
    const h = harness();
    h.type("/");
    const popup = h.model.view().popup;
    expect(popup?.kind).toBe("slash");
    expect(popup?.rows.map((row) => row.label)).toEqual(COMMANDS.map((c) => `/${c.name}`));
    expect(h.lines(80)[0]).toBe("   ▸ /login  sign in <token>");
    expect(h.lines(80)[1]).toBe("     /mode  show or set the mode");
  });

  test("a prefix + Enter runs the highlighted command", () => {
    const h = harness();
    h.type("/sta");
    h.press("enter");
    expect(dispatched(h)).toEqual(["/status"]);
  });

  test("Down picks another row; Up wraps", () => {
    const h = harness();
    h.type("/mo");
    h.press("down", "enter");
    expect(dispatched(h)).toEqual(["/models"]);
    h.type("/mo");
    h.press("up", "enter");
    expect(dispatched(h)).toEqual(["/models", "/models"]);
  });

  test("a command that needs arguments is completed into the draft, not run bare", () => {
    const h = harness();
    h.type("/log");
    h.press("enter");
    expect(h.text()).toBe("/login ");
    expect(dispatched(h)).toEqual([]);
  });

  test("Tab completes the highlighted row and offers its sub-commands", () => {
    const h = harness();
    h.type("/team");
    h.press("tab");
    expect(h.text()).toBe("/teamup ");
    expect(h.model.view().popup?.rows.map((row) => row.label)).toEqual(["/teamup", "/teamup list", "/teamup run"]);
  });

  test("a partial sub-command + Enter runs the row that continues it", () => {
    const h = harness();
    h.type("/teamup li");
    h.press("enter");
    expect(dispatched(h)).toEqual(["/teamup list"]);
  });

  test("the popup shows a six-row window that follows the highlight", () => {
    const h = harness();
    h.type("/");
    for (let i = 0; i < 6; i += 1) h.press("down");
    const rows = h.lines(80).slice(0, -1);
    expect(rows).toHaveLength(6);
    expect(rows[5]).toBe("   ▸ /teamup run  run <name> <goal>");
    expect(rows[0]).toContain("/mode");
  });

  test("a second line ends slash completion: it is a message", () => {
    const h = harness();
    h.type("/status\nmore");
    expect(h.model.view().popup).toBeNull();
  });

  test("`refresh` gives a draft typed before the catalog loaded its rows", () => {
    let loaded = false;
    const base = listSlashPort(COMMANDS);
    const slash: SlashPort = { ...base, suggest: (line) => (loaded ? base.suggest(line) : []) };
    const h = harness(slash);
    h.type("/sta");
    expect(h.model.view().popup).toBeNull();
    loaded = true;
    h.model.refresh();
    expect(h.model.view().popup?.rows).toHaveLength(1);
  });
});

describe("what the dispatcher answers", () => {
  test("an error is a toast, not a transcript row", () => {
    const slash = listSlashPort(COMMANDS, () => ({ kind: "error", message: "Unknown slash command: /zzz" }));
    const h = harness(slash);
    h.type("/zzz");
    h.press("enter");
    expect(h.toasts).toEqual(["Unknown slash command: /zzz"]);
    expect(h.sent).toEqual([]);
  });

  test("`insert` seeds the composer", () => {
    const slash = listSlashPort(COMMANDS, () => ({ kind: "insert", text: "/teamup run paper-review " }));
    const h = harness(slash);
    h.type("/teamup");
    h.press("enter");
    expect(h.text()).toBe("/teamup run paper-review ");
  });

  test("an async dispatcher that rejects is a toast", async () => {
    const base = listSlashPort(COMMANDS);
    const slash: SlashPort = { ...base, dispatch: () => Promise.reject(new Error("bridge unavailable")) };
    const h = harness(slash);
    h.type("/status");
    h.press("enter");
    await Promise.resolve();
    await Promise.resolve();
    expect(h.toasts).toEqual(["bridge unavailable"]);
  });

  test("a dispatcher that throws is a toast, and the composer still works", () => {
    const base = listSlashPort(COMMANDS);
    const slash: SlashPort = {
      ...base,
      dispatch: () => {
        throw new Error("boom");
      },
    };
    const h = harness(slash);
    h.type("/status");
    h.press("enter");
    h.type("hello");
    h.press("enter");
    expect(h.toasts).toEqual(["boom"]);
    expect(h.sent).toEqual(["hello"]);
  });
});
