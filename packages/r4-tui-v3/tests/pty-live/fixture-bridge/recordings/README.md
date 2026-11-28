# Fixture bridge recordings

Added 2026-11-24 by lane UX-F1 of the console overhaul plan (§7, wave 1a).
These files are the input of the reducer lanes (UX-C2 `project()`, UX-C3): they replay them instead of running a bridge.

## What a file is

One JSON object per line: `{"t": <ms>, "dir": "in" | "out", "line": {...}}`.

- `line` is one line of the companion bridge's JSONL wire, unchanged.
- `dir: "out"` is what the bridge wrote: RPC replies (`{id, ok, result | error}`), legacy events (`{event: {type, message, data}}`), control envelopes (`{type, payload}`), `approval_request`, `ask_user_request`, `team_event`.
- `dir: "in"` is what the console sent: requests (`{id, method, params}`), `approval_response`, `ask_user_response`.
- `t` is scripted time since the bridge started. The clock is frozen at `2026-11-24T00:00:00.000Z` and moves only by the fixture's scripted waits, so a file is the same on every run. Use `t` where the wire carries no duration (see "Gaps").

| File | Console script | Holds |
|---|---|---|
| `fx-rich.jsonl` | `initialize`, `send_message "fx rich"` (approval answered `once`, question answered `1-D ak135`), `inspect_subagent` | The canonical turn: retrieval line, four tool-selection records, thinking, 11 tool calls in three rounds (5 reads, 1 blocked by policy, 1 executor error, 1 approved shell call, `ask_user`, `async_agent_spawn`, `file_write`), a background sub-agent's spawn (`async: true`) and result with lineage, usage after every model call, a cited markdown reply. Then one event-log page of the sub-agent's own session. |
| `fx-fail.jsonl` | `initialize`, `send_message "fx fail"` | A partial reply and one tool, then the second model call is rate-limited: the RPC answers `ok: false` with `error.type: "RateLimitError"` and the server's hint. The bridge stays up. |
| `fx-quota.jsonl` | `initialize`, `send_message "fx quota"` | The same turn refused by the platform's own request quota (the hosted-service case): `error.type: "QuotaRefusedError"`, the message is the `quota_notice` sentence, same hint. |
| `fx-work.jsonl` | `teamup.list`, `teamup.status`, `teamup.run` to `run_finished`, `teamup.status`, `workflow.list`, `workflow.package`, five `workflow.detail` reads | A four-role team-up (`pm`, `se`, `pg`, `cd`; `cd` fails) through one iteration, and a four-step workflow (`pick → fit → review → report`) from all-pending to completed. |

## Where the shapes come from

The content is fixture text. The shapes were copied from the code on 2026-11-24, at parent `b335f0b8a`:

| Line | Source |
|---|---|
| `tool_call`, `tool_result`, `tool_blocked`, `error`, `agent_spawn`, `agent_result`, `tool_selection` events | `r4/src/r4/companion/agent.py` (`_emit` call sites), `subagent_sessions.py` (`event_data`) |
| `tool_call_start`, `tool_call_end`, `tool_selection`, `cost`, `thinking_*`, `approval_request` envelopes; the order envelope → legacy line | `r4/src/r4/companion/ui/bridge_server.py` (`_forward_event`), `control_schema.py`, `cost_event.py` |
| failed RPC reply | `bridge_server._bridge_error_response`, `quota_notice.RATE_LIMIT_HINT`, `quota_notice.raise_quota_notice` (`fx quota`) |
| `args_summary` | `tool_summaries.args_summary_for` (the 11 recorded calls were fed through it on 2026-11-24: same output) |
| `team_event` | `bridge_server._emit_team_event`, `_emit_team_activity`, `_teamup_iteration_thread` |
| RPC results | `packages/r4-tui-v3/src/bridge/rpc-types.gen.ts` (type-checked) |

## Gaps of the real wire, kept on purpose

A reducer that needs one of these must derive it, as it would against a real bridge:

- **No tool duration.** `tool_call_end.duration_ms` is `null` and the `tool_result` event has none; the companion does not measure it. Only `agent_result` carries `duration_ms`.
- **A blocked call has no result event.** It ends with `tool_blocked` (and a `tool_call_end` with `status: "error"`).
- **An executor error is two lines:** an `error` event with no `data` (so no call id), then a `tool_result` with `data.status: "error"`.
- **Tool arguments are a JSON string** in the `tool_call` event; the envelope has only the one-argument `args_summary`.
- **`args_summary` is often empty.** It is filled only for read and write tools (the path), exec tools (the first line of the command or code) and `*_search` tools called with `query` or `q`. `grep_search` and `glob_search` take `pattern`, so theirs is `""`, as is every other tool's (`web_fetch`, `ask_user`, `async_agent_spawn` here). A tool row's primary argument must come from the `tool_call` event's `arguments` string.
- **A background spawn is not worded like a blocking one.** `async_agent_spawn` sends `Background delegation to <model>: <task>…` with `async: true` and `execution_kind: "async"`; the blocking `agent_spawn` tool sends `Delegating to <model>: <task>…` with `execution_kind: "sync"` and no `async` key (not recorded here).
- **`cost` repeats.** It goes out at every tool start and at the end of a turn; `turn_tokens` and `cost_usd_turn` cover only the model calls since the previous `cost` line (0 cost when there were none). A failed turn has no closing `cost` line.
- **The sub-agent's own tool calls are not on the parent's wire.** They are in its event log, read with `inspect_subagent`.
- **A failed turn has no error event:** only the failed RPC reply.
- **A rate limit has two error types.** The model endpoint's 429 arrives as `RateLimitError` (`fx-fail`), the platform's own quota refusal as `QuotaRefusedError` (`fx-quota`). Both carry the same hint; a `rate_limit` classification needs both.
- **No retry-after field.** The error object has `type`, `message` and, when the server has one, `hint`. The delay exists only as prose in the quota message (`try again in 20s`); the provider's 429 text has none.

## What is not real

- Ids, texts, token counts and prices are invented. `risk_tier` is `risky` on every call; the companion's category rules were not copied. `args_summary` comes from a short table that gives what `args_summary_for` gives for the recorded calls only.
- The fixture keeps the user message of a failed turn in its history; the real session's behaviour was not checked.
- The team-up's and the workflow's progress are scripted (one workflow step per `workflow.detail` read).

## Refresh

```sh
cd packages/r4-tui-v3
R4_PTY_RECORD=1 bun test tests/pty-live/journeys-rich.test.ts   # rewrites the four files
bun test tests/pty-live/journeys-rich.test.ts                   # must pass without the switch
```

`record.ts` runs `../server.ts` with `R4_PTY_FIXTURE_FROZEN`, `R4_PTY_FIXTURE_RECORD` and `R4_PTY_FIXTURE_RICH=1` and plays the console script. The same test file fails when a committed file differs from what the bridge writes now.
