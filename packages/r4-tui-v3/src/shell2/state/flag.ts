/**
 * Which shell the console starts (UI overhaul plan 2026-11-24, UI-D1):
 * `classic` is the default; `next` is the rewrite in `src/shell2`, selected
 * by `r4 console --shell next`, `--shell=next` or `R4_TUI_SHELL=next`. The
 * argument wins over the environment.
 *
 * Pure: `cli.tsx` imports it before it knows which shell to load.
 */

export type ShellName = "classic" | "next";

export const SHELL_ENV = "R4_TUI_SHELL";

const SHELLS: ReadonlySet<string> = new Set<ShellName>(["classic", "next"]);

/** The value of `--shell <name>` or `--shell=<name>`; undefined when absent. */
function shellArg(argv: readonly string[]): string | undefined {
  const at = argv.indexOf("--shell");
  if (at !== -1) return argv[at + 1] ?? "";
  const joined = argv.find((arg) => arg.startsWith("--shell="));
  return joined?.slice("--shell=".length);
}

export class UnknownShellError extends Error {
  constructor(readonly value: string) {
    super(`unknown shell "${value}": use classic or next`);
    this.name = "UnknownShellError";
  }
}

/** The shell to start. An unknown name is refused, never silently classic:
 * a typo must not look like the new shell changing nothing. */
export function resolveShell(
  argv: readonly string[] = [],
  env: Record<string, string | undefined> = process.env,
): ShellName {
  const fromArg = shellArg(argv);
  const asked = fromArg ?? (env[SHELL_ENV] ?? "").trim();
  // An unset or empty variable asks for nothing; `--shell` with no name is a mistake.
  if (asked === "" && fromArg === undefined) return "classic";
  if (!SHELLS.has(asked)) throw new UnknownShellError(asked);
  return asked as ShellName;
}
