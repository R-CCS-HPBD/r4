/**
 * UX-S2: the Composer component on OpenTUI's test renderer: real key
 * decoding, the real textarea, the real frame. The host is three signals
 * and a log; the ports are in-memory (no config home, no bridge).
 */
import { afterEach, describe, expect, test } from "bun:test";
import { testRender } from "@opentui/solid";
import { createSignal } from "solid-js";

import {
  AUTOPILOT_NOTICE,
  Composer,
  type ComposerEvents,
  type ComposerMode,
  type ComposerModel,
  type ComposerPorts,
  type SlashSuggestion,
  listMentionPort,
  listSlashPort,
  memoryHistoryPort,
} from "../../src/shell2/composer";

type Setup = Awaited<ReturnType<typeof testRender>>;

const COMMANDS: SlashSuggestion[] = [
  { name: "mode", help: "show or set the mode", needsArgs: false },
  { name: "models", help: "list models", needsArgs: false },
  { name: "teamup", help: "team-ups", needsArgs: false },
];

interface Mounted {
  setup: Setup;
  log: string[];
  notices: (string | null)[];
  dispatched: string[];
  queue: () => string[];
  setBusy: (busy: boolean) => void;
  setReadOnly: (label: string | null) => void;
  setFocused: (focused: boolean) => void;
  model: () => ComposerModel;
  /** The frame's rows, trailing blanks cut, empty rows dropped. */
  rows: () => Promise<string[]>;
  settle: () => Promise<void>;
}

let open: Setup | null = null;
afterEach(() => {
  open?.renderer.destroy();
  open = null;
});

interface MountOptions {
  busy?: boolean;
  queued?: string[];
  mode?: ComposerMode;
  history?: string[];
  showQueued?: boolean;
  width?: number;
  /** Passed to the test renderer (Shift+Enter is only reported this way). */
  kittyKeyboard?: boolean;
}

function hostEvents(log: string[], notices: (string | null)[], host: HostSignals): ComposerEvents {
  return {
    onSend(text) {
      log.push(`send:${text}`);
      return true;
    },
    onQueue(text) {
      host.setQueued([...host.queued(), text]);
      log.push(`queue:${text}`);
      return true;
    },
    onTakeBack() {
      const all = host.queued();
      host.setQueued(all.slice(0, -1));
      return all.at(-1);
    },
    onStop: () => log.push("stop"),
    onModeCycle(next) {
      log.push(`mode:${next}`);
      host.setMode(next);
    },
    onNotice: (text) => notices.push(text),
    onToast: (text) => log.push(`toast:${text}`),
    onEscape: () => void log.push("escape"),
    onQuit: () => log.push("quit"),
    onGlobalKey: (chord) => log.push(`global:${chord}`),
  };
}

function hostSignals(options: MountOptions) {
  const [busy, setBusy] = createSignal(options.busy ?? false);
  const [queued, setQueued] = createSignal<string[]>(options.queued ?? []);
  const [mode, setMode] = createSignal<ComposerMode>(options.mode ?? "chat");
  const [readOnly, setReadOnly] = createSignal<string | null>(null);
  const [focused, setFocused] = createSignal(true);
  return { busy, setBusy, queued, setQueued, mode, setMode, readOnly, setReadOnly, focused, setFocused };
}
type HostSignals = ReturnType<typeof hostSignals>;

async function mount(options: MountOptions = {}): Promise<Mounted> {
  const log: string[] = [];
  const notices: (string | null)[] = [];
  const host = hostSignals(options);
  const slash = listSlashPort(COMMANDS);
  const ports: Partial<ComposerPorts> = {
    history: memoryHistoryPort(options.history),
    slash,
    mentions: listMentionPort(["data/picks.csv"]),
    externalEditor: { edit: () => ({ ok: false, error: "no editor in tests" }) },
  };
  let model: ComposerModel | undefined;
  const setup = await testRender(
    () => (
      <box flexDirection="column" width="100%" height="100%">
        <box flexGrow={1} />
        <Composer
          host={host}
          events={hostEvents(log, notices, host)}
          ports={ports}
          focused={host.focused()}
          showQueued={options.showQueued}
          onModel={(created) => {
            model = created;
          }}
        />
        <text>footer</text>
      </box>
    ),
    // The host owns Ctrl+C (README, the seam): the renderer must not exit on it.
    { width: options.width ?? 80, height: 16, exitOnCtrlC: false, kittyKeyboard: options.kittyKeyboard },
  );
  open = setup;
  const settle = async () => {
    await new Promise((resolve) => setTimeout(resolve, 30));
    await setup.renderOnce();
  };
  await settle();
  return {
    setup,
    log,
    notices,
    dispatched: slash.dispatched,
    queue: host.queued,
    setBusy: host.setBusy,
    setReadOnly: host.setReadOnly,
    setFocused: host.setFocused,
    model: () => model as ComposerModel,
    settle,
    async rows() {
      await settle();
      return setup
        .captureCharFrame()
        .split("\n")
        .map((row) => row.trimEnd())
        .filter((row) => row !== "" && row !== "footer");
    },
  };
}

describe("Composer: send and edit", () => {
  test("idle: one prompt row with the placeholder", async () => {
    const m = await mount();
    expect(await m.rows()).toEqual([" › Message R4…"]);
  });

  test("typed text shows after the prompt mark; Enter sends it and empties the input", async () => {
    const m = await mount();
    await m.setup.mockInput.typeText("fit the residuals");
    expect(await m.rows()).toEqual([" › fit the residuals"]);
    m.setup.mockInput.pressEnter();
    expect(await m.rows()).toEqual([" › Message R4…"]);
    expect(m.log).toEqual(["send:fit the residuals"]);
  });

  test("Alt+Enter and Ctrl+J add rows; the input grows and the message is sent whole", async () => {
    const m = await mount();
    await m.setup.mockInput.typeText("one");
    m.setup.mockInput.pressEnter({ meta: true });
    await m.setup.mockInput.typeText("two");
    m.setup.mockInput.pressKey("j", { ctrl: true });
    await m.setup.mockInput.typeText("three");
    expect(await m.rows()).toEqual([" › one", "   two", "   three"]);
    m.setup.mockInput.pressEnter();
    await m.settle();
    expect(m.log).toEqual(["send:one\ntwo\nthree"]);
  });

  test("the input never grows past eight rows", async () => {
    const m = await mount();
    for (let i = 1; i <= 11; i += 1) {
      await m.setup.mockInput.typeText(`l${i}`);
      m.setup.mockInput.pressKey("j", { ctrl: true });
    }
    const rows = await m.rows();
    expect(rows.length).toBeLessThanOrEqual(8);
    expect(rows.join("\n")).toContain("l11");
  });

  test("CJK text is sent as typed (wide characters keep their cells)", async () => {
    const m = await mount();
    await m.setup.mockInput.typeText("漢字abc");
    expect(await m.rows()).toEqual([" › 漢字abc"]);
    m.setup.mockInput.pressEnter();
    await m.settle();
    expect(m.log).toEqual(["send:漢字abc"]);
  });

  test("Ctrl+K is the Sessions key, not delete-to-end-of-line: forwarded, text intact", async () => {
    const m = await mount();
    await m.setup.mockInput.typeText("keep this");
    m.setup.mockInput.pressArrow("left");
    m.setup.mockInput.pressArrow("left");
    m.setup.mockInput.pressKey("k", { ctrl: true });
    expect(await m.rows()).toEqual([" › keep this"]);
    expect(m.log).toEqual(["global:ctrl+k"]);
  });
});

describe("Composer: journey — a typed slash command", () => {
  test("typed `/teamup list` + Enter dispatches exactly that; nothing is sent as a message", async () => {
    const m = await mount();
    await m.setup.mockInput.typeText("/teamup list");
    m.setup.mockInput.pressEnter();
    await m.settle();
    expect(m.dispatched).toEqual(["/teamup list"]);
    expect(m.log).toEqual([]);
    expect(await m.rows()).toEqual([" › Message R4…"]);
  });

  test("the completion rows sit above the prompt; Enter runs the row the user moved to (2026-12-31: `/mode` ran under a highlighted `/models`)", async () => {
    const m = await mount();
    await m.setup.mockInput.typeText("/mode");
    m.setup.mockInput.pressArrow("down");
    expect(await m.rows()).toEqual([
      "     /mode  show or set the mode",
      "   ▸ /models  list models",
      " › /mode",
    ]);
    m.setup.mockInput.pressEnter();
    await m.settle();
    expect(m.dispatched).toEqual(["/models"]);
  });

  test("Tab completes the highlighted row into the input", async () => {
    const m = await mount();
    await m.setup.mockInput.typeText("/tea");
    m.setup.mockInput.pressTab();
    expect((await m.rows()).at(-1)).toBe(" › /teamup");
    await m.setup.mockInput.typeText("list");
    m.setup.mockInput.pressEnter();
    await m.settle();
    expect(m.dispatched).toEqual(["/teamup list"]);
  });
});

describe("Composer: journey — queue and take back", () => {
  test("Enter during a turn queues; the row is drawn; Up takes it back into the input", async () => {
    const m = await mount({ busy: true });
    await m.setup.mockInput.typeText("also plot the histogram");
    m.setup.mockInput.pressEnter();
    const queued = await m.rows();
    expect(queued).toHaveLength(2);
    expect(queued[0]).toMatch(/^ {3}› also plot the histogram +\(queued · ↑ to edit\)$/);
    expect(queued[1]).toBe(" › Message R4…");
    expect(m.log).toEqual(["queue:also plot the histogram"]);
    m.setup.mockInput.pressArrow("up");
    expect(await m.rows()).toEqual([" › also plot the histogram"]);
    expect(m.queue()).toEqual([]);
    await m.setup.mockInput.typeText(" in log scale");
    m.setup.mockInput.pressEnter();
    await m.settle();
    expect(m.queue()).toEqual(["also plot the histogram in log scale"]);
  });

  test("showQueued=false leaves the queued rows to the dock", async () => {
    const m = await mount({ busy: true, queued: ["drawn by the dock"], showQueued: false });
    expect(await m.rows()).toEqual([" › Message R4…"]);
  });

  test("Up in a multi-line draft moves the caret instead of recalling history", async () => {
    const m = await mount({ history: ["older prompt"] });
    await m.setup.mockInput.typeText("one");
    m.setup.mockInput.pressKey("j", { ctrl: true });
    await m.setup.mockInput.typeText("two");
    m.setup.mockInput.pressArrow("up");
    await m.setup.mockInput.typeText("X");
    expect(await m.rows()).toEqual([" › oneX", "   two"]);
  });

  test("Up on the empty input recalls history", async () => {
    const m = await mount({ history: ["older prompt"] });
    m.setup.mockInput.pressArrow("up");
    expect(await m.rows()).toEqual([" › older prompt"]);
  });
});

describe("Composer: Esc Esc and the mode cycle", () => {
  test("Esc Esc stops the running turn; one Esc only arms", async () => {
    const m = await mount({ busy: true });
    m.setup.mockInput.pressEscape();
    await m.settle();
    expect(m.log).toEqual(["toast:press Esc again to stop"]);
    m.setup.mockInput.pressEscape();
    await m.settle();
    expect(m.log).toEqual(["toast:press Esc again to stop", "stop"]);
  });

  test("Shift+Tab cycles the host's mode; autopilot raises a notice that the next key removes", async () => {
    const m = await mount();
    m.setup.mockInput.pressTab({ shift: true });
    await m.settle();
    m.setup.mockInput.pressTab({ shift: true });
    await m.settle();
    expect(m.log).toEqual(["mode:plan", "mode:autopilot"]);
    expect(m.notices).toEqual([AUTOPILOT_NOTICE]);
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(m.notices).toEqual([AUTOPILOT_NOTICE]);
    await m.setup.mockInput.typeText("x");
    await m.settle();
    expect(m.notices).toEqual([AUTOPILOT_NOTICE, null]);
    expect(await m.rows()).toEqual([" › x"]);
  });

  test("Shift+Tab never types into the input", async () => {
    const m = await mount();
    await m.setup.mockInput.typeText("ab");
    m.setup.mockInput.pressTab({ shift: true });
    m.setup.mockInput.pressTab();
    expect(await m.rows()).toEqual([" › ab"]);
  });
});

describe("Composer: paste", () => {
  test("a large bracketed paste is one chip; Enter sends the pasted text", async () => {
    const m = await mount();
    await m.setup.mockInput.typeText("see ");
    await m.setup.mockInput.pasteBracketedText("l1\nl2\nl3\nl4");
    expect(await m.rows()).toEqual([" › see [Pasted text #1 ~4 lines]"]);
    m.setup.mockInput.pressEnter();
    await m.settle();
    expect(m.log).toEqual(["send:see l1\nl2\nl3\nl4"]);
  });

  test("one Backspace at the end of a chip removes the whole chip", async () => {
    const m = await mount();
    await m.setup.mockInput.typeText("see ");
    await m.setup.mockInput.pasteBracketedText("l1\nl2\nl3\nl4");
    await m.settle();
    m.setup.mockInput.pressBackspace();
    expect(await m.rows()).toEqual([" › see"]);
  });

  test("a small paste is inserted as text", async () => {
    const m = await mount();
    await m.setup.mockInput.pasteBracketedText("two words");
    expect(await m.rows()).toEqual([" › two words"]);
  });
});

describe("Composer: read-only, focus, setDraft", () => {
  test("a read-only Thread shows its label, types nothing, and Esc goes up", async () => {
    const m = await mount();
    m.setReadOnly("read-only child · esc back");
    expect(await m.rows()).toEqual(["   read-only child · esc back"]);
    await m.setup.mockInput.typeText("abc");
    m.setup.mockInput.pressEscape();
    await m.settle();
    expect(m.log).toEqual(["escape"]);
    m.setReadOnly(null);
    expect(await m.rows()).toEqual([" › Message R4…"]);
  });

  test("unfocused, the composer uses no key", async () => {
    const m = await mount();
    m.setFocused(false);
    await m.settle();
    await m.setup.mockInput.typeText("abc");
    m.setup.mockInput.pressEnter();
    expect(await m.rows()).toEqual([" › Message R4…"]);
    expect(m.log).toEqual([]);
  });

  test("the host seeds a draft through the model", async () => {
    const m = await mount();
    m.model().setDraft("edit this message");
    expect(await m.rows()).toEqual([" › edit this message"]);
    m.setup.mockInput.pressEnter();
    await m.settle();
    expect(m.log).toEqual(["send:edit this message"]);
  });

  test("a draft survives a read-only round trip: shown again, and Enter sends what is shown", async () => {
    const m = await mount({ history: ["old"] });
    await m.setup.mockInput.typeText("my draft");
    m.setReadOnly("read-only child · esc back");
    expect(await m.rows()).toEqual(["   read-only child · esc back"]);
    m.setReadOnly(null);
    expect(await m.rows()).toEqual([" › my draft"]);
    m.setup.mockInput.pressEnter();
    expect(await m.rows()).toEqual([" › Message R4…"]);
    expect(m.log).toEqual(["send:my draft"]);
  });

  test("after a read-only round trip with no draft, Up recalls history", async () => {
    const m = await mount({ history: ["old"] });
    m.setReadOnly("read-only child · esc back");
    await m.settle();
    m.setReadOnly(null);
    await m.settle();
    m.setup.mockInput.pressArrow("up");
    expect(await m.rows()).toEqual([" › old"]);
  });

  test("a draft the host seeds while read-only is shown on the way back", async () => {
    const m = await mount();
    await m.setup.mockInput.typeText("stale");
    m.setReadOnly("read-only child · esc back");
    await m.settle();
    m.model().setDraft("");
    m.setReadOnly(null);
    expect(await m.rows()).toEqual([" › Message R4…"]);
    m.setup.mockInput.pressEnter();
    await m.settle();
    expect(m.log).toEqual([]);
  });

  test("at 40 columns no row is cut mid-hint", async () => {
    const m = await mount({ busy: true, queued: ["a queued message that is much longer than forty columns"], width: 40 });
    const rows = await m.rows();
    expect(rows[0]).toContain("(queued · ↑ to edit)");
    for (const row of rows) expect(Bun.stringWidth(row)).toBeLessThanOrEqual(40);
  });
});

/** One write to stdin, as a terminal delivers type-ahead or `text\r`. */
function chunk(m: Mounted, bytes: string): void {
  m.setup.renderer.stdin.emit("data", Buffer.from(bytes));
}

describe("Composer: text and its key in one input chunk", () => {
  test("text and Enter in one chunk send the whole message", async () => {
    const m = await mount();
    chunk(m, "fit the residuals\r");
    expect(await m.rows()).toEqual([" › Message R4…"]);
    expect(m.log).toEqual(["send:fit the residuals"]);
  });

  test("`/teamup list` and Enter in one chunk dispatch exactly that", async () => {
    const m = await mount();
    chunk(m, "/teamup list\r");
    expect(await m.rows()).toEqual([" › Message R4…"]);
    expect(m.dispatched).toEqual(["/teamup list"]);
    expect(m.log).toEqual([]);
  });

  test("during a turn, text and Enter in one chunk queue the whole message", async () => {
    const m = await mount({ busy: true });
    chunk(m, "also plot it\r");
    await m.settle();
    expect(m.queue()).toEqual(["also plot it"]);
    expect(m.log).toEqual(["queue:also plot it"]);
  });

  test("a character typed in the same tick as Enter is part of the message", async () => {
    const m = await mount();
    await m.setup.mockInput.typeText("first");
    await m.settle();
    m.setup.mockInput.pressKey("x");
    m.setup.mockInput.pressEnter();
    expect(await m.rows()).toEqual([" › Message R4…"]);
    expect(m.log).toEqual(["send:firstx"]);
  });

  test("two Backspaces in one tick after an `@file` completion remove the chip whole", async () => {
    const m = await mount();
    await m.setup.mockInput.typeText("see @pick");
    await m.settle();
    m.setup.mockInput.pressTab();
    expect(await m.rows()).toEqual([" › see @data/picks.csv"]);
    m.setup.mockInput.pressBackspace();
    m.setup.mockInput.pressBackspace();
    expect(await m.rows()).toEqual([" › see"]);
  });

  test("a paste right after typed text lands behind it", async () => {
    const m = await mount();
    chunk(m, "see ");
    await m.setup.mockInput.pasteBracketedText("l1\nl2\nl3\nl4");
    m.setup.mockInput.pressEnter();
    await m.settle();
    expect(m.log).toEqual(["send:see l1\nl2\nl3\nl4"]);
  });
});

describe("Composer: Ctrl+C, Ctrl+R, @file, Shift+Enter on the renderer", () => {
  test("Ctrl+C clears the draft and keeps it in history; the renderer stays up", async () => {
    const m = await mount();
    await m.setup.mockInput.typeText("abc");
    await m.settle();
    m.setup.mockInput.pressCtrlC();
    expect(await m.rows()).toEqual([" › Message R4…"]);
    expect(m.setup.renderer.isDestroyed).toBe(false);
    expect(m.log).toEqual([]);
    m.setup.mockInput.pressArrow("up");
    expect(await m.rows()).toEqual([" › abc"]);
  });

  test("Ctrl+C twice on an empty composer asks the host to quit", async () => {
    const m = await mount();
    m.setup.mockInput.pressCtrlC();
    await m.settle();
    expect(m.log).toEqual(["toast:press Ctrl+C again to quit"]);
    m.setup.mockInput.pressCtrlC();
    await m.settle();
    expect(m.log.at(-1)).toBe("quit");
    expect(m.setup.renderer.isDestroyed).toBe(false);
  });

  test("Ctrl+R searches history as typed; Enter takes the match into the input", async () => {
    const m = await mount({ history: ["fit the residuals", "plot the histogram"] });
    m.setup.mockInput.pressKey("r", { ctrl: true });
    await m.settle();
    await m.setup.mockInput.typeText("resid");
    expect((await m.rows()).join("\n")).toContain("fit the residuals");
    m.setup.mockInput.pressEnter();
    expect(await m.rows()).toEqual([" › fit the residuals"]);
    expect(m.log).toEqual([]);
  });

  test("Ctrl+R then Esc gives the draft back", async () => {
    const m = await mount({ history: ["fit the residuals"] });
    await m.setup.mockInput.typeText("my draft");
    await m.settle();
    m.setup.mockInput.pressKey("r", { ctrl: true });
    await m.settle();
    await m.setup.mockInput.typeText("fit");
    await m.settle();
    m.setup.mockInput.pressEscape();
    expect(await m.rows()).toEqual([" › my draft"]);
  });

  test("`@` lists files above the prompt; Tab completes the mention", async () => {
    const m = await mount();
    await m.setup.mockInput.typeText("see @pick");
    const rows = await m.rows();
    expect(rows.at(-1)).toBe(" › see @pick");
    // 2026-12-24 (audit G36): the name, its directory, and the count.
    expect(rows.slice(0, -1)).toEqual(["   ▸ @picks.csv  data/", "     1 match · ↑↓ · Tab or Enter completes"]);
    m.setup.mockInput.pressTab();
    expect(await m.rows()).toEqual([" › see @data/picks.csv"]);
    // The first Backspace takes the space after the mention, the second the chip.
    m.setup.mockInput.pressBackspace();
    await m.settle();
    m.setup.mockInput.pressBackspace();
    expect(await m.rows()).toEqual([" › see"]);
  });

  test("Shift+Enter, where the terminal reports it, adds a row", async () => {
    const m = await mount({ kittyKeyboard: true });
    await m.setup.mockInput.typeText("a");
    m.setup.mockInput.pressEnter({ shift: true });
    await m.setup.mockInput.typeText("b");
    expect(await m.rows()).toEqual([" › a", "   b"]);
    m.setup.mockInput.pressEnter();
    await m.settle();
    expect(m.log).toEqual(["send:a\nb"]);
  });
});
