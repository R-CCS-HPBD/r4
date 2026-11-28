/**
 * Test preload (bunfig.toml [test].preload): every `bun test` run gets a
 * scratch config home, so nothing under test reads or writes the user's
 * real ~/.config/r4 (prompt history, statusline, keymap overrides, the tab
 * layout that the next real launch would auto-resume — TUI audit r2
 * #34/#46). A test that needs its own home still sets R4_CONFIG_HOME and
 * restores the previous value afterwards (never `delete`).
 *
 * R4_TEST_DEFAULT_CONFIG_HOME names this shared default: layout writes stay
 * off there (src/tabs/layout-persist.ts layoutWritesAllowed).
 *
 * 2026-11-23: the Python side (the companion bridge every chat tab spawns,
 * and the `r4` CLI the console shells out to) then read only
 * `$XDG_CONFIG_HOME/r4`, else `~/.config/r4`. About 45 test files
 * start the real bridge, and each one's `initialize` saved an empty session
 * into the maintainer's real ~/.config/r4/companion/sessions.db (17k rows
 * since 2026-11-09) and read the real config.json. So the scratch dir is now
 * an XDG base: XDG_CONFIG_HOME=<scratch>, R4_CONFIG_HOME=<scratch>/r4 (the
 * same dir both sides resolve), and R4_COMPANION_DB and R4_SESSION_BUS_DIR
 * inside it (those overrides win over the config home on the Python side, so
 * an outer value would otherwise leak through, and an older installed r4
 * that ignores XDG for them still stays in the scratch dir). The caller's own values are kept in
 * R4_TEST_REAL_* for the opt-in live-backend PTY leg (tests/pty-live/driver.ts).
 *
 * Later on 2026-11-23 the Python side learned R4_CONFIG_HOME too (one rule
 * with src/lib/config-home.ts, and it outranks XDG_CONFIG_HOME there). An
 * outer R4_CONFIG_HOME (a developer shell) was kept here, so it would now
 * steer the bridge as well as the console into a real home: the run always
 * gets <scratch>/r4, and the outer value waits in R4_TEST_REAL_R4_CONFIG_HOME.
 *
 * 2026-11-23: the terminal-pane tests (terminal-session, terminal-share) run
 * an interactive $SHELL under the real HOME, and bash appended their test
 * commands to the user's real ~/.bash_history on every run. HISTFILE now
 * points into the scratch base too (tests/shell-history-hermetic.test.ts).
 *
 * 2026-11-23: /tmp ran out of inodes with 68,830 leaked r4-tui-test-home-*
 * bases: `bun test` (1.3.x) never fires process "exit" listeners, so the old
 * cleanup never ran. The base is now removed by a global afterAll; a run
 * killed before that (timeout, SIGKILL) is reaped by the next run's sweep
 * (dead pid in the name). No signal handler here on purpose:
 * tests/exit-shells-signals.test.ts emits SIGTERM/SIGINT/SIGHUP in-process.
 * scripts/run-tests.ts also runs every batch under a per-run TMPDIR that it
 * removes when the run ends or is interrupted (tests/tmp-leak.test.ts).
 */
import { afterAll } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const env = process.env;

/** `r4-tui-test-home-<pid>-XXXXXX`: the pid lets a later run reap a base
 * whose run was killed before its afterAll ran. */
const BASE_PREFIX = "r4-tui-test-home-";
const STALE_NAME = /^r4-tui-test-home-(\d+)-/;
/** A dead-pid base younger than this is left alone (a pid from another pid
 * namespace sharing /tmp looks dead from here). */
const STALE_AGE_MS = 10 * 60_000;

function removeQuietly(path: string): void {
  try {
    rmSync(path, { recursive: true, force: true });
  } catch {
    /* best effort */
  }
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

function isStaleBase(root: string, name: string, now: number): boolean {
  const pid = Number(STALE_NAME.exec(name)?.[1] ?? 0);
  if (!pid || pidAlive(pid)) return false;
  try {
    return now - statSync(join(root, name)).mtimeMs > STALE_AGE_MS;
  } catch {
    return false;
  }
}

/** Remove the bases of runs that died (SIGKILL, timeout) without cleanup. */
export function sweepStaleBases(root: string = tmpdir(), now: number = Date.now()): number {
  let names: string[];
  try {
    names = readdirSync(root);
  } catch {
    return 0;
  }
  const stale = names.filter((name) => isStaleBase(root, name, now));
  for (const name of stale) removeQuietly(join(root, name));
  return stale.length;
}

function scratchBase(): string {
  sweepStaleBases();
  const base = mkdtempSync(join(tmpdir(), `${BASE_PREFIX}${process.pid}-`));
  const remove = () => removeQuietly(base);
  // `bun test` never emits "exit" (nor "beforeExit") to JS listeners, so the
  // exit hook alone leaked one base per run (2026-11-23). A preload's
  // afterAll is global: it runs once, after the last test file.
  afterAll(remove);
  process.on("exit", remove);
  return base;
}

type Swapped = "XDG_CONFIG_HOME" | "R4_COMPANION_DB" | "R4_SESSION_BUS_DIR" | "R4_CONFIG_HOME";
const SWAPPED: readonly Swapped[] = ["XDG_CONFIG_HOME", "R4_COMPANION_DB", "R4_SESSION_BUS_DIR", "R4_CONFIG_HOME"];

function keepReal(name: Swapped): void {
  const key = `R4_TEST_REAL_${name}`;
  if (env[key] === undefined) env[key] = env[name] ?? "";
}

if (!env.R4_TEST_SCRATCH_XDG) {
  const base = scratchBase();
  const r4Home = join(base, "r4");
  mkdirSync(join(r4Home, "companion"), { recursive: true });
  for (const name of SWAPPED) keepReal(name);
  env.R4_TEST_SCRATCH_XDG = base;
  env.XDG_CONFIG_HOME = base;
  env.R4_COMPANION_DB = join(r4Home, "companion", "sessions.db");
  env.R4_SESSION_BUS_DIR = join(r4Home, "session-bus");
  env.HISTFILE = join(base, "shell_history");
  env.R4_CONFIG_HOME = r4Home;
  env.R4_TEST_DEFAULT_CONFIG_HOME = r4Home;
}
