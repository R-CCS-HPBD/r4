/**
 * Bare `/login`: how to sign in, as lines for the output page (UX review
 * 2026-12-30, rubric-11, decision D6). Until then it answered with the
 * frozen command's usage line, cut at 80 columns (`… onboarding toke…`),
 * which named neither where a token comes from nor the guided way.
 * Each command stands on a line of its own with its words under it, and
 * no such row is over 50 characters: the page reads the same at 60 and at
 * 80 columns (review of 2026-12-31: a table of two columns lost its second
 * column on the rows the output page had to re-flow).
 *
 * Only ways that exist are named: `/connect` (the guided menu, which asks
 * for the token masked; `commands/classic-overlays.tsx`), `/login <token>`
 * (the frozen `handleLoginCommand`) and `r4 auth login --api-key-stdin`
 * (`r4/src/r4/_cli/login.py` `add_api_key_arguments`: a hidden prompt on a
 * terminal; the CLI warns that `--api-key <token>` stays in the shell's
 * history, so that form is not the one advised). Pure.
 */

import { OFFLINE_NEXT } from "../state/status-words";

export interface SignIn {
  /** `jwt`, `api-key`, `none`; "" while no reply has said. */
  credential: string;
  /** The account signed in; "" when none is named. */
  account: string;
}

/** A command and what it does, as rows of the page. */
function way(command: string, ...words: string[]): string[] {
  return [`  ${command}`, ...words.map((text) => `      ${text}`)];
}

const SHELL_WAY: readonly string[] = way("r4 auth login --api-key-stdin", "in a shell, before the console is started:", "it asks for the token and does not show it");

const HOW: readonly string[] = [
  "To sign in you need a login token: the administrator of your R4 platform issues it.",
  "",
  ...way("/connect", "guided: it asks for the token once, masked"),
  ...way("/login <token>", "the same on one line"),
  ...SHELL_WAY,
  "",
  "When the sign-in worked the footer no longer says `signed out`, and /status names the account.",
];

/** Where the console stands now, in one line. */
function nowLine(signIn: SignIn): string {
  if (signIn.credential === "none") return "You are signed out: the platform's models, runs and data need a sign-in.";
  if (signIn.account !== "") return `You are signed in as ${signIn.account}. To sign in as someone else:`;
  return signIn.credential === "" ? "Whether you are signed in is not known yet: /status says." : "You are signed in (the credential names no account). To sign in with a login token:";
}

/** The lines of bare `/login`. Offline there is nothing to sign in to. */
export function signInLines(signIn: SignIn, offline = false): string[] {
  if (offline) return [`offline: there is no backend to sign in to. To chat, ${OFFLINE_NEXT}.`, "", ...SHELL_WAY, "", "/connect and /login <token> sign in from a console that has a backend."];
  return [nowLine(signIn), ...HOW];
}
