/**
 * pty-live journeys for the classic console's command palette and slash
 * commands (UX review 2026-12-30, decisions D2, D3, D6; findings
 * tui-classic-rubric-04, -21, -20, -18). The real dev TUI in a real PTY
 * with the fixture bridge, at 80x24 and 120x40.
 *
 * What the review saw on the base, each pinned below:
 *  - "/new" + Enter ran /fork ("You /fork", "fork failed: …");
 *  - Ctrl+P, "Workflow builder", Enter sent "/workflow builder" ("Unknown
 *    slash command: /workflow") instead of opening the listed pane;
 *  - Ctrl+P, "job", Down, Enter put "/job" in the composer (row 1), not the
 *    row the arrows had moved to;
 *  - "/project" + Enter put "/project" back in the composer, nothing said;
 *  - "/endpoint stop fx-ep-1" answered "Command not handled: …";
 *  - "/project list" answered "unknown method: project_list".
 *
 * R4_PTY_LIVE=1 bun test tests/pty-live/journeys-ux-classic-slash.test.ts
 */

import { describe, it, expect } from "bun:test";
import { spawnTui, KEYS, type TuiProcess } from "./driver";

const RUN = process.env.R4_PTY_LIVE === "1";
const suite = RUN ? describe : describe.skip;
const JOURNEY_MS = 90_000;
const CTRL_P = "\x10";
const SIZES: Array<[number, number]> = [
  [80, 24],
  [120, 40],
];

async function boot(cols: number, rows: number): Promise<TuiProcess> {
  const tui = await spawnTui({ fixture: true, cols, rows });
  const first = await tui.waitFor("esc to skip", 20_000);
  if (first.includes("esc to skip")) tui.send(KEYS.esc);
  await tui.waitFor("F12 help", 20_000);
  await tui.waitFor("fixture-model", 20_000);
  return tui;
}

async function expectScreen(tui: TuiProcess, text: string, timeoutMs = 10_000): Promise<string> {
  const frame = await tui.waitFor(text, timeoutMs);
  if (!frame.includes(text)) throw new Error(`"${text}" never rendered; last frame:\n${frame}`);
  return frame;
}

/** Every frame for `ms`: what was on screen at any moment, not only last. */
async function watch(tui: TuiProcess, ms: number): Promise<string> {
  const frames: string[] = [];
  const until = Date.now() + ms;
  while (Date.now() < until) {
    await tui.pump(120);
    frames.push(tui.screen.dump());
  }
  return frames.join("\n");
}

/** Type into the palette or the composer, wait for the echo, press Enter. */
async function typeEnter(tui: TuiProcess, text: string, echo: string): Promise<void> {
  tui.send(text);
  await expectScreen(tui, echo, 5_000);
  await tui.pump(200);
  tui.send(KEYS.enter);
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

suite("classic console palette and slash commands (UX review 2026-12-30)", () => {
  for (const size of SIZES) {
    const at = `${size[0]}x${size[1]}`;

    it(`${at} '/new' + Enter runs nothing; the text comes back on Esc`, async () => {
      await journey(size, "slash-new", async (tui) => {
        await typeEnter(tui, "/new", "›new");
        const seen = await watch(tui, 1500);
        expect(seen).not.toContain("You /fork");
        expect(seen).not.toContain("fork failed");
        expect(seen).toMatch(/✗ No (command )?\/new/);
        tui.send(KEYS.esc);
        await expectScreen(tui, "›/new");
      });
    }, JOURNEY_MS);

    it(`${at} '/hlep': Tab takes /help, Enter then opens help`, async () => {
      await journey(size, "slash-hlep", async (tui) => {
        tui.send("/hlep");
        // The notice, in the words that fit the card's width.
        const offered = await expectScreen(tui, "↑↓ · Esc");
        expect(offered).toMatch(/No (command )?\/hlep/);
        expect(offered).toMatch(/Did you mean \/help\?|Tab: \/help/);
        expect(offered).toContain("Tab");
        expect(offered).not.toContain("Enter runs");
        tui.send(KEYS.enter);
        const refused = await watch(tui, 1200);
        expect(refused).toContain("✗ No");
        expect(refused).not.toContain("Keyboard shortcuts");
        tui.send(KEYS.tab);
        await expectScreen(tui, "›help");
        await expectScreen(tui, "Enter runs");
      });
    }, JOURNEY_MS);

    it(`${at} Ctrl+P 'Workflow builder' + Enter opens the listed pane`, async () => {
      await journey(size, "palette-builder", async (tui) => {
        tui.send(CTRL_P);
        await expectScreen(tui, "Type a command");
        tui.send("Workflow builder");
        const listed = await expectScreen(tui, "1–1 of 1");
        expect(listed).toMatch(/▸\s+Open pane: Workflow builder/);
        expect(listed).toContain("Enter runs");
        tui.send(KEYS.enter);
        await expectScreen(tui, "Workflow builder (local demo)");
        const after = await watch(tui, 1000);
        expect(after).not.toContain("Unknown slash command");
        expect(after).not.toContain("/workflow builder");
      });
    }, JOURNEY_MS);

    it(`${at} Ctrl+P 'job', Down, Enter runs the row the arrows moved to`, async () => {
      await journey(size, "palette-job-down", async (tui) => {
        tui.send(CTRL_P);
        await expectScreen(tui, "Type a command");
        tui.send("job");
        await expectScreen(tui, "Show job details");
        await tui.pump(300);
        // Row 3 of the matches: two arrows from "/job".
        tui.send(KEYS.down);
        await expectScreen(tui, "▸     Retry job");
        tui.send(KEYS.down);
        const moved = await expectScreen(tui, "▸     Show job details");
        expect(moved).toContain("Enter runs");
        tui.send(KEYS.enter);
        // The row ran: the job overlay opens. The fixture refuses the load,
        // and the overlay says so (it used to print "Loaded job details"
        // for the failed call: tui-classic-rubric-19).
        const opened = await expectScreen(tui, "Job fx-job-1 (fx-train-job) — could not load");
        expect(opened).not.toContain("Loaded job details");
        expect(tui.screen.dump()).not.toContain("›/job");
      });
    }, JOURNEY_MS);

    it(`${at} '/project' + Enter lists the sub-commands; '/endpoint stop' and '/project list' say what failed`, async () => {
      await journey(size, "slash-words", async (tui) => {
        await typeEnter(tui, "/project", "›project");
        await expectScreen(tui, "/project needs a sub-command: list");
        await expectScreen(tui, "›/project");
        // The composer holds "/project ": the rest is typed after it.
        await typeEnter(tui, "list", "›/project list");
        const failed = await expectScreen(tui, "/project list is not available on this R4 backend.");
        expect(failed).not.toContain("/project  list");
        await expectScreen(tui, "details: unknown method: project_list");
        await typeEnter(tui, "/endpoint stop fx-ep-1", "›endpoint stop fx-ep-1");
        const said = await expectScreen(tui, '/endpoint does not know "stop fx-ep-1"');
        expect(said).not.toContain("Command not handled");
      });
    }, JOURNEY_MS);
  }
});
