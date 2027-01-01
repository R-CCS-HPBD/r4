/**
 * shell2 in a real PTY against the fixture bridge (UI overhaul plan
 * 2026-11-24, lane UX-S1): `R4_TUI_SHELL=next` starts the rewritten shell,
 * which folds the bridge's lines with `project()` and the core reducer and
 * draws them with `renderLines`.
 *
 * Fixture mode only (`spawnTui({ fixture: true })`): no backend, no `r4`,
 * no model, a scratch HOME. Opt-in like the rest of this tier:
 *
 *   R4_PTY_LIVE=1 bun test tests/pty-live/journeys-shell2.test.ts
 *   R4_PTY_LIVE=1 R4_UPDATE_GOLDENS=1 bun test tests/pty-live/journeys-shell2.test.ts   # rewrite, then read the diff
 *
 * Golden screens are whole frames (tests/shell2/golden/pty/); a missing
 * golden fails the test (tests/shell2/golden-file.ts). What a real
 * run cannot hold still is masked on both sides: the spinner frame, and the
 * digits of a duration (the wire carries no tool duration, so every clock
 * is the console's own).
 */

import { afterAll, describe, expect, it } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { displayWidth } from "../../../r4-console-core/src/lib/markdown-wrap";
import { viewerCols } from "../../src/shell2/viewers/placement";
import { goldenText } from "../shell2/golden-file";
import { KEYS, spawnTui, type TuiProcess } from "./driver";

const RUN = process.env.R4_PTY_LIVE === "1";
const UPDATE = process.env.R4_UPDATE_GOLDENS === "1";
const GOLDEN_DIR = join(import.meta.dir, "..", "shell2", "golden", "pty");
const JOURNEY_MS = 60_000;

/** The PTY sizes of the plan's mockups this lane draws. */
const SIZES: ReadonlyArray<[number, number]> = [
  [80, 24],
  [120, 40],
];

const CTRL_O = "\x0f";
const CTRL_C = "\x03";
const CTRL_G = "\x07";
const SPINNER = /[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]/gu;
/** `0.2s`, `3s`, `1m40s`: a duration's digits, kept at their width. */
const DURATION = /\d+(?:\.\d+)?(?=s\b)|\d+(?=m\d)/gu;

/** The frame with the spinner frozen and the digits of every clock hidden. */
export function masked(frame: string): string {
  return frame.replace(SPINNER, "⠋").replace(DURATION, (digits) => digits.replace(/\d/g, "#"));
}

function checkGolden(name: string, frame: string): void {
  const text = `${masked(frame)}\n`;
  // A golden that is not there fails: only R4_UPDATE_GOLDENS=1 writes one.
  expect(text).toBe(goldenText(join(GOLDEN_DIR, `${name}.txt`), text, UPDATE));
}

function spawnShell2(cols: number, rows: number, env: Record<string, string> = {}): Promise<TuiProcess> {
  return spawnTui({ fixture: true, cols, rows, extraEnv: { R4_TUI_SHELL: "next", TZ: "UTC", ...env } });
}

/** The fixture bridge lists this many older sessions (lane UX-S5). */
const LISTED = { R4_PTY_FIXTURE_SESSIONS: "3" };
/** The first row of the R4 block logo and of its ASCII twin. */
const LOGO_TOP = "██████╗ ██╗  ██╗";
const LOGO_ASCII_ROW = "|  _ \\| || |";
const CTRL_K = "\x0b";
/** The Sessions page sizes: the plan's three terminal sizes. */
const INBOX_SIZES: ReadonlyArray<[number, number]> = [...SIZES, [180, 50]];

async function expectScreen(tui: TuiProcess, text: string, timeoutMs = 15_000): Promise<string> {
  const frame = await tui.waitFor(text, timeoutMs);
  expect(frame).toContain(text);
  return frame;
}

/** The idle screen once the bridge answered `initialize`. */
async function idle(tui: TuiProcess): Promise<string> {
  await expectScreen(tui, "fixture-model via local");
  return expectScreen(tui, "Message R4…");
}

async function send(tui: TuiProcess, text: string): Promise<void> {
  tui.send(text);
  await expectScreen(tui, `› ${text}`);
  tui.send(KEYS.enter);
}

const rowsOf = (frame: string): string[] => frame.split("\n");

const d = RUN ? describe : describe.skip;

d("shell2 golden screens (fixture bridge)", () => {
  for (const [cols, rows] of SIZES) {
    it(
      `idle, new session at ${cols}x${rows} (mockup 80-A)`,
      async () => {
        const tui = await spawnShell2(cols, rows);
        try {
          const lines = rowsOf(await idle(tui));
          expect(lines).toHaveLength(rows);
          // Three rows of fixed chrome: header, composer, footer.
          expect(lines[0]).toMatch(/^ fixture session\s+idle$/);
          expect(lines[rows - 2]).toBe(" › Message R4…");
          expect(lines[rows - 1]).toMatch(/^ fixture-model · chat · ctx 0%\s+\^K sessions · \? help$/);
          // No pane, no tab strip, no border.
          expect(lines.join("\n")).not.toMatch(/[│┌└╭╰]|Chat with R4/u);
          // The R4 logo (maintainer 2026-12-04) is the top of the welcome:
          // in the Thread, never in the one-row header.
          expect(lines[1]).toBe(`   ${LOGO_TOP}`);
          expect(lines.join("\n")).toContain("Research Companion Console · v");
          expect(lines.join("\n")).toContain("New here? /tour");
          checkGolden(`idle.${cols}x${rows}`, lines.join("\n"));
        } finally {
          await tui.kill();
        }
      },
      JOURNEY_MS,
    );

    it(
      `a streaming turn with a thought and two tools at ${cols}x${rows} (mockup 80-B)`,
      async () => {
        const tui = await spawnShell2(cols, rows);
        try {
          await idle(tui);
          await send(tui, "fx stream");
          await expectScreen(tui, "✓ list_dir data");
          await expectScreen(tui, "esc esc stop");
          const frame = await expectScreen(tui, "tok · esc esc stop");
          const lines = rowsOf(frame);
          expect(lines).toHaveLength(rows);
          // Four rows of fixed chrome while a turn runs.
          expect(lines[0]).toMatch(/^ fixture session\s+1 running$/);
          expect(lines[1]).toBe(" › fx stream");
          // 2027-01-01 (UX review 2026-12-30, web-next-rubric-26): the row
          // no longer counts tool schemas (`· 31/125 tools`).
          expect(lines[2]).toBe("   · context: 3 passages · skills code, residual-report");
          expect(lines[3]).toMatch(/^   ∴ thought \d/);
          expect(lines[4]).toBe("   I will look at the data files first.");
          expect(lines[5]).toMatch(/^   ✓ list_dir data · 2 lines · \d/);
          expect(lines[6]).toMatch(/^   [⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏] file_read data\/picks\.csv\s+\d+s$/u);
          // `1 tool`: the finished tools of this turn (2026-12-25, chrome audit G24).
          expect(lines[rows - 3]).toMatch(/^ [⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏] file_read data\/picks\.csv · \d+s · 1 tool · 4\.1k tok · esc esc stop$/u);
          expect(lines[rows - 2]).toBe(" › Message R4…");
          expect(lines[rows - 1]).toMatch(/^ fixture-model · chat · ctx 3% · 3\.9k\s+\? help$/);
          checkGolden(`streaming.${cols}x${rows}`, frame);
        } finally {
          await tui.kill();
        }
      },
      JOURNEY_MS,
    );
  }
});

/** shell2 parity lane L6 (maintainer 2026-12-04: "next tui doesn't have
 * the nice R4 logo"): the logo in the idle welcome and where it gives way. */
d("shell2 brand (fixture bridge, parity lane L6)", () => {
  it(
    "60x16 with three recent sessions: no art, the recent rows stay",
    async () => {
      const tui = await spawnShell2(60, 16, LISTED);
      try {
        await idle(tui);
        const frame = await expectScreen(tui, "Recent");
        expect(frame).not.toContain("█");
        expect(frame).toContain("fixture session 2");
        expect(rowsOf(frame)[14]).toBe(" › Message R4…");
      } finally {
        await tui.kill();
      }
    },
    JOURNEY_MS,
  );

  it(
    "NO_COLOR=1: the ASCII logo, no block glyph",
    async () => {
      const tui = await spawnShell2(80, 24, { NO_COLOR: "1" });
      try {
        await expectScreen(tui, "fixture-model via local");
        const frame = await expectScreen(tui, "> Message R4~");
        expect(frame).toContain(LOGO_ASCII_ROW);
        expect(frame).toContain("Research Companion Console - v");
        // 2026-12-25: every mark and line, not the state glyphs alone.
        expect(frame).toMatch(/^[\x20-\x7e\n]*$/u);
      } finally {
        await tui.kill();
      }
    },
    JOURNEY_MS,
  );

  it(
    "/statusline echo hi: the footer shows hi within one refresh (5 s, as classic)",
    async () => {
      const tui = await spawnShell2(80, 24);
      try {
        await idle(tui);
        await send(tui, "/statusline echo hi");
        const frame = await tui.waitFor("ctx 0% · hi", 8_000);
        expect(rowsOf(frame)[23]).toMatch(/^ fixture-model · chat · ctx 0% · hi\s/u);
      } finally {
        await tui.kill();
      }
    },
    JOURNEY_MS,
  );

  it(
    "offline (R4_TUI_BACKEND=offline, R4_TUI_DEMO=1): the welcome says so in one word and does not invite chatting",
    async () => {
      const tui = await spawnShell2(100, 30, { R4_TUI_BACKEND: "offline", R4_TUI_DEMO: "1" });
      try {
        // 2026-12-30 (rubric-12): `demo`, `no backend`, `offline` and `no
        // bridge` were four names for it; the row says what to do.
        const frame = await expectScreen(tui, "offline: no backend. /tour and /help work.");
        expect(frame).toContain("To chat, quit and start r4 again with a backend");
        expect(frame).not.toContain("Type to chat");
        expect(frame).not.toContain("demo:");
        expect(frame).toContain(LOGO_TOP);
      } finally {
        await tui.kill();
      }
    },
    JOURNEY_MS,
  );
});

d("shell2 Sessions inbox (fixture bridge, lane UX-S5)", () => {
  it(
    "the idle screen lists the recent sessions at 80x24",
    async () => {
      const tui = await spawnShell2(80, 24, LISTED);
      try {
        await idle(tui);
        const frame = await expectScreen(tui, "Recent");
        expect(frame).toMatch(/◦ fixture session 0 with a deliberately long descriptive name f…\s+3h ago/u);
        expect(frame).toMatch(/✓ fixture session 1 with a deliberately long descriptive name f…\s+6h ago/u);
        checkGolden("idle-recent.80x24", frame);
      } finally {
        await tui.kill();
      }
    },
    JOURNEY_MS,
  );

  for (const [cols, rows] of INBOX_SIZES) {
    it(
      `Ctrl+K: the Sessions page at ${cols}x${rows}`,
      async () => {
        const tui = await spawnShell2(cols, rows, LISTED);
        try {
          await idle(tui);
          await expectScreen(tui, "Recent");
          tui.send(CTRL_K);
          const frame = await expectScreen(tui, "esc close");
          const lines = rowsOf(frame);
          expect(lines).toHaveLength(rows);
          expect(lines[0]).toBe(" › Sessions");
          expect(lines[1]).toBe(" RECENT (4)");
          expect(lines[2]).toMatch(/^ ▌ ◦ fixture session\s+on screen$/u);
          // Lane ux (2026-12-04): the pane frame. The inbox's filter row is
          // the one prompt row (the composer's place); the footer names three
          // keys and none that only answers with a toast (^N, ^E).
          expect(lines[rows - 2]).toBe(" › type to filter");
          expect(frame).not.toContain("Message R4");
          // 2026-12-30 (persona-20): and the help key, F1, as every pane.
          expect(lines[rows - 1]).toMatch(/enter open · \. actions · esc close · f1 help$/u);
          expect(lines[rows - 1]).not.toMatch(/\^N|\^E/u);
          checkGolden(`sessions.${cols}x${rows}`, frame);
        } finally {
          await tui.kill();
        }
      },
      JOURNEY_MS,
    );
  }

  it(
    "start a second session, switch back and resume the first; a pending question is shown",
    async () => {
      const tui = await spawnShell2(80, 24, LISTED);
      try {
        await idle(tui);
        await send(tui, "hello first");
        await expectScreen(tui, "FIXTURE-REPLY (prior turns: 0)");

        // Switch: filter to one listed session and open it.
        tui.send(CTRL_K);
        await expectScreen(tui, "esc close");
        tui.send("session 1");
        await expectScreen(tui, "RECENT (1)");
        tui.send(KEYS.enter);
        const second = await expectScreen(tui, "FIXTURE-HISTORY of fxsess01");
        expect(rowsOf(second)[0]).toMatch(/^ fixture session 1 with a deliberately/u);
        expect(second).not.toContain("hello first");

        // Back: the session left is in the inbox, newest of the rest.
        tui.send(CTRL_K);
        const inbox = await expectScreen(tui, "just now");
        expect(rowsOf(inbox)[3]).toMatch(/^ {3}◦ fixture session\s+just now$/u);
        tui.send(KEYS.down);
        tui.send(KEYS.enter);
        const first = await expectScreen(tui, "› hello first");
        expect(rowsOf(first)[0]).toMatch(/^ fixture session\s+idle$/u);
        expect(first).toContain("FIXTURE-REPLY (prior turns: 0)");
        await send(tui, "and again");
        await expectScreen(tui, "FIXTURE-REPLY (prior turns: 1)");
      } finally {
        await tui.kill();
      }
    },
    JOURNEY_MS,
  );

  it(
    "a turn that waits on an approval: the inbox shows what it asks, and a switch is refused",
    async () => {
      // At 80 columns the row's right side (counts, on screen, waiting)
      // leaves no room for the question: 120 is the narrowest that shows it.
      const tui = await spawnShell2(120, 40, LISTED);
      try {
        await idle(tui);
        await send(tui, "fx approve");
        await expectScreen(tui, "needs you");
        tui.send(CTRL_K);
        const asking = await expectScreen(tui, "NEEDS YOU (1)");
        expect(asking).toMatch(/▌ \? fixture session\s+Run shell command: echo fixture-app/u);
        // A switch now is refused: the turn waits on the user.
        tui.send(KEYS.down);
        tui.send(KEYS.enter);
        await expectScreen(tui, "a turn is running");
      } finally {
        await tui.kill();
      }
    },
    JOURNEY_MS,
  );
});

d("shell2 journeys (fixture bridge)", () => {
  it(
    "a navigation verb opens its place and writes no Thread row; ? is help; a path that starts with / is sent as prose",
    async () => {
      const tui = await spawnShell2(80, 24);
      try {
        await idle(tui);
        // 2026-11-27 (lane UX-S6c): `/tasks` opens Tasks (a page at 80
        // columns), never a message or a transcript row.
        await send(tui, "/tasks");
        const tasks = await expectScreen(tui, "type to filter");
        expect(rowsOf(tasks)[0]).toMatch(/^ › Tasks/u);
        tui.send(KEYS.esc);
        await expectScreen(tui, "Type to chat");
        tui.send("?");
        const help = await expectScreen(tui, "› Help");
        expect(help).toContain("EVERYWHERE");
        tui.send(KEYS.esc);
        const back = await expectScreen(tui, "Type to chat");
        expect(back).not.toContain("/tasks");
        await send(tui, "/data/picks.csv has what columns?");
        const frame = await expectScreen(tui, "FIXTURE-REPLY");
        expect(rowsOf(frame)[1]).toBe(" › /data/picks.csv has what columns?");
        expect(rowsOf(frame)[22]).toBe(" › Message R4…");
      } finally {
        await tui.kill();
      }
    },
    JOURNEY_MS,
  );

  it(
    // 2026-12-30 (UX review, rubric-22): reversed. The queued message was
    // sent the moment the turn stopped; a stop now leaves it with the user.
    "Esc Esc stops the running turn; a message queued behind it comes back to the composer, and Enter sends it",
    async () => {
      const tui = await spawnShell2(80, 24);
      try {
        await idle(tui);
        await send(tui, "fx stream");
        await expectScreen(tui, "tok · esc esc stop");
        await send(tui, "hello after");
        await expectScreen(tui, "(queued");
        tui.send(KEYS.esc);
        await expectScreen(tui, "press Esc again to stop");
        tui.send(KEYS.esc);
        const stopped = await expectScreen(tui, "stopped · your queued message is back in the composer");
        expect(stopped).toContain("› hello after");
        expect(stopped).not.toContain("(queued");
        expect(stopped).not.toContain("FIXTURE-REPLY");
        tui.send(KEYS.enter);
        const frame = await expectScreen(tui, "FIXTURE-REPLY (prior turns: 1)");
        expect(frame).toContain("› hello after");
        expect(frame).not.toContain("esc esc stop");
      } finally {
        await tui.kill();
      }
    },
    JOURNEY_MS,
  );

  it(
    "Ctrl+O opens the thought: its body is on screen only then",
    async () => {
      const tui = await spawnShell2(80, 24);
      try {
        await idle(tui);
        await send(tui, "fx think");
        const folded = await expectScreen(tui, "THOUGHT-TURN-DONE");
        expect(folded).toMatch(/∴ thought \d/);
        expect(folded).not.toContain("weighing-fixture-hypotheses");
        tui.send(CTRL_O);
        const open = await expectScreen(tui, "weighing-fixture-hypotheses");
        expect(open).toContain("detail on");
        tui.send(CTRL_O);
        await tui.waitFor("detail off");
        expect(tui.screen.dump()).not.toContain("weighing-fixture-hypotheses");
      } finally {
        await tui.kill();
      }
    },
    JOURNEY_MS,
  );

  it(
    "a rate-limited turn is a typed error row; the bridge is not blamed",
    async () => {
      const tui = await spawnShell2(80, 24);
      try {
        await idle(tui);
        await send(tui, "fx fail");
        const frame = await expectScreen(tui, "✗ Rate limit exceeded: 429 Too Many Requests");
        expect(frame).toContain("R4 and your session are fine");
        expect(frame).toContain("Looking at the picks first.");
        expect(frame).toContain("✓ file_read data/picks.csv · 40 lines");
        expect(rowsOf(frame)[0]).toMatch(/error$/);
        // The footer names a key this shell has, not the verb menu of a later lane.
        expect(rowsOf(frame)[23]).toMatch(/\^O detail · \? help$/);
        expect(frame).not.toContain("bridge down");
        expect(frame).not.toContain("bridge exited");
      } finally {
        await tui.kill();
      }
    },
    JOURNEY_MS,
  );

  it(
    "Ctrl+C clears the draft, then asks once more before it quits",
    async () => {
      const tui = await spawnShell2(80, 24);
      try {
        await idle(tui);
        tui.send("draft text");
        await expectScreen(tui, "› draft text");
        tui.send(CTRL_C);
        await expectScreen(tui, "› Message R4…");
        tui.send(CTRL_C);
        await expectScreen(tui, "press Ctrl+C again to quit");
      } finally {
        await tui.kill();
      }
    },
    JOURNEY_MS,
  );
});

// ── the dock (lane UX-S3) ────────────────────────────────────────────────────

/** The approval golden's sizes: the two mockup sizes and the wide tier. */
const DOCK_SIZES: ReadonlyArray<[number, number]> = [...SIZES, [160, 48]];
const CARD_KEYS = "1-3 or ↑↓ enter · Pg↑↓ card";
const TAB = "\t";

const wireDir = RUN ? mkdtempSync(join(tmpdir(), "shell2-dock-wire-")) : "";
afterAll(() => {
  if (wireDir) rmSync(wireDir, { recursive: true, force: true });
});
let wireSeq = 0;

interface Recorded {
  tui: TuiProcess;
  /** The approval and ask_user answers the console sent, in order. */
  answers: () => Record<string, unknown>[];
  /** Requests of one RPC method, in order, with their params. */
  requests: (method: string) => Record<string, unknown>[];
  /** Replies to requests of one RPC method, in order. */
  replies: (method: string) => Record<string, unknown>[];
  /** Legacy events of one type, as their `{event}` body. */
  events: (type: string) => Record<string, unknown>[];
  /** Both directions in arrival order for exact request/reply sequencing. */
  sequence: () => Array<{ dir: string; line: Record<string, unknown> }>;
}

/** shell2 on the fixture bridge, which records every wire line to a file. */
async function spawnRecorded(cols = 80, rows = 24, env: Record<string, string> = {}): Promise<Recorded> {
  wireSeq += 1;
  const file = join(wireDir, `wire-${wireSeq}.jsonl`);
  const tui = await spawnTui({ fixture: true, cols, rows, extraEnv: { R4_TUI_SHELL: "next", TZ: "UTC", ...env, R4_PTY_FIXTURE_RECORD: file } });
  return {
    tui,
    answers: () => answersIn(file),
    requests: (method) => requestsIn(file, method),
    replies: (method) => repliesIn(file, method),
    events: (type) => eventsIn(file, type),
    sequence: () => wireIn(file),
  };
}

function wireIn(file: string): Array<{ dir: string; line: Record<string, unknown> }> {
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .filter((raw) => raw.trim() !== "")
    .map((raw) => JSON.parse(raw) as { dir: string; line: Record<string, unknown> });
}

function answersIn(file: string): Record<string, unknown>[] {
  const sent = wireIn(file).filter((entry) => entry.dir === "in").map((entry) => entry.line);
  return sent.filter((line) => "approval_response" in line || "ask_user_response" in line);
}

function requestsIn(file: string, method: string): Record<string, unknown>[] {
  return wireIn(file).filter((entry) => entry.dir === "in" && entry.line.method === method).map((entry) => entry.line);
}

function repliesIn(file: string, method: string): Record<string, unknown>[] {
  const ids = new Set(requestsIn(file, method).map((line) => line.id));
  return wireIn(file).filter((entry) => entry.dir === "out" && ids.has(entry.line.id)).map((entry) => entry.line);
}

function eventsIn(file: string, type: string): Record<string, unknown>[] {
  return wireIn(file)
    .filter((entry) => entry.dir === "out" && (entry.line.event as Record<string, unknown> | undefined)?.type === type)
    .map((entry) => entry.line.event as Record<string, unknown>);
}

/** Poll a condition that should become false, so an old frame cannot pass. */
async function expectGone(tui: TuiProcess, text: string, timeoutMs = 5_000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  let frame = tui.screen.dump();
  while (frame.includes(text) && Date.now() <= deadline) {
    await tui.pump(100);
    frame = tui.screen.dump();
  }
  expect(frame).not.toContain(text);
  return frame;
}

const SHIFT_TAB = "\x1b[Z";

async function cycleMode(tui: TuiProcess, expected: string): Promise<string> {
  tui.send(SHIFT_TAB);
  return expectScreen(tui, expected);
}

/** A failed owner may be reloaded only as the explicitly fresh listed session. */
async function openFreshOwnerPlan(tui: TuiProcess): Promise<void> {
  tui.send(CTRL_K);
  await expectScreen(tui, "esc close");
  tui.send("session 1");
  await expectScreen(tui, "RECENT (1)");
  tui.send(KEYS.enter);
  await expectScreen(tui, "fx plan owner B");
  await expectScreen(tui, "Plan awaiting confirmation");
}

/** Autopilot is a standing grant (UX review 2026-12-30): its digit asks
 * once more, Enter there sends it. */
async function confirmAutopilot(tui: TuiProcess): Promise<void> {
  tui.send("4");
  await expectScreen(tui, "run on autopilot? enter confirms");
  tui.send(KEYS.enter);
}

/** `fx approve`: the turn asks before its shell command; the card has the keys. */
async function approvalCard(tui: TuiProcess): Promise<string> {
  await idle(tui);
  await send(tui, "fx approve");
  await expectScreen(tui, "echo fixture-approval-probe");
  return expectScreen(tui, CARD_KEYS);
}

d("shell2 mode and native plan journeys (fixture bridge)", () => {
  it(
    "Shift+Tab cycles through owner replies; autopilot notice outlives a toast without hiding the mode",
    async () => {
      const { tui, requests } = await spawnRecorded(120, 40);
      try {
        await idle(tui);
        await cycleMode(tui, "· plan ·");
        tui.send(SHIFT_TAB);
        const notice = "autopilot: tools run without asking · deleting your files still asks · shift+tab changes mode";
        await expectScreen(tui, notice);
        await expectScreen(tui, " · autopilot");
        await tui.pump(2_500);
        expect(tui.screen.dump()).toContain(notice);
        tui.send(KEYS.backspace);
        const cleared = await expectGone(tui, notice);
        expect(cleared).toContain("autopilot");
        await cycleMode(tui, "· chat ·");
        expect(requests("set_interaction_mode").map((line) => (line.params as Record<string, unknown>).mode)).toEqual([
          "plan",
          "autopilot",
          "chat",
        ]);
        expect(requests("send_message")).toEqual([]);
      } finally {
        await tui.kill();
      }
    },
    JOURNEY_MS,
  );

  it(
    "tmux and enhanced terminal backtab encodings each request plan exactly once",
    async () => {
      const cases = [
        ["tmux TERM/environment", { TERM: "screen-256color", TERM_PROGRAM: "tmux", TMUX: "fixture-not-a-server,1,0" }, "\x1b[Z"],
        ["xterm modified backtab", { TERM: "xterm-256color" }, "\x1b[1;2Z"],
        ["xterm modifyOtherKeys", { TERM: "xterm-256color" }, "\x1b[27;2;9~"],
        ["kitty CSI-u", { TERM: "xterm-256color" }, "\x1b[9;2u"],
      ] as const;
      for (const [label, env, bytes] of cases) {
        const { tui, requests } = await spawnRecorded(80, 24, env);
        try {
          await idle(tui);
          tui.send(bytes);
          await expectScreen(tui, "· plan ·");
          expect(requests("set_interaction_mode").map((line) => (line.params as Record<string, unknown>).mode), label).toEqual(["plan"]);
          expect(requests("send_message"), label).toEqual([]);
        } finally {
          await tui.kill();
        }
      }
    },
    JOURNEY_MS,
  );

  it(
    "native plan revises once, executes once in chat, and never sends a duplicate decision",
    async () => {
      const { tui, requests, replies } = await spawnRecorded(120, 40);
      try {
        await idle(tui);
        await cycleMode(tui, "· plan ·");
        await send(tui, "fx plan");
        await expectScreen(tui, "Plan awaiting confirmation");
        await expectScreen(tui, "keep planning — revise with the next message");
        // 2026-12-30 (UX review): keep planning is the second answer; the
        // first is `run it — ask before each tool`, autopilot is last.
        tui.send("2");
        await expectGone(tui, "Plan awaiting confirmation");
        expect(requests("confirm_plan").map((line) => (line.params as Record<string, unknown>).action)).toEqual(["keep_planning"]);

        await send(tui, "fx plan two");
        await expectScreen(tui, "Plan awaiting confirmation");
        await expectScreen(tui, "fx plan two");
        tui.send("1");
        tui.send("1");
        await expectScreen(tui, "Executing the fixture plan (execute_ask): step 1 done, step 2 done.");
        await expectGone(tui, "Plan awaiting confirmation");
        expect(requests("confirm_plan").map((line) => (line.params as Record<string, unknown>).action)).toEqual([
          "keep_planning",
          "execute_ask",
        ]);
        expect(replies("confirm_plan").map((line) => line.ok)).toEqual([true, true]);
        expect(requests("send_message").map((line) => (line.params as Record<string, unknown>).text)).toEqual(["fx plan", "fx plan two"]);
      } finally {
        await tui.kill();
      }
    },
    JOURNEY_MS,
  );

  it(
    "execute_auto answers once and releases a queued follow-up only after execution settles",
    async () => {
      const { tui, requests, replies } = await spawnRecorded(120, 40);
      try {
        await idle(tui);
        await cycleMode(tui, "· plan ·");
        await send(tui, "fx plan hold");
        await expectScreen(tui, "Plan awaiting confirmation");
        await confirmAutopilot(tui);
        tui.send(KEYS.enter);
        await expectScreen(tui, "1 running");
        await send(tui, "after accepted plan");
        await expectScreen(tui, "(queued");
        expect(requests("send_message").map((line) => (line.params as Record<string, unknown>).text)).toEqual(["fx plan hold"]);
        expect(requests("confirm_plan")).toHaveLength(1);

        await expectScreen(tui, "FIXTURE-REPLY (prior turns: 2)");
        const done = await expectGone(tui, "(queued");
        expect(done).toContain("autopilot");
        expect(requests("confirm_plan").map((line) => (line.params as Record<string, unknown>).action)).toEqual(["execute_auto"]);
        expect(replies("confirm_plan").map((line) => line.ok)).toEqual([true]);
        expect(requests("send_message").map((line) => (line.params as Record<string, unknown>).text)).toEqual([
          "fx plan hold",
          "after accepted plan",
        ]);
        expect(done).not.toContain("Plan awaiting confirmation");
      } finally {
        await tui.kill();
      }
    },
    JOURNEY_MS,
  );

  it(
    "before_turn conflict answers once, runs nothing, and cannot revive A before a fresh owner snapshot",
    async () => {
      const { tui, requests, replies, events } = await spawnRecorded(120, 40, LISTED);
      try {
        await idle(tui);
        await cycleMode(tui, "· plan ·");
        await send(tui, "fx plan fail before");
        await expectScreen(tui, "Plan awaiting confirmation");
        tui.send(KEYS.enter);
        tui.send(KEYS.enter);
        await expectScreen(tui, "a newer session revision exists");
        await expectGone(tui, "Plan awaiting confirmation");
        expect(requests("confirm_plan").map((line) => (line.params as Record<string, unknown>).action)).toEqual(["execute_ask"]);
        expect(replies("confirm_plan").map((line) => line.ok)).toEqual([false]);
        const error = replies("confirm_plan")[0]?.error as Record<string, unknown>;
        expect((error.data as Record<string, unknown>).stage).toBe("before_turn");
        expect(events("turn_opened")).toHaveLength(1);
        expect(events("tool_call")).toEqual([]);
        await tui.pump(250);
        expect(requests("send_message")).toHaveLength(1);

        await openFreshOwnerPlan(tui);
        expect(requests("confirm_plan")).toHaveLength(1);
        expect(requests("load_session").map((line) => (line.params as Record<string, unknown>).session_id)).toEqual(["fxsess01-0000-0000-0000-000000000000"]);
      } finally {
        await tui.kill();
      }
    },
    JOURNEY_MS,
  );

  it(
    "after_turn conflict preserves tool evidence and never retries before fresh owner B",
    async () => {
      const { tui, requests, replies, events } = await spawnRecorded(120, 40, LISTED);
      try {
        await idle(tui);
        await cycleMode(tui, "· plan ·");
        await send(tui, "fx plan fail after");
        await expectScreen(tui, "Plan awaiting confirmation");
        await confirmAutopilot(tui);
        tui.send(KEYS.enter);
        await expectScreen(tui, "PLAN-AFTER-TOOL-RAN");
        await expectScreen(tui, "another owner saved a newer session; do not send it again");
        await expectGone(tui, "Plan awaiting confirmation");
        expect(requests("confirm_plan").map((line) => (line.params as Record<string, unknown>).action)).toEqual(["execute_auto"]);
        expect(replies("confirm_plan").map((line) => line.ok)).toEqual([false]);
        const error = replies("confirm_plan")[0]?.error as Record<string, unknown>;
        expect((error.data as Record<string, unknown>).stage).toBe("after_turn");
        expect(events("turn_opened")).toHaveLength(2);
        expect(events("tool_call").map((line) => (line.data as Record<string, unknown>).tool_call_id)).toEqual(["call_plan_after"]);
        expect(events("tool_result").map((line) => line.message)).toEqual(["PLAN-AFTER-TOOL-RAN"]);
        await tui.pump(250);
        expect(requests("confirm_plan")).toHaveLength(1);

        await openFreshOwnerPlan(tui);
        expect(requests("confirm_plan")).toHaveLength(1);
        expect(requests("load_session").map((line) => (line.params as Record<string, unknown>).session_id)).toEqual(["fxsess01-0000-0000-0000-000000000000"]);
      } finally {
        await tui.kill();
      }
    },
    JOURNEY_MS,
  );
});

d("shell2 dock golden screens (fixture bridge)", () => {
  for (const [cols, rows] of DOCK_SIZES) {
    it(
      `an approval card at ${cols}x${rows} (mockup 80-C / 120-C)`,
      async () => {
        const tui = await spawnShell2(cols, rows);
        try {
          const lines = rowsOf(await approvalCard(tui));
          expect(lines).toHaveLength(rows);
          expect(lines[0]).toMatch(/1 needs you$/);
          // From 160 columns the Tasks dock (lane UX-S4) is a column beside
          // the composer (joined 2026-11-27); under 160 the row is the composer's alone.
          const composerRow = lines[rows - 2] ?? "";
          expect(cols < 160 ? composerRow : composerRow.slice(0, borderColumn(cols)).trimEnd()).toBe(" › Message R4…");
          if (cols >= 160) expect(composerRow.charAt(borderColumn(cols))).toBe("│");
          expect(lines[rows - 1]).toContain(`${CARD_KEYS} · esc reject`);
          expect(lines.join("\n")).toContain("▸ 1 Yes, once");
          checkGolden(`approval.${cols}x${rows}`, lines.join("\n"));
        } finally {
          await tui.kill();
        }
      },
      JOURNEY_MS,
    );
  }
});

d("shell2 dock journeys (fixture bridge)", () => {
  it(
    "approve once: the digit answers, the turn goes on, the composer types again",
    async () => {
      const { tui, answers } = await spawnRecorded();
      try {
        await approvalCard(tui);
        tui.send("1");
        await expectScreen(tui, "APPROVAL-TURN-END");
        expect(answers()).toEqual([{ approval_response: { id: "1", decision: "once" } }]);
        tui.send("after");
        const frame = await expectScreen(tui, "› after");
        expect(frame).not.toContain(CARD_KEYS);
      } finally {
        await tui.kill();
      }
    },
    JOURNEY_MS,
  );

  it(
    "approve always: the arrow moves the selection, Enter answers",
    async () => {
      const { tui, answers } = await spawnRecorded();
      try {
        await approvalCard(tui);
        tui.send(KEYS.down);
        await expectScreen(tui, "▸ 2 Yes, and do not ask again");
        tui.send(KEYS.enter);
        // 2026-12-30: a standing grant is asked for once more.
        await expectScreen(tui, "this session? enter confirms");
        expect(answers()).toEqual([]);
        tui.send(KEYS.enter);
        await expectScreen(tui, "APPROVAL-TURN-END");
        expect(answers()).toEqual([{ approval_response: { id: "1", decision: "always" } }]);
      } finally {
        await tui.kill();
      }
    },
    JOURNEY_MS,
  );

  it(
    "reject with a note: the reject goes out, the note is the next message",
    async () => {
      const { tui, answers } = await spawnRecorded();
      try {
        await approvalCard(tui);
        tui.send(KEYS.down);
        tui.send(KEYS.down);
        await expectScreen(tui, "▸ 3 No");
        tui.send(TAB);
        // 2026-12-30: the note names the answer Enter sends.
        await expectScreen(tui, "reject, with note ›");
        await expectScreen(tui, "enter reject");
        tui.send("use the venv");
        await expectScreen(tui, "use the venv▌");
        tui.send(KEYS.enter);
        await expectScreen(tui, "the tool call was rejected");
        // The note waited behind the turn and is sent when it ends.
        const frame = await expectScreen(tui, "FIXTURE-REPLY (prior turns: 1)");
        expect(frame).toContain("› use the venv");
        expect(answers()).toEqual([{ approval_response: { id: "1", decision: "reject" } }]);
      } finally {
        await tui.kill();
      }
    },
    JOURNEY_MS,
  );

  it(
    "answer a question: the digit sends the option's label",
    async () => {
      const { tui, answers } = await spawnRecorded();
      try {
        await idle(tui);
        await send(tui, "fx ask");
        await expectScreen(tui, "Which velocity model?");
        await expectScreen(tui, "1-2 or ↑↓ enter");
        tui.send("2");
        await expectScreen(tui, "ASK-TURN-END");
        expect(answers()).toEqual([{ ask_user_response: { id: "1", answer: "3-D local" } }]);
      } finally {
        await tui.kill();
      }
    },
    JOURNEY_MS,
  );
});

// ── semantic Thread objects (lane UX-S8, A.7.2a) ─────────────────────────────

async function expectFocus(tui: TuiProcess, text: string, timeoutMs = 8_000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  let frame = tui.screen.dump();
  while (Date.now() <= deadline) {
    if (rowsOf(frame).some((row) => row.startsWith("▌") && row.includes(text))) return frame;
    await tui.pump(100);
    frame = tui.screen.dump();
  }
  expect(rowsOf(frame).filter((row) => row.startsWith("▌")).join("\n")).toContain(text);
  return frame;
}

async function focusUntil(tui: TuiProcess, text: string, maxMoves = 10): Promise<void> {
  for (let move = 0; move < maxMoves; move += 1) {
    if (rowsOf(tui.screen.dump()).some((row) => row.startsWith("▌") && row.includes(text))) return;
    tui.send(KEYS.up);
    await tui.pump(120);
  }
  await expectFocus(tui, text);
}

function expectSize(frame: string, cols: number, rows: number): void {
  const lines = rowsOf(frame);
  expect(lines).toHaveLength(rows);
  expect(lines.every((line) => displayWidth(line) <= cols)).toBe(true);
}

d("shell2 Thread-object journeys (existing fixture events, A.7.2)", () => {
  for (const [cols, rows] of [[80, 24], [120, 40], [180, 50]] as const) {
    it(
      `tool focus survives appended events and disclosure levels at ${cols}x${rows}`,
      async () => {
        const { tui, requests } = await spawnRecorded(cols, rows);
        try {
          await idle(tui);
          await send(tui, "fx objects");
          await expectScreen(tui, "✓ list_dir data");
          tui.send(KEYS.tab);
          await expectFocus(tui, "file_read data/picks.csv");
          tui.send(KEYS.up);
          await expectFocus(tui, "list_dir data");
          await expectScreen(tui, "STREAM-TURN-DONE");
          expectSize(await expectFocus(tui, "list_dir data"), cols, rows);

          tui.send(KEYS.down);
          await expectFocus(tui, "file_read data/picks.csv");
          tui.send(KEYS.enter);
          expectSize(await expectScreen(tui, "station,phase,residual_s"), cols, rows);
          await expectFocus(tui, "file_read data/picks.csv");
          tui.send(KEYS.enter);
          await expectFocus(tui, "file_read data/picks.csv");
          tui.send(KEYS.end);
          expectSize(await expectScreen(tui, "ST39"), cols, rows);

          tui.send(KEYS.up);
          tui.send(KEYS.up);
          await expectFocus(tui, "file_read data/picks.csv");
          tui.send(KEYS.enter);
          await expectGone(tui, "station,phase,residual_s");
          tui.send(KEYS.tab);
          await expectGone(tui, "▌");
          tui.send("draft after objects");
          const draft = await expectScreen(tui, "draft after objects");
          expect(rowsOf(draft).some((line) => line.startsWith("▌"))).toBe(false);
          expect(requests("send_message").map((line) => (line.params as Record<string, unknown>).text)).toEqual(["fx objects"]);
        } finally {
          await tui.kill();
        }
      },
      JOURNEY_MS,
    );

    it(
      `a sub-agent Task opens its real child Thread and returns at ${cols}x${rows}`,
      async () => {
        const { tui, requests, answers } = await spawnRecorded(cols, rows);
        try {
          await idle(tui);
          await send(tui, "fx rich");
          await expectScreen(tui, "Run shell command");
          tui.send("1");
          await expectScreen(tui, "Which velocity model?");
          tui.send("1");
          await expectScreen(tui, "RICH-TURN-DONE");
          tui.send(KEYS.tab);
          await expectFocus(tui, "");
          await focusUntil(tui, "check the fit residuals");
          tui.send(cols === 120 ? KEYS.right : KEYS.enter);
          await expectScreen(tui, "read-only child · esc back");
          expectSize(await expectScreen(tui, "fit_out/residuals.csv"), cols, rows);
          tui.send(CTRL_O);
          await expectScreen(tui, "station,residual_s");
          expect(requests("inspect_subagent").map((line) => line.params)).toEqual([
            { session_id: "fx-child-0001", after_id: 0, limit: 200 },
          ]);
          expect(requests("load_session")).toEqual([]);
          tui.send(KEYS.left);
          await expectGone(tui, "read-only child · esc back");
          tui.send("back in parent");
          await expectScreen(tui, "back in parent");
          expect(requests("send_message").map((line) => (line.params as Record<string, unknown>).text)).toEqual(["fx rich"]);
          expect(answers()).toEqual([
            { approval_response: { id: "1", decision: "once" } },
            { ask_user_response: { id: "1", answer: "1-D ak135" } },
          ]);
        } finally {
          await tui.kill();
        }
      },
      JOURNEY_MS,
    );

    // 2026-12-25 (audit AGENT-1, AGENT-2): its facts and its raw events.
    it(
      `a sub-agent's details and raw events open from its menu at ${cols}x${rows}`,
      async () => {
        const { tui, requests } = await spawnRecorded(cols, rows);
        try {
          await idle(tui);
          await send(tui, "fx rich");
          await expectScreen(tui, "Run shell command");
          tui.send("1");
          await expectScreen(tui, "Which velocity model?");
          tui.send("1");
          await expectScreen(tui, "RICH-TURN-DONE");
          tui.send(KEYS.tab);
          await expectFocus(tui, "");
          await focusUntil(tui, "check the fit residuals");
          tui.send(".");
          await expectScreen(tui, "raw events");
          tui.send("d");
          expectSize(await expectScreen(tui, "You are a sub-agent."), cols, rows);
          expect(tui.screen.dump()).toContain("not recorded");
          tui.send(".");
          await expectScreen(tui, "open its thread");
          tui.send("v");
          await expectScreen(tui, "events 1–5 of 5");
          tui.send(KEYS.down);
          tui.send(KEYS.enter);
          expectSize(await expectScreen(tui, "enter fold"), cols, rows);
          expect(tui.screen.dump()).toContain('"arguments"');
          tui.send(KEYS.esc);
          await expectScreen(tui, "System prompt");
          tui.send(KEYS.esc);
          await expectGone(tui, "System prompt");
          expect(requests("inspect_subagent").map((line) => line.params)).toEqual([
            { session_id: "fx-child-0001", after_id: 0, limit: 1 },
            { session_id: "fx-child-0001", after_id: 0, limit: 100 },
          ]);
        } finally {
          await tui.kill();
        }
      },
      JOURNEY_MS,
    );

    it(
      `a semantic Ask opens before answering and answers once at ${cols}x${rows}`,
      async () => {
        const { tui, answers, requests } = await spawnRecorded(cols, rows);
        try {
          await idle(tui);
          await send(tui, "fx ask");
          await expectScreen(tui, "Which velocity model?");
          tui.send(CTRL_G);
          await expectScreen(tui, "^G to answer");
          expect(answers()).toEqual([]);
          tui.send(KEYS.tab);
          await expectFocus(tui, "Which velocity model?");
          tui.send(KEYS.enter);
          expectSize(await expectScreen(tui, "1-D ak135"), cols, rows);
          expect(answers()).toEqual([]);
          tui.send("1");
          await expectScreen(tui, "ASK-TURN-END");
          expect(answers()).toEqual([{ ask_user_response: { id: "1", answer: "1-D ak135" } }]);
          tui.send("after ask object");
          await expectScreen(tui, "after ask object");
          expect(requests("send_message").map((line) => (line.params as Record<string, unknown>).text)).toEqual(["fx ask"]);
        } finally {
          await tui.kill();
        }
      },
      JOURNEY_MS,
    );

    it(
      `a citation Artifact opens its exact passage and placement at ${cols}x${rows}`,
      async () => {
        const { tui, requests, replies } = await spawnRecorded(cols, rows);
        try {
          await idle(tui);
          await send(tui, "fx rich");
          await expectScreen(tui, "Run shell command");
          tui.send("1");
          await expectScreen(tui, "Which velocity model?");
          tui.send("1");
          await expectScreen(tui, "ak135 travel-time tables");
          expect(requests("citation.open")).toEqual([]);
          tui.send(KEYS.tab);
          await focusUntil(tui, "ak135 travel-time tables");
          tui.send(KEYS.enter);
          const passage = await expectScreen(tui, "AK135-CITATION-BODY");
          expectSize(passage, cols, rows);
          expect(passage).toContain("source fx-source-ak135");
          if (cols === 80) expect(passage).toContain("chunks 4, 5");
          const marker = rowsOf(passage).find((row) => row.includes("AK135-CITATION-BODY"));
          // 2026-12-24: a viewer has a column of its own width (`viewerCols`),
          // wider than the Tasks column; Tasks above it is drawn at that width.
          const border = cols < 120 ? marker?.indexOf("│") : marker?.indexOf("│", viewerBorder(cols));
          expect(border ?? -1).toBe(cols < 120 ? -1 : viewerBorder(cols));
          if (cols === 180) {
            const rows = rowsOf(passage);
            const tasksRow = rows.findIndex((row) => row.slice(viewerBorder(cols)).startsWith("│ Tasks"));
            expect(tasksRow).toBeGreaterThanOrEqual(0);
            expect(rows.findIndex((row) => row.includes("AK135-CITATION-BODY"))).toBeGreaterThan(tasksRow);
          }
          if (cols < 120) expect(rowsOf(passage)[rows - 2]).toBe("   read-only");
          expect(passage).toContain("esc close");
          expect(requests("citation.open").map((line) => line.params)).toEqual([{ sid: "S1" }]);
          expect(replies("citation.open").map((line) => line.result)).toEqual([
            {
              sid: "S1",
              title: "ak135 travel-time tables",
              artifact_id: "fx-artifact-ak135",
              source_id: "fx-source-ak135",
              text: "AK135-CITATION-BODY\nThe ak135 model supplies the reference travel times.\n",
              window: 1,
              chunks: [4, 5],
            },
          ]);

          tui.send(KEYS.esc);
          await expectGone(tui, "AK135-CITATION-BODY");
          await expectScreen(tui, "ak135 travel-time tables");
          tui.send("after citation viewer");
          const draft = await expectScreen(tui, "after citation viewer");
          expect(rowsOf(draft).some((line) => line.startsWith("▌"))).toBe(false);
          expect(requests("citation.open")).toHaveLength(1);
          expect(requests("send_message").map((line) => (line.params as Record<string, unknown>).text)).toEqual(["fx rich"]);
        } finally {
          await tui.kill();
        }
      },
      JOURNEY_MS,
    );
  }
});

// ── lane UX-S4: Tasks (plan section 2.2, mockups [80-D], [120-D]) ──────────

const CTRL_T = "\x14";
/** The fixture's team-up (fixture-bridge/work.ts), listed with R4_PTY_FIXTURE_RICH=1. */
const TEAM_NAME = "fx-residual-team";
/** Its row: the kind word is left out in a drawer, the name is cut on a page. */
const TEAM_ROW = "fx-residual";

/** The PTY sizes of the three placements: page, drawer, dock. */
const TASK_SIZES: ReadonlyArray<[number, number]> = [
  [80, 24],
  [120, 40],
  [180, 50],
];

function spawnRich(cols: number, rows: number): Promise<TuiProcess> {
  return spawnTui({ fixture: true, cols, rows, extraEnv: { R4_TUI_SHELL: "next", TZ: "UTC", R4_PTY_FIXTURE_RICH: "1" } });
}

/** Tasks on screen once the first task poll folded the fixture's team-up:
 * Ctrl+T under 160 columns, the dock by itself from 160. */
async function tasksShown(tui: TuiProcess, cols: number): Promise<string> {
  await idle(tui);
  if (cols < 160) tui.send(CTRL_T);
  return expectScreen(tui, TEAM_ROW, 20_000);
}

/** The column of the drawer's or the dock's border. */
function borderColumn(cols: number): number {
  return cols - (cols < 160 ? 40 : 44);
}

/** Where a viewer's column starts (`viewers/placement.ts`). */
function viewerBorder(cols: number): number {
  return cols - viewerCols(cols);
}

async function waitCount<T>(tui: TuiProcess, read: () => T[], count: number, timeoutMs = 15_000): Promise<T[]> {
  const deadline = Date.now() + timeoutMs;
  let found = read();
  while (found.length < count && Date.now() <= deadline) {
    await tui.pump(100);
    found = read();
  }
  expect(found.length).toBeGreaterThanOrEqual(count);
  return found;
}

function replyIndex(sequence: Array<{ dir: string; line: Record<string, unknown> }>, id: unknown): number {
  return sequence.findIndex((entry) => entry.dir === "out" && entry.line.id === id);
}

d("shell2 cold-start inventory journey (A.7.2a)", () => {
  it(
    "both 50-row pages publish before details, B rejects late A, and a later terminal page retires B",
    async () => {
      const { tui, requests, replies, sequence } = await spawnRecorded(80, 24, {
        R4_PTY_FIXTURE_INVENTORY: "1",
        R4_PTY_FIXTURE_PAGES: "1",
      });
      try {
        await idle(tui);
        tui.send(CTRL_T);
        const initial = await expectScreen(tui, "alpha_durable_fit");
        expect(initial).toContain("fx-alpha-residuals");
        expect(initial).toContain("alpha-fit");
        expect(initial).toContain("fx-alpha-job");
        expect(initial).toContain("RUNNING (1)");
        expect(initial).toContain("DONE (198)");
        const workPages = await waitCount(tui, () => requests("workflow.executions.list"), 2);
        const jobPages = await waitCount(tui, () => requests("jobs.durable.list"), 2);
        expect(workPages.map((line) => line.params)).toEqual([{ limit: 50 }, { limit: 50, cursor: "fx-alpha-workflows-2" }]);
        expect(jobPages.map((line) => line.params)).toEqual([{ limit: 50 }, { limit: 50, cursor: "fx-alpha-jobs-2" }]);
        expect(replies("workflow.executions.list")[0]).toMatchObject({ result: { count: 50, next_cursor: "fx-alpha-workflows-2" } });
        expect(replies("jobs.durable.list")[0]).toMatchObject({ result: { total: 50, next_cursor: "fx-alpha-jobs-2" } });
        const durablePage = replies("jobs.durable.list")[0]?.result as { jobs: Record<string, unknown>[] };
        expect(durablePage.jobs[0]).toMatchObject({
          created_at: "2025-10-20T00:00:00.000Z",
          updated_at: "2025-10-20T00:00:01.000Z",
          last_state_change_at: "2025-10-20T00:00:01.000Z",
        });
        const alphaRuns = (replies("workflow.executions.list")[0]?.result as { executions: Record<string, unknown>[] }).executions;
        expect(alphaRuns[0]).toMatchObject({ submitted_at: 1_760_000_100, steps_done: 0 });
        const all = sequence();
        expect(replyIndex(all, jobPages[1]?.id)).toBeLessThan(replyIndex(all, requests("workflow.detail")[0]?.id));
        expect(replyIndex(all, jobPages[1]?.id)).toBeLessThan(replyIndex(all, requests("get_job")[0]?.id));
        expect(replies("workflow.detail")[0]).toMatchObject({ result: { execution: { progress: 0.5, steps: [{ name: "alpha-fit" }, { name: "alpha-report" }] } } });
        expect(replies("get_job")[0]).toMatchObject({ result: { job: { job_id: "fx-alpha-job", attempts: [{ attempt_no: 1, status: "running", started_at: "2025-10-20T00:00:02Z" }] } } });

        await waitCount(tui, () => requests("workflow.executions.list"), 4);
        const heldId = requests("workflow.executions.list")[3]?.id;
        expect(replies("workflow.executions.list").some((line) => line.id === heldId)).toBe(false);
        tui.send(KEYS.esc);
        await expectGone(tui, "type to filter");
        await send(tui, "/projects");
        await expectScreen(tui, "esc close");
        tui.send("fixture-beta");
        await expectScreen(tui, "PROJECTS (1)");
        tui.send(KEYS.enter);
        await waitCount(tui, () => replies("load_session"), 1);
        const loadId = requests("load_session")[0]?.id;
        expect(sequence().find((entry) => entry.dir === "out" && entry.line.id === loadId)).toMatchObject({
          line: { result: { config: { project_id: "fixture-beta" } } },
        });

        await send(tui, "/settings");
        await expectScreen(tui, "Settings");
        await waitCount(tui, () => replies("workflow.executions.list").filter((line) => line.id === heldId), 1);
        expect(replyIndex(sequence(), loadId)).toBeLessThan(replyIndex(sequence(), heldId));
        tui.send(KEYS.esc);
        await expectGone(tui, "Settings");
        tui.send(CTRL_T);
        const beta = await expectScreen(tui, "beta_durable_fit");
        expect(beta).toContain("beta-fit");
        expect(beta).toContain("fx-beta-job");
        expect(beta).not.toContain("fx-alpha-residuals");
        expect(beta).not.toContain("fx-alpha-job");
        expect(requests("workflow.detail").map((line) => line.id)).toHaveLength(2);
        expect(requests("get_job").map((line) => line.id)).toHaveLength(2);

        await expectScreen(tui, "no longer listed by the server", 20_000);
        const retired = tui.screen.dump();
        expect(retired).not.toContain("fx-alpha-residuals");
        expect(requests("workflow.detail")).toHaveLength(2);
        expect(requests("get_job")).toHaveLength(2);
      } finally {
        await tui.kill();
      }
    },
    90_000,
  );
});

d("shell2 Tasks golden screens (fixture bridge, background work)", () => {
  for (const [cols, rows] of TASK_SIZES) {
    it(
      `background work at ${cols}x${rows}`,
      async () => {
        const tui = await spawnRich(cols, rows);
        try {
          const lines = rowsOf(await tasksShown(tui, cols));
          expect(lines).toHaveLength(rows);
          // Under 120 columns Tasks is a page, so a pane: its crumb in the header.
          expect(lines[0]).toMatch(cols < 120 ? /^ › Tasks/u : /^ fixture session/u);
          expect(lines[0]).not.toMatch(/\bidle$/u);
          expect(lines[0]).toMatch(/[1-9]\d* running/u);
          const side = cols < 120 ? lines[rows - 2] : lines[1]?.charAt(borderColumn(cols));
          expect(side).toBe(cols < 120 ? " › type to filter" : "│");
          // The focused row's detail names when the Task started: a wall-clock
          // time (2026-12-25), masked so the golden does not depend on the hour.
          checkGolden(`tasks.${cols}x${rows}`, lines.join("\n").replace(/\b\d\d:\d\d\b/gu, "hh:mm"));
        } finally {
          await tui.kill();
        }
      },
      JOURNEY_MS,
    );
  }
});

d("shell2 Tasks journeys (fixture bridge)", () => {
  it(
    // 2026-12-25 (parity wave, teams TEAM-1): Enter on a team-up opened its
    // child Thread, which nothing fills; it opens the Team viewer.
    "open a team-up and return: Enter shows the Team viewer, Esc goes back to the list",
    async () => {
      const tui = await spawnRich(120, 40);
      try {
        await tasksShown(tui, 120);
        tui.send(KEYS.enter);
        const inside = await expectScreen(tui, "roles (4)");
        expect(inside).toContain(`${TEAM_NAME} · created · iter 0/3`);
        expect(inside).toContain("task: plan the residual study");
        expect(inside).not.toContain("read-only child");
        expect(rowsOf(inside)[39]).toMatch(/\. actions · enter wide · esc back · f1 help$/u);
        tui.send(KEYS.esc);
        const back = await expectGone(tui, "roles (4)");
        expect(back).toContain("Message R4…");
        // 2026-12-25: back to the Tasks list it was opened from, on its row.
        expect(rowsOf(back).find((row) => row.includes("▌"))).toContain(TEAM_NAME.slice(0, 12));
        expect(rowsOf(back)[0]).not.toContain(TEAM_NAME);
      } finally {
        await tui.kill();
      }
    },
    JOURNEY_MS,
  );

  it(
    "answer an Ask from the Tasks list: a digit on the Needs you row",
    async () => {
      const tui = await spawnShell2(80, 24);
      try {
        await idle(tui);
        await send(tui, "fx approve");
        await expectScreen(tui, "echo fixture-approval-probe");
        tui.send(CTRL_T);
        await expectScreen(tui, "NEEDS YOU (1)");
        tui.send("1");
        const empty = await expectScreen(tui, "no tasks");
        expect(rowsOf(empty)[23]).toMatch(/esc close · f1 help$/u);
        expect(empty).not.toContain("enter open");
        expect(empty).not.toContain(". actions");
        // The page covers the Thread: Esc closes it, and the turn went on.
        tui.send(KEYS.esc);
        const frame = await expectScreen(tui, "APPROVAL-TURN-END");
        expect(frame).not.toContain("NEEDS YOU");
      } finally {
        await tui.kill();
      }
    },
    JOURNEY_MS,
  );

  it(
    "the verb menu: `.` lists the team-up's verbs, a stop asks first, Esc closes the list",
    async () => {
      const tui = await spawnRich(80, 24);
      try {
        await tasksShown(tui, 80);
        tui.send(".");
        const menu = await expectScreen(tui, ` . ${TEAM_NAME}`);
        // 2026-12-25: what reads comes first; stop is never preselected.
        expect(menu).toMatch(/▸ l logs/u);
        expect(menu).toMatch(/ {3}s stop/u);
        tui.send("s");
        await expectScreen(tui, " . stop this team-up?");
        tui.send("s");
        // The fixture bridge has no teamup.cancel: the toast says the RPC failed.
        await expectScreen(tui, "teamup.cancel");
        tui.send(KEYS.esc);
        await expectScreen(tui, "Message R4…");
      } finally {
        await tui.kill();
      }
    },
    JOURNEY_MS,
  );
});

// ── the dock and Tasks together (the join of UX-S3 and UX-S4) ───────────────

d("shell2 dock and Tasks journeys (fixture bridge)", () => {
  it(
    "Ctrl+G from the Tasks page closes it and the dock's card takes the keys; a digit answers there",
    async () => {
      const { tui, answers } = await spawnRecorded();
      try {
        await approvalCard(tui);
        // Ctrl+G on the card cycles the dock: the one Ask gives the keys back.
        tui.send(CTRL_G);
        await expectScreen(tui, "^G to answer");
        tui.send(CTRL_T);
        await expectScreen(tui, "NEEDS YOU (1)");
        // From the list, Ctrl+G opens the oldest Ask's card in the dock.
        tui.send(CTRL_G);
        const card = await expectScreen(tui, CARD_KEYS);
        expect(card).not.toContain("NEEDS YOU");
        tui.send("1");
        await expectScreen(tui, "APPROVAL-TURN-END");
        expect(answers()).toEqual([{ approval_response: { id: "1", decision: "once" } }]);
      } finally {
        await tui.kill();
      }
    },
    JOURNEY_MS,
  );
});

/** Lane UX-S6a: the pages read canned rows (fixture-bridge/pages.ts). */
const PAGES_ENV = { R4_PTY_FIXTURE_PAGES: "1" };
const ACCESSIBILITY_INVOCATIONS = [
  "r4 console --plain",
  "NO_COLOR=1 r4 console --shell next",
  "r4 console --shell next --reduced-motion",
  "/theme high-contrast",
] as const;

/** Type a page verb; the page answers in place of the Thread. */
async function openPage(tui: TuiProcess, verb: string, shown: string): Promise<string> {
  await send(tui, verb);
  return expectScreen(tui, shown);
}

/** Esc, then wait for the Thread (its header names the session; the
 * composer row stays on screen, unfocused, under a page). */
async function closePage(tui: TuiProcess): Promise<void> {
  tui.send(KEYS.esc);
  await expectScreen(tui, "fixture session");
}

d("shell2 pages (fixture bridge, lane UX-S6a)", () => {
  for (const [cols, rows] of SIZES) {
    it(
      // 2026-12-24 (parity wave, lane pages; IC-15, IC-18): Enter on Mode opens the mode page (it was a toast), and the
      // accessibility group has six rows (ASCII and the mouse switch had none). The goldens of this journey move.
      `/settings at ${cols}x${rows}: every accessibility invocation is visible; Enter on Mode opens the mode page`,
      async () => {
        const tui = await spawnShell2(cols, rows, PAGES_ENV);
        try {
          await idle(tui);
          const frame = await openPage(tui, "/settings", "Local sandbox");
          const lines = rowsOf(frame);
          expect(lines).toHaveLength(rows);
          expect(lines[0]).toMatch(/› Settings$/u);
          expect(frame).toMatch(/Model\s+fixture-model/u);
          for (const invocation of ACCESSIBILITY_INVOCATIONS) expect(frame).toContain(invocation);
          expect(frame).toContain("THIS SESSION (6)");
          expect(frame).toContain("ACCESSIBILITY (6)");
          // The page's own filter row stands in the composer's place; the
          // footer names the page's keys, then the help key that works here.
          expect(lines[rows - 2]).toBe(" › type to filter");
          expect(lines[rows - 1]).toMatch(/enter open · f5 reload · esc close · f1 help$/u);
          checkGolden(`pages-settings.${cols}x${rows}`, frame);
          tui.send(KEYS.down);
          tui.send(KEYS.enter);
          await expectScreen(tui, "What each mode runs without asking");
          tui.send(KEYS.esc);
          await expectScreen(tui, "THIS SESSION (6)");
          await closePage(tui);
        } finally {
          await tui.kill();
        }
      },
      JOURNEY_MS,
    );
  }

  it(
    "/library lists every group; typing filters it and never reaches the composer",
    async () => {
      const tui = await spawnShell2(80, 24, PAGES_ENV);
      try {
        await idle(tui);
        const frame = await openPage(tui, "/library", "MCP SERVERS (1)");
        // 2026-12-30: the workflows have their own page (`/workflow`).
        expect(frame).not.toContain("fit-residuals");
        expect(frame).toContain("SKILLS (1)");
        checkGolden("pages-library.80x24", frame);
        tui.send("docs");
        const filtered = await expectScreen(tui, "› docs");
        expect(filtered).toContain("docs-search");
        expect(filtered).not.toContain("SKILLS (1)");
        // Esc clears the filter, then (a separate key) closes the page.
        tui.send(KEYS.esc);
        await expectScreen(tui, "SKILLS (1)");
        await closePage(tui);
      } finally {
        await tui.kill();
      }
    },
    JOURNEY_MS,
  );

  // 2026-12-30: `/workflow` opened Tasks, and the list stood in the Library
  // that `/skills` and `/mcp` open.
  it(
    "/workflow lists the workflows on a page of their own; typing filters it",
    async () => {
      const tui = await spawnShell2(80, 24, PAGES_ENV);
      try {
        await idle(tui);
        const frame = await openPage(tui, "/workflow", "YOURS (2)");
        expect(frame).toContain("› Workflows");
        expect(frame).not.toContain("SKILLS");
        tui.send("video");
        const filtered = await expectScreen(tui, "YOURS (1)");
        expect(filtered).toContain("video-track");
        expect(filtered).not.toContain("fit-residuals");
        tui.send(KEYS.esc);
        await expectScreen(tui, "YOURS (2)");
        await closePage(tui);
      } finally {
        await tui.kill();
      }
    },
    JOURNEY_MS,
  );

  // 2026-12-25 (audits WJ-12, WJ-16): the code and the export of a workflow.
  // 2026-12-30: `c` lists the files (they were behind `.` only).
  it(
    "/workflow, a workflow, c: its code file by file; `.`: the export with its path",
    async () => {
      const tui = await spawnShell2(80, 24, PAGES_ENV);
      try {
        await idle(tui);
        await openPage(tui, "/workflow", "YOURS (2)");
        tui.send(KEYS.enter);
        await expectScreen(tui, "r run · . actions · esc back");
        tui.send("c");
        // 2026-12-30: the wait is for a text only the file list has. The
        // definition page names `steps/big.py` too, and at 80x24 that row
        // is on screen since "how to run" is a row shorter (`/run <name>`).
        const files = await expectScreen(tui, "first 2 lines · 80.0K");
        expect(files).toContain("steps/big.py");
        expect(files).toContain("more files");
        tui.send(KEYS.enter);
        await expectScreen(tui, "2 print('fixture fit done')");
        tui.send(KEYS.esc);
        await expectScreen(tui, "first 2 lines · 80.0K");
        tui.send(KEYS.esc);
        await expectScreen(tui, "r run · . actions · esc back");
        tui.send(".");
        await expectScreen(tui, "key r");
        tui.send(KEYS.down);
        tui.send(KEYS.down);
        tui.send(KEYS.enter);
        await expectScreen(tui, "/fixture/fit-residuals_1.2.0.zip");
      } finally {
        await tui.kill();
      }
    },
    JOURNEY_MS,
  );

  it(
    "/run: pick a workflow, a missing required value is named, Enter starts the run",
    async () => {
      const tui = await spawnShell2(80, 24, PAGES_ENV);
      try {
        await idle(tui);
        await openPage(tui, "/run", "YOURS (2)");
        tui.send("fit");
        await expectScreen(tui, "YOURS (1)");
        tui.send(KEYS.enter);
        const form = await expectScreen(tui, "picks*");
        expect(form).toContain("<string>");
        expect(form).toMatch(/order\s+1/u);
        tui.send(KEYS.enter);
        await expectScreen(tui, "picks is required");
        tui.send("data.csv");
        tui.send(KEYS.enter);
        // 2026-12-30 (UX review rubric-05): Enter shows what would start; Enter there starts it.
        await expectScreen(tui, "Start fit-residuals @1.2.0?");
        tui.send(KEYS.enter);
        await expectScreen(tui, "started fit-residuals · wf-fixture-01 · submitted");
      } finally {
        await tui.kill();
      }
    },
    JOURNEY_MS,
  );

  it(
    "/status and /log are documents of the fixture's replies",
    async () => {
      const tui = await spawnShell2(80, 24, PAGES_ENV);
      try {
        await idle(tui);
        const status = await openPage(tui, "/status", "› Status");
        await expectScreen(tui, "ready");
        expect(status).not.toContain("credential");
        await closePage(tui);
        await openPage(tui, "/log", "session started");
        const log = await expectScreen(tui, "no such file");
        expect(log).toMatch(/12:00:03\s+tool_call\s+file_read ok 1\.2s/u);
        await closePage(tui);
      } finally {
        await tui.kill();
      }
    },
    JOURNEY_MS,
  );
});

// ── plain mode (lane UX-S7) ─────────────────────────────────────────────────

/** Plain mode in the PTY with the bridge's lines recorded. */
async function spawnPlain(env: Record<string, string> = {}): Promise<Recorded> {
  wireSeq += 1;
  const file = join(wireDir, `wire-${wireSeq}.jsonl`);
  const extraEnv = { R4_TUI_SHELL: "next", R4_TUI_PLAIN: "1", R4_PTY_FIXTURE_RECORD: file, ...env };
  const tui = await spawnTui({ fixture: true, cols: 80, rows: 24, extraEnv });
  return {
    tui,
    answers: () => answersIn(file),
    requests: (method) => requestsIn(file, method),
    replies: (method) => repliesIn(file, method),
    events: (type) => eventsIn(file, type),
    sequence: () => wireIn(file),
  };
}

/** Plain mode draws no chrome (header, composer, footer) and never spins. */
function expectNoChrome(frame: string): void {
  expect(frame).not.toContain("Message R4…");
  expect(frame).not.toContain("? help");
  expect(frame).not.toMatch(SPINNER);
}

d("plain mode (fixture bridge, lane UX-S7)", () => {
  it(
    "a turn and an Ask as plain lines; a digit answers; /quit ends",
    async () => {
      const { tui, answers } = await spawnPlain();
      try {
        tui.send(`hello first${KEYS.enter}`);
        const first = await expectScreen(tui, "FIXTURE-REPLY (prior turns: 0)");
        // 2026-12-30 (rubric-18): the terminal echoed the typed line; its
        // ` › ` row is not printed a second time.
        expect(first).not.toMatch(/^ › hello first$/mu);
        expect(first.match(/hello first/gu)).toHaveLength(1);
        expectNoChrome(first);
        tui.send(`fx ask${KEYS.enter}`);
        const asking = await expectScreen(tui, "  type 1-2 and enter, or /reject");
        expect(asking).toMatch(/^\? Which velocity model\?$/mu);
        expect(asking).toMatch(/^ {2}1 1-D ak135$/mu);
        expect(asking).toMatch(/^ {2}2 3-D local$/mu);
        tui.send(`2${KEYS.enter}`);
        const done = await expectScreen(tui, "ASK-TURN-END");
        expectNoChrome(done);
        expect(answers()).toHaveLength(1);
        tui.send(`/quit${KEYS.enter}`);
      } finally {
        await tui.kill();
      }
    },
    JOURNEY_MS,
  );

  it(
    "NO_COLOR: the ASCII state set, and a /command is refused",
    async () => {
      const { tui } = await spawnPlain({ NO_COLOR: "1" });
      try {
        tui.send(`fx stream${KEYS.enter}`);
        const settled = await expectScreen(tui, "+ list_dir data", 30_000);
        expect(settled).toMatch(/^ {3}\+ list_dir data/mu);
        expect(settled).not.toContain("STREAM-TURN-DONE");
        const done = await expectScreen(tui, "STREAM-TURN-DONE", 30_000);
        // 2026-12-30 (rubric-18): the typed line is the terminal's echo,
        // not a second `> fx stream` row; the start is in the ASCII set too.
        expect(done).not.toContain("> fx stream");
        expect(done).toMatch(/^fixture-model - chat - signed in/mu);
        const milestones = [
          "fx stream",
          "- context: 3 passages",
          ": thought ",
          "I will look at the data files first.",
          "+ list_dir data",
          "+ file_read data/picks.csv",
          "STREAM-TURN-DONE",
        ];
        let from = 0;
        for (const milestone of milestones) {
          const at = done.indexOf(milestone, from);
          expect(at).toBeGreaterThanOrEqual(from);
          from = at + milestone.length;
          expect(done.indexOf(milestone, from)).toBe(-1);
        }
        // 2027-01-01 (UX review 2026-12-30, tui-next-rubric-19): the ASCII
        // turn-end mark is `L`, not the quote character.
        expect(done).toMatch(/^ {3}L \+ \d+(?:\.\d+)?s - 2 tools - /mu);
        expect(done.match(/^ {3}L \+ /gmu)).toHaveLength(1);
        expect(done).not.toContain("✓");
        tui.send(`/help${KEYS.enter}`);
        // 2026-12-30 (rubric-18): `/help` is answered; another command is
        // refused with the commands plain mode has.
        await expectScreen(tui, "type a message and press Enter to send it");
        tui.send(`/status${KEYS.enter}`);
        await expectScreen(tui, "- that command is not in plain mode. It has /help, /stop, /reject and /quit");
      } finally {
        await tui.kill();
      }
    },
    JOURNEY_MS,
  );
});
