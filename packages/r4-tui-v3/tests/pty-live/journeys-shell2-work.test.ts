/**
 * shell2's work surfaces in a real PTY against the fixture bridge (lane L5,
 * shell2 parity with the classic shell, 2026-12-04): the run graph follows
 * its run, a run opens by a prefix of its id, a UMRS job stops and shows its
 * attempts from the Tasks menu, a plan run is listed, the Library shows a
 * workflow's definition, the model list offers a served model, and the
 * Compute footer names Enter only where Enter acts.
 *
 * Fixture mode only: no backend, a scratch HOME. R4_PTY_FIXTURE_WORK=1 lists
 * the owner inventories shell2 polls (one run, one UMRS job, one plan run);
 * R4_PTY_FIXTURE_RICH=1 adds the four-step workflow `fx-residuals`.
 *
 *   R4_PTY_LIVE=1 bun test tests/pty-live/journeys-shell2-work.test.ts
 *
 * Each journey failed on the code before lane L5 (base c954b8e42): see the
 * lane report for the old screens.
 */

import { afterAll, describe, expect, it } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KEYS, spawnTui, type TuiProcess } from "./driver";

const RUN = process.env.R4_PTY_LIVE === "1";
const JOURNEY_MS = 60_000;
const CTRL_T = "\x14";
const WORK = { R4_PTY_FIXTURE_WORK: "1", R4_PTY_FIXTURE_RICH: "1" };

const wireDir = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), "r4-shell2-work-"));
let wireSeq = 0;
afterAll(() => rmSync(wireDir, { recursive: true, force: true }));

interface Recorded {
  tui: TuiProcess;
  /** Requests of one RPC method, in order, with their params. */
  requests: (method: string) => Record<string, unknown>[];
}

function requestsIn(file: string, method: string): Record<string, unknown>[] {
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .filter((raw) => raw.trim() !== "")
    .map((raw) => JSON.parse(raw) as { dir: string; line: Record<string, unknown> })
    .filter((entry) => entry.dir === "in" && entry.line.method === method)
    .map((entry) => entry.line);
}

async function spawnWork(cols = 120, rows = 40, env: Record<string, string> = WORK): Promise<Recorded> {
  wireSeq += 1;
  const file = join(wireDir, `wire-${wireSeq}.jsonl`);
  const tui = await spawnTui({ fixture: true, cols, rows, extraEnv: { R4_TUI_SHELL: "next", TZ: "UTC", ...env, R4_PTY_FIXTURE_RECORD: file } });
  return { tui, requests: (method) => requestsIn(file, method) };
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

async function typeLine(tui: TuiProcess, line: string): Promise<void> {
  tui.send(line);
  await expectScreen(tui, `› ${line}`);
  tui.send(KEYS.enter);
}

/** Wait until `check` holds of the requests made so far. */
async function waitWire(tui: TuiProcess, read: () => Record<string, unknown>[], check: (rows: Record<string, unknown>[]) => boolean, ms = 10_000): Promise<Record<string, unknown>[]> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    const rows = read();
    if (check(rows)) return rows;
    await tui.pump(100);
  }
  return read();
}

/** The Tasks list open with the cursor on the row that shows `text`. */
async function tasksOn(tui: TuiProcess, text: string): Promise<void> {
  tui.send(CTRL_T);
  await expectScreen(tui, text);
  for (let i = 0; i < 12 && !(tui.screen.dump().split("\n").find((row) => row.includes(text)) ?? "").includes("▌"); i += 1) {
    tui.send(KEYS.down);
    await tui.pump(120);
  }
  expect(tui.screen.dump().split("\n").find((row) => row.includes(text))).toContain("▌");
}

/** The accelerator the open menu shows for its row `label` (`▸ s stop`).
 * 2026-12-30 (UX review rubric-28): beside the chat the menu is in the
 * Tasks column, behind its border, not at the left edge. */
function menuKey(frame: string, label: string): string {
  const pattern = new RegExp(`(?:^|│) [▸ ] (\\S) ${label}(?:\\s|$)`, "u");
  for (const row of frame.split("\n")) {
    const match = pattern.exec(row);
    if (match) return match[1] ?? "";
  }
  return "";
}

/** The Tasks menu of the row under the cursor, open (`.`). */
async function openMenu(tui: TuiProcess, title: string): Promise<string> {
  tui.send(".");
  return expectScreen(tui, ` . ${title}`);
}

const d = RUN ? describe : describe.skip;

d("shell2 work journeys (lane L5, fixture bridge)", () => {
  it(
    "D2: the run graph follows its run without a key",
    async () => {
      const { tui } = await spawnWork();
      try {
        await idle(tui);
        await typeLine(tui, "/workflow graph fxwf-run-0004");
        // 2026-12-24 (lane runs): the count is a row of its own (`4 steps · ✓ 1 …`).
        const first = await expectScreen(tui, "4 steps ·");
        const done = (frame: string): number => (frame.match(/✓/gu) ?? []).length;
        // Two poll periods and more, no key: a step glyph turns ✓.
        await tui.pump(7_000);
        expect(done(tui.screen.dump())).toBeGreaterThan(done(first));
      } finally {
        await tui.kill();
      }
    },
    JOURNEY_MS,
  );

  it(
    "D3: a unique prefix of a tracked run opens its graph",
    async () => {
      const { tui } = await spawnWork();
      try {
        await idle(tui);
        // The poll has tracked the run once the header counts it.
        await expectScreen(tui, " running");
        await typeLine(tui, "/workflow graph fxwf");
        await expectScreen(tui, "4 steps ·");
        expect(tui.screen.dump()).toContain("▤ fx-residuals");
      } finally {
        await tui.kill();
      }
    },
    JOURNEY_MS,
  );

  it(
    "J1: stop on a UMRS job asks first, then sends /job cancel; no classic-shell refusal",
    async () => {
      const { tui, requests } = await spawnWork();
      try {
        await idle(tui);
        await tasksOn(tui, "fx-job-1");
        const menu = await openMenu(tui, "fx-job-1");
        expect(menuKey(menu, "stop")).toBe("s");
        tui.send(menuKey(menu, "stop"));
        // 2026-12-25: the question first (`menu/confirm.ts`).
        const question = await expectScreen(tui, " . stop this job?");
        expect(question).toContain("no, leave it");
        expect(requests("dispatch_slash_command")).toEqual([]);
        tui.send(menuKey(question, "stop"));
        const sent = await waitWire(tui, () => requests("dispatch_slash_command"), (rows) => rows.length > 0);
        expect(sent.map((row) => (row.params as Record<string, unknown>).command)).toContain("/job cancel fx-job-1");
        expect(tui.screen.dump()).not.toContain("classic shell");
      } finally {
        await tui.kill();
      }
    },
    JOURNEY_MS,
  );

  it(
    "J2: logs on a UMRS job shows its attempts",
    async () => {
      const { tui } = await spawnWork();
      try {
        await idle(tui);
        await tasksOn(tui, "fx-job-1");
        const menu = await openMenu(tui, "fx-job-1");
        expect(menuKey(menu, "logs")).toBe("l");
        tui.send(menuKey(menu, "logs"));
        const frame = await expectScreen(tui, "attempt 1");
        expect(frame).toContain("slurm");
        expect(frame).toContain("traces (1)");
      } finally {
        await tui.kill();
      }
    },
    JOURNEY_MS,
  );

  it(
    "G8: the Tasks list has the plan run",
    async () => {
      const { tui } = await spawnWork();
      try {
        await idle(tui);
        tui.send(CTRL_T);
        await expectScreen(tui, "fx-plan");
      } finally {
        await tui.kill();
      }
    },
    JOURNEY_MS,
  );

  it(
    "D6: Enter on a workflow of /workflow shows its definition: the steps and how to run it",
    async () => {
      const { tui } = await spawnWork(120, 40, { R4_PTY_FIXTURE_RICH: "1" });
      try {
        await idle(tui);
        await typeLine(tui, "/workflow");
        await expectScreen(tui, "fx-residuals");
        tui.send(KEYS.enter);
        const frame = await expectScreen(tui, "how to run");
        expect(frame).toContain("pick");
        expect(frame).toContain("fit");
        expect(frame).toContain("r run");
      } finally {
        await tui.kill();
      }
    },
    JOURNEY_MS,
  );

  it(
    "O4: /models lists the served model",
    async () => {
      const { tui } = await spawnWork();
      try {
        await idle(tui);
        await typeLine(tui, "/models");
        // 2026-12-25 (parity wave, compute IC-04): Models is grouped by source.
        const frame = await expectScreen(tui, "REGISTRY (1)");
        expect(frame).toContain("fixture-model");
      } finally {
        await tui.kill();
      }
    },
    JOURNEY_MS,
  );

  it(
    "PG1: at 80x24 the Compute footer names enter only on a row Enter acts on",
    async () => {
      const { tui } = await spawnWork(80, 24);
      try {
        await idle(tui);
        await typeLine(tui, "/compute");
        await expectScreen(tui, "THIS MACHINE");
        const rows = (): string[] => tui.screen.dump().split("\n");
        // Walk every row; on a machine row the footer has no `enter`.
        let checked = 0;
        for (let i = 0; i < 10; i += 1) {
          const selected = rows().find((row) => row.includes("▌")) ?? "";
          if (/CPU|Memory|GPU/u.test(selected)) {
            expect(rows().at(-1)).not.toContain("enter");
            checked += 1;
          }
          tui.send(KEYS.down);
          await tui.pump(150);
        }
        expect(checked).toBeGreaterThan(0);
      } finally {
        await tui.kill();
      }
    },
    JOURNEY_MS,
  );
});
