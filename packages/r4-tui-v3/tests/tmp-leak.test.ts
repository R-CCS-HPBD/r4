/**
 * Guard (2026-11-23): a test run leaves nothing behind in tmpdir().
 *
 * /tmp (tmpfs, ~1M inodes) ran out of inodes with 68,830 leaked
 * r4-tui-test-home-* scratch bases: tests/preload-config-home.ts removed its
 * base in process.on("exit"), which `bun test` never fires. Each case runs a
 * child under its own TMPDIR and counts what is left there afterwards.
 */
import { afterAll, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sweepStaleBases } from "./preload-config-home";

const ROOT = join(import.meta.dir, "..");
const CHILD = "./tests/fixtures/tmp-leak-child.ts";
const probes: string[] = [];

afterAll(() => {
  for (const dir of probes) rmSync(dir, { recursive: true, force: true });
});

function probeDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "r4-tmp-leak-probe-"));
  probes.push(dir);
  return dir;
}

/** A child env as a fresh shell would give it: no inherited scratch base. */
function childEnv(tmp: string, extra: Record<string, string> = {}): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) if (value !== undefined) env[key] = value;
  delete env.R4_TEST_SCRATCH_XDG;
  return { ...env, TMPDIR: tmp, ...extra };
}

function spawnIn(tmp: string, cmd: string[], extra: Record<string, string> = {}) {
  return Bun.spawn(cmd, { cwd: ROOT, env: childEnv(tmp, extra), stdout: "ignore", stderr: "ignore" });
}

async function waitFor(cond: () => boolean, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (!cond() && Date.now() < deadline) await Bun.sleep(50);
  return cond();
}

describe("test runs leave no temp dirs", () => {
  it("a plain `bun test` run removes its scratch config base", async () => {
    const tmp = probeDir();
    const code = await spawnIn(tmp, ["bun", "test", CHILD]).exited;
    expect(code).toBe(0);
    expect(readdirSync(tmp)).toEqual([]);
  }, 30_000);

  it("scripts/run-tests.ts removes its run root", async () => {
    const tmp = probeDir();
    const code = await spawnIn(tmp, ["bun", "scripts/run-tests.ts", CHILD]).exited;
    expect(code).toBe(0);
    expect(readdirSync(tmp)).toEqual([]);
  }, 30_000);

  it("scripts/run-tests.ts interrupted mid-test still removes everything", async () => {
    const tmp = probeDir();
    const proc = spawnIn(tmp, ["bun", "scripts/run-tests.ts", CHILD], { R4_TMP_LEAK_SLOW_MS: "20000" });
    const started = () =>
      readdirSync(tmp).some((run) => {
        const inner = join(tmp, run);
        return existsSync(inner) && readdirSync(inner).some((n) => n.startsWith("r4-tui-test-home-"));
      });
    expect(await waitFor(started, 15_000)).toBe(true);
    proc.kill("SIGTERM");
    expect(await proc.exited).toBe(143);
    expect(readdirSync(tmp)).toEqual([]);
  }, 30_000);
});

describe("sweepStaleBases", () => {
  it("reaps old bases of dead runs, keeps live or recent ones", async () => {
    const tmp = probeDir();
    const dead = Bun.spawn(["true"]);
    await dead.exited;
    const old = (Date.now() - 3_600_000) / 1000;
    const make = (name: string, aged: boolean) => {
      mkdirSync(join(tmp, name, "r4"), { recursive: true });
      if (aged) utimesSync(join(tmp, name), old, old);
    };
    make(`r4-tui-test-home-${dead.pid}-old`, true);
    make(`r4-tui-test-home-${dead.pid}-new`, false);
    make(`r4-tui-test-home-${process.pid}-live`, true);
    make("r4-tui-test-home-legacy", true);
    expect(sweepStaleBases(tmp)).toBe(1);
    expect(readdirSync(tmp).sort()).toEqual([
      `r4-tui-test-home-${dead.pid}-new`,
      `r4-tui-test-home-${process.pid}-live`,
      "r4-tui-test-home-legacy",
    ].sort());
  });
});
