/**
 * pty-live journeys for the classic console's Infrastructure and Sessions
 * panes (UX review 2026-12-30, decisions D5, D6, D7; findings
 * tui-classic-rubric-05, -06, -08, -19, -23 and tui-classic-persona-24).
 * The real dev TUI in a real PTY with the fixture bridge.
 *
 * What the review saw on the base, each pinned below:
 *  - one `s` on the endpoint row issued `r4 endpoint down fx-ep-1` at once,
 *    one `c` on the job row `r4 job cancel fx-job-1` (the shim's CLI log);
 *  - "Stopping endpoint fx-ep-1…" stayed, the refusal was never said;
 *  - at 120x40 the rows read "✔ fx-" and "◐ fx-train-", the counters
 *    "Endpoin1   Job1";
 *  - `l` printed "Loaded job details" for a failed `r4 job describe`;
 *    Enter on the job row did nothing.
 *
 * R4_PTY_LIVE=1 bun test tests/pty-live/journeys-ux-classic-infra.test.ts
 */

import { describe, it, expect } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnTui, KEYS, type TuiProcess } from "./driver";

const RUN = process.env.R4_PTY_LIVE === "1";
const suite = RUN ? describe : describe.skip;
const JOURNEY_MS = 90_000;
/** Layout is checked at every size. */
const SIZES: Array<[number, number]> = [
  [80, 24],
  [120, 40],
];
/** The keyed journeys need a pane that Tab can focus: at 80x24 the pane is a
 * full-screen sheet whose keys stay in the hidden composer (finding
 * tui-classic-rubric-11, a later slice of this wave). */
const KEYED_SIZES: Array<[number, number]> = [
  [120, 40],
  [160, 50],
];

interface Journey {
  tui: TuiProcess;
  /** The r4 calls the console issued so far (the shim's log). */
  cli(): string[];
}

async function expectScreen(tui: TuiProcess, text: string, timeoutMs = 10_000): Promise<string> {
  const frame = await tui.waitFor(text, timeoutMs);
  if (!frame.includes(text)) throw new Error(`"${text}" never rendered; last frame:\n${frame}`);
  return frame;
}

/** The screen as one line: a question wraps in the pane and the transcript. */
function flat(frame: string): string {
  return frame.replace(/[┃│]/g, " ").replace(/\s+/g, " ");
}

async function expectFlat(tui: TuiProcess, text: string, timeoutMs = 10_000): Promise<string> {
  const until = Date.now() + timeoutMs;
  let frame = "";
  while (Date.now() < until) {
    await tui.pump(150);
    frame = flat(tui.screen.dump());
    if (frame.includes(text)) return frame;
  }
  throw new Error(`"${text}" never rendered; last frame:\n${tui.screen.dump()}`);
}

async function infraJourney(
  size: [number, number],
  name: string,
  env: Record<string, string>,
  steps: (j: Journey) => Promise<void>,
): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "ux-classic-infra-"));
  const log = join(dir, "cli.log");
  const tui = await spawnTui({ fixture: true, cols: size[0], rows: size[1], extraEnv: { R4_PTY_FIXTURE_CLI_LOG: log, ...env } });
  const cli = () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : []);
  try {
    const first = await tui.waitFor("esc to skip", 20_000);
    if (first.includes("esc to skip")) tui.send(KEYS.esc);
    await tui.waitFor("F12 help", 20_000);
    await tui.waitFor("fixture-model", 20_000);
    tui.send("/infra");
    await tui.pump(400);
    tui.send(KEYS.enter);
    await expectScreen(tui, "fx-endpoint-model · ready", 20_000);
    // A docked pane (100 columns and up) opens with the keys still in the
    // message box: Tab moves them in. A full-screen pane has them already,
    // and Tab there would switch to the Jobs list.
    if (size[0] >= 100) tui.send(KEYS.tab);
    await expectScreen(tui, "[keys here]");
    await steps({ tui, cli });
  } finally {
    await tui.snap(`ux-classic-infra-${name}-${size[0]}x${size[1]}`);
    await tui.kill();
    rmSync(dir, { recursive: true, force: true });
  }
}

suite("classic console Infrastructure pane (UX review 2026-12-30)", () => {
  for (const size of SIZES) {
    const at = `${size[0]}x${size[1]}`;

    it(`${at} names, states and counters are whole`, async () => {
      await infraJourney(size, "layout", {}, async ({ tui }) => {
        const frame = await expectScreen(tui, "fx-train-job · running · fx-job-1");
        expect(frame).toContain("fx-endpoint-model · ready · project");
        expect(frame).toContain("Endpoints 1   Jobs 1   Models 0");
        expect(frame).toContain("[s] stop");
        expect(frame).not.toMatch(/ nfrastructure/);
        expect(frame).not.toMatch(/Endpoin\d/);
      });
    }, JOURNEY_MS);
  }

  for (const size of KEYED_SIZES) {
    const at = `${size[0]}x${size[1]}`;

    it(`${at} s asks and stops nothing; n keeps it; s then y issues the call and says how it ended`, async () => {
      await infraJourney(size, "stop", {}, async ({ tui, cli }) => {
        tui.send("s");
        const asked = await expectFlat(tui, "Stop endpoint fx-endpoint-model (fx-ep-1)?");
        expect(asked).toContain("[y] stop it");
        expect(cli().filter((c) => c.includes("endpoint down"))).toEqual([]);
        tui.send("n");
        await expectFlat(tui, "Endpoint fx-endpoint-model (fx-ep-1) was not stopped.");
        expect(cli().filter((c) => c.includes("endpoint down"))).toEqual([]);

        tui.send("s");
        await expectFlat(tui, "[y] stop it");
        tui.send("y");
        // The fixture refuses the call: the pane and the transcript say so.
        const failed = await expectFlat(tui, "Stopping endpoint fx-endpoint-model (fx-ep-1) failed.");
        expect(failed).toContain("Press s to try again.");
        expect(failed).toContain("is not scripted");
        expect(failed).not.toContain("Stopping endpoint fx-endpoint-model (fx-ep-1)…");
        expect(cli().filter((c) => c.includes("endpoint down"))).toEqual(["r4 endpoint down fx-ep-1"]);
        // The unread notice is a named chip, not "n:1".
        expect(failed).not.toMatch(/ n:\d/);
      });
    }, JOURNEY_MS);

    it(`${at} a stop and a cancel the platform accepts end in words`, async () => {
      await infraJourney(size, "accepted", { R4_PTY_FIXTURE_INFRA_OK: "1" }, async ({ tui, cli }) => {
        tui.send("s");
        await expectFlat(tui, "[y] stop it");
        tui.send("y");
        await expectFlat(tui, "Endpoint fx-endpoint-model (fx-ep-1): stop accepted.");
        tui.send(KEYS.tab);
        await tui.pump(500);
        tui.send("c");
        const asked = await expectFlat(tui, "Cancel job fx-job-1 (fx-train-job, running)?");
        expect(asked).toContain("[y] cancel the job");
        expect(cli().filter((c) => c.includes("job cancel"))).toEqual([]);
        tui.send("y");
        await expectFlat(tui, "Job fx-job-1 (fx-train-job): cancel accepted.");
        expect(cli().filter((c) => c.includes("job cancel"))).toEqual(["r4 job cancel fx-job-1"]);
      });
    }, JOURNEY_MS);

    it(`${at} Enter on a job opens its details in place; the overlay owns the keys`, async () => {
      await infraJourney(size, "details", { R4_PTY_FIXTURE_INFRA_OK: "1" }, async ({ tui }) => {
        tui.send(KEYS.tab);
        await tui.pump(500);
        tui.send(KEYS.enter);
        const frame = await expectScreen(tui, "queue: fx-queue");
        expect(frame).toContain("Job fx-job-1 (fx-train-job)");
        expect(frame).not.toContain("0 attempts");
        tui.send("/job status x");
        await tui.pump(300);
        tui.send(KEYS.enter);
        await tui.pump(1200);
        const after = tui.screen.dump();
        expect(after).toContain("queue: fx-queue");
        expect(after).not.toContain("trigger ");
        expect(after).not.toContain("You /job status");
      });
    }, JOURNEY_MS);

    it(`${at} a job whose details cannot be loaded says so, never "loaded"`, async () => {
      await infraJourney(size, "details-failed", {}, async ({ tui }) => {
        tui.send(KEYS.tab);
        await tui.pump(500);
        tui.send("l");
        const frame = await expectScreen(tui, "could not load");
        expect(frame).toContain("Loading this job's details failed.");
        expect(frame).toContain("Esc close");
        expect(frame).not.toMatch(/Loaded job details|details loaded/);
        expect(frame).not.toContain("0 attempts");
      });
    }, JOURNEY_MS);
  }
});
