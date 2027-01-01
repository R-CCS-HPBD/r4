/**
 * pty-live journeys for the classic console's panes: where the keys are,
 * the tab strip, the Work pane's workflows (UX review 2026-12-30, decisions
 * D7, D8, D9; findings tui-classic-persona-09, -10, -22, -23 and
 * tui-classic-rubric-11, -22). The real dev TUI in a real PTY, at 80x24 and
 * 120x40.
 *
 * What the review saw on the base, each pinned below:
 *  - Tab into the Work pane, then "/workflow": nothing anywhere; the only
 *    sign of focus was "Work · Tab to focus" turning into "Work";
 *  - 80x24: a pane covers the screen, says "Settings · Tab to focus", the
 *    keys stay in the hidden composer, no line names Esc, the status bar
 *    says "pane: sheet";
 *  - "Research · click to focus";
 *  - two tabs: "1:chat 1×  2:chat 2× [+ new]", no switch hint, the active
 *    tab told by its background only;
 *  - the Work pane: "work — agentic control (project: —)" and no workflows
 *    heading while none is registered.
 *
 * R4_PTY_LIVE=1 bun test tests/pty-live/journeys-ux-classic-panes.test.ts
 */

import { describe, it, expect } from "bun:test";
import { spawnTui, KEYS, type TuiProcess } from "./driver";

const RUN = process.env.R4_PTY_LIVE === "1";
const suite = RUN ? describe : describe.skip;
const JOURNEY_MS = 90_000;
const F8 = "\x1b[19~";
const CTRL_N = "\x0e";

async function expectScreen(tui: TuiProcess, text: string, timeoutMs = 15_000): Promise<string> {
  const frame = await tui.waitFor(text, timeoutMs);
  if (!frame.includes(text)) throw new Error(`"${text}" never rendered; last frame:\n${frame}`);
  return frame;
}

async function journey(name: string, cols: number, rows: number, steps: (tui: TuiProcess) => Promise<void>): Promise<void> {
  const tui = await spawnTui({ fixture: true, cols, rows });
  try {
    await expectScreen(tui, "esc to skip this title screen", 20_000);
    tui.send(KEYS.esc);
    await expectScreen(tui, "F12 help", 20_000);
    await steps(tui);
  } finally {
    await tui.snap(`ux-classic-panes-${name}-${cols}x${rows}`);
    await tui.kill();
  }
}

async function submit(tui: TuiProcess, text: string): Promise<void> {
  tui.send(text);
  await expectScreen(tui, text.replace(/^\//, ""), 5_000);
  await tui.pump(200);
  tui.send(KEYS.enter);
}

/** The docked pane's column as one line: of each screen row the text right
 *  of its last bar, with one space for a run of blanks or a line break. A
 *  note of the pane wraps over several rows, and the chat column's rows
 *  beside it must not land between its lines: flattening whole rows read
 *  "… shows what │ ⌂ workspace ready: is registered …" whenever a
 *  transcript row stood next to the note (2 runs in 8). */
function paneColumn(frame: string): string {
  return frame
    .split("\n")
    .map((row) => row.slice(row.lastIndexOf("┃") + 1))
    .join(" ")
    .replace(/\s+/g, " ");
}

suite("classic console: panes, focus and tabs (UX review 2026-12-30)", () => {
  it(
    "120x40 Work pane: focus is marked, a stray key is answered, '/workflow' reaches the command list",
    () =>
      journey("work", 120, 40, async (tui) => {
        await submit(tui, "/work");
        await expectScreen(tui, "Work · Tab to focus");
        // The list of registered workflows is read when the pane opens:
        // wait for the read to settle ("loading…" comes first), and for
        // the note's last words (a frame can arrive half painted).
        await expectScreen(tui, "none yet");
        const open = await expectScreen(tui, "starts one");
        expect(open).toContain("Work · Tab to focus");
        expect(open).toContain("Jobs, endpoints and workflows");
        expect(open).not.toContain("agentic control");
        // No workflow is registered in the fixture: the section says so.
        expect(open).toContain("workflows (0)");
        expect(paneColumn(open)).toContain(
          "none yet · /workflow list shows what is registered · /workflow run <name> starts one",
        );
        tui.send(KEYS.tab);
        await expectScreen(tui, "Work [keys here] · Tab: back to chat");
        tui.send("q");
        const told = await expectScreen(tui, "The Work pane has the keys");
        expect(paneColumn(told)).toContain(
          "The Work pane has the keys and does not use that one. Tab returns to the message box; / opens the command list.",
        );
        tui.send("/workflow");
        const list = await expectScreen(tui, "›workflow");
        expect(list).toContain("/workflows — Open the Work pane");
        expect(list).toContain("Open pane: Work (jobs, endpoints, workflows)");
        expect(list).toContain("Work · Tab to focus");
        expect(list).not.toContain("(UMRS)");
      }),
    JOURNEY_MS,
  );

  it(
    "80x24 a pane is the whole screen: it has the keys and names the way back",
    () =>
      journey("sheet", 80, 24, async (tui) => {
        await submit(tui, "/settings");
        const sheet = await expectScreen(tui, "Settings [keys here] · Esc: back to chat");
        expect(sheet).toContain("Full-screen pane · Esc: back to chat · F1–F7: other panes");
        expect(sheet).toContain("Esc: chat");
        expect(sheet).not.toContain("pane: sheet");
        expect(sheet).not.toContain("to focus");
        // Text meant for a composer no one can see goes nowhere and says so.
        tui.send("infra");
        const told = await expectScreen(tui, "The Settings pane has the keys");
        expect(told).toContain("Settings [keys here]");
        expect(told).toContain("Completion bell: on");
        // The Enter that ends the sentence is not a choice of the selected
        // row (it used to turn the completion bell off).
        tui.send(KEYS.enter);
        await expectScreen(tui, "what you typed went nowhere and Enter did");
        await tui.pump(300);
        const still = await tui.snap("ux-classic-panes-sheet-still-settings");
        expect(still).toContain("Settings [keys here]");
        expect(still).toContain("Completion bell: on");
        // "/" is the way to a command from a full-screen pane.
        tui.send("/infra");
        await expectScreen(tui, "›infra");
        tui.send(KEYS.enter);
        await expectScreen(tui, "Infrastructure [keys here] · Esc: back to chat");
        tui.send(KEYS.esc);
        const chat = await expectScreen(tui, "F12 help");
        expect(chat).not.toContain("[keys here]");
      }),
    JOURNEY_MS,
  );

  it(
    "120x40 Research and the terminal name a key, and the key works",
    () =>
      journey("chord", 120, 40, async (tui) => {
        await submit(tui, "/research");
        const research = await expectScreen(tui, "Research · F8 to focus");
        expect(research).not.toContain("click to focus");
        tui.send(F8);
        await expectScreen(tui, "Research [keys here] · F8:");
        tui.send(F8);
        await expectScreen(tui, "Research · F8 to focus");
        tui.send(KEYS.esc);
        await tui.pump(400);
        await submit(tui, "/term");
        await expectScreen(tui, "Terminal · F8 to focus");
        tui.send(F8);
        await expectScreen(tui, "Terminal [keys here] · F8:");
        tui.send(F8);
        await expectScreen(tui, "Terminal · F8 to focus");
      }),
    JOURNEY_MS,
  );

  for (const [cols, rows] of [
    [80, 24],
    [120, 40],
  ] as const) {
    it(
      `${cols}x${rows} two tabs: the active one in brackets, the switch keys on the row`,
      () =>
        journey("tabs", cols, rows, async (tui) => {
          const one = await expectScreen(tui, "1 tab · ctrl+n new · alt+←/→ switch");
          expect(one).not.toContain("[1:");
          tui.send(CTRL_N);
          const two = await expectScreen(tui, "[2:chat 2×]");
          const strip = two.split("\n")[0] ?? "";
          // (a background tab may carry a "+N" badge of absorbed events)
          expect(strip).toMatch(/ 1:chat 1(\+\d+)?× /);
          expect(strip).toContain("alt+←/→ switch");
          tui.send("\x1b[1;3D"); // alt+left
          const back = await expectScreen(tui, "[1:chat 1");
          expect(back.split("\n")[0]).toMatch(/\[1:chat 1(\+\d+)?×\] +2:chat 2(\+\d+)?× /);
        }),
      JOURNEY_MS,
    );
  }
});
