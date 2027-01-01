/**
 * TUI-A item 5: the real companion dual wire, not the short legacy-only
 * `fx approve` card. A command and the server-computed file diff must reach
 * the shell2 dock without hiding the policy reason or the per-call answers.
 * The recorder also proves that each keyboard answer goes out exactly once.
 *
 *   R4_PTY_LIVE=1 bun test tests/pty-live/journeys-approval-evidence.test.ts
 */

import { afterAll, describe, expect, it } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { APPROVAL_COMMAND, APPROVAL_DIFF } from "./fixture-bridge/approval-evidence";
import { KEYS, spawnTui, type TuiProcess } from "./driver";

const RUN = process.env.R4_PTY_LIVE === "1";
const suite = RUN ? describe : describe.skip;
const JOURNEY_MS = 60_000;
const SIZES: ReadonlyArray<[number, number]> = [
  [80, 24],
  [80, 32],
  [120, 40],
  [180, 50],
];
const KEYS_LEGEND = "1-2 or ↑↓ enter";
const FENCE_REASON = "protected path: per-call policy approval required";
const PGUP = "\x1b[5~";
const PGDN = "\x1b[6~";
const COMMAND_HEAD = "│ python fit.py --all --write /protected/fit.csv";

interface Entry {
  dir: "in" | "out";
  line: Record<string, unknown>;
}

const dir = RUN ? mkdtempSync(join(tmpdir(), "r4-approval-evidence-")) : "";
let wireSeq = 0;
afterAll(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
});

function wireEntries(file: string): Entry[] {
  return readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line) as Entry);
}

function outgoing(file: string, key: string): Record<string, unknown>[] {
  return wireEntries(file)
    .filter((entry) => entry.dir === "out")
    .map((entry) => entry.line)
    .filter((line) => line.type === key)
    .map((line) => line.payload as Record<string, unknown>);
}

function legacyApprovals(file: string): Record<string, unknown>[] {
  return wireEntries(file)
    .filter((entry) => entry.dir === "out")
    .map((entry) => entry.line.approval_request)
    .filter((request): request is Record<string, unknown> => typeof request === "object" && request !== null);
}

function answers(file: string): Record<string, unknown>[] {
  return wireEntries(file)
    .filter((entry) => entry.dir === "in")
    .map((entry) => entry.line)
    .filter((line) => "approval_response" in line);
}

async function expectScreen(tui: TuiProcess, text: string, timeoutMs = 15_000): Promise<string> {
  const frame = await tui.waitFor(text, timeoutMs);
  expect(frame).toContain(text);
  return frame;
}

async function send(tui: TuiProcess, text: string): Promise<void> {
  tui.send(text);
  await expectScreen(tui, `› ${text}`);
  tui.send(KEYS.enter);
}

async function answerOnce(tui: TuiProcess, done: string): Promise<void> {
  await expectScreen(tui, "▸ 1 Yes, once");
  await expectScreen(tui, "2 No");
  tui.send(KEYS.down);
  await expectScreen(tui, "▸ 2 No");
  tui.send(KEYS.up);
  await expectScreen(tui, "▸ 1 Yes, once");
  await expectScreen(tui, KEYS_LEGEND);
  tui.send(KEYS.enter);
  await expectScreen(tui, done);
}

async function reveal(tui: TuiProcess, text: string, key: string): Promise<string> {
  let frame = tui.screen.dump();
  for (let step = 0; step < 8 && !frame.includes(text); step += 1) {
    tui.send(key);
    await tui.pump(150);
    frame = tui.screen.dump();
  }
  expect(frame).toContain(text);
  return frame;
}

async function commandEvidence(tui: TuiProcess, width: number, height: number): Promise<void> {
  await send(tui, "fx approval command");
  const initial = await expectScreen(tui, "Run the reviewed two-step fit pipeline?");
  expect(initial).toContain(COMMAND_HEAD);
  await reveal(tui, "COMMAND-TAIL-7f3a", PGDN);
  await reveal(tui, COMMAND_HEAD, PGUP);
  const card = await reveal(tui, "COMMAND-TAIL-7f3a", PGDN);
  expect(card).toContain(FENCE_REASON);
  // 2026-12-30 (UX review, rubric-03): at 80x24 the card takes rows from
  // the Thread and shows the whole command; it paged here before.
  if (height === 24) expect(card).toContain(COMMAND_HEAD);
  expect(card).not.toContain("Yes, always");
  await tui.snap(`approval-command-evidence-${width}`);
  await answerOnce(tui, "APPROVAL-COMMAND-EVIDENCE-END");
}

async function diffEvidence(tui: TuiProcess, width: number, height: number): Promise<void> {
  await send(tui, "fx approval diff");
  const initial = await expectScreen(tui, "Apply the reviewed fit-policy change?");
  expect(initial).toContain("--- a/src/fit-policy.ts");
  const card = await reveal(tui, '+let gate = "new"; // DIFF-TAIL-91c2', PGDN);
  expect(card).toContain('-let gate = "old";');
  expect(card).toContain(FENCE_REASON);
  // 2026-12-30 (rubric-03): the whole diff shows at 80x24, with nothing to page.
  if (height === 24) expect(initial).toContain('+let gate = "new"; // DIFF-TAIL-91c2');
  expect(card).not.toContain("Yes, always");
  await tui.snap(`approval-diff-evidence-${width}`);
  await answerOnce(tui, "APPROVAL-DIFF-EVIDENCE-END");
}

function expectWireEvidence(file: string): void {
  const envelopes = outgoing(file, "approval_request");
  expect(envelopes).toHaveLength(2);
  expect(envelopes[0]?.arguments).toEqual({ command: APPROVAL_COMMAND });
  expect(envelopes[1]?.arguments).toEqual({ path: "src/fit-policy.ts", old_text: 'let gate = "old";', new_text: 'let gate = "new"; // DIFF-TAIL-91c2' });
  expect(envelopes.map((envelope) => envelope.request_id)).toEqual([1, 2]);
  expect(envelopes.map((envelope) => envelope.fence_reason)).toEqual([FENCE_REASON, FENCE_REASON]);
  const calls = outgoing(file, "tool_call_start");
  expect(calls.map((call) => [call.tool_call_id, call.name])).toEqual([
    ["call_approval_command", "shell_exec"],
    ["call_approval_diff", "file_edit"],
  ]);
  const legacy = legacyApprovals(file);
  expect(legacy).toHaveLength(2);
  expect(legacy.map((request) => request.id)).toEqual(envelopes.map((envelope) => envelope.request_id));
  expect(legacy[1]?.diff).toBe(APPROVAL_DIFF);
  expect(legacy.map((request) => request.options)).toEqual([
    ["once", "reject"],
    ["once", "reject"],
  ]);
  expect(answers(file)).toEqual([
    { approval_response: { id: "1", decision: "once" } },
    { approval_response: { id: "2", decision: "once" } },
  ]);
}

suite("shell2 real-envelope approval evidence", () => {
  for (const [width, height] of SIZES) {
    it(
      `command + diff + policy at ${width}x${height}; options usable; two answers exactly once`,
      async () => {
        wireSeq += 1;
        const file = join(dir, `wire-${wireSeq}.jsonl`);
        const tui = await spawnTui({
          fixture: true,
          cols: width,
          rows: height,
          extraEnv: { R4_TUI_SHELL: "next", R4_PTY_FIXTURE_RECORD: file },
        });
        try {
          await expectScreen(tui, "Message R4…", 20_000);
          await commandEvidence(tui, width, height);
          await diffEvidence(tui, width, height);
          expectWireEvidence(file);
        } finally {
          await tui.snap(`approval-evidence-final-${width}`);
          await tui.kill();
        }
      },
      JOURNEY_MS,
    );
  }
});
