# ADR-129: Reasoning effort is a per-model setting r4 sends only when asked

**Status:** Accepted (2026-12-19, maintainer: "start 2133", approving the reasoning effort plan); implementation in waves E1–E8
**Date:** 2026-12-19
**Relates to:** ADR-087 (harness model-call contract), ADR-099 D-8 (agent settings for remote sessions), ADR-119 (frozen TUI dispatcher), ADR-126 (autodev line), D-26 (agent harness), D-11 (one inference API).

## Context

r4 never sends `reasoning_effort`. In October a measurement on glm-5.3 found it made no consistent difference, so the harness repair added no control (wave ledger, RIKYU entry). On 2026-12-18 the line's only model, `kimi-k3.1-pro`, did respond: on one counting puzzle, three runs each, the median was 1167 reasoning tokens and 44.8 s with nothing sent, 677 and 27.6 s at `max`, 330 and 14.7 s at `high`, all correct. Sending nothing was the deepest setting; `max` was shallower than nothing. The UMRS catalog already publishes `supports_reasoning_effort` and `reasoning_effort_levels` per model, and the VS Code extension already sends the field when the catalog lists the user's choice. Some r4 routes would drop an extra request field without saying so.

## Decision

- **D-1. One name, passed through.** The request field is `reasoning_effort`; users see *effort* (`/effort`, `--effort`). r4 never translates a value between model families.
- **D-2. Default: send nothing.** Unset means no key in any request on any path; `default` resets to unset.
- **D-3. Checked against the catalog.** A value outside the model's `reasoning_effort_levels` is refused with the list; a model whose entry says `supports_reasoning_effort: false` refuses every value; a model without the fields accepts one of `minimal`, `low`, `medium`, `high`, `xhigh`, `max` with the notice that it is not known to be honoured.
- **D-4. Precedence.** A role's own setting (team-plan profile, the line's seat) > the session's (`/effort`, `--effort`) > a per-model default (`r4 model effort`) > `R4_COMPANION_REASONING_EFFORT` > nothing. Sub-agents inherit their parent's effective value unless their role sets one.
- **D-5. Never dropped silently.** A route either sends the field or refuses the setting with a reason (`Client.honours_reasoning_effort`). The OpenAI-compatible and LiteLLM provider routes forward it; Ollama and Bedrock refuse it until their own controls are mapped.
- **D-6. Rejected by a server.** An HTTP 400 naming `reasoning_effort` drops the field for the rest of the session, retries once without it, and tells the session once.
- **D-7. Recorded beside the model.** Session metadata, the worker's `task.json` and `report.json`, the line's `outcomes.jsonl` and the usage record carry the effective effort.
- **D-8. Measured before any default changes.** No default effort is set by this decision. A default changes only by a later decision that cites a trial (the line's, plan wave E7: same day, alternated by task number).
- **D-9. Model switch.** A set effort stays when the new model lists it (or is unknown, with the D-3 notice) and is cleared with a notice otherwise.

## Consequences

- r4 gains a control with a measured use: speed on models whose deepest setting is the default.
- One more bridge RPC and snapshot field; generated contracts and their drift checks change with it (plan wave E4).
- The provider routes stop dropping extra fields for `reasoning_effort` (and, in passing, `top_p`).
- The October conclusion stands for glm-5.3; this decision does not claim the field works on every model, which is why D-3 checks and D-8 measures.

## Alternatives considered

- **A single cross-model scale mapped per family:** rejected; on kimi `max` is shallower than unset, so any shared scale misleads.
- **A default effort for the line now:** rejected; one puzzle says nothing about coding turns (D-8).
- **Only an environment variable:** rejected; the TUI, team plans and the line need it per session and per role.

## Related

- Plan: reasoning-effort-plan-2026-12-19.md
- [ADR-087](087-harness-model-call-contract.md) round limits stay as they are; effort lowers how often they trigger.
