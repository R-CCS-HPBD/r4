/**
 * pty-live journeys for the classic console's cards (UX review 2026-12-30,
 * decision D1; findings tui-classic-rubric-01, -02, -03, -12, -13, -29).
 * The real dev TUI in a real PTY with the fixture bridge, at the two sizes
 * the review names: 80x24 and 120x40.
 *
 * What the review saw on the base, each pinned below:
 *  - 80x24: the plan card was one line with no keys; "also check the
 *    residuals" accepted the plan on its first letter, on autopilot;
 *  - "actually wait" at an approval card granted the tool for the session;
 *  - n / Esc on the plan card left no line in the transcript;
 *  - "y/Enter allow once" was offered for a command with rows never shown;
 *  - the record of an answer had no command, and an answered question no line.
 *
 * R4_PTY_LIVE=1 bun test tests/pty-live/journeys-ux-classic-cards.test.ts
 */

import { describe, it, expect } from "bun:test";
import { spawnTui, KEYS, type TuiProcess } from "./driver";

const RUN = process.env.R4_PTY_LIVE === "1";
const suite = RUN ? describe : describe.skip;
const JOURNEY_MS = 90_000;
const SIZES: Array<[number, number]> = [
  [80, 24],
  [120, 40],
];

async function boot(cols: number, rows: number): Promise<TuiProcess> {
  const tui = await spawnTui({ fixture: true, cols, rows });
  const first = await tui.waitFor("esc to skip", 20_000);
  if (first.includes("esc to skip")) tui.send(KEYS.esc);
  await tui.waitFor("F12 help", 20_000);
  // The bridge is up once the status bar names its model (the greeting
  // scrolls away at 24 rows).
  await tui.waitFor("fixture-model", 20_000);
  return tui;
}

async function expectScreen(tui: TuiProcess, text: string, timeoutMs = 10_000): Promise<string> {
  const frame = await tui.waitFor(text, timeoutMs);
  if (!frame.includes(text)) throw new Error(`"${text}" never rendered; last frame:\n${frame}`);
  return frame;
}

async function expectGone(tui: TuiProcess, text: string, timeoutMs = 10_000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  let frame = tui.screen.dump();
  while (frame.includes(text) && Date.now() < deadline) {
    await tui.pump(120);
    frame = tui.screen.dump();
  }
  if (frame.includes(text)) throw new Error(`"${text}" still rendered; last frame:\n${frame}`);
  return frame;
}

async function submit(tui: TuiProcess, text: string): Promise<void> {
  tui.send(text);
  await expectScreen(tui, text.replace(/^\//, ""), 5_000);
  await tui.pump(150);
  tui.send(KEYS.enter);
}

/** A person reads a card before answering (lib/card-guard: 600 ms). */
async function readCard(tui: TuiProcess): Promise<void> {
  await tui.pump(750);
}

const SHIFT_TAB = "\x1b[Z";

/** Type `text`: in one write, or key by key with `gapMs` between keys. */
async function typeAt(tui: TuiProcess, text: string, gapMs: number): Promise<void> {
  if (gapMs === 0) return void tui.send(text);
  for (const char of text) {
    tui.send(char);
    await tui.pump(gapMs);
  }
}

async function esc(tui: TuiProcess): Promise<void> {
  tui.send(KEYS.esc);
  await tui.pump(250);
}

async function journey(size: [number, number], name: string, steps: (tui: TuiProcess) => Promise<void>): Promise<void> {
  const tui = await boot(size[0], size[1]);
  try {
    await steps(tui);
  } finally {
    await tui.snap(`ux-classic-${name}-${size[0]}x${size[1]}`);
    await tui.kill();
  }
}

async function openPlanCard(tui: TuiProcess): Promise<string> {
  await submit(tui, "/mode plan");
  await expectScreen(tui, "mode:plan");
  await submit(tui, "fx plan");
  return expectScreen(tui, "Esc keeps planning");
}

suite("classic console cards (UX review 2026-12-30)", () => {
  for (const size of SIZES) {
    const at = `${size[0]}x${size[1]}`;

    it(`${at} plan card: every choice and key is on screen; typed text is not an answer`, async () => {
      await journey(size, "plan-typed", async (tui) => {
        const card = await openPlanCard(tui);
        expect(card).toContain("Plan awaiting confirmation");
        expect(card).toContain("> Run the plan, ask me before each tool");
        expect(card).toContain("Run the plan on autopilot: tools run without asking");
        expect(card).toContain("Edit my request");
        expect(card).toContain("Keep planning");
        expect(card).toContain("Enter confirms");
        // The plan's own text is on the card, not only the request.
        expect(card).toContain("1) read the data 2) fit the model");
        expect(card).toContain("Plan waiting: Enter confirms the marked row");
        await readCard(tui);

        tui.send("also check the residuals");
        const typed = await expectScreen(tui, "›also check the residuals");
        await tui.pump(600);
        const after = tui.screen.dump();
        expect(after).not.toContain("Executing the fixture plan");
        expect(after).toContain("mode:plan");
        expect(typed).toContain("Plan awaiting confirmation");

        // Esc clears the text first; the card stays. A second Esc keeps planning.
        await esc(tui);
        await expectGone(tui, "›also check the residuals");
        expect(tui.screen.dump()).toContain("Plan awaiting confirmation");
        await esc(tui);
        await expectGone(tui, "Plan awaiting confirmation");
        await expectScreen(tui, "plan not run: still planning");
      });
    }, JOURNEY_MS);

    it(`${at} plan card: Enter runs the narrowest choice and the transcript says which`, async () => {
      await journey(size, "plan-enter", async (tui) => {
        await openPlanCard(tui);
        await readCard(tui);
        tui.send(KEYS.enter);
        await expectScreen(tui, "Executing the fixture plan (execute_ask)");
        await expectScreen(tui, "mode:chat");
        const frame = tui.screen.dump();
        expect(frame).not.toContain("execute_auto");
        expect(frame.replace(/\s+/g, " ")).toContain("plan accepted: it runs now and asks before each tool");
      });
    }, JOURNEY_MS);

    it(`${at} approval card: "actually wait" grants nothing; a then Enter is the session grant`, async () => {
      await journey(size, "approval-typed", async (tui) => {
        await submit(tui, "fx approve");
        const card = await expectScreen(tui, "> [y] Allow once");
        expect(card).toContain("[a then Enter] Always");
        expect(card).toContain("[n] Reject with feedback");
        expect(card).toContain("[r/Esc] Reject");
        expect(card).toContain("Enter answers");
        await readCard(tui);

        tui.send("actually wait");
        // The hint quotes the kept text (fewer words on a narrow card).
        const kept = await expectScreen(tui, 'ept "actually wait"').catch(() => expectScreen(tui, 'text kept: "actually wait"'));
        // Review round 2: the option rows name the letter keys; the hint
        // names the way forward that keeps the text.
        expect(kept).toContain("\u2191/\u2193 then Enter answers");
        await tui.pump(600);
        expect(tui.screen.dump()).toContain("Tool approval required");
        expect(tui.screen.dump()).not.toContain("Tool ran.");
        expect(kept).toContain("> [y] Allow once");

        for (let i = 0; i < "actually wait".length; i += 1) tui.send(KEYS.backspace);
        await expectGone(tui, "actually wait");

        // Review round 1: a word whose second letter is an answer key
        // ("ay…" allowed the call, "and…" sent a rejection note, "are…"
        // rejected) is text as well, whole.
        for (const word of ["ay caramba", "and also", "are you sure"]) {
          await tui.pump(700);
          tui.send(word);
          await expectScreen(tui, `"${word}"`); // the hint quotes the kept text
          await tui.pump(500);
          const frame = tui.screen.dump();
          expect(frame).toContain("Tool approval required");
          expect(frame).toContain("> [y] Allow once");
          expect(frame).not.toContain("Tool ran.");
          expect(frame).not.toContain("Rejecting");
          for (let i = 0; i < word.length; i += 1) tui.send(KEYS.backspace);
          await expectGone(tui, word);
        }

        // Then grant deliberately: a marks, Enter confirms.
        await tui.pump(500);
        tui.send("a");
        await expectScreen(tui, "> [a then Enter] Always");
        await tui.pump(500);
        expect(tui.screen.dump()).not.toContain("Tool ran.");
        tui.send(KEYS.enter);
        const ran = await expectScreen(tui, "Tool ran.");
        // (At 80 columns the record wraps inside the command.)
        expect(ran).toContain("✓ approved for this session · shell_exec · $ echo fixture-approval-");
      });
    }, JOURNEY_MS);

    it(`${at} approval card: an arrow then Enter allows and the typed message stays in the composer`, async () => {
      // Review round 2: with text kept, the only keys that led on were Esc
      // (reject) or deleting the text; pasted text was dropped.
      await journey(size, "approval-keep-text", async (tui) => {
        await submit(tui, "fx approve");
        await expectScreen(tui, "> [y] Allow once");
        await readCard(tui);
        tui.send("also check");
        await expectScreen(tui, '"also check"');
        tui.send("\x1b[200~ the header\x1b[201~");
        await expectScreen(tui, "check the header");
        // Enter right after the text is still not an answer.
        tui.send(KEYS.enter);
        await tui.pump(600);
        expect(tui.screen.dump()).not.toContain("Tool ran.");
        tui.send(KEYS.down);
        await expectScreen(tui, "> [a then Enter] Always");
        await expectScreen(tui, "ALWAYS");
        tui.send(KEYS.up);
        const marked = await expectScreen(tui, "Enter allows once");
        expect(marked).toContain("> [y] Allow once");
        tui.send(KEYS.enter);
        const ran = await expectScreen(tui, "Tool ran.");
        expect(ran).toContain("\u2713 approved once");
        await expectScreen(tui, "also check the header");
      });
    }, JOURNEY_MS);

    it(`${at} approval card: a command with rows not shown yet is not allowed before it is read`, async () => {
      await journey(size, "approval-unread", async (tui) => {
        await submit(tui, "fx approve long");
        await expectScreen(tui, "Tool approval required");
        const card = await expectScreen(tui, "long-cmd-line-1");
        expect(card).not.toContain("long-cmd-line-18");
        expect(card).toMatch(/PgDn:? \d+ (more rows|of 18 rows not shown yet)/);
        await readCard(tui);
        // Review round 2: a double press does not allow either (the second
        // y came 100 ms after the rows it would allow were first shown).
        // 2027-01-01: the journey pressed `y`, and `y` again 100 ms later.
        // Two letters inside one letter window are text now (the start of
        // a sentence), so it waits for what the first `y` does (its window
        // ends, the rest of the command is shown) and then presses again
        // at once: `y` and Enter, which ends that letter's window.
        tui.send("y");
        const shown = await expectScreen(tui, "long-cmd-line-18");
        tui.send("y");
        tui.send(KEYS.enter);
        await tui.pump(700);
        expect(tui.screen.dump()).toContain("Tool approval required");
        expect(shown).not.toContain("APPROVAL-LONG-END");
        await expectScreen(tui, "ead it, then");
        tui.send("y");
        const ran = await expectScreen(tui, "APPROVAL-LONG-END");
        // (The line wraps at 80 columns: the count is on its next row.)
        expect(ran).toContain("✓ approved once · shell_exec · $ echo long-cmd-line-1");
        expect(ran).toMatch(/\(\+17 more\s/);
      });
    }, JOURNEY_MS);
  }

  // The verifier's finding of 2027-01-01 on b1eb606fa: two seconds after
  // the card appeared, "you should not" gave "approved once" and the tool
  // ran ("ou should not" in the composer), "run it later" rejected, "no
  // stop" opened the feedback stage; one Shift+Tab on a plan card cleared
  // the plan and a second reached autopilot.
  for (const size of SIZES) {
    const at = `${size[0]}x${size[1]}`;
    for (const [pace, gapMs, enterMs] of [
      ["in one burst", 0, 0],
      ["at 120 ms a key, Enter 300 ms later", 120, 300],
    ] as const) {
      it(`${at} approval card: a sentence typed 2 s after the card appeared answers nothing (${pace})`, async () => {
        await journey(size, `approval-sentence-${gapMs}`, async (tui) => {
          await submit(tui, "fx approve");
          await expectScreen(tui, "> [y] Allow once");
          for (const text of ["you should not", "yes but", "run it later", "no stop"]) {
            await tui.pump(2_000);
            await typeAt(tui, text, gapMs);
            // The Enter that was meant to send the sentence answers nothing.
            await tui.pump(enterMs);
            tui.send(KEYS.enter);
            // The hint quotes the kept text whole: the first letter too.
            await expectScreen(tui, `"${text}"`);
            await tui.pump(900); // longer than the letter window and the typing gap
            const frame = tui.screen.dump();
            expect(frame).toContain("Tool approval required");
            expect(frame).toContain("> [y] Allow once");
            for (const never of ["Tool ran.", "approved", "rejected", "Rejecting"]) {
              expect(frame).not.toContain(never);
            }
            // Nor does another one, long after.
            tui.send(KEYS.enter);
            await tui.pump(500);
            expect(tui.screen.dump()).toContain("Tool approval required");
            expect(tui.screen.dump()).not.toContain("Tool ran.");
            for (let i = 0; i < text.length; i += 1) tui.send(KEYS.backspace);
            await expectGone(tui, `"${text}"`);
          }
          // A word that starts with `a`, typed slowly, keeps its first letter.
          await tui.pump(700);
          tui.send("a");
          await expectScreen(tui, "> [a then Enter] Always");
          await tui.pump(600);
          tui.send("c");
          await expectScreen(tui, '"ac"');
          expect(tui.screen.dump()).toContain("> [y] Allow once");
          tui.send(KEYS.backspace);
          tui.send(KEYS.backspace);
          await expectGone(tui, '"ac"');
          // One deliberate `y`, and no key after it, still allows once.
          await tui.pump(700);
          tui.send("y");
          const ran = await expectScreen(tui, "Tool ran.");
          expect(ran).toContain("\u2713 approved once");
        });
      }, JOURNEY_MS);
    }

    it(`${at} plan card: Shift+Tab changes no mode and clears no plan`, async () => {
      await journey(size, "plan-shift-tab", async (tui) => {
        await openPlanCard(tui);
        await readCard(tui);
        for (let press = 0; press < 2; press += 1) {
          tui.send(SHIFT_TAB);
          await expectScreen(tui, press === 0 ? "Mode not changed" : "Esc keep");
          await tui.pump(600);
          const frame = tui.screen.dump();
          expect(frame).toContain("Mode not changed");
          expect(frame).toContain("Plan awaiting confirmation");
          expect(frame).toContain("mode:plan");
          expect(frame).not.toContain("pending plan cleared");
          expect(frame).not.toContain("autopilot on");
          // ("mode \u2192 plan" is the journey's own `/mode plan`.)
          expect(frame).not.toMatch(/mode \u2192 (chat|autopilot)/);
          expect(frame).not.toContain("Executing the fixture plan");
        }
        // The card's own rows still lead on: autopilot is one of them.
        tui.send(KEYS.down);
        await expectScreen(tui, "> Run the plan on autopilot");
        await expectGone(tui, "Mode not changed");
        await esc(tui);
        await expectScreen(tui, "plan not run: still planning");
        expect(tui.screen.dump()).toContain("mode:plan");
      });
    }, JOURNEY_MS);
  }

  it("an answered question leaves the chosen answer in the transcript", async () => {
    await journey([120, 40], "ask-record", async (tui) => {
      await submit(tui, "fx ask");
      await expectScreen(tui, "Which velocity model?");
      await tui.pump(400);
      tui.send("2");
      await expectScreen(tui, "ASK-TURN-END");
      await expectScreen(tui, 'you answered "Which velocity model?": 3-D local');
    });
  }, JOURNEY_MS);
});
