/**
 * pty-live journey (ADR-129): `/effort` picks a level of the model and the
 * status bar shows it; the new shell runs the same command and picker.
 *
 * Opt-in like the rest of the tier:
 * `R4_PTY_LIVE=1 bun test tests/pty-live/journeys-effort.test.ts`.
 */

import { describe, expect, it } from "bun:test";
import { KEYS, type TuiProcess, spawnTui } from "./driver";

const suite = process.env.R4_PTY_LIVE === "1" ? describe : describe.skip;
const JOURNEY_MS = 90_000;

async function expectScreen(tui: TuiProcess, text: string): Promise<void> {
  expect(await tui.waitFor(text, 15_000)).toContain(text);
}

async function enter(tui: TuiProcess): Promise<void> {
  await tui.pump(300);
  tui.send(KEYS.enter);
}

/** Type `/effort`, take the second level in the picker. */
async function pickHigh(tui: TuiProcess): Promise<void> {
  tui.send("/effort");
  await enter(tui);
  await expectScreen(tui, "Reasoning effort of fixture-model");
  await expectScreen(tui, "default: send none ← current");
  tui.send(KEYS.up); // opened on the current row, the third
  await enter(tui);
}

suite("pty journey: /effort", () => {
  it(
    "classic: pick a level, the footer shows it, a wrong one is refused, default clears it",
    async () => {
      const tui = await spawnTui({ fixture: true, rows: 40, cols: 140 });
      try {
        if ((await tui.waitFor("esc to skip", 20_000)).includes("esc to skip")) tui.send(KEYS.esc);
        await expectScreen(tui, "workspace ready");
        await pickHigh(tui);
        await expectScreen(tui, "effort: high to fixture-model (this session)");
        await expectScreen(tui, "fixture-model · high · mode:");
        tui.send("/effort max");
        await enter(tui);
        await expectScreen(tui, "accepts reasoning effort low, high; not 'max'");
        tui.send("/effort default");
        await enter(tui);
        await expectScreen(tui, "fixture-model · mode:");
      } finally {
        await tui.kill();
      }
    },
    JOURNEY_MS,
  );

  it(
    "shell2: the same picker, the answer in its output",
    async () => {
      const tui = await spawnTui({ fixture: true, rows: 40, cols: 120, extraEnv: { R4_TUI_SHELL: "next", TZ: "UTC" } });
      try {
        await expectScreen(tui, "Message R4…");
        await pickHigh(tui);
        await expectScreen(tui, "effort: high to fixture-model (this session)");
      } finally {
        await tui.kill();
      }
    },
    JOURNEY_MS,
  );
});
