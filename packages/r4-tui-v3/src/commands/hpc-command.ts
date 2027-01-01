/**
 * /hpc: what a site measured about itself (ADR-141 D-5, slice 3c).
 *
 *   /hpc                                   r4 hpc capabilities
 *   /hpc capabilities [site] [--partition NAME] [--modules TEXT] [--refresh]
 *   /hpc sites                             r4 hpc sites
 *   /hpc checkup …                         a notice; nothing runs
 *
 * The r4 CLI answers, as for /bucket (cli-verbs.ts): the words go to it as an
 * argv array, never through a shell, and only the flags above are passed on
 * (`--json` and `--raw` are for a terminal). The console starts no check-up:
 * a site admin runs that in a terminal. Measured values are shown as the CLI
 * prints them; nothing here reads, ranks or stores them.
 */

import { runCliText, type CliResult } from "../lib/connect";
import { isOfflineBackend } from "../lib/console-mode";
import { resolveWorkspace } from "../lib/resolve-python";
import { splitSlashWords } from "../lib/source-add-args";
import { actions, workspace } from "../stores";
import { applyOnTab } from "../tabs/registry";
import type { WaveInterceptResult } from "./wave-intercepts";

export type HpcRunner = (args: string[], opts: { timeoutMs: number; cwd: string }) => Promise<CliResult>;

/** A site read is a few seconds per site; `--refresh` asks every site again. */
export const HPC_TIMEOUT_MS = 60_000;

export const HPC_USAGE =
  "usage: /hpc [capabilities [site] [--partition NAME] [--modules TEXT] [--refresh] | sites | checkup]";

export const HPC_CHECKUP_NOTICE =
  "A check-up is started by a site admin in a terminal: r4 hpc checkup <site>";

export const HPC_OFFLINE_NOTICE = "hpc: requires a live backend";

const realRunner: HpcRunner = (args, opts) => runCliText(args, opts);
let runner: HpcRunner = realRunner;

/** Test seam: a fake r4 CLI (null restores the real one). */
export function _setHpcRunnerForTests(fake: HpcRunner | null): void {
  runner = fake ?? realRunner;
}

/** The flags `/hpc capabilities` passes on that take a value. */
const VALUE_FLAGS: ReadonlySet<string> = new Set(["--partition", "--modules"]);

interface Capabilities {
  site?: string;
  values: Map<string, string>;
  refresh: boolean;
}

/** `--flag VALUE` or `--flag=VALUE`: the flag, its value and the words used;
 *  null for any other word. */
function valueFlag(word: string, next: string | undefined): { flag: string; value?: string; used: number } | null {
  const eq = word.indexOf("=");
  const flag = eq < 0 ? word : word.slice(0, eq);
  if (!VALUE_FLAGS.has(flag)) return null;
  return eq < 0 ? { flag, value: next, used: 2 } : { flag, value: word.slice(eq + 1), used: 1 };
}

/** A value the CLI would read as a value: not empty, not another flag. */
function isValue(text: string | undefined): text is string {
  return Boolean(text) && !text!.startsWith("-");
}

/** One word that is not a value flag: `--refresh` or the one site. False for
 *  any other flag (`--json`, `--raw`, `-j`) and for a second site. */
function takeWord(out: Capabilities, word: string): boolean {
  if (word === "--refresh") {
    out.refresh = true;
    return true;
  }
  if (!isValue(word) || out.site !== undefined) return false;
  out.site = word;
  return true;
}

/** The words after `capabilities`, or null when one of them is not accepted. */
function parseCapabilities(rest: string[]): Capabilities | null {
  const out: Capabilities = { values: new Map(), refresh: false };
  let i = 0;
  while (i < rest.length) {
    const flag = valueFlag(rest[i]!, rest[i + 1]);
    if (flag) {
      if (!isValue(flag.value)) return null;
      out.values.set(flag.flag, flag.value);
    } else if (!takeWord(out, rest[i]!)) {
      return null;
    }
    i += flag ? flag.used : 1;
  }
  return out;
}

/** argv for `r4 hpc capabilities`, in one fixed order. */
function capabilitiesArgs(asked: Capabilities): string[] {
  const args = ["hpc", "capabilities"];
  if (asked.site !== undefined) args.push(asked.site);
  for (const flag of VALUE_FLAGS) {
    const value = asked.values.get(flag);
    if (value !== undefined) args.push(flag, value);
  }
  if (asked.refresh) args.push("--refresh");
  return args;
}

/** The r4 argv of a line that runs the CLI; null for a line that is not one. */
export function hpcCliArgs(tokens: string[]): string[] | null {
  const verb = (tokens[0] ?? "").toLowerCase();
  if (verb === "sites") return tokens.length === 1 ? ["hpc", "sites"] : null;
  if (verb !== "" && verb !== "capabilities") return null;
  const asked = parseCapabilities(tokens.slice(1));
  return asked ? capabilitiesArgs(asked) : null;
}

/** Run `r4 <args>` and show what it printed as one notice, on the tab that
 *  asked: the CLI may answer after a tab switch. */
async function runHpc(args: string[]): Promise<WaveInterceptResult> {
  if (isOfflineBackend()) {
    actions.sendSystemNotice(HPC_OFFLINE_NOTICE);
    return { kind: "handled" };
  }
  const tabId = workspace.activeChatTabId;
  const res = await runner(args, { timeoutMs: HPC_TIMEOUT_MS, cwd: resolveWorkspace() });
  const body = res.output || (res.ok ? "(no output)" : "r4 exited with an error");
  applyOnTab(tabId, () => actions.sendSystemNotice(res.ok ? body : `${args.slice(0, 2).join(" ")} failed: ${body}`));
  return { kind: "handled" };
}

/** VERB_INTERCEPTS handler: `rawArgs` is the line after `/hpc`. */
export async function handleHpcCommand(rawArgs: string): Promise<WaveInterceptResult> {
  // Quotes group like every slash line (`--modules "cuda 12"` is one value);
  // an open quote is a mistake, not a guess.
  const { words, unterminated } = splitSlashWords(rawArgs);
  if (unterminated) return { kind: "error", message: HPC_USAGE };
  const tokens = words.map((word) => word.value).filter(Boolean);
  if ((tokens[0] ?? "").toLowerCase() === "checkup") {
    actions.sendSystemNotice(HPC_CHECKUP_NOTICE);
    return { kind: "handled" };
  }
  const args = hpcCliArgs(tokens);
  // A mistake is one error: the dispatcher prints the returned message.
  return args ? runHpc(args) : { kind: "error", message: HPC_USAGE };
}
