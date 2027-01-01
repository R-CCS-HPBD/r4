/**
 * Gateway token resolution + authenticated fetch for the companion surface.
 *
 * The edge's session cookie is HttpOnly: the browser attaches it, no script
 * sees it. A development token in localStorage goes out as a Bearer header,
 * which the sidecar reads before the cookie. Either way the sidecar issues the
 * signed X-User-ID / X-Verified-* identity tuple upstream (ADR-027).
 */

import { getSelectedProject } from "./project";

export const JWT_STORAGE_KEY = "r4_jwt_token";

export function resolveGatewayToken(): string | null {
  return localStorage.getItem(JWT_STORAGE_KEY);
}

function withToken(init: RequestInit): Headers {
  const token = resolveGatewayToken();
  const headers = new Headers(init.headers);
  if (token && !headers.has("Authorization")) {
    headers.set("Authorization", `Bearer ${token}`);
  }
  return headers;
}

async function send(path: string, init: RequestInit, headers: Headers): Promise<Response> {
  const answer = await fetch(path, { ...init, headers });
  if (answer.status === 401) askWhoIsSignedIn();
  return answer;
}

/** fetch() with the stored token, if any, and the selected project attached (never overrides explicit headers). */
export async function gatewayFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = withToken(init);
  if (!headers.has("X-Project-ID")) {
    headers.set("X-Project-ID", getSelectedProject());
  }
  return send(path, init, headers);
}

/**
 * fetch() for what belongs to the person, not to a project (the list of their
 * projects): no project is named, so a selected project that refuses the
 * person (the edge answers 403 `project_not_member`) cannot refuse this too.
 */
export async function accountFetch(path: string, init: RequestInit = {}): Promise<Response> {
  return send(path, init, withToken(init));
}

/** A request was refused with 401: the event that asks who is signed in. */
export const SESSION_CHECK_EVENT = "r4:session-check";

/**
 * A 401 may mean the session ended, or only that the selected project refuses
 * the caller. The login state (auth/AuthProvider) asks the edge which.
 */
function askWhoIsSignedIn(): void {
  if (typeof window === "undefined" || typeof window.dispatchEvent !== "function") return;
  window.dispatchEvent(new Event(SESSION_CHECK_EVENT));
}
