/**
 * Console verbs the r4 CLI answers (tutorial W2, 2026-11-23): the tutorial
 * labs used `!r4 …` for these because the bridge has no verb for them.
 *
 *   /bucket create <project> <alias>   r4 bucket create
 *   /bucket list                       r4 bucket list
 *   /files upload <path> [key] --bucket B [-r]   r4 files upload … --bucket
 *   /files list --bucket B [--prefix P]          r4 files list
 *   /workflow logs <execution-id> [--step S]     r4 workflow logs
 *
 * The CLI reads the same r4 config and environment (R4_SOURCE, R4_PROFILE)
 * as the companion bridge, and not the default venue, so `/workflow logs` asks
 * the site where the session started the run; it runs in the tab's workspace so relative paths
 * mean what they mean to `!`. No credential rides argv here. Demo/offline
 * mode runs none of them (the real CLI would touch the user's real config).
 *
 * Ctrl+C does not stop these yet: it cancels bridge slash calls
 * (slash-in-flight.ts); a CLI child ends at CLI_VERB_TIMEOUT_MS.
 */

import { runCliText, type CliResult, type CliTextKeep } from "../lib/connect";
import { isOfflineBackend } from "../lib/console-mode";
import { resolveWorkspace } from "../lib/resolve-python";
import { actions } from "../stores";

export interface CliRunOptions {
  timeoutMs: number;
  cwd: string;
  /** Which end of a long output to keep (default: the head). */
  keep?: CliTextKeep;
}

export type CliRunner = (args: string[], opts: CliRunOptions) => Promise<CliResult>;

/** Uploads and log reads may take a while; listings are quick. */
export const CLI_VERB_TIMEOUT_MS = 180_000;

let runner: CliRunner = (args, opts) => runCliText(args, opts);

/** Test seam: a fake r4 CLI (null restores the real one). */
export function setCliRunnerForTests(fake: CliRunner | null): void {
  runner = fake ?? ((args, opts) => runCliText(args, opts));
}

/** Run `r4 <args>` and show its output as one notice headed by `label`. */
export async function runCliVerb(label: string, args: string[], keep: CliTextKeep = "head"): Promise<boolean> {
  const res = await runner(args, { timeoutMs: CLI_VERB_TIMEOUT_MS, cwd: resolveWorkspace(), keep });
  const body = res.output || (res.ok ? "(no output)" : "r4 exited with an error");
  actions.sendSystemNotice(res.ok ? `${label}\n${body}` : `${label} failed: ${body}`);
  return res.ok;
}

export const BUCKET_USAGE =
  "bucket — your personal buckets (<you>.<project>.<alias>, results go to its -output pair):\n" +
  "  /bucket list                       list your buckets\n" +
  "  /bucket create <project> <alias>   create a bucket and its -output pair\n" +
  "  /files upload <path> [key] --bucket <bucket> [-r]   upload into it";

/** /bucket create|list — `r4 bucket …`. */
export async function handleBucketCommand(args: string): Promise<{ kind: "handled" }> {
  if (isOfflineBackend()) {
    actions.sendSystemNotice("bucket: requires a live backend");
    return { kind: "handled" };
  }
  const tokens = args.trim().split(/\s+/).filter(Boolean);
  const verb = (tokens[0] ?? "").toLowerCase();
  if (verb === "list" || verb === "ls") {
    await runCliVerb("bucket list", ["bucket", "list"]);
  } else if (verb === "create" && tokens.length === 3) {
    await runCliVerb(`bucket create ${tokens[1]} ${tokens[2]}`, ["bucket", "create", tokens[1]!, tokens[2]!]);
  } else {
    actions.sendSystemNotice(BUCKET_USAGE);
  }
  return { kind: "handled" };
}

export interface BucketUpload {
  path?: string;
  key?: string;
  bucket?: string;
  recursive: boolean;
  /** A flag this verb does not know: the upload is refused with the usage. */
  unknown?: string;
}

type ValueField = "bucket" | "key";

const VALUE_FLAGS: Readonly<Record<string, ValueField>> = { "--bucket": "bucket", "--key": "key" };

/** `--bucket B` / `--bucket=B` (and `--key`): the field, value and words used, else null. */
function valueFlag(word: string, next: string | undefined): { field: ValueField; value?: string; used: number } | null {
  const eq = word.indexOf("=");
  const field = VALUE_FLAGS[eq < 0 ? word : word.slice(0, eq)];
  if (!field) return null;
  return eq < 0 ? { field, value: next, used: 2 } : { field, value: word.slice(eq + 1), used: 1 };
}

/** True when `/files upload` args name a bucket (`--bucket B` or `--bucket=B`). */
export function namesBucket(rest: string[]): boolean {
  return rest.some((word) => word === "--bucket" || word.startsWith("--bucket="));
}

/** One word that is not a value flag: -r, an unknown flag, or a positional. */
function takeWord(out: BucketUpload, positionals: string[], word: string): void {
  if (word === "-r" || word === "--recursive") out.recursive = true;
  else if (word.startsWith("-") && word !== "-") out.unknown ??= word;
  else positionals.push(word);
}

/** `<path> [key] [--bucket B] [-r|--recursive] [--key K]` in any order; any
 * other `-flag` is recorded in `unknown`, never taken as the path or key. */
export function parseBucketUpload(rest: string[]): BucketUpload {
  const out: BucketUpload = { recursive: false };
  const positionals: string[] = [];
  let i = 0;
  while (i < rest.length) {
    const flag = valueFlag(rest[i]!, rest[i + 1]);
    if (flag) out[flag.field] = flag.value;
    else takeWord(out, positionals, rest[i]!);
    i += flag ? flag.used : 1;
  }
  out.path = positionals[0];
  out.key ??= positionals[1];
  return out;
}

/** argv for `r4 files upload` into a bucket. */
export function bucketUploadArgs(up: BucketUpload): string[] {
  const args = ["files", "upload", up.path ?? "", "--bucket", up.bucket ?? ""];
  if (up.key) args.push("--key", up.key);
  if (up.recursive) args.push("--recursive");
  return args;
}

/** `/files upload … --bucket B [-r]`: the CLI upload into a bucket you own. */
export async function uploadToBucket(up: BucketUpload): Promise<void> {
  if (up.unknown) {
    actions.sendSystemNotice(`files upload: unknown option ${up.unknown} — /files upload <path> [key] --bucket <bucket> [-r]`);
    return;
  }
  if (!up.path || !up.bucket) {
    actions.sendSystemNotice("files upload: give a path and a bucket — /files upload <path> --bucket <bucket> [-r]");
    return;
  }
  await runCliVerb(`files upload ${up.path} → ${up.bucket}`, bucketUploadArgs(up));
}

/** `/files list --bucket B [--prefix P]`: the CLI listing of a bucket you own. */
/** The value of `--name V` or `--name=V` in `rest`, if present. */
function optionValue(rest: string[], name: string): string | undefined {
  const at = rest.indexOf(name);
  if (at >= 0) return rest[at + 1];
  return rest.find((word) => word.startsWith(name + "="))?.slice(name.length + 1);
}

export async function listBucket(rest: string[]): Promise<void> {
  const bucket = optionValue(rest, "--bucket");
  if (!bucket) {
    actions.sendSystemNotice("files list: name the bucket — /files list --bucket <bucket> [--prefix P]");
    return;
  }
  const prefix = optionValue(rest, "--prefix");
  const args = ["files", "list", "--bucket", bucket, ...(prefix ? ["--prefix", prefix] : [])];
  await runCliVerb(`files list ${bucket}`, args);
}

/** `/workflow logs <execution-id> [--step S]` — `r4 workflow logs` (args
 * passed intact). A long log keeps its tail: the error is at the end. */
export async function workflowLogsCommand(tokens: string[]): Promise<{ kind: "handled" } | { kind: "insert"; text: string }> {
  const rest = tokens.slice(1);
  if (!rest[0]) return { kind: "insert", text: "/workflow logs " };
  await runCliVerb(`workflow logs ${rest[0]}`, ["workflow", "logs", ...rest], "tail");
  return { kind: "handled" };
}
