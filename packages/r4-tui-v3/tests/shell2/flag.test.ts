/**
 * The shell flag (UI overhaul plan 2026-11-24, UI-D1; lane UX-S1):
 * `--shell next` / `R4_TUI_SHELL=next` starts shell2, the classic shell is
 * the default, and a name that is not a shell is refused.
 */

import { describe, expect, it } from "bun:test";
import { join } from "node:path";
import { UnknownShellError, resolveShell } from "../../src/shell2/state/flag";

const PACKAGE = join(import.meta.dir, "..", "..");

describe("resolveShell", () => {
  it("is classic by default", () => {
    expect(resolveShell([], {})).toBe("classic");
    expect(resolveShell(["--demo", "--fresh"], { R4_TUI_SHELL: "" })).toBe("classic");
  });

  it("takes the argument in both spellings", () => {
    expect(resolveShell(["--shell", "next"], {})).toBe("next");
    expect(resolveShell(["--demo", "--shell=next"], {})).toBe("next");
    expect(resolveShell(["--shell", "classic"], {})).toBe("classic");
  });

  it("takes the environment, and the argument wins over it", () => {
    expect(resolveShell([], { R4_TUI_SHELL: "next" })).toBe("next");
    expect(resolveShell([], { R4_TUI_SHELL: " next " })).toBe("next");
    expect(resolveShell(["--shell", "classic"], { R4_TUI_SHELL: "next" })).toBe("classic");
  });

  it("refuses a name that is not a shell, and a flag with no name", () => {
    expect(() => resolveShell(["--shell", "nxt"], {})).toThrow(UnknownShellError);
    expect(() => resolveShell([], { R4_TUI_SHELL: "2" })).toThrow('unknown shell "2": use classic or next');
    expect(() => resolveShell(["--shell"], { R4_TUI_SHELL: "next" })).toThrow(UnknownShellError);
    expect(() => resolveShell(["--shell="], {})).toThrow(UnknownShellError);
  });
});

/** The dev entry, as `r4 console` starts it, with `--smoke` (no rendering). */
function runCli(args: string[], env: Record<string, string> = {}) {
  const proc = Bun.spawnSync([process.execPath, "--preload", "@opentui/solid/preload", "src/cli.tsx", ...args], {
    cwd: PACKAGE,
    env: { ...(process.env as Record<string, string>), R4_TUI_BACKEND: "offline", ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
  return { code: proc.exitCode, stderr: new TextDecoder().decode(proc.stderr) };
}

describe("cli.tsx and the shell flag", () => {
  it("--shell next --smoke loads shell2 and exits clean", () => {
    expect(runCli(["--shell", "next", "--smoke"])).toEqual({ code: 0, stderr: "" });
    expect(runCli(["--smoke"], { R4_TUI_SHELL: "next" })).toEqual({ code: 0, stderr: "" });
  }, 60_000);

  it("the classic smoke start is what it was", () => {
    expect(runCli(["--smoke"]).code).toBe(0);
    expect(runCli(["--shell", "classic", "--smoke"]).code).toBe(0);
  }, 60_000);

  it("an unknown shell is refused with exit code 2 and one line", () => {
    const refused = runCli(["--shell", "nxt", "--smoke"]);
    expect(refused.code).toBe(2);
    expect(refused.stderr.trim()).toBe('r4-console-v3: unknown shell "nxt": use classic or next');
    expect(runCli(["--smoke"], { R4_TUI_SHELL: "nxt" }).code).toBe(2);
  }, 60_000);

  it("--help names the flag and the variable", () => {
    const proc = Bun.spawnSync([process.execPath, "--preload", "@opentui/solid/preload", "src/cli.tsx", "--help"], { cwd: PACKAGE, stdout: "pipe" });
    const help = new TextDecoder().decode(proc.stdout);
    expect(help).toContain("--shell <name>");
    expect(help).toContain("R4_TUI_SHELL=classic|next");
  }, 60_000);
});
