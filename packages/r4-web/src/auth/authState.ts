/**
 * What the console knows about the login, and how each answer of the edge
 * changes it. Pure, so the rules can be tested without a browser.
 */

import type { Session, UserInfo } from "./session";

export type AuthStatus = Session["status"] | "loading";

export interface AuthState {
  status: AuthStatus;
  user: UserInfo | null;
  /** The person was signed in on this page and the edge ended the session. */
  ended: boolean;
  /** Why the last sign-out did not happen, else null. */
  signOutError: string | null;
}

export const INITIAL_AUTH: AuthState = { status: "loading", user: null, ended: false, signOutError: null };

export const SIGN_OUT_FAILED = "Sign-out failed: the server did not confirm it. You may still be signed in.";

function shown(state: AuthState, session: Session): AuthState {
  // An ended session stays ended until the person is signed in again, also
  // across an answer that did not come: the page they left is still theirs.
  const endsNow = session.status === "unauthenticated" && state.status === "authenticated";
  const ended = session.status !== "authenticated" && (state.ended || endsNow);
  return { status: session.status, user: session.user, ended, signOutError: null };
}

/** The first answer, or the answer to Retry: shown as it is. */
export function afterLoad(state: AuthState, session: Session): AuthState {
  return shown(state, session);
}

/**
 * The answer asked for after a 401, or when the person comes back to the tab
 * of an ended session. Only the edge's own "no session" ends the login: a
 * project that refuses the caller, or an edge that did not answer, leaves
 * what is shown. So the page of an ended session is not brought back into
 * view by an answer that did not come.
 */
export function afterSessionCheck(state: AuthState, session: Session): AuthState {
  return session.status === "unconfirmed" ? state : shown(state, session);
}

/** The answer to Sign out. Without the edge's yes the person stays as shown. */
export function afterSignOut(state: AuthState, session: Session): AuthState {
  if (session.status !== "unauthenticated") return { ...state, signOutError: SIGN_OUT_FAILED };
  return { status: "unauthenticated", user: null, ended: false, signOutError: null };
}
