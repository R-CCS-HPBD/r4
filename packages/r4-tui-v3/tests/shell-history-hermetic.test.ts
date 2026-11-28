/**
 * Guard (2026-11-23): the terminal pane's shell never writes the user's real
 * shell history during `bun test`.
 *
 * terminal-session / terminal-share run an interactive $SHELL that inherits
 * the real HOME; bash saved their test commands (echo SESS_..., SHAREMARK_...)
 * into the user's real ~/.bash_history on every run. tests/preload-config-home.ts
 * now sets HISTFILE inside the scratch base.
 *
 * The shell runs with HOME pointed at a sentinel dir: a shell that still
 * used the default history file would leave <sentinel>/.bash_history behind.
 * Uses bash explicitly (the leak is bash's default); skips without it.
 */
import { afterAll, describe, expect, it } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { TerminalSession } from "../src/terminal/pty-session";

const BASH = ["/bin/bash", "/usr/bin/bash"].find((p) => existsSync(p));
const sentinel = mkdtempSync(`${tmpdir()}/r4-sentinel-hist-`);

afterAll(() => {
  rmSync(sentinel, { recursive: true, force: true });
});

async function waitFor(cond: () => boolean, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (!cond() && Date.now() < deadline) await Bun.sleep(60);
  return cond();
}

/** Run one command in a fresh pane shell under `home`, then exit the shell. */
async function runShell(home: string, shell: string): Promise<boolean> {
  const saved = { HOME: process.env.HOME, SHELL: process.env.SHELL };
  process.env.HOME = home;
  process.env.SHELL = shell;
  const session = new TerminalSession();
  try {
    session.ensure(60, 10);
    session.write("echo HISTGUARD_$((5*5))\n");
    session.write("exit\n");
    return await waitFor(() => session.status().state === "exited", 8000);
  } finally {
    session.kill();
    process.env.HOME = saved.HOME ?? "";
    process.env.SHELL = saved.SHELL ?? "";
  }
}

describe.skipIf(!BASH || process.platform === "win32")("terminal pane shell history", () => {
  it("HISTFILE is a scratch path from the test preload", () => {
    expect((process.env.HISTFILE ?? "").startsWith(tmpdir())).toBe(true);
  });

  it("an interactive bash leaves nothing under HOME", async () => {
    const exited = await runShell(sentinel, BASH ?? "");
    expect(exited).toBe(true);
    expect(readdirSync(sentinel)).toEqual([]);
  }, 20_000);
});
