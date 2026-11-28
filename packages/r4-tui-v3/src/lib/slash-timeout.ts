/**
 * How long v3 waits for a companion slash command (tutorial W2 F3,
 * 2026-11-23). Every `dispatch_slash_command` waited a fixed 60 s, so
 * `/code run … --timeout 300` was cut off by the console while the script
 * still ran, and `/code test` (180 s default) or `/code compile` (120 s)
 * could never finish a slow run. A `/code run|compile|test` line now waits
 * its own budget plus a margin, never less than the old 60 s.
 *
 * The companion's `--timeout` is PER STEP (r4/src/r4/companion/coding.py
 * `_execute_steps` runs the steps one after another, each with the full
 * timeout): a CMake `/code compile` is configure + build (`_cmake_steps`),
 * a `/code run` of a compiled source not built yet is compile + run
 * (`_compiled_run_steps`, whose compile may itself be CMake's two steps).
 * So the budget is timeout × the most steps the verb can run; a Python or R
 * source (`.py`, `.R`, `--language python|r`) runs one step.
 *
 * The bridge answers reads (status, pollers) during the run: the slash
 * command rides the TURN lane (r4/src/r4/companion/ui/rpc_concurrency.py);
 * another chat turn or mutation queues behind it until it replies.
 */

/** The floor every slash command keeps (the old fixed timeout). */
export const SLASH_RPC_FLOOR_MS = 60_000;

/** Seconds added to the command's own budget: process exit + reply. */
export const SLASH_RPC_MARGIN_S = 10;

/** The companion's defaults when no `--timeout` is given (tui/commands.py `_code_run_*`). */
const CODE_DEFAULT_TIMEOUT_S: Readonly<Record<string, number>> = {
  run: 60,
  compile: 120,
  build: 120,
  check: 120,
  test: 180,
  tests: 180,
};

/** Most steps one verb runs for a compiled source (coding.py, see the header). */
const CODE_MAX_STEPS: Readonly<Record<string, number>> = {
  run: 3,
  compile: 2,
  build: 2,
  check: 2,
  test: 1,
  tests: 1,
};

const CODE_NAMES = new Set(["code", "coding"]);

const INTERPRETED_SOURCE = /\.(py|r)$/i;
const INTERPRETED_LANGUAGES = new Set(["python", "py", "r"]);

/** The words before a `--` passthrough (the script's own args come after it). */
function ownWords(tokens: string[]): string[] {
  const stop = tokens.indexOf("--");
  return stop < 0 ? tokens : tokens.slice(0, stop);
}

/** The last `--timeout N` value (as tui/commands.py `_parse_code_options` keeps it), if a positive number. */
function explicitTimeoutS(head: string[]): number | undefined {
  const at = head.lastIndexOf("--timeout");
  if (at < 0) return undefined;
  const value = Number(head[at + 1]);
  return Number.isFinite(value) && value > 0 ? value : undefined;
}

/** True when the line names a Python/R source or language: one step. */
function interpreted(head: string[]): boolean {
  if (head.some((word) => INTERPRETED_SOURCE.test(word))) return true;
  const at = Math.max(head.lastIndexOf("--language"), head.lastIndexOf("--lang"));
  return at >= 0 && INTERPRETED_LANGUAGES.has((head[at + 1] ?? "").toLowerCase());
}

/** The `/code` sub-verb of a line (run|compile|test), else undefined. */
function codeVerb(tokens: string[]): string | undefined {
  const name = (tokens[0] ?? "").replace(/^\//, "").toLowerCase();
  if (!CODE_NAMES.has(name)) return undefined;
  const sub = (tokens[1] ?? "").toLowerCase();
  return Object.hasOwn(CODE_DEFAULT_TIMEOUT_S, sub) ? sub : undefined;
}

/** The companion's per-step timeout for a `/code run|compile|test` line; undefined for any other line. */
export function codeCommandTimeoutS(line: string): number | undefined {
  const tokens = line.trim().split(/\s+/);
  const sub = codeVerb(tokens);
  if (sub === undefined) return undefined;
  return explicitTimeoutS(ownWords(tokens.slice(2))) ?? CODE_DEFAULT_TIMEOUT_S[sub];
}

/** Seconds the whole line may run: per-step timeout × the steps it can run. */
export function codeCommandBudgetS(line: string): number | undefined {
  const tokens = line.trim().split(/\s+/);
  const sub = codeVerb(tokens);
  const perStep = codeCommandTimeoutS(line);
  if (sub === undefined || perStep === undefined) return undefined;
  const steps = interpreted(ownWords(tokens.slice(2))) ? 1 : (CODE_MAX_STEPS[sub] ?? 1);
  return perStep * steps;
}

/** The dispatch_slash_command timeout for a line: max(60 s, own budget + 10 s). */
export function slashRpcTimeoutMs(line: string): number {
  const seconds = codeCommandBudgetS(line);
  if (seconds === undefined) return SLASH_RPC_FLOOR_MS;
  return Math.max(SLASH_RPC_FLOOR_MS, (seconds + SLASH_RPC_MARGIN_S) * 1000);
}

/** The "running…" notice for a line that may outlast the floor, else null. */
export function longSlashNotice(line: string): string | null {
  const ms = slashRpcTimeoutMs(line);
  if (ms <= SLASH_RPC_FLOOR_MS) return null;
  const sub = line.trim().split(/\s+/)[1] ?? "run";
  return (
    `code ${sub.toLowerCase()}: running (up to ${Math.round(ms / 1000)} s) — panes keep updating; ` +
    "Ctrl+C stops it; chat sent now waits for it (use /term for runs you watch live)"
  );
}
