# Console view contract, v1

Frozen 2026-11-26 (UI overhaul plan, lane UX-C3; ADR-119).

`view.schema.json` is the binding text of the contract every R4 console
renders from: six nouns (Session, Turn, Block, Task, Ask, Artifact) and the
eleven seq-numbered ops that build them. One JSON document on a stream is one
`ViewOp`. The contract is read side only: sending a turn, answering an Ask
and stopping a Task use the existing commands, never an op.

The design is in
the plan, section 3;
what the reducer does with each op is in
[the core package README](../../../packages/r4-console-core/README.md).

## Files

| File | What it is |
|---|---|
| `view.schema.json` | The contract. JSON Schema 2020-12, one self-contained document (every `$ref` is local), written by hand. |
| `fixtures/fx-*.ops.jsonl` | The ops `project()` gives for the four recorded bridge streams. Valid. |
| `fixtures/v1-additions.ops.jsonl` | A hand-written stream that uses the fields added at the freeze, a `null` in `task.upsert`, an unknown block kind and a snapshot taken in the middle of a turn. Valid. |
| `fixtures/invalid.jsonl` | `{ why, op }` rows: each `op` is one fault away from a valid one, and the schema refuses it. |

Generated from the schema, never edited:

| File | For |
|---|---|
| `packages/r4-console-core/src/view/types.gen.ts` | The reducer and the three clients (terminal, web, VS Code). |
| `r4/src/r4/companion/ui/view_types.py` | The emitters: the companion bridge, the session event stream. `TypedDict` only, no dependency. |

## Changing the contract

```bash
$EDITOR contracts/view/v1/view.schema.json
python scripts/view_contract_gen.py --write      # both generated files
python scripts/view_contract_gen.py --check      # exit 1 when either is stale
python -m pytest tests/test_view_contract_drift.py
cd packages/r4-console-core && bun test tests/view/contract-v1.test.ts
```

`tests/test_view_contract_drift.py` fails when the schema and either
generated file disagree, and checks the fixtures with the `jsonschema`
package. The core package's test checks the same fixtures with its own small
validator, folds them through the reducer, and compares the `fx-*` fixtures
with what `project()` emits today. Both generated files carry the SHA-256 of
the schema file, so each side sees a schema that changed without a
regeneration.

Inside v1 a change adds an optional field or a known value of an open kind,
with its date in the field's description and in the plan's section 3.1.
Anything else (a required field, a removed field, a new meaning) is v2: a new
directory and a new `v`.

A server that cannot import `r4` generates its own copy of the Python types:
`python scripts/view_contract_gen.py --write --py-out <path>`.

## Rules for an emitter

1. Every op is `{ v: 1, sid, seq, at, op, ... }`. `seq` starts at 1 and counts
   up by one per session. `at` and every other time are whole epoch
   milliseconds.
2. A stream starts with `session.snapshot`. After a gap the client asks for
   one.
3. Send only what the schema names. An object takes no other key, and an op
   name outside the eleven is refused. (A consumer is the other way round: it
   ignores a key or an op it does not know, so an old client survives a newer
   emitter.)
4. Block, task and artifact kinds are open strings: `x-known` lists the kinds
   every client draws; any other draws as a dim notice row. Every other list
   (states, modes, error kinds) is closed.
5. `task.upsert` with a new id creates the Task: send `kind`, `title`, `state`
   and `steerable` with it. With a known id it merges the fields it carries;
   `null` removes one of the eight optional fields.
6. The reducer owns a turn's `seq` and `startedAt`, a block's `startedAt` and
   `endedAt` and an Ask's `openedAt`: they come from the `at` of the op. They
   appear in the nouns because a snapshot carries whole rows.

## Fields added at the freeze

All optional; dated 2026-11-26 in the schema.

| Field | Meaning |
|---|---|
| `Session.liveTok` | Tokens the session's running turn has used so far. Sent by `session.patch` while the turn runs. |
| `Block.runAt` | When the block's work began to run, when later than `startedAt` (a tool that waited for an approval). |
| `TurnUsage.ttftMs`, `TurnUsage.rounds` | Time to the first token; usage per model round. |
| `Turn.attachments` | Attachment names on the user line. |
| `Ask.openedAt` | When the Ask opened; optional in a snapshot row, absent from `ask.open`. |

## The bridge's native emitter (UX-V1, 2026-11-27)

The companion bridge can write the ops itself: with `R4_BRIDGE_VIEW_OPS=1`
in its environment it adds one `{"view_op": <ViewOp>}` line after each wire
line that yields ops, and changes no other line. Without the flag the wire is
as before. The line is described by
`contracts/bridge/v1/lines/view_op.schema.json` (in `lines/`, because every
schema directly under `contracts/bridge/v1/` is a generated RPC result
schema). The emitter is a Python port of `project()`:
`r4/src/r4/companion/ui/view_ops.py` and its `view_ops_*.py` siblings, one per
TypeScript file under `packages/r4-console-core/src/project/`.
`r4/tests/test_bridge_view_ops_contract.py` holds it to the `fx-*` fixtures
above, through `project()` and through a bridge with the flag on and off.

No client reads these lines yet: a client that does must set the flag,
route the `view_op` channel into its reducer and stop running `project()`
on that bridge.

## Hosted and self-hosted

The schema holds no value of any one deployment. `venue`, `model`, `project`
and the `external` ids of a Task are plain strings that the deployment names;
`cost` is in the deployment's billing unit. A self-hosted installation emits
and validates with this file unchanged, and needs no network to do so: the
`$id` is a name, not an address a validator fetches.
