/**
 * The app's few non-stream HTTP calls: who is signed in, sign out, the
 * session list. Commands and the op stream go through the console-ui
 * Transport, not here. Task ux-w2-03.
 *
 * Every call takes an ApiFetch (the browser's `fetch`, or a test double),
 * sends `credentials: "same-origin"` (the cookie; the app never holds a
 * token) and never throws: a network error, a refusal and an unreadable
 * answer all come back as values.
 */

import type { ApiFetch, AuthSession, AuthStatus, ListResult, SessionSummary } from "../types";
import { API_BASE, AUTH_LOGOUT_PATH, AUTH_SESSION_PATH, SESSION_LIST_LIMIT } from "../types";

/** The body as JSON, or undefined when it is not JSON. Read the body once
 * with `res.text()` and hand the text here. */
function parseJson(body: string): unknown {
  try {
    return JSON.parse(body) as unknown;
  } catch {
    return undefined;
  }
}

/** `json` as a record, or undefined for null, arrays and scalars. */
function asRecord(json: unknown): Record<string, unknown> | undefined {
  if (typeof json !== "object" || json === null || Array.isArray(json)) return undefined;
  return json as Record<string, unknown>;
}

/** The field when it is a string, else "". */
function textField(row: Record<string, unknown>, key: string): string {
  const value = row[key];
  return typeof value === "string" ? value : "";
}

/** `updated_at` as epoch ms: a finite number is epoch seconds, a string goes
 * through Date.parse; NaN and anything else are 0. */
function timeField(value: unknown): number {
  if (typeof value === "number") return Number.isFinite(value) ? value * 1000 : 0;
  if (typeof value !== "string") return 0;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? 0 : parsed;
}

/** The message a refused answer carries, or "" when it carries none. */
function bodyMessage(body: string): string {
  const json = asRecord(parseJson(body));
  if (json === undefined) return "";
  if (typeof json.detail === "string") return json.detail;
  const error = json.error;
  if (typeof error === "string") return error;
  const record = asRecord(error);
  if (record !== undefined && typeof record.message === "string") return record.message;
  return "";
}

/** The thrown value as the error text the app shows. */
function thrownMessage(thrown: unknown): string {
  return thrown instanceof Error ? thrown.message : String(thrown);
}

/**
 * The error text of a refused answer:
 *
 * - `body` is JSON with a string `detail` → that string (the hosted routes);
 * - else JSON with `error.message` a string → that string (`r4 web`);
 * - else JSON with `error` a string → that string;
 * - else `HTTP <status>`.
 *
 * A string longer than 200 characters is cut to 200.
 */
export function errorMessage(status: number, body: string): string {
  const message = bodyMessage(body);
  return (message === "" ? `HTTP ${status}` : message).slice(0, 200);
}

/**
 * The rows of a `GET /sessions` answer (`{ snapshots: [...], count }`).
 * Not an object, or `snapshots` not an array → [].
 * One SessionSummary per item that is an object with a non-empty string
 * `session_id`, in order; other items are skipped:
 *
 * - `sid`: `session_id`.
 * - `title`: `name` when a string, else "".
 * - `state`: `archived` when `archived_at` is a non-empty string (the
 *   local server keeps the run state in `state` and stamps the archive
 *   beside it); else `state` when a string, else "".
 * - `venue`: `venue` when a string, else "".
 * - `updatedAt`: `updated_at` read as a time: a finite number is epoch
 *   SECONDS (× 1000); a string goes through `Date.parse`; anything else, or
 *   NaN → 0.
 */
export function parseSessionList(json: unknown): SessionSummary[] {
  const snapshots = asRecord(json)?.snapshots;
  if (!Array.isArray(snapshots)) return [];
  return snapshots.flatMap((item) => {
    const row = asRecord(item);
    const sid = row?.session_id;
    if (row === undefined || typeof sid !== "string" || sid === "") return [];
    return [
      {
        sid,
        title: textField(row, "name"),
        state: textField(row, "archived_at") !== "" ? "archived" : textField(row, "state"),
        venue: textField(row, "venue"),
        updatedAt: timeField(row.updated_at),
      },
    ];
  });
}

/**
 * Who is signed in: `GET /auth/session` with headers
 * `{ accept: "application/json", ...headers }`.
 *
 * `parse` reads the JSON body (the mount passes lib/auth.ts
 * `parseAuthSession`; this module does not import it).
 *
 * - 200 and `parse` of the JSON body gives a session →
 *   `{ kind: "signed-in", session }`.
 * - 200 but the body is not JSON or not a session →
 *   `{ kind: "error", message: "unreadable session answer" }`.
 * - 401 → `{ kind: "signed-out" }`.
 * - Any other status → `{ kind: "error", message: errorMessage(status, body) }`.
 * - fetch throws → `{ kind: "error", message }` with the Error's message
 *   (or `String(thrown)`).
 */
export async function loadAuth(
  fetch: ApiFetch,
  parse: (json: unknown) => AuthSession | null,
  headers: Record<string, string> = {},
  signal?: AbortSignal,
): Promise<AuthStatus> {
  try {
    const res = await fetch(AUTH_SESSION_PATH, {
      method: "GET",
      headers: { accept: "application/json", ...headers },
      credentials: "same-origin",
      ...(signal === undefined ? {} : { signal }),
    });
    const body = await res.text();
    if (res.status === 401) return { kind: "signed-out" };
    if (res.status !== 200) return { kind: "error", message: errorMessage(res.status, body) };
    const json = parseJson(body);
    if (json === undefined) return { kind: "error", message: "unreadable session answer" };
    const session = parse(json);
    if (session === null) return { kind: "error", message: "unreadable session answer" };
    return { kind: "signed-in", session };
  } catch (thrown) {
    return { kind: "error", message: thrownMessage(thrown) };
  }
}

/**
 * Sign out: `POST /auth/logout` with headers
 * `{ "content-type": "application/json" }` and body `"{}"`.
 * True when the answer is ok (2xx); false on any other status or when
 * fetch throws.
 */
export async function logout(fetch: ApiFetch, signal?: AbortSignal): Promise<boolean> {
  try {
    const res = await fetch(AUTH_LOGOUT_PATH, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
      credentials: "same-origin",
      ...(signal === undefined ? {} : { signal }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * The session list: `GET ${base}/sessions?limit=${SESSION_LIST_LIMIT}`
 * with headers `{ accept: "application/json", ...headers }` (`headers`
 * carries `X-Project-ID`). `base` defaults to API_BASE; a trailing `/` of
 * `base` is dropped.
 *
 * - ok, JSON body → `{ ok: true, sessions: parseSessionList(json) }`.
 * - ok but not JSON → `{ ok: false, error: "unreadable session list" }`.
 * - Not ok → `{ ok: false, error: errorMessage(status, body), status }`.
 * - fetch throws → `{ ok: false, error }` with the Error's message (no
 *   `status`).
 */
export async function listSessions(
  fetch: ApiFetch,
  headers: Record<string, string> = {},
  base: string = API_BASE,
  signal?: AbortSignal,
): Promise<ListResult> {
  return readSessions(fetch, "", headers, base, signal);
}

/**
 * The archived conversations: `listSessions` with
 * `&state=archived&include_archived=true`. The hosted list leaves archived
 * rows out unless it is asked for them (UMRS
 * `umrs_r4/api/companion_sessions.py`), so after a reload they were listed
 * nowhere (UX review 2026-12-30, web-next-rubric-15). It is a question of
 * its own so that old archived rows never take the places of the
 * `SESSION_LIST_LIMIT` conversations in use. `r4 web` knows no such filter
 * and answers with its whole list: only the archived rows of an answer are
 * returned.
 */
export async function listArchived(
  fetch: ApiFetch,
  headers: Record<string, string> = {},
  base: string = API_BASE,
  signal?: AbortSignal,
): Promise<ListResult> {
  const result = await readSessions(fetch, "&state=archived&include_archived=true", headers, base, signal);
  return result.ok ? { ok: true, sessions: result.sessions.filter((row) => row.state === "archived") } : result;
}

async function readSessions(
  fetch: ApiFetch,
  filter: string,
  headers: Record<string, string>,
  base: string,
  signal?: AbortSignal,
): Promise<ListResult> {
  const root = base.endsWith("/") ? base.slice(0, -1) : base;
  try {
    const res = await fetch(`${root}/sessions?limit=${SESSION_LIST_LIMIT}${filter}`, {
      method: "GET",
      headers: { accept: "application/json", ...headers },
      credentials: "same-origin",
      ...(signal === undefined ? {} : { signal }),
    });
    const body = await res.text();
    if (!res.ok) return { ok: false, error: errorMessage(res.status, body), status: res.status };
    const json = parseJson(body);
    if (json === undefined) return { ok: false, error: "unreadable session list" };
    return { ok: true, sessions: parseSessionList(json) };
  } catch (thrown) {
    return { ok: false, error: thrownMessage(thrown) };
  }
}

// Re-exported for the mount, so it has one import for the paths.
export { AUTH_LOGOUT_PATH, AUTH_SESSION_PATH };
