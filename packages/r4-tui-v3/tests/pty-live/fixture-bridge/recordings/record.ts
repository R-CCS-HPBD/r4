/**
 * Recorder for the fixture bridge (lane UX-F1): runs ../server.ts with a
 * frozen clock, plays one scripted console against it and returns the wire
 * log the bridge wrote (wire-out.ts, R4_PTY_FIXTURE_RECORD). The committed
 * `*.jsonl` files beside this module are these logs; journeys-rich.test.ts
 * fails when one no longer matches and rewrites them under R4_PTY_RECORD=1.
 *
 * No PTY, no TUI, no network: a child process and two pipes.
 */

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

type Json = Record<string, unknown>;

export const FROZEN_AT = "2026-11-24T00:00:00.000Z";
/** What the scripted console answers the turn's question with. */
export const ASK_ANSWER = "1-D ak135";
const SERVER = new URL("../server.ts", import.meta.url).pathname;
const STEP_TIMEOUT_MS = 10_000;

/** The scripted console's end of the pipe. */
class Console {
  private readonly lines: Json[] = [];
  private cursor = 0;
  private nextId = 1;
  private wake: (() => void) | null = null;
  private closed = false;

  constructor(private readonly proc: Bun.Subprocess<"pipe", "pipe", "inherit">) {
    void this.read();
  }

  /** Resolves when the bridge process has ended. */
  get exited(): Promise<number> {
    return this.proc.exited;
  }

  send(line: Json): void {
    this.proc.stdin.write(`${JSON.stringify(line)}\n`);
    this.proc.stdin.flush();
  }

  /** Answer the bridge's own questions the way a person would. */
  private answer(line: Json): void {
    const approval = line.approval_request as { id: unknown } | undefined;
    if (approval) this.send({ approval_response: { id: approval.id, decision: "once" } });
    const ask = line.ask_user_request as { id: unknown } | undefined;
    if (ask) this.send({ ask_user_response: { id: ask.id, answer: ASK_ANSWER } });
  }

  private take(raw: string): void {
    if (!raw.trim()) return;
    const line = JSON.parse(raw) as Json;
    this.lines.push(line);
    this.answer(line);
    this.wake?.();
  }

  private async read(): Promise<void> {
    const decoder = new TextDecoder();
    let buffer = "";
    const reader = this.proc.stdout.getReader();
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
      const parts = (buffer + decoder.decode(chunk.value, { stream: true })).split("\n");
      buffer = parts.pop() ?? "";
      parts.forEach((raw) => this.take(raw));
    }
    this.closed = true;
    this.wake?.();
  }

  private nextLine(): Promise<void> {
    if (this.closed) throw new Error("fixture bridge closed before the awaited line");
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("fixture bridge: no line within the step timeout")), STEP_TIMEOUT_MS);
      this.wake = () => {
        clearTimeout(timer);
        resolve();
      };
    });
  }

  /** The next unread line `match` accepts (lines before it are skipped). */
  async until(match: (line: Json) => boolean): Promise<Json> {
    for (;;) {
      while (this.cursor < this.lines.length) {
        const line = this.lines[this.cursor++]!;
        if (match(line)) return line;
      }
      await this.nextLine();
    }
  }

  /** One RPC: resolves with its reply line, failed or not. */
  request(method: string, params: Json = {}): Promise<Json> {
    const id = this.nextId++;
    this.send({ id, method, params });
    return this.until((line) => line.id === id);
  }

  async close(): Promise<void> {
    this.proc.stdin.end();
    await this.proc.exited;
  }
}

export type Script = (console: Console) => Promise<void>;

const teamEvent = (kind: string) => (line: Json) => (line.team_event as Json | undefined)?.kind === kind;

/** The canonical turn, then the reviewer's own session. */
const richScript: Script = async (c) => {
  await c.request("initialize");
  await c.request("send_message", { text: "fx rich" });
  await c.request("inspect_subagent", { session_id: "fx-child-0001", after_id: 0, limit: 100 });
};

/** The turn the model endpoint rate-limits. */
const failScript: Script = async (c) => {
  await c.request("initialize");
  await c.request("send_message", { text: "fx fail" });
};

/** The turn the platform's request quota refuses. */
const quotaScript: Script = async (c) => {
  await c.request("initialize");
  await c.request("send_message", { text: "fx quota" });
};

/** The team-up through one iteration, the workflow through all four steps. */
const workScript: Script = async (c) => {
  await c.request("initialize");
  await c.request("teamup.list");
  await c.request("teamup.status", { session_id: "fxteam-0001" });
  await c.request("teamup.run", { session_id: "fxteam-0001" });
  await c.until(teamEvent("run_finished"));
  await c.request("teamup.status", { session_id: "fxteam-0001" });
  await c.request("workflow.list");
  await c.request("workflow.package", { workflow_name: "fx-residuals" });
  for (let read = 0; read < 5; read += 1) await c.request("workflow.detail", { execution_id: "fxwf-run-0004" });
};

export const RECORDINGS: Record<string, Script> = {
  "fx-rich": richScript,
  "fx-fail": failScript,
  "fx-quota": quotaScript,
  "fx-work": workScript,
};

/** The bridge's environment: the caller's, minus every fixture switch. */
function bridgeEnv(logFile: string): Record<string, string> {
  const inherited = Object.entries(process.env).filter(([name]) => !name.startsWith("R4_PTY_FIXTURE_"));
  return {
    ...(Object.fromEntries(inherited) as Record<string, string>),
    R4_PTY_FIXTURE_FROZEN: FROZEN_AT,
    R4_PTY_FIXTURE_RECORD: logFile,
    R4_PTY_FIXTURE_RICH: "1",
  };
}

/** Run the named script (or `script`, under that name) against a fresh
 * bridge; the wire log as JSONL text. */
export async function record(name: string, script: Script | undefined = RECORDINGS[name]): Promise<string> {
  if (!script) throw new Error(`no recording script named ${name}`);
  const dir = mkdtempSync(join(tmpdir(), "r4-fx-record-"));
  const logFile = join(dir, `${name}.jsonl`);
  const proc = Bun.spawn([process.execPath, SERVER], { stdin: "pipe", stdout: "pipe", stderr: "inherit", env: bridgeEnv(logFile) });
  try {
    const console = new Console(proc);
    await script(console);
    await console.close();
    return readFileSync(logFile, "utf8");
  } finally {
    // A script that threw never reached close(): without this the bridge
    // stays blocked on stdin until the test process exits.
    proc.kill();
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The committed recording's path. */
export function recordingPath(name: string): string {
  return new URL(`./${name}.jsonl`, import.meta.url).pathname;
}

/** Parse a recording into its entries. */
export interface WireEntry {
  t: number;
  dir: "in" | "out";
  line: Json;
}

export function parseRecording(text: string): WireEntry[] {
  return text
    .split("\n")
    .filter((raw) => raw.trim())
    .map((raw) => JSON.parse(raw) as WireEntry);
}
