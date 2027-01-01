/**
 * The directory a file or a git diff is read from (audit section D-3,
 * 2026-12-24): the session's workspace. The viewer read `process.cwd()`
 * and the app passed no root, while the bridge runs in the launch
 * workspace (`R4_TUI_WORKSPACE`) and moves into a worktree after
 * `/worktree <name>` (or when auto mode makes one): a relative artifact
 * path then opened the other checkout's file, or was refused.
 *
 * `worktree.list` says where the session works: the row named by `current`
 * (its `path`), else `workspace_root`. No answer (an older bridge, offline):
 * the launch workspace.
 */

type Rec = Record<string, unknown>;

function rec(value: unknown): Rec {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Rec) : {};
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** The path of the worktree the session is in; "" when it is in none. */
function currentWorktree(reply: Rec): string {
  const current = text(reply.current);
  if (current === "") return "";
  const rows = Array.isArray(reply.worktrees) ? reply.worktrees.map(rec) : [];
  return text(rows.find((row) => text(row.id) === current)?.path);
}

/** The root a `worktree.list` reply names, else `fallback`. Pure. */
export function rootOfWorktrees(reply: unknown, fallback: string): string {
  const record = rec(reply);
  return currentWorktree(record) || text(record.workspace_root) || fallback;
}

export const ROOT_TIMEOUT_MS = 5_000;

export interface RootDeps {
  request(method: string, params?: Record<string, unknown>, timeoutMs?: number): Promise<unknown>;
  /** The launch workspace (`lib/resolve-python.ts` `launchWorkspace`). */
  launch(): string;
}

/** A directory to read in. `why`: it is the launch workspace, because the
 * session's own could not be read, and the reason. */
export interface FoundRoot {
  root: string;
  why?: string;
}

function reason(err: unknown): string {
  return ((err instanceof Error ? err.message : String(err)).split("\n")[0] ?? "").trim();
}

/** The session's workspace root, asked for at each read (a read is the
 * user's own key; nothing polls it). Never rejects. A bridge without the
 * method has no worktrees: the launch workspace is the session's. */
export async function sessionRoot(deps: RootDeps): Promise<FoundRoot> {
  try {
    const root = rootOfWorktrees(await deps.request("worktree.list", {}, ROOT_TIMEOUT_MS), "");
    return root === "" ? { root: deps.launch(), why: "the bridge named no folder" } : { root };
  } catch (err) {
    const why = reason(err);
    return /unknown method/iu.test(why) ? { root: deps.launch() } : { root: deps.launch(), why };
  }
}

/** What a read-only view says when it shows the launch workspace instead. */
export function launchNote(found: FoundRoot): string {
  return `the session's folder is not known (${found.why ?? ""}): read in ${found.root}`;
}

/** The root for a list that is acted on, or for a write (2026-12-25): the
 * session's own, or a refusal; never another checkout's. */
export function knownRoot(found: FoundRoot): string {
  if (found.why !== undefined) throw new Error(`the session's folder is not known (${found.why})`);
  return found.root;
}
