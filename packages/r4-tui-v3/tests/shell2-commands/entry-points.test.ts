/**
 * One command, every way in (audit slash.md A33 and E, 2026-12-24): a
 * typed line, a palette row and a picker's Enter must do the same thing.
 * The palette and the pickers call `actions.dispatchSlashFromChat`
 * (`components/command-palette.tsx`, `slash-picker.tsx`); on the old code
 * that was the classic entry, so a row skipped shell2's routes and its
 * lines arrived outside a command (one toast per line).
 *
 * The real frozen code and the real classic store, the real command layer;
 * a stand-in rail plays the bridge.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";

import { getCommand, getCommands } from "../../src/commands";
import { resetSlashCatalogCache } from "../../src/commands/slash";
import { adaptSlashHelp, shell2PaletteRows } from "../../src/shell2/commands/classic-overlays";
import { type CommandHost, createCommandLayer } from "../../src/shell2/commands";
import { migrateOverrides } from "../../src/shell2/keymap";
import type { ClassicRail } from "../../src/shell2/commands/classic";
import { NO_BACKGROUND } from "../../src/shell2/commands/background";
import { LATE_BURST_MS } from "../../src/shell2/commands/output";
import type { Screen } from "../../src/shell2/state/screen";
import { actions, resetWorkspace, workspace } from "../../src/stores";

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const TEAMS = { sessions: [{ session_id: "fx-team-1", name: "fx review", status: "running", iteration: 2, updated_at: "", project_id: null, roles: ["a"], max_iterations: 4 }] };

class Rail implements ClassicRail {
  made: string[] = [];
  async request(method: string): Promise<unknown> {
    this.made.push(method);
    if (method === "list_slash_commands") return { commands: [{ name: "echo-test", help: "say two lines", category: "companion", takesArgs: false }] };
    if (method === "dispatch_slash_command") return { handled: true, output: ["line one", { text: "line two" }] };
    if (method === "teamup.list") return TEAMS;
    return {};
  }
}

interface Seen {
  /** What the host was asked to show, in order. */
  log: string[];
  layer: ReturnType<typeof createCommandLayer>;
  rail: Rail;
}

function mount(): Seen {
  const log: string[] = [];
  const rail = new Rail();
  const note = (word: string) => () => void log.push(word);
  const host: CommandHost = {
    bridge: () => rail,
    toast: (text) => void log.push(`toast:${text}`),
    quit: note("quit"),
    openTasks: note("tasks"),
    openGraph: (id) => void log.push(`graph:${id}`),
    openSessions: note("sessions"),
    submit: (text) => {
      log.push(`submit:${text}`);
      return true;
    },
    setDraft: (text) => void log.push(`draft:${text}`),
    viewKey: (chord) => void log.push(`key:${chord}`),
    focus: () => "composer",
    project: () => "fx-project",
    onChange: () => undefined,
    openPage: (page, target) => {
      log.push(`page:${page}${target ? `:${target}` : ""}`);
      return true;
    },
    undo: note("undo"),
    rewind: note("rewind"),
    resume: (id) => void log.push(`resume:${id}`),
    newSession: note("new"),
    tab: (verb, index) => void log.push(`tab:${verb}${index === undefined ? "" : `:${index}`}`),
    openTeam: (id) => void log.push(`team:${id}`),
    openLoop: (id) => void log.push(`loop:${id}`),
    background: () => [],
    overrides: migrateOverrides({}),
    loadOverlays: async () => [],
  };
  return { log, layer: createCommandLayer(host), rail };
}

/** The output page's title and lines, as the layer would draw them; "" closed. */
function pageText(layer: Seen["layer"]): string {
  if (!layer.pageOpen()) return "";
  const base = { header: [], thread: Array.from({ length: 12 }, () => ({ region: "thread", spans: [] })), live: [], dock: [], composer: [], footer: [] } as unknown as Screen;
  const screen = layer.screen(base, 100, "");
  const text = (rows: readonly { spans: readonly { text: string }[] }[]): string[] => rows.map((row) => row.spans.map((one) => one.text).join("").trimEnd());
  return [...text(screen.header), ...text(screen.thread)].filter((line) => line !== "").join("\n");
}

/** The classic machinery loaded: the palette and the pickers only exist then. */
async function ready(seen: Seen): Promise<void> {
  seen.layer.port.suggest("/");
  await seen.layer.port.prime?.();
}

const previous = process.env["R4_TUI_BACKEND"];
beforeAll(() => {
  delete process.env["R4_TUI_BACKEND"];
  resetSlashCatalogCache();
});
afterAll(() => {
  if (previous !== undefined) process.env["R4_TUI_BACKEND"] = previous;
  resetSlashCatalogCache();
});
afterEach(() => resetWorkspace());

type Entry = (seen: Seen, line: string) => Promise<unknown>;

/** The three ways in. The palette row and the picker's Enter both end in
 * the classic chat entry (`command-palette.tsx:103`, `slash-picker.tsx:118`). */
const ENTRIES: Readonly<Record<string, Entry>> = {
  typed: (seen, line) => Promise.resolve(seen.layer.port.dispatch(line)),
  "palette row": (_seen, line) => actions.dispatchSlashFromChat(line) as Promise<unknown>,
  "picker enter": (_seen, line) => Promise.resolve(actions.dispatchSlashFromChat(line)),
};

/** name × what it does, the same from every entry. */
const TABLE: ReadonlyArray<readonly [line: string, does: string[], page: string]> = [
  ["/tasks", ["tasks"], ""],
  ["/work", ["tasks"], ""],
  ["/sessions", ["sessions"], ""],
  ["/settings", ["page:settings"], ""],
  ["/infra", ["page:compute"], ""],
  ["/run fx-flow@1.0.0", ["page:run:fx-flow@1.0.0"], ""],
  ["/workflow graph fx-run-1", ["graph:fx-run-1"], ""],
  ["/new", ["new"], ""],
  ["/tab next", ["tab:next"], ""],
  ["/tab 2", ["tab:jump:2"], ""],
  ["/resume fx-s-2", ["resume:fx-s-2"], ""],
  ["/undo", ["undo"], ""],
  ["/rewind", ["rewind"], ""],
  ["/teamup status fx-team-1", ["team:fx-team-1"], ""],
  ["/loops detail fx-loop-1", ["loop:fx-loop-1"], ""],
  ["/bg", [`toast:${NO_BACKGROUND}`], ""],
  ["/echo-test", [], "/echo-test\nline one\nline two"],
  // 2026-12-30 (rubric-10): not forwarded; the toast says where the list is.
  ["/zz-no-such-command", ["toast:✗ no command /zz-no-such-command · / lists the commands, /help explains them"], ""],
  ["/hlep", ["toast:✗ no command /hlep · did you mean /help?"], ""],
  ["/workflows", ["page:workflows"], ""],
];

describe("a command does the same thing from every entry point (A33)", () => {
  for (const [line, does, page] of TABLE) {
    for (const [entry, run] of Object.entries(ENTRIES)) {
      test(`${line} · ${entry}`, async () => {
        const seen = mount();
        await ready(seen);
        await run(seen, line);
        await pause(LATE_BURST_MS + 30);
        expect(seen.log).toEqual(does);
        const shown = pageText(seen.layer);
        for (const part of page.split("\n").filter((one) => one !== "")) expect(shown).toContain(part);
        if (page === "") expect(seen.layer.pageOpen()).toBe(false);
        // Nothing of it reached the classic transcript or a classic pane.
        expect(workspace.paneView).toBeNull();
      });
    }
  }

  test("/teamup list prints the teams from every entry (A24): one page, not a hidden pane", async () => {
    for (const run of Object.values(ENTRIES)) {
      const seen = mount();
      await ready(seen);
      await run(seen, "/teamup list");
      await pause(LATE_BURST_MS + 30);
      expect(seen.rail.made).toContain("teamup.list");
      expect([...seen.log, pageText(seen.layer)].join("\n")).toContain("fx review");
    }
  });
});

describe("the word `workflows` in the palette leads to the workflows (UX review 2026-12-30, persona-08)", () => {
  test("the Workflows row is named for the Workflows page and opens it (it was `Open Tasks`, the Work pane)", async () => {
    const seen = mount();
    await ready(seen);
    const row = shell2PaletteRows(getCommands()).find((one) => one.id === "slash:ui:goto-workflows");
    expect(row?.title).toBe("Open the workflows (/workflows)");
    await row?.run();
    await pause(LATE_BURST_MS + 30);
    expect(seen.log).toEqual(["page:workflows"]);
  });

  test("the slash rows of the verbs shell2 answers say where they go, not the classic pane; undone on close", () => {
    const entries = [
      { name: "workflows", help: "Open detail pane → work" },
      { name: "infra", help: "Open detail pane → infrastructure" },
      { name: "teamup", help: "Multi-agent teamup sessions" },
    ];
    const undo = adaptSlashHelp(entries);
    expect(entries.map((one) => one.help)).toEqual([
      "the workflows you can run; enter on one shows what it does",
      "→ Compute (/compute)",
      "Multi-agent teamup sessions",
    ]);
    undo();
    expect(entries[0]?.help).toBe("Open detail pane → work");
  });

  test("a first action reads as in the composer's list, route or not; `run` finds the run form (2026-12-31, rubric-09)", async () => {
    // `/tour` has no route: the palette kept the classic help while the
    // composer's list said `a guided first walk through R4`.
    const entries = [
      { name: "tour", help: "Guided project walkthrough" },
      { name: "help", help: "Help overlay" },
    ];
    const undo = adaptSlashHelp(entries);
    expect(entries.map((one) => one.help)).toEqual(["a guided first walk through R4", "keys and commands (? or F1)"]);
    undo();
    expect(entries.map((one) => one.help)).toEqual(["Guided project walkthrough", "Help overlay"]);
    // The classic list has no row for `/run`: the palette had none either.
    const seen = mount();
    await ready(seen);
    const rows = shell2PaletteRows(getCommands());
    const at = rows.findIndex((one) => one.title === "/run — start a workflow: pick one, fill in its form");
    expect(rows[at - 1]?.id).toBe("slash:ui:goto-workflows");
    // A slash row's id: the palette runs it by its own `run` (any other id
    // goes to the classic registry, which answered `Command not found`).
    expect(rows[at]?.id).toBe("slash:run");
    await rows[at]?.run();
    await pause(LATE_BURST_MS + 30);
    expect(seen.log.at(-1)).toMatch(/run/u);
  });

  test("Enter in the palette runs what the row says: a row with its own action is not run by the classic registry (2026-12-31)", () => {
    // The palette runs a `slash:` row by the row's `run` and any other by
    // its id in the classic registry. The Workflows row kept its classic id,
    // so Enter on `Open the workflows (/workflows)` opened Tasks.
    const rows = shell2PaletteRows(getCommands());
    expect(rows.length).toBeGreaterThan(5);
    for (const row of rows) {
      if (!row.id.startsWith("slash:")) expect(getCommand(row.id)?.run).toBe(row.run);
    }
  });
});

describe("lines that arrive outside a command (slash.md E)", () => {
  test("a burst of notices is one page, not one toast a line", async () => {
    const seen = mount();
    await ready(seen);
    actions.sendSystemNotice("first line of a late answer");
    actions.sendSystemNotice("second line of a late answer");
    actions.sendSystemNotice("third line of a late answer");
    await pause(LATE_BURST_MS + 30);
    expect(seen.log).toEqual([]);
    const shown = pageText(seen.layer);
    expect(shown).toContain("first line of a late answer");
    expect(shown).toContain("third line of a late answer");
  });

  test("one late short line is still one toast", async () => {
    const seen = mount();
    await ready(seen);
    actions.sendSystemNotice("saved");
    await pause(LATE_BURST_MS + 30);
    expect(seen.log).toEqual(["toast:saved"]);
    expect(seen.layer.pageOpen()).toBe(false);
  });
});
