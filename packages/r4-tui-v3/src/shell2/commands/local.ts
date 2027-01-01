/**
 * Commands shell2 answers itself (2026-12-24, audit slash.md A13 and A24,
 * teams TEAM-11). The frozen code answers them into classic stores and
 * panes shell2 does not draw (`workspace.backgroundTasks`, the Work pane's
 * teams section), so a typed `/bg` or `/teamup list` printed nothing. Here
 * each is a read and a list of lines for the output page, in the classic
 * wording (`lib/teamup-text.ts`).
 */

import { teamListText } from "../../lib/teamup-text";
import { type BackgroundTask, backgroundLines, sessionJobLines, withSessionJobs } from "./background";
import type { LocalCommand } from "./routes";
import { modeLines } from "../state/mode-notice";
import { type SignIn, signInLines } from "./sign-in";

export interface LocalHost {
  /** shell2's bridge; rejects offline. */
  request(method: string, params: Record<string, unknown>, timeoutMs: number): Promise<unknown>;
  background(): readonly BackgroundTask[];
  now(): number;
  /** The session's mode; absent or "": not known. */
  mode?(): string;
  /** No bridge: the mode cannot change. Absent: there is one. */
  offline?(): boolean;
  /** How the console is signed in; absent: not known. */
  signIn?(): SignIn;
}

const LIST_TIMEOUT_MS = 15_000;

function rec(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

async function teamLines(host: LocalHost): Promise<string[]> {
  const result = rec(await host.request("teamup.list", {}, LIST_TIMEOUT_MS));
  return teamListText(result).split("\n");
}

/** `/bg` (2026-12-30, UX review persona-12): this console's own work, and
 * the jobs the agent started in the session, which only `/compute` listed
 * while `/bg` said `no background work`. A bridge that cannot be asked
 * (offline) leaves the console's own list. */
/** `/bg` waits this long for the session's jobs: its own list is local,
 * and a slow bridge must not hold it back. */
export const JOBS_TIMEOUT_MS = 3_000;

async function backgroundAll(host: LocalHost): Promise<string[]> {
  const own = backgroundLines(host.background(), host.now());
  const jobs = await host.request("list_jobs", { include_completed: true }, JOBS_TIMEOUT_MS).then(sessionJobLines, () => []);
  return withSessionJobs(own, jobs);
}

const LOCAL_RUNS: Readonly<Record<LocalCommand, (host: LocalHost) => Promise<string[]> | string[]>> = {
  bg: backgroundAll,
  teams: teamLines,
  // 2026-12-30 (persona-15): bare `/mode` showed nothing.
  mode: (host) => modeLines(host.mode?.() ?? "", host.offline?.() ?? false),
  // 2026-12-30 (rubric-11): bare `/login` printed one usage line.
  login: (host) => signInLines(host.signIn?.() ?? { credential: "", account: "" }, host.offline?.() ?? false),
};

/** The typed line a local command stands for (the output page's title). */
export const LOCAL_TITLES: Readonly<Record<LocalCommand, string>> = { bg: "/bg", teams: "/teamup list", mode: "/mode", login: "/login" };

/** The lines of one local command; a read that failed rejects. */
export async function localLines(command: LocalCommand, host: LocalHost): Promise<string[]> {
  return LOCAL_RUNS[command](host);
}
