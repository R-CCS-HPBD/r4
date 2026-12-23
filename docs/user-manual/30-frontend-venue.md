# Frontend-Venue Sessions (Remote Companion Sessions)

**Status:** available since 2026-09-10. Needs a UMRS front-end with the
venue system enabled (`UMRS_VENUE_ENABLED`, migrations 0085-0087 applied).

Frontend-venue ("remote") sessions run the companion agent on the platform
host instead of on your laptop. The agent keeps working after you
disconnect, and it can use **your own provider credentials** without ever
possessing the key.

The optional server extension is the R4 session add-on (package `umrs-r4`).
It hosts remote R4 agent sessions on the server; UMRS runs models, workflows and jobs without it.

## What the worker can and cannot do

| Can | Cannot |
|---|---|
| Call provider inference for your pushed sources (streaming, big bodies, long generations) | Read the provider key (it never reaches the sandbox) |
| Reach the public internet for tools (`pip`, `git`, `curl`, `uv`) through the web proxy on 80/443 | Reach infrastructure (UMRS API/Postgres/minio/metadata) — the squid deny set + internal network kill those routes |
| Read its mounted session token file (used by the runtime to call the sidecar proxy) | Use that token off its own egress IP (lease is IP-bound; replay from anywhere else → 401 `ip_mismatch`) |
| Renew its own lease (heartbeat every 15 min default) | Renew higher/longer than the lease's hard lifetime cap |

**Known non-working through the web proxy:** raw-TCP/UDP tools that ignore
`HTTPS_PROXY`, SSH git remotes (`git@host:...`), QUIC/HTTP-3 (clients fall
back to TCP).
**Not in the sandbox:** GPUs, vLLM, model weight mounts (Amendment 1 — the
worker is CPU-only).

## Pushing a source for remote use

Once per source, explicitly:

```bash
r4 source list                      # see what's local
r4 source push openai-main          # asks confirmation; prints fingerprint
r4 source push openai-main --yes    # scripted form
r4 source list --remote             # badges: pushed / stale / tombstoned / - / ?
```

`stale` means the server's fingerprint differs from your local key — push
again (rotates the sealed copy); `?` means the platform was unreachable
(badge is named, never silent).

Rotation/revocation:

```bash
r4 source unpush openai-main        # tombstones + revokes referencing leases
                                 # (live sessions deny on the next request)
r4 source remove openai-main        # local removal ALSO removes the
                                 # UMRS profile/token artifacts (G-2) and
                                 # attempts a remote unpush
```

Local credentials stay in `~/.config/r4/sources.json` (0600). Add flags are
`--api-key-env VAR` / `--api-key-stdin` (preferred — the plain
`--api-key KEY` flag warns because it leaks into shell history/process
lists). Credentialed `http://` sources are refused unless added with
`--allow-insecure-http` intent, and are never pushed.

## Starting a remote session

**Since 2026-09-21.**

TUI:

1. `/sessions new` (or `n` in the sessions pane) → **Server (frontend)**.
   The row is disabled with the reason while the session journal is
   unreachable.
2. The **remote source picker** lists your public sources that carry a
   key, with the server's badge (`pushed (47m)` · `stale` · `not pushed`
   · `server unreachable`). `w` cycles the web policy
   (public → allowlist → none). Enter on a pushed row starts the sandbox;
   Enter on a row that is not pushed asks once, pushes it (sealed
   server-side — the key never reaches the sandbox), then starts.
3. Chat as usual. A remote turn is queued to the server (owner-scope
   queue), the sandbox worker runs it, partial text streams into the
   bubble as the worker reports it, and the final assistant row is adopted
   from the journal. The status bar shows `remote:running/idle · lease 47m`.
4. Tool approvals the worker needs appear on the usual approval card and
   are answered through the durable inbox (any of your clients can answer;
   unanswered after 15 min = denied).
5. `/venue` shows the runtime state and lease; `/venue stop` tears it down
   (lease revoked); `/venue sources` pushes/unpushes without starting;
   `/venue approvals` re-opens pending approvals. In the sessions pane,
   `t` stops the remote runtime of a Server row.
6. `/venue pause [<id>]` pauses the worker between turns; the sandbox and
   its lease stay up and turns you queue wait. The chip reads
   `remote:paused · lease …` (warning colour) and keeps refreshing, so a
   resume from another client (CLI, VS Code) shows within one poll.
   `/venue resume [<id>]` sets it running again; resuming a session that is
   not paused is refused with the server's reason. The VS Code chat view
   takes the same two verbs.

*2026-11-24 (SH-V1, decisions-2026-11-24 SH-D7):* before this date pause and
resume existed only as `r4 session pause|resume`; `/venue pause` in the
console printed the usage line. Pause is a venue (job-level) verb
([ADR-065](../adr/065-entry-point-console-surface-ladder.md)): a local
session has no pause, and `/venue pause` on one is refused by name.

Refusals are re-told with the server's words: `source_not_pushed` (the
picker offers the push), `unavailable` (the venue is not configured on
that server), `already_running`, `provision_failed` (the step that failed).

CLI:

```bash
r4 session start <id> --source openai-main [--web public|allowlist|none] [--json]
r4 session venue <id> [--json]      # state, sources, lease expiry, worker phase
r4 session stop <id>
r4 session pause <id>               # the worker waits between turns; the sandbox and its lease stay up
r4 session resume <id>              # paused → running
```

The sandbox never holds your provider key or your JWT: it holds a
session token bound to its egress IP, renewed by heartbeat, revoked on
stop/unpush. Turns for a `frontend` session are never executed on your
laptop — if the runtime is stopped, start it again or fork the session to
run locally.

## Web policy

Three modes are available at session start; **`public` is not the current
default**:

- `public` — any public-internet host on 80/443; infrastructure always denied.
- `allowlist` — plus a per-session domain list (stricter projects).
- `none` — no web egress at all (research input comes via `KNOWLEDGE_INGEST` jobs).

Interactive users are asked to choose (`R4_WEB_ACCESS` and a previous choice
only preselect the question). A noninteractive remote start needs an explicit
choice from `--web`, `R4_WEB_ACCESS`, the session's own earlier choice, or the
profile's remembered choice; without one it is refused with
`sessionpolicy.web_choice_required`.

Only the legacy compatibility path can fall back to `public`, and only when
the operator intentionally disables the choice requirement with
`UMRS_SESSION_WEB_CHOICE_REQUIRED=false`. The legacy
`UMRS_VENUE_WEB_POLICY_DEFAULT` is then clipped to the site's policy caps.

## Where things are audited

- Push/unpush events: `user_source_audit` (owner-scoped; `r4 source audit <name>`).
- Per-request inference outcomes (+ denials with reason codes): broker audit (`/umrs/secrets/audit`).
- Lease lifecycle (issue/renew/revoke/idle teardown by the session job): same audit trail.
