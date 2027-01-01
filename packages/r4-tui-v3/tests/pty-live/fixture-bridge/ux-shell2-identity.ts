/**
 * The identity of the fixture bridge's snapshots (UX review 2026-12-30,
 * finding tui-next rubric-26; repair of 2026-12-31).
 *
 * A real bridge says the same `(username, credential)` in every snapshot:
 * `jwt` with the account's name, or `api-key` with none
 * (`r4/src/r4/companion/ui/bridge_server.py` `_session_identity_hint`).
 * The fixture's two snapshots disagree: `get_state` says `api-key` with no
 * name, the `get_status` of the pages scenario says `jwt` and `probe-user`
 * (`pages.ts` `IDENTITY`). A console that reads both sees the credential
 * change kind every status poll, and rightly drops the account each time.
 *
 * Opt-in with `R4_PTY_FIXTURE_ACCOUNT=<name>`: every snapshot then names
 * that account with a login token, as a real signed-in bridge does. Unset,
 * the snapshots are what they were, so journeys recorded before keep
 * their frames. `R4_PTY_FIXTURE_AUTH=none` (signed out) wins. No address,
 * no credential value.
 */

const ACCOUNT = (process.env.R4_PTY_FIXTURE_ACCOUNT ?? "").trim();

/** `username` and `credential` of a snapshot's `config`; `credential` is
 * what the fixture says without the switch (`api-key` or `none`). */
export function snapshotIdentity<C extends string>(credential: C): { username: string; credential: C | "jwt" } {
  if (ACCOUNT === "" || credential === "none") return { username: "", credential };
  return { username: ACCOUNT, credential: "jwt" };
}
