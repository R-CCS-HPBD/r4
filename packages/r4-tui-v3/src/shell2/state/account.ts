/**
 * The account this console is signed in as (QA 2026-12-14: "some R4/tui
 * commands should show the login user account name"; `r4 login` printed
 * it, the console never did outside `/status`). The bridge's state replies
 * carry it (`config.username`, the JWT's subject; `session-facts.ts`
 * reads it); the Thread's header and every pane's header show
 * `account@project`, as the classic status bar did (ADR-086).
 *
 * One process-wide value on purpose, as the credential is ("the
 * credential is the process's, whatever the session"): the runtime sets it
 * when a reply names it, the headers read it at paint time. "" while no
 * reply has named one, or with an API key that names none.
 */

let account = "";
let credential = "";

export function activeAccount(): string {
  return account;
}

/** How the console is signed in: `jwt`, `api-key`, `none` (signed out);
 * "" while no reply has said (2026-12-30, persona-16: the first screen
 * says who is signed in, `state/welcome.ts`). */
export function activeCredential(): string {
  return credential;
}

/** Set the account and the credential kind; no argument clears them
 * (tests). */
export function setActiveAccount(name = "", kind = ""): void {
  account = name.trim();
  credential = kind.trim();
}
