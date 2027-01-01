/**
 * The /connect menu's words (UX review 2026-12-30, tui-classic-persona-12):
 * the menu was titled "connect — probe-user", offered "Login" and "Log out"
 * at once, never said whether anyone is signed in, and "Refresh connection
 * status" changed nothing visible. The title now states the sign-in state,
 * the rows follow it, and a check says what it found. Pure.
 */

import type { AuthStatus } from "./connect";

export type AuthView =
  | { state: "checking" }
  | { state: "in"; who: string }
  | { state: "out" }
  | { state: "unknown" };

export interface ConnectRow {
  key: string;
  label: string;
  detail: string;
}

/** `r4 auth status` → what the menu shows. */
export function authViewOf(status: AuthStatus): AuthView {
  if (!status.ok) return { state: "out" };
  const who = status.identity ?? status.raw.split("\n")[0]?.slice(0, 60) ?? "";
  return { state: "in", who: who.trim() };
}

/** "signed in as alice" | "not signed in" | … (title, notice, row detail). */
export function authSentence(view: AuthView): string {
  if (view.state === "in") return view.who ? `signed in as ${view.who}` : "signed in";
  if (view.state === "out") return "not signed in";
  return view.state === "checking" ? "checking…" : "could not be checked (is the r4 CLI installed?)";
}

export function connectTitle(view: AuthView): string {
  return `Sign-in: ${authSentence(view)}`;
}

const LOGIN_ROW = (signedIn: boolean): ConnectRow => ({
  key: "connect:login",
  label: signedIn ? "🔑 Sign in with a different token" : "🔑 Sign in with a token",
  detail: "Enter asks for your token once (masked)",
});

const SOURCE_ROWS: ConnectRow[] = [
  {
    key: "connect:ollama",
    label: "🦙 Add local Ollama (one-shot) → r4 source add-ollama",
    detail: "Public OpenAI-compatible local endpoint on :11434",
  },
  {
    key: "connect:custom",
    label: "➕ Add public endpoint — guided",
    detail: "Enter asks name → url → key (optional) and registers it",
  },
];

const LOGOUT_ROW: ConnectRow = {
  key: "connect:logout",
  label: "🚪 Sign out of the active profile (r4 auth logout)",
  detail: "Clears credentials only — sources stay registered",
};

/** The menu's rows. "Sign out" is offered only when someone may be signed
 * in; `checked` is true once the user ran the check row in this menu. */
export function connectRows(view: AuthView, checked = false): ConnectRow[] {
  const signedIn = view.state === "in";
  const refresh: ConnectRow = {
    key: "connect:refresh",
    label: "↻ Check again who is signed in",
    detail: checked ? `Checked just now: ${authSentence(view)}` : "Asks r4 for the sign-in state (r4 auth status)",
  };
  const logout = view.state === "out" ? [] : [LOGOUT_ROW];
  return [LOGIN_ROW(signedIn), ...SOURCE_ROWS, ...logout, refresh];
}

/** The transcript line after the check row ran. */
export function refreshNotice(view: AuthView): string {
  return `sign-in checked: ${authSentence(view)}`;
}
