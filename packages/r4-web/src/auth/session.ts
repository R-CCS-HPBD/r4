/**
 * The edge's browser session (gateway/sidecar/main.py): who is logged in,
 * login and logout. The session cookie is HttpOnly: the browser sends it with
 * these same-origin requests and no script can read it.
 */

import { JWT_STORAGE_KEY, resolveGatewayToken } from "../companion/gateway";

export interface UserInfo {
  id: string;
  name: string;
  email: string;
  admin: boolean;
}

/** "unconfirmed": the edge did not say, so neither a name nor "Sign in" is true. */
export type Session =
  | { status: "authenticated"; user: UserInfo }
  | { status: "unauthenticated" | "unconfirmed"; user: null };

const UNCONFIRMED: Session = { status: "unconfirmed", user: null };

function sessionOf(body: unknown): Session {
  const data = (body ?? {}) as Record<string, unknown>;
  if (typeof data.user_id !== "string" || data.user_id === "") return UNCONFIRMED;
  const email = typeof data.email === "string" ? data.email : "";
  const user = { id: data.user_id, name: email || data.user_id, email, admin: data.is_admin === true };
  return { status: "authenticated", user };
}

/** Ask as the holder of `token`, or of the cookie when it is null. No
 * X-Project-ID: a selected project that refuses the caller is not a logout. */
async function askSession(token: string | null): Promise<Session> {
  const headers: Record<string, string> = { Accept: "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  try {
    const answer = await fetch("/auth/session", { headers, credentials: "same-origin" });
    if (answer.status === 401) return { status: "unauthenticated", user: null };
    return answer.ok ? sessionOf(await answer.json()) : UNCONFIRMED;
  } catch {
    return UNCONFIRMED;
  }
}

/**
 * Who the console's requests act as. A stored development token goes first, as
 * in `gatewayFetch`. One the edge rejects is removed when the cookie is good,
 * or every request would still fail with it.
 */
export async function loadSession(): Promise<Session> {
  const token = resolveGatewayToken();
  const session = await askSession(token);
  if (!token || session.status !== "unauthenticated") return session;
  const cookieSession = await askSession(null);
  if (cookieSession.status === "authenticated") localStorage.removeItem(JWT_STORAGE_KEY);
  return cookieSession;
}

/** End the session. Only the edge can clear its cookie: without its yes the
 * person may still be logged in. */
export async function endSession(): Promise<Session> {
  localStorage.removeItem(JWT_STORAGE_KEY);
  try {
    const answer = await fetch("/auth/logout", { method: "POST", credentials: "same-origin" });
    return answer.ok ? { status: "unauthenticated", user: null } : UNCONFIRMED;
  } catch {
    return UNCONFIRMED;
  }
}

/** The edge's login page, coming back to `path` (`/app/...`). Escaped, so the
 * path keeps its own query; the sidecar checks it (`_safe_redirect_target`). */
export function loginHref(path: string): string {
  return `/auth/web-login?redirect_to=${encodeURIComponent(path)}`;
}
