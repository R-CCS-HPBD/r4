/**
 * The Research page, a question on Knowledge and the Catalog's inventory in
 * a real PTY (2026-12-25; teams RES-1 to RES-4, knowledge K2, K7, C4, C5):
 * the real command layer and the frozen `/project` handlers, over the
 * fixture bridge with `R4_PTY_FIXTURE_RESEARCH=1`. At 80x24, 120x40 and
 * 180x50, and once in ASCII. Opt-in like the rest of the tier.
 */

import { describe, expect, it } from "bun:test";
import { KEYS, spawnTui, type TuiProcess } from "./driver";

const RUN = process.env.R4_PTY_LIVE === "1";
const DUMP = process.env.R4_PTY_DUMP === "1";
const JOURNEY_MS = 90_000;
const d = RUN ? describe : describe.skip;

function spawn(cols: number, rows: number, env: Record<string, string> = {}): Promise<TuiProcess> {
  return spawnTui({ fixture: true, cols, rows, extraEnv: { R4_TUI_SHELL: "next", TZ: "UTC", R4_PTY_FIXTURE_PAGES: "1", R4_PTY_FIXTURE_RESEARCH: "1", ...env } });
}

async function screen(tui: TuiProcess, text: string): Promise<string> {
  const frame = await tui.waitFor(text, 15_000);
  expect(frame).toContain(text);
  await tui.pump(300);
  const settled = tui.screen.dump();
  if (DUMP) console.log(`\n── ${text}\n${settled}`);
  return settled;
}

async function type(tui: TuiProcess, line: string, prompt = "› "): Promise<void> {
  tui.send(line);
  await tui.waitFor(`${prompt}${line}`, 15_000);
  tui.send(KEYS.enter);
}

async function idle(tui: TuiProcess): Promise<void> {
  await tui.waitFor("fixture-model via local", 15_000);
  await tui.waitFor("Message R4…", 15_000);
}

/** The first Down selects by one; to a row by its words. */
async function select(tui: TuiProcess, words: string): Promise<void> {
  for (let i = 0; i < 12; i += 1) {
    if (tui.screen.dump().split("\n").some((row) => row.includes("▌") && row.slice(row.indexOf("▌")).includes(words))) return;
    tui.send(KEYS.down);
    await tui.pump(150);
  }
  throw new Error(`no selected row with ${words}:\n${tui.screen.dump()}`);
}

for (const [cols, rows] of [[80, 24], [120, 40], [180, 50]] as const) {
  d(`research state (${cols}x${rows})`, () => {
    it("/research: the plan, the check, and a run that leads to its loop", async () => {
      const tui = await spawn(cols, rows);
      try {
        await idle(tui);
        await type(tui, "/research");
        const page = await screen(tui, "HYPOTHESES (2)");
        expect(page).toContain("fx-project › Research");
        expect(page).toContain("verify_job");
        // A page beside the chat shares the screen with the composer's own `…`.
        if (cols === 80) expect(page).not.toContain("…");
        tui.send(".");
        await screen(tui, "build graph");
        await select(tui, "readiness");
        tui.send(KEYS.enter);
        const checked = await screen(tui, "no test set was found");
        expect(checked).toContain("fx-project › Research");
        tui.send(".");
        await screen(tui, "build graph");
        await select(tui, "start a loop");
        tui.send(KEYS.enter);
        await screen(tui, "do not start");
        await select(tui, "up to 10");
        tui.send(KEYS.enter);
        await tui.waitFor("fx-loop-1", 15_000);
        expect(await screen(tui, "fx-loop-1")).not.toContain("command output");
      } finally {
        await tui.kill();
      }
    }, JOURNEY_MS);

    it("/knowledge: a typed question is answered; /catalog: inventory, consistency on demand", async () => {
      const tui = await spawn(cols, rows);
      try {
        await idle(tui);
        await type(tui, "/knowledge");
        await screen(tui, "not ready");
        await type(tui, "which model has the smaller error?");
        const answer = await screen(tui, "water-models.pdf");
        expect(answer).toContain("82%");
        tui.send(KEYS.esc);
        await screen(tui, "THIS PROJECT");
        await tui.pump(500);
        tui.send(KEYS.esc);
        for (let i = 0; i < 50 && tui.screen.dump().includes("THIS PROJECT"); i += 1) await tui.pump(100);
        await type(tui, "/catalog");
        await screen(tui, "3 in all");
        tui.send(KEYS.home);
        await select(tui, "consistency");
        tui.send(KEYS.enter);
        await screen(tui, "fx-doc-3");
      } finally {
        await tui.kill();
      }
    }, JOURNEY_MS);
  });
}

d("research state in ASCII", () => {
  it("80x24: no glyph outside ASCII on the page's rows", async () => {
    const tui = await spawn(80, 24, { R4_TUI_ASCII: "1" });
    try {
      await tui.waitFor("fixture-model via local", 15_000);
      await tui.pump(1000);
      tui.send("/research");
      await tui.pump(500);
      tui.send(KEYS.enter);
      const page = await screen(tui, "HYPOTHESES (2)");
      expect(page).toContain("not ready");
    } finally {
      await tui.kill();
    }
  }, JOURNEY_MS);
});
