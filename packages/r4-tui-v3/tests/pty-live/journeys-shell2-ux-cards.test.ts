/**
 * shell2 cards answer only by the keys they name, in a real PTY against
 * the fixture bridge (UX review 2026-12-30, findings tui-next rubric-01,
 * rubric-02, persona-02, persona-04; decision D1). The type-ahead guard
 * runs at its real length here (`R4_CARD_GUARD_MS=600`; the other journeys
 * inherit the test runner's 0), and every wire line is recorded: an answer
 * is proved by what went out, not by the screen.
 *
 * Fixture mode only: no backend, no `r4`, no model, a scratch HOME.
 *
 *   R4_PTY_LIVE=1 bun test tests/pty-live/journeys-shell2-ux-cards.test.ts
 */

import { afterAll, describe, expect, it } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KEYS, spawnTui, type TuiProcess } from "./driver";

const RUN = process.env.R4_PTY_LIVE === "1";
const JOURNEY_MS = 60_000;
const TAB = "\t";
const CTRL_G = "\x07";
const SHIFT_TAB = "\x1b[Z";
/** Longer than the guard: the card has been read. */
const READ_MS = 900;
/** Longer than a typing gap (`BURST_MS`): the next key is a choice. */
const DELIBERATE_MS = 600;
const CARD_KEYS = "1-3 or ↑↓ enter";
const CHOOSE_HINT = "answer with 1-3 or ↑↓ enter · tab note · esc reject · ^G leaves the card";

const wireDir = mkdtempSync(join(tmpdir(), "r4-pty-shell2-ux-cards-"));
let wireSeq = 0;
afterAll(() => rmSync(wireDir, { recursive: true, force: true }));

type Line = Record<string, unknown>;

interface Recorded {
  tui: TuiProcess;
  /** approval_response lines the console sent. */
  answers: () => Line[];
  /** The actions of the confirm_plan requests the console sent. */
  plans: () => unknown[];
  /** The texts of the send_message requests the console sent. */
  messages: () => unknown[];
}

function sentIn(file: string): Line[] {
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .filter((raw) => raw.trim() !== "")
    .map((raw) => JSON.parse(raw) as { dir: string; line: Line })
    .filter((entry) => entry.dir === "in")
    .map((entry) => entry.line);
}

const paramOf = (line: Line, name: string): unknown => (line.params as Line | undefined)?.[name];

async function spawnRecorded(cols = 80, rows = 24): Promise<Recorded> {
  wireSeq += 1;
  const file = join(wireDir, `wire-${wireSeq}.jsonl`);
  const extraEnv = { R4_TUI_SHELL: "next", TZ: "UTC", R4_CARD_GUARD_MS: "600", R4_PTY_FIXTURE_RECORD: file };
  const tui = await spawnTui({ fixture: true, cols, rows, extraEnv });
  return {
    tui,
    answers: () => sentIn(file).filter((line) => "approval_response" in line),
    plans: () => sentIn(file).filter((line) => line.method === "confirm_plan").map((line) => paramOf(line, "action")),
    messages: () => sentIn(file).filter((line) => line.method === "send_message").map((line) => paramOf(line, "text")),
  };
}

async function expectScreen(tui: TuiProcess, text: string, timeoutMs = 15_000): Promise<string> {
  const frame = await tui.waitFor(text, timeoutMs);
  expect(frame).toContain(text);
  return frame;
}

async function idle(tui: TuiProcess): Promise<void> {
  await expectScreen(tui, "fixture-model via local");
  await expectScreen(tui, "Message R4…");
}

async function send(tui: TuiProcess, text: string): Promise<void> {
  tui.send(text);
  await expectScreen(tui, `› ${text}`);
  tui.send(KEYS.enter);
}

/** `fx approve`, and the card has been on screen longer than the guard. */
async function approvalCard(tui: TuiProcess): Promise<void> {
  await idle(tui);
  await send(tui, "fx approve");
  await expectScreen(tui, "echo fixture-approval-probe");
  await expectScreen(tui, CARD_KEYS);
  await tui.pump(READ_MS);
}

/** `fx plan` in plan mode, and the card has been read. */
async function planCard(tui: TuiProcess): Promise<string> {
  await idle(tui);
  tui.send(SHIFT_TAB);
  await expectScreen(tui, "· plan ·");
  await send(tui, "fx plan");
  const card = await expectScreen(tui, "Plan awaiting confirmation");
  await tui.pump(READ_MS);
  return card;
}

const d = RUN ? describe : describe.skip;

d("shell2 approval card: only named keys answer (fixture bridge)", () => {
  for (const [cols, rows] of [
    [80, 24],
    [120, 40],
  ] as const) {
    it(
      `letters approve nothing, and a line names the keys that do at ${cols}x${rows}`,
      async () => {
        const { tui, answers } = await spawnRecorded(cols, rows);
        try {
          await approvalCard(tui);
          tui.send("abc");
          const hinted = await expectScreen(tui, CHOOSE_HINT);
          expect(hinted).toContain("▸ 1 Yes, once");
          for (const letter of ["y", "n", "h"]) {
            tui.send(letter);
            await tui.pump(200);
          }
          expect(await expectScreen(tui, "▸ 1 Yes, once")).not.toContain("APPROVAL-TURN-END");
          expect(answers()).toEqual([]);
          // The named key still answers. 2027-01-01: a digit at typing
          // speed after a letter is part of the sentence (`wait 1 minute`),
          // so the journey waits as a person choosing would.
          await tui.pump(DELIBERATE_MS);
          tui.send("1");
          await expectScreen(tui, "APPROVAL-TURN-END");
          expect(answers()).toEqual([{ approval_response: { id: "1", decision: "once" } }]);
        } finally {
          await tui.kill();
        }
      },
      JOURNEY_MS,
    );
  }

  it(
    "text typed as the card arrives lands in the composer and approves nothing",
    async () => {
      const { tui, answers } = await spawnRecorded();
      try {
        await idle(tui);
        await send(tui, "fx approve typeahead");
        // The verifier's sequence: typed on, 0.2 s after the send.
        await tui.pump(200);
        tui.send("wait, ");
        tui.send("also check the data");
        const frame = await expectScreen(tui, "› wait, also check the data");
        // The Ask did not take the keys: it is its one row.
        await expectScreen(tui, "^G to answer");
        await tui.pump(READ_MS);
        expect(answers()).toEqual([]);
        expect(frame).not.toContain("APPROVAL-TURN-END");
        // ^G opens the card on purpose: its keys answer at once.
        tui.send(CTRL_G);
        await expectScreen(tui, CARD_KEYS);
        tui.send("1");
        await expectScreen(tui, "APPROVAL-TURN-END");
        expect(answers()).toEqual([{ approval_response: { id: "1", decision: "once" } }]);
      } finally {
        await tui.kill();
      }
    },
    JOURNEY_MS,
  );

  it(
    "Enter as the card arrives approves nothing",
    async () => {
      const { tui, answers } = await spawnRecorded();
      try {
        await idle(tui);
        await send(tui, "fx approve");
        tui.send(KEYS.enter);
        await tui.pump(150);
        tui.send(KEYS.enter);
        await expectScreen(tui, CARD_KEYS);
        await tui.pump(READ_MS);
        expect(answers()).toEqual([]);
        expect(tui.screen.dump()).toContain("▸ 1 Yes, once");
      } finally {
        await tui.kill();
      }
    },
    JOURNEY_MS,
  );

  it(
    "always is asked once more; Esc there goes back and nothing is sent",
    async () => {
      const { tui, answers } = await spawnRecorded();
      try {
        await approvalCard(tui);
        tui.send("2");
        await expectScreen(tui, "Yes, and do not ask again for shell commands this session? enter confirms");
        await expectScreen(tui, "that tool then runs without asking · esc goes back");
        expect(answers()).toEqual([]);
        tui.send(KEYS.esc);
        await expectScreen(tui, "▸ 2 Yes, and do not ask again");
        expect(answers()).toEqual([]);
      } finally {
        await tui.kill();
      }
    },
    JOURNEY_MS,
  );

  // Finding persona-04: `note › not now` + Enter approved the command.
  it(
    "the note names its answer; Enter on an empty note approves nothing",
    async () => {
      const { tui, answers, messages } = await spawnRecorded();
      try {
        await approvalCard(tui);
        tui.send(TAB);
        await expectScreen(tui, "approve once, with note ›");
        await expectScreen(tui, "enter approves once and sends the note · esc back");
        await expectScreen(tui, "enter approve once · esc back");
        tui.send(KEYS.enter);
        await expectScreen(tui, "nothing sent: type the note first");
        expect(answers()).toEqual([]);
        // Back to the choices; a note on No rejects, whatever it says.
        tui.send(KEYS.esc);
        await expectScreen(tui, "▸ 1 Yes, once");
        tui.send(KEYS.down);
        tui.send(KEYS.down);
        await expectScreen(tui, "▸ 3 No");
        tui.send(TAB);
        await expectScreen(tui, "reject, with note ›");
        tui.send("not now");
        await expectScreen(tui, "not now▌");
        tui.send(KEYS.enter);
        await expectScreen(tui, "the tool call was rejected");
        await expectScreen(tui, "› not now");
        expect(answers()).toEqual([{ approval_response: { id: "1", decision: "reject" } }]);
        expect(messages()).toEqual(["fx approve", "not now"]);
      } finally {
        await tui.kill();
      }
    },
    JOURNEY_MS,
  );
});

/** Type `text`: in one write, or key by key with `gapMs` between keys. */
async function typeAt(tui: TuiProcess, text: string, gapMs: number): Promise<void> {
  if (gapMs === 0) return void tui.send(text);
  for (const char of text) {
    tui.send(char);
    await tui.pump(gapMs);
  }
}

// The verifier's finding of 2027-01-01 on b1eb606fa: `please wait` + Enter
// gave "you approved once" (the Enter answered the preselected row); Esc
// then Enter on a plan card left no line in the Thread.
d("shell2 cards: the Enter of a typed sentence is not an answer (fixture bridge)", () => {
  for (const [cols, rows] of [
    [80, 24],
    [120, 40],
  ] as const) {
    for (const [pace, gapMs, enterMs] of [
      ["in one burst", 0, 0],
      ["at 120 ms a key, Enter 300 ms later", 120, 300],
    ] as const) {
      it(
        `\`please wait\` + Enter 2 s after the card appeared approves nothing at ${cols}x${rows} (${pace})`,
        async () => {
          const { tui, answers, messages } = await spawnRecorded(cols, rows);
          try {
            await approvalCard(tui);
            await tui.pump(2_000 - READ_MS);
            await typeAt(tui, "please wait", gapMs);
            await tui.pump(enterMs);
            tui.send(KEYS.enter);
            const told = await expectScreen(tui, "that was not an answer");
            expect(told).toContain("1-3 or ↑↓ then enter");
            expect(told).toContain("the text was not kept");
            await tui.pump(800);
            const frame = tui.screen.dump();
            expect(frame).toContain("▸ 1 Yes, once");
            expect(frame).not.toContain("APPROVAL-TURN-END");
            expect(frame).not.toContain("you approved");
            expect(answers()).toEqual([]);
            expect(messages()).toEqual(["fx approve"]);
            // A digit inside a sentence is text too, and so is its Enter.
            await typeAt(tui, "wait 1 min", gapMs);
            tui.send(KEYS.enter);
            await tui.pump(800);
            expect(answers()).toEqual([]);
            // An explicit choice answers: an arrow, then Enter.
            tui.send(KEYS.down);
            await expectScreen(tui, "▸ 2 Yes, and do not ask again");
            tui.send(KEYS.up);
            await expectScreen(tui, "▸ 1 Yes, once");
            tui.send(KEYS.enter);
            await expectScreen(tui, "APPROVAL-TURN-END");
            expect(answers()).toEqual([{ approval_response: { id: "1", decision: "once" } }]);
          } finally {
            await tui.kill();
          }
        },
        JOURNEY_MS,
      );
    }

    it(
      `a letter on the standing grant's question: Enter then grants nothing at ${cols}x${rows}`,
      async () => {
        const { tui, answers } = await spawnRecorded(cols, rows);
        try {
          await approvalCard(tui);
          tui.send("2");
          await expectScreen(tui, "this session? enter confirms");
          await tui.pump(600);
          tui.send("hm no");
          tui.send(KEYS.enter);
          await expectScreen(tui, "that was not an answer");
          await tui.pump(800);
          expect(answers()).toEqual([]);
          expect(tui.screen.dump()).toContain("enter confirms");
          tui.send(KEYS.esc);
          await expectScreen(tui, "▸ 2 Yes, and do not ask again");
          expect(answers()).toEqual([]);
        } finally {
          await tui.kill();
        }
      },
      JOURNEY_MS,
    );

    it(
      `Esc then Enter keeps the plan without running it, and the Thread says so at ${cols}x${rows}`,
      async () => {
        const { tui, plans, messages } = await spawnRecorded(cols, rows);
        try {
          await planCard(tui);
          tui.send(KEYS.esc);
          await expectScreen(tui, "revise? enter confirms");
          tui.send(KEYS.enter);
          const kept = await expectScreen(tui, "plan not run: still planning · send a message to change the plan");
          expect(kept).not.toContain("Plan awaiting confirmation");
          expect(kept).not.toContain("Executing the fixture plan");
          expect(plans()).toEqual(["keep_planning"]);
          expect(messages()).toEqual(["fx plan"]);
          expect(kept).toContain("· plan ·");
        } finally {
          await tui.kill();
        }
      },
      JOURNEY_MS,
    );
  }
});

d("shell2 plan card: autopilot is never the answer by accident (fixture bridge)", () => {
  for (const [cols, rows] of [
    [80, 24],
    [120, 40],
  ] as const) {
    it(
      `opens on ask-before-each-tool, shows the plan, and Enter keeps manual approval at ${cols}x${rows}`,
      async () => {
        const { tui, plans } = await spawnRecorded(cols, rows);
        try {
          const card = await planCard(tui);
          const body = card.slice(card.indexOf("Plan awaiting confirmation"));
          // The card shows what is being approved: the plan, then the request.
          expect(body).toContain("Proposed plan: 1) read the data 2) fit the model.");
          expect(body).toContain("request: fx plan");
          expect(body).toContain("▸ 1 run it — ask before each tool");
          expect(body).toContain("4 run on autopilot — tools run without asking");
          expect(body).toContain("1-4 or ↑↓ enter");
          expect(body).toContain("esc revise");
          tui.send(KEYS.enter);
          await expectScreen(tui, "Executing the fixture plan (execute_ask)");
          expect(plans()).toEqual(["execute_ask"]);
          expect(tui.screen.dump()).not.toContain("tools run without asking");
        } finally {
          await tui.kill();
        }
      },
      JOURNEY_MS,
    );
  }

  it(
    "letters answer nothing; autopilot needs its digit and its own Enter",
    async () => {
      const { tui, plans } = await spawnRecorded();
      try {
        await planCard(tui);
        tui.send("nyax");
        await expectScreen(tui, "answer with 1-4 or ↑↓ enter · esc revise · ^G leaves the card");
        expect(plans()).toEqual([]);
        // 2027-01-01: not at typing speed after the letters (see above).
        await tui.pump(DELIBERATE_MS);
        tui.send("4");
        await expectScreen(tui, "run on autopilot? enter confirms");
        await expectScreen(tui, "tools then run without asking · esc goes back");
        await tui.pump(300);
        expect(plans()).toEqual([]);
        tui.send(KEYS.enter);
        await expectScreen(tui, "Executing the fixture plan (execute_auto)");
        expect(plans()).toEqual(["execute_auto"]);
      } finally {
        await tui.kill();
      }
    },
    JOURNEY_MS,
  );

  // Finding persona-02, the verifier's sequence.
  it(
    "Esc, `fx pla`, `n`, ` second try`, Enter confirms the revise and never accepts the plan",
    async () => {
      const { tui, plans, messages } = await spawnRecorded();
      try {
        await planCard(tui);
        tui.send(KEYS.esc);
        await expectScreen(tui, "revise? enter confirms");
        tui.send("fx pla");
        // Typed text is refused in the open, and the stage stays.
        await expectScreen(tui, "enter confirms · esc goes back · ^G leaves the card");
        tui.send("n");
        await tui.pump(300);
        expect(tui.screen.dump()).toContain("revise? enter confirms");
        expect(tui.screen.dump()).not.toContain("▸ 1");
        tui.send(" second try");
        await tui.pump(300);
        tui.send(KEYS.enter);
        await tui.pump(1_000);
        expect(plans()).toEqual(["keep_planning"]);
        expect(messages()).toEqual(["fx plan"]);
        expect(tui.screen.dump()).not.toContain("execute_auto");
      } finally {
        await tui.kill();
      }
    },
    JOURNEY_MS,
  );
});
