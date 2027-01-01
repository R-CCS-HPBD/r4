/**
 * Who is signed in, in words (UX review 2026-12-30, tui-classic-persona-12
 * and rubric-15): the status bar read "? · key-only(fixture)" and
 * "? · signed-out", and neither /connect nor /health said who the account
 * is. One wording for the status bar, the /connect menu and /health. Pure.
 */

export interface IdentityFacts {
  /** Account name of a token sign-in ("" without one). */
  username: string;
  /** Active project id ("" or "?" when none is chosen). */
  project: string;
  /** "token" | "api-key" | "none" | "" (a bridge that predates the field). */
  credential: string;
  /** The r4 profile the credentials come from. */
  profile: string;
}

const NO_PROJECT = "no project";

function projectWords(project: string): string {
  return project && project !== "?" ? project : NO_PROJECT;
}

/** True when the bridge reported that no credential exists. */
export function isSignedOut(credential: string): boolean {
  return credential === "none";
}

/** The status bar's identity: `alice@seismo`, `API key only (default) ·
 * seismo`, `not signed in · seismo`. The sign-in state leads: a narrow bar
 * cuts the label's end, and that must be the project, not who is signed in
 * ("seismo-long-proje…" said nothing about it). A project that is not
 * chosen is left out, not shown as "?" (the bar is short of room at 80
 * columns; /health says "no project chosen"). */
export function identityLabel(facts: IdentityFacts): string {
  const project = projectWords(facts.project);
  const tail = project === NO_PROJECT ? "" : ` · ${project}`;
  if (facts.username) return tail ? `${facts.username}@${project}` : facts.username;
  if (facts.credential === "api-key") return `API key only (${facts.profile})${tail}`;
  if (isSignedOut(facts.credential)) return `not signed in${tail}`;
  // No credential state reported (the backend is starting, or a bridge that
  // predates the field): the profile is all that is known, not "default/?".
  return tail ? `${facts.profile}/${project}` : `profile ${facts.profile}`;
}

/** One sentence for /health. */
export function accountSentence(facts: IdentityFacts): string {
  const named = projectWords(facts.project);
  const project = named === NO_PROJECT ? "no project chosen" : `project ${named}`;
  if (facts.username) return `signed in as ${facts.username} (${project})`;
  if (facts.credential === "api-key") {
    return `an API key of profile ${facts.profile} is in use, no user name (${project})`;
  }
  if (isSignedOut(facts.credential)) return "not signed in (type /connect to sign in)";
  return `profile ${facts.profile}, sign-in state not reported (${project})`;
}

/** The connection chips of the status bar: one chip per service that is not
 * connected, problems first, then one chip naming every connected service
 * ("gateway UMRS HPC ok"). Three "x:connected" chips did not fit 120
 * columns once they were spelled out, and a problem must not be the chip
 * that is dropped. */
export function connectionLabels(c: { gateway: string; umrs: string; hpc: string }): Array<{ label: string; ok: boolean }> {
  const edges: Array<[string, string]> = [
    ["gateway", c.gateway],
    ["UMRS", c.umrs],
    ["HPC", c.hpc],
  ];
  const down = edges.filter(([, state]) => state !== "connected");
  const up = edges.filter(([, state]) => state === "connected").map(([name]) => name);
  const chips = down.map(([name, state]) => ({ label: `${name}:${state}`, ok: false }));
  if (up.length > 0) chips.push({ label: `${up.join(" ")} ok`, ok: true });
  return chips;
}

/** What the status bar's short labels mean: wording kept for the help
 * overlay, which does not show it yet (nothing prints it today). */
export const STATUS_LEGEND = [
  "gateway / UMRS / HPC: the three services R4 talks to (ok = connected; else degraded, disconnected, connecting)",
  "web: what the agent may reach on the web (off, allow = listed sites, public, not set)",
  "search: the web search service of this session (up, down, none; not shown until it is known)",
  "notices: unread notices in the Activity log",
];
