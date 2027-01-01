/**
 * `R4: Open Console in Editor` (ADR-103, VP-0): the console itself in an
 * editor-area terminal, so every console function is reachable from VS Code
 * while the native ones land. No vscode import: the spec is unit-tested.
 */

export interface ConsoleTerminalSpec {
  name: string;
  shellPath: string;
  shellArgs: string[];
  cwd: string | undefined;
  env: Record<string, string>;
}

/** The terminal that runs `r4 console` in the workspace folder. `r4 console`
 * pins the console's workspace to its launch directory, so cwd is enough;
 * R4_TUI_WORKSPACE is set too for a console started some other way. */
export function consoleTerminalSpec(cliPath: string, workspaceFolder: string | undefined): ConsoleTerminalSpec {
  return {
    name: "R4 Console",
    shellPath: cliPath,
    shellArgs: ["console"],
    cwd: workspaceFolder,
    env: workspaceFolder ? { R4_TUI_WORKSPACE: workspaceFolder } : {},
  };
}

export interface CliLookup {
  /** `process.platform`; injected by the unit test. */
  platform?: string;
  /** Windows' PATHEXT. */
  pathExt?: string;
}

const DEFAULT_PATHEXT = ".COM;.EXE;.BAT;.CMD";

/** The file names a bare program name stands for: on Windows `r4` is found
 * as r4.exe or r4.cmd (PATHEXT; file names there ignore case), elsewhere as
 * itself. */
function programNames(cliPath: string, lookup: CliLookup): string[] {
  if (lookup.platform !== "win32") return [cliPath];
  const extensions = (lookup.pathExt || DEFAULT_PATHEXT).split(";").filter(Boolean);
  return [cliPath, ...extensions.map((extension) => `${cliPath}${extension}`)];
}

function onPath(cliPath: string, pathEnv: string | undefined, isExecutable: (file: string) => boolean, lookup: CliLookup): boolean {
  const windows = lookup.platform === "win32";
  const dirs = (pathEnv ?? "").split(windows ? ";" : ":").filter(Boolean);
  const names = programNames(cliPath, lookup);
  const separator = windows ? "\\" : "/";
  return dirs.some((dir) => names.some((name) => isExecutable(`${dir}${separator}${name}`)));
}

/**
 * Why `r4 console` cannot start, or "" when the program is there (review
 * 2026-12-30: a missing r4 opened a terminal that closed at once). A bare
 * name is looked up on PATH as the terminal would, on Windows with the
 * PATHEXT extensions.
 */
export function consoleCliProblem(
  cliPath: string,
  pathEnv: string | undefined,
  isExecutable: (file: string) => boolean,
  lookup: CliLookup = { platform: process.platform, pathExt: process.env.PATHEXT },
): string {
  if (cliPath.includes("/") || cliPath.includes("\\")) {
    return isExecutable(cliPath) ? "" : `R4: r4 was not found at ${cliPath}. Set r4.cliPath to the r4 program.`;
  }
  return onPath(cliPath, pathEnv, isExecutable, lookup) ? "" : `R4: the program "${cliPath}" is not on PATH. Install r4, or set r4.cliPath to where it is.`;
}
