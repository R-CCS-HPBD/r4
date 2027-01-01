/**
 * The sign-in state the app shows (plan UI-D6). Pure. Task ux-w2-02.
 *
 * Two servers answer `GET /auth/session` with different field names:
 *
 *   gateway sidecar:  { user_id, email, is_admin, project_id,
 *                       project_memberships, membership_mode, expires_at }
 *                     expires_at: epoch SECONDS or null
 *   r4 web (laptop):  { user, admin, project, memberships,
 *                       membership_mode: "local", expires_at: null, local: true }
 *
 * `parseAuthSession` reads both into one AuthSession. The answer never
 * carries a token and the app never asks for one (cookie-only).
 */

import type { AuthSession, MembershipMode, ProjectSwitch } from "../types";

/** The `membership_mode` values the app knows; any other value is `token`. */
export const MEMBERSHIP_MODES: readonly MembershipMode[] = ["token", "live", "enforce", "local"];

/** Chip title in token mode (plan UI-D6: "the project switcher is disabled
 * with the reason shown"). */
export const REASON_TOKEN = "The project is fixed by your sign-in token.";
/** Chip title under `r4 web`. */
export const REASON_LOCAL = "A local session has no projects.";
/** Selector title when there is no alternate authorized project. */
export const REASON_ONE = "You belong to one project.";
export const REASON_NONE = "No authorized project memberships are available.";

/* What the bar says in the user's words (UX review 2026-12-30,
 * web-next-persona-15); the title keeps the exact rule. */
const LIVE_NOTICE = {
  label: "Projects: your memberships and your sign-in",
  title: "Live mode permits listed memberships, but a revoked token's own project can remain. It is not a cross-user isolation guarantee.",
} as const;
const ENFORCE_NOTICE = {
  label: "Access is checked for each project",
  title: "Enforce mode checks server-owned membership and access rules on each request. Selecting a project changes neither your user nor your admin rights.",
} as const;

type SessionAnswer = Record<string, unknown>;

function objectOf(value: unknown): SessionAnswer | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  return value as SessionAnswer;
}

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function nonEmpty(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function modeOf(value: unknown): MembershipMode {
  return MEMBERSHIP_MODES.find((mode) => mode === value) ?? "token";
}

function expiryOf(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value * 1000 : null;
}

function userOf(answer: SessionAnswer): string | null {
  return nonEmpty(answer.user_id) ?? nonEmpty(answer.user);
}

function projectOf(answer: SessionAnswer): string {
  return typeof answer.project_id === "string" ? answer.project_id : str(answer.project);
}

function membershipsOf(answer: SessionAnswer): string[] {
  const values = Array.isArray(answer.project_memberships) ? answer.project_memberships : answer.memberships;
  return stringList(values);
}

/**
 * The AuthSession of a `/auth/session` answer, or null when `json` is not
 * one. Field by field:
 *
 * - `user`: `user_id` when it is a non-empty string, else `user` when it is
 *   a non-empty string; neither → return null. Not an object → null.
 * - `email`: a string or "".
 * - `admin`: `is_admin === true || admin === true`.
 * - `project`: `project_id` when a string, else `project` when a string,
 *   else "".
 * - `memberships`: `project_memberships` when an array, else `memberships`
 *   when an array, else []; only its string items, in order.
 * - `membershipMode`: `membership_mode` when one of MEMBERSHIP_MODES, else
 *   `token`.
 * - `expiresAt`: `expires_at` × 1000 when it is a finite number (not a
 *   boolean), else null.
 * - `local`: `local === true`.
 */
export function parseAuthSession(json: unknown): AuthSession | null {
  const answer = objectOf(json);
  if (answer === null) return null;
  const user = userOf(answer);
  if (user === null) return null;
  return {
    user,
    email: str(answer.email),
    admin: answer.is_admin === true || answer.admin === true,
    project: projectOf(answer),
    memberships: membershipsOf(answer),
    membershipMode: modeOf(answer.membership_mode),
    expiresAt: expiryOf(answer.expires_at),
    local: answer.local === true,
  };
}

/**
 * The expiry as a short label for the account bar, at clock `now` (ms).
 * It says what ends: the sign-in (web-next-persona-15).
 *
 * - `expiresAt` null → "".
 * - `expiresAt <= now` → "expired" (never shown as such: the bar says
 *   "sign-in ended").
 * - Less than 60 minutes left → `Signed in · <m> min left`, m = ceil(left / 60 000).
 * - Less than 48 hours left → `Signed in · <h> h left`, h = floor(left / 3 600 000).
 * - Else → `Signed in until <YYYY-MM-DD>` (the UTC date of `expiresAt`).
 */
export function expiryLabel(session: Pick<AuthSession, "expiresAt">, now: number): string {
  const expiresAt = session.expiresAt;
  if (expiresAt === null) return "";
  if (now >= expiresAt) return "expired";
  const left = expiresAt - now;
  if (60 * 60_000 > left) return `Signed in · ${Math.ceil(left / 60_000)} min left`;
  if (48 * 3_600_000 > left) return `Signed in · ${Math.floor(left / 3_600_000)} h left`;
  return `Signed in until ${new Date(expiresAt).toISOString().slice(0, 10)}`;
}

/**
 * Whether the project chip may switch:
 *
 * - `local` true → `{ enabled: false, reason: REASON_LOCAL }`.
 * - mode `token` (or `local`) → `{ enabled: false, reason: REASON_TOKEN }`
 *   (`local` mode with `local` false is read as token).
 * - mode `live` or `enforce`: fewer than two memberships →
 *   `{ enabled: false, reason: REASON_ONE }`; else `{ enabled: true }`
 *   (no `reason` key).
 */
export function projectSwitch(session: AuthSession): ProjectSwitch {
  if (session.local) return { enabled: false, reason: REASON_LOCAL };
  if (session.membershipMode === "token" || session.membershipMode === "local") {
    return { enabled: false, reason: REASON_TOKEN };
  }
  if (session.memberships.length === 0) return { enabled: false, reason: REASON_NONE };
  if (session.memberships.length === 1) return { enabled: false, reason: REASON_ONE };
  return { enabled: true };
}

/** Browser-only project context. Anything outside the server-provided live or
 * enforce memberships is ignored; identity and access rights stay untouched. */
export function sessionWithProject(session: AuthSession, project: string): AuthSession {
  if (!projectSwitch(session).enabled || !session.memberships.includes(project)) return session;
  if (project === session.project) return session;
  return { ...session, project };
}

/** One React key owns every ephemeral resource of this user/project pair. */
export function sessionIdentity(session: Pick<AuthSession, "user" | "project">): string {
  return `${session.user}\u0000${session.project}`;
}

/** Mode wording without implying that legacy live fallback isolates users. */
export function membershipNotice(session: Pick<AuthSession, "membershipMode">): typeof LIVE_NOTICE | typeof ENFORCE_NOTICE | null {
  if (session.membershipMode === "live") return LIVE_NOTICE;
  if (session.membershipMode === "enforce") return ENFORCE_NOTICE;
  return null;
}

/** The headers every console request carries (plan UI-D6): `X-Project-ID`
 * with the selected project; `{}` when the project is "". */
export function projectHeaders(session: Pick<AuthSession, "project">): Record<string, string> {
  return session.project === "" ? {} : { "X-Project-ID": session.project };
}

/** The name the account bar shows: the email when not "", else the user id. */
export function userLabel(session: Pick<AuthSession, "email" | "user">): string {
  return session.email === "" ? session.user : session.email;
}
