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

export function activeAccount(): string {
  return account;
}

/** Set the account; no argument clears it (sign-out, tests). */
export function setActiveAccount(name = ""): void {
  account = name.trim();
}
