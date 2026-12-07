# R4 ↔ UMRS Wire Protocol — v1.0

> **Status:** PROTOCOL OF RECORD (2026-09-22, gap row D-04). This document is
> the public, versioned R4–UMRS protocol. Version constant:
> `r4_contracts.protocol.PROTOCOL_VERSION` ("1.0"). Change rule: command or
> framing changes bump MAJOR (both sides must agree or refuse);
> additive commands bump MINOR (older peers keep working, missing the new
> verbs).

## 1. Lanes (ADR-059)

| Lane | Transport | Carries |
|---|---|---|
| Data | ZeroMQ, CurveZMQ encryption + ZAP (session mode) | files, jobs, models, workflows, embedding export |
| Control | HTTPS to UMRS's edge process | chat, MCP, knowledge, sessions, catalog, projects, venue, remaining families |

For R4↔UMRS protocol traffic, the workstation's outbound connections are the
selected site's ZeroMQ channel and HTTPS to the edge (443). There is no
plaintext protocol channel. Port assignments are site-specific:

| Site | Control port | Per-client data-port range |
|---|---:|---:|
| rccs | 50090 | 50091–50098 |
| ai4s | 50100 | 50101–50108 |
| bdrt | 50110 | 50111–50118 |
| octopus | 50120 | 50121–50128 |

This is not a claim about every optional user operation: ADR-112 deliberately
adds direct interactive SSH to the researcher's own HPC account for
gate/profile setup, log witnessing and signed controls. Those flows are not
workstation-created UMRS tunnels and do not make R4 a scheduler client.

## 2. Handshake and version negotiation

- Liveness on the ZMQ control socket: `HAND_CHECK` → `READY!:v<MAJOR.MINOR>`
  (the server also answers the legacy `READY?` retry with the same reply).
- **Pre-1.0 servers** answer bare `READY!`; clients parse it as ready with
  version "" (compat: `r4_contracts.protocol.parse_handshake_reply`).
- Compatibility rule (`is_protocol_compatible`): MAJOR must match; "" (v0)
  is accepted during the 1.x era and its retirement is announced in a MAJOR
  bump note.

## 3. ZeroMQ data plane (command catalog v1)

String commands, `CMD[:arg:…]` over a DEALER↔ROUTER control socket; the
full wire detail is `umrs/doc/zmq_api_contract.md` (normative for framing).
The v1 surface:

| Command | Meaning |
|---|---|
| `HAND_CHECK` | liveness + version (`READY!:v1.0`) |
| `CREATE_DATA_QUEUE:<client>` | per-client PULL data socket endpoint |
| `OBJECT:<client>:<count>` | read S3 object refs from the data socket |
| `FILE:<client>:<count>` | chunked file upload (`__END_OF_FILE__`) |
| `STATUS…` | status payloads |
| job lifecycle (submit / status / cancel) | durable job registry ops |
| model / workflow ops | registry and provisioning verbs |

Errors on the control socket: `CMD_ERROR:…` (malformed) or a named
negative reply (`NO_DATA_QUEUE`, `NO_DATA_PORT_AVAILABLE:<range>`).
Unknown commands never produce a new reply shape — they follow the same
error frames.

## 4. HTTPS control plane

- Families are lane-classified in `umrs/src/umrs/shared/lanes.py`
  (`v1-stable`, `v1beta`, `internal`; the sidecar route table pinned by
  `test_surface_characterization.py`).
- Successful routes return their declared representation: JSON for ordinary
  API routes, bytes for file downloads, and streams for SSE routes; JSON is
  not universal.
- The structured HTTP error projection uses a JSON body with `error_id` and
  `message`, plus optional `request_id`, `details` and `suggestion`.
  `x-platform-error-code` is added only to **typed platform errors**; it is
  not present on every route or on a plain `HTTPException` that carries no
  such header. Untyped routes can still use FastAPI's ordinary problem detail.
  The `r4_contracts.errors` taxonomy governs typed codes, not body text.
- Identity arrives as gateway-verified headers with an HMAC signature
  (`x-user-id`, `x-verified-project-id`, `x-verified-hmac`, … —
  `_verified_headers`); routes never trust raw `x-user-id`.
- The venue rail (`/umrs/companion/sessions/{id}/rail/gw/…`) is part of
  this lane with its lease-token auth and read-only family subset (D-42).

## 5. Companion bridge (TUI ↔ runtime)

The companion runtime bridge speaks **protocol v1** over JSONL
(newline-delimited JSON objects). The current turn method is **`send_message`**
(with `confirm_plan` and session/approval methods alongside it), not
`send_chat`. One-way notifications include `event`, `project_job_event` and
`turn_stopped`; typed control/read-model envelopes use top-level
`{"type", "payload"}` objects. See `r4/src/r4/companion/ui/bridge_server.py`
and `packages/r4-tui-v3/src/bridge/wire.ts`.

v1 rule: unknown keys are ignored by readers (additive-safe). Both sides pin
`BRIDGE_PROTOCOL_VERSION = 1` and a version mismatch is a named initialization
error; reconnect fails pending requests and never replays mutating commands.

## 6. Error and version honesty

- Every lane reports what it knows, refuses by name what it doesn't
  (typed codes on HTTP, named negative replies on ZMQ, `error` objects on
  the bridge). Lanes never fabricate success for an unknown verb.
- Contract pins: `tests/test_protocol_v1.py` (both sides), the surface
  characterization suite (route table), `test_zmq_sessions_api.py` and
  the transport boundary audit (lane separation).
