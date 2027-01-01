# Console web routes, v1

Written 2026-11-27 at the web join of the console overhaul (lanes UX-W1,
UX-W3 and UX-V2; plan
UI-D5 and section 3.4).

`routes.json` is the one table the browser client, `r4 web` and the hosted
UMRS routes agree on. The rule: **where a hosted route exists, it wins**,
and the client and `r4 web` follow it. A route no server serves yet is
`planned`: the client builds it, `r4 web` answers 501, and the hosted side
is a follow-up.

## The routes

Paths are relative to `base` (`/gw/companion`). The gateway rewrites
`/gw/companion/*` to `/umrs/companion/*` (`hosted_prefix`); `r4 web` serves
`/gw/companion/*` itself on 127.0.0.1.

| Name | Method and path | Hosted | `r4 web` |
|---|---|---|---|
| `sessions.list` | `GET /sessions` | served | served |
| `sessions.create` | `POST /sessions` `{name?, model?, project?, mode?}` → 201 the session row | served | served (also `session_id`, to resume a saved session) |
| `session.row` | `GET /sessions/{sid}` | served | served |
| `session.close` | `DELETE /sessions/{sid}` | served | served |
| `session.events` | `GET /sessions/{sid}/events` (SSE, below) | served | served |
| `session.queue` | `POST /sessions/{sid}/queue` `{action: "append", content}` or `{action: "clear"}` | served | served |
| `approval.decision` | `POST /sessions/{sid}/approvals/{aid}/decision` `{decision: once\|always\|reject}` | served | served |
| `question.answer` | `POST /sessions/{sid}/questions/{qid}/answer` `{answer}` | served | served (`null` dismisses) |
| `venue.start` | `POST /sessions/{sid}/venue/start` `{}` | served (starts the worker) | served (the bridge already runs: 200) |
| `venue.pause` | `POST /sessions/{sid}/venue/pause` `{}` | served | planned (501 `not_implemented`; no local worker venue to pause) |
| `venue.resume` | `POST /sessions/{sid}/venue/resume` `{}` | served | planned (501 `not_implemented`; no local worker venue to resume) |
| `venue.stop` | `POST /sessions/{sid}/venue/stop` `{}` | served (tears the worker down) | served (stops the running turn; the bridge stays) |
| `task.verb` | `POST /sessions/{sid}/tasks/{tid}/{verb}` `{}` | planned | planned (501) |

`commands` maps each console `Command` (packages/r4-console-ui
`src/types.ts`) to its route and exact body; `unserved` lists the commands
with no route (a message to a Task, a plan-gate Ask, an approval without an
option). An Ask id names its route: `approval:<aid>`, `question:<qid>`.

## The event stream

The hosted stream's rules (`umrs_r4.api.companion_view_events`), served the
same by `r4 web`:

- Each op is one **unnamed** event (`message`), `id: <epoch>:<seq>`, `data:`
  the op's JSON. The epoch names one run of the emitter; a new run starts
  seq over.
- Resume with the `Last-Event-ID` header (the browser sends it on its own
  reconnect) or `?last_event_id=` (a first connect). A bare `<seq>` means the
  current epoch.
- An id the server can still serve resumes after it. Any other start gets a
  `session.snapshot` first; when the client named an id at all, an
  `event: reset` comes before that snapshot and the client calls the core's
  `expectSnapshot`, so the snapshot applies whatever its seq.
- `event: end` means the session is gone; the client stops reconnecting.
- `retry: 3000` first; a comment line every 15 s while idle.
- A resync after a gap is a fresh connect without an id, never a POST.

Errors: the hosted routes answer `{"detail": message}` with the code in
`x-platform-error-code`; `r4 web` sends the same plus
`{"error": {"code", "message"}}`.

## Tests

- `packages/r4-console-ui/tests/transport/contract.test.ts`: every command
  example builds its route's method, path and body; unserved ones build
  nothing; the events URL carries the resume query.
- `r4/tests/test_web_route_contract.py`: `r4 web` serves exactly the table;
  each example body is accepted; the SSE frames and constants match; every
  hosted route the table names exists in the umrs-r4 source and every
  planned one is still missing there.
- `r4/tests/test_web_local.py::test_the_web_contract_over_http`: the whole
  table over HTTP against `r4 web` with a scripted bridge.
