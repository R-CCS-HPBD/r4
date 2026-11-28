/**
 * pty-live journey (SH-V1, decisions 2026-11-24 SH-D7; ADR-065): a venue
 * session is paused and resumed from the console, and the status-bar chip
 * follows: `remote:running` → `/venue pause` → `remote:paused` →
 * `/venue resume` → `remote:running`. A second `/venue resume` meets the
 * server's conflict, re-told in its words.
 *
 * The real dev TUI in a PTY against fixture-bridge/server.ts with
 * R4_PTY_FIXTURE_VENUE=frontend (a running remote runtime); the fixture's
 * session.venue_pause / session.venue_resume move the row as
 * FrontendVenueService.pause / resume do. Opt-in like the rest of this tier:
 * `R4_PTY_LIVE=1 bun test tests/pty-live/journeys-venue-pause.test.ts`.
 */

import { describe, expect, it } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnTui, KEYS, type TuiProcess } from "./driver";

const RUN = process.env.R4_PTY_LIVE === "1";
const suite = RUN ? describe : describe.skip;
const JOURNEY_MS = 90_000;

async function boot(log: string): Promise<TuiProcess> {
  const tui = await spawnTui({
    fixture: true,
    extraEnv: { R4_PTY_FIXTURE_VENUE: "frontend", R4_PTY_FIXTURE_LOG: log },
  });
  const first = await tui.waitFor("esc to skip", 20_000);
  if (first.includes("esc to skip")) tui.send(KEYS.esc);
  await tui.waitFor("Chat with R4", 20_000);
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

/** Type a prompt, wait for the echo (the slash bar drops the "/"), press Enter. */
async function submit(tui: TuiProcess, text: string): Promise<void> {
  tui.send(text);
  await expectScreen(tui, text.replace(/^\//, ""), 5_000);
  await tui.pump(150);
  tui.send(KEYS.enter);
}

/** The verbs the TUI sent the bridge (R4_PTY_FIXTURE_LOG trace lines). */
function verbsSent(log: string): string[] {
  let lines: string[] = [];
  try {
    lines = readFileSync(log, "utf8").split("\n");
  } catch {
    lines = [];
  }
  return lines.filter((l) => /"session\.venue_(pause|resume)"/.test(l)).map((l) => (l.includes("pause") ? "pause" : "resume"));
}

suite("pty journey: venue pause / resume from the console (SH-V1)", () => {
  it(
    "chip running → /venue pause → chip paused → /venue resume → chip running",
    async () => {
      const dir = mkdtempSync(join(tmpdir(), "r4-pty-venue-pause-"));
      const log = join(dir, "bridge.log");
      const tui = await boot(log);
      try {
        await expectScreen(tui, "remote:running", 20_000);
        await submit(tui, "/venue pause");
        await expectScreen(tui, "remote:paused");
        await expectScreen(tui, "remote session paused");
        await expectGone(tui, "remote:running");
        await submit(tui, "/venue resume");
        await expectScreen(tui, "remote:running");
        await expectScreen(tui, "remote session resumed");
        await expectGone(tui, "remote:paused");
        // Resume only from paused: the server's conflict, in its words.
        await submit(tui, "/venue resume");
        await expectScreen(tui, "venue resume refused");
        expect(verbsSent(log)).toEqual(["pause", "resume", "resume"]);
      } finally {
        await tui.snap("journey-venue-pause");
        await tui.kill();
        rmSync(dir, { recursive: true, force: true });
      }
    },
    JOURNEY_MS,
  );
});
