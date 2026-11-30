/**
 * Canned turns of the fixture bridge, chosen by the first word(s) of the
 * prompt. Each reply names a distinct marker so a journey can assert it on
 * the rendered screen; `{prior}` is the number of earlier user turns the
 * fixture session holds (it proves /clear and rewind cut the companion's
 * history, not only the transcript). The markers are fixture text; the
 * wire shapes around them are bridge_server's (server.ts).
 */

import { commandApprovalEvidence, diffApprovalEvidence } from "./approval-evidence";
import { failingTurn, quotaTurn, richTurn, streamingTurn } from "./rich";

/** One tool call of a canned turn: the call's wire id, the registry tool
 * name, its arguments (sent as the JSON string the model wrote) and the
 * executor's result text. `approval` is the ask's description when the call
 * waits for a person first (bridge_server._on_tool_approval). */
export interface ToolFixture {
  id: string;
  name: string;
  args: Record<string, unknown>;
  result: string;
  /** Scripted run time: the pause between the call and its result. */
  ms?: number;
  approval?: string;
  /** The legacy line's server-computed change preview (canonical args stay on the envelope). */
  approvalDiff?: { path: string; diff: string };
  /** A content/policy fence on this call; the legacy line offers once/reject only. */
  fenceReason?: string;
  /** The sub-agent this call starts (agent_spawn goes out before its result). */
  spawn?: AgentFixture;
}

/** A sub-agent with the lineage its spawn and result events carry
 * (subagent_sessions.event_data). */
export interface AgentFixture {
  agentId: string;
  /** The spawning (lead) agent's id: the session's root agent. */
  parentAgentId: string;
  childSessionId: string;
  task: string;
  model: string;
  result: string;
  durationMs: number;
}

/** One model call's usage (client.session_cost TurnCost). */
export interface UsageFixture {
  prompt: number;
  completion: number;
  usd: number;
}

export type TurnStep =
  | { wait: number }
  | { chunk: string }
  | { round: true }
  | { thinking: string | null }
  | { approval: { tool: string; description: string } }
  /** The pre-retrieval router's line (thinking event, kind context_pack). */
  | { context: { n: number; status: string } }
  /** The per-step tool_selection record (canonical envelope + legacy event). */
  | { selection: Record<string, unknown> }
  /** One model call's usage; the next tool start and the turn end report it. */
  | { usage: UsageFixture }
  /** tool_call … tool_result (with an approval ask in between when set). */
  | { tool: ToolFixture }
  /** tool_call, then the executor raised: an `error` event and an error result. */
  | { toolError: ToolFixture }
  /** tool_call, then the permission policy denied it (tool_blocked). */
  | { blocked: Omit<ToolFixture, "result"> }
  /** The ask_user tool: a question the turn waits on. */
  | { ask: { id: string; question: string; options: string[] } }
  /** A background sub-agent finished (agent_result with its lineage). */
  | { agentResult: AgentFixture };

/** One `dispatch_slash_command` output line (bridge_server CollectingRenderer). */
export interface SlashLine {
  kind: "info" | "system" | "error";
  text: string;
}

export interface TurnScript {
  /** What happens before the model's first round starts (retrieval, the
   * first tool selection): the real order, tool_selection → response_start. */
  preamble?: TurnStep[];
  steps: TurnStep[];
  reply: string;
  citations?: Array<{ sid: string; artifact_id: string; title: string; kind: string; preview: string }>;
  /** In plan mode, leave the session awaiting plan confirmation (the plan card). */
  plan?: boolean;
  /** Optional confirm_plan execution behaviour, selected by this canned prompt only. */
  planExecution?: {
    holdMs?: number;
    conflict?: { stage: "before_turn" | "after_turn"; message: string; hint: string };
    replacementPending?: string;
  };
  /** The turn fails after its steps: send_message answers `ok: false` with
   * this error (bridge_server._bridge_error_response), no reply text. */
  fail?: { type: string; message: string; hint?: string };
}

const slowSteps = (): TurnStep[] => {
  const steps: TurnStep[] = [];
  for (let i = 1; i <= 8; i += 1) steps.push({ chunk: `slow-part-${i} ` }, { wait: 700 });
  return steps;
};

const SCRIPTS: Array<[string, () => TurnScript]> = [
  ["fx approval command", commandApprovalEvidence],
  ["fx approval diff", diffApprovalEvidence],
  ["fx rich", richTurn],
  ["fx fail", failingTurn],
  ["fx quota", quotaTurn],
  ["fx objects", () => streamingTurn(4_000)],
  ["fx stream", streamingTurn],
  ["fx slow", () => ({ steps: slowSteps(), reply: "SLOW-TURN-DONE" })],
  [
    // A multi-line command (heredoc-style script): the card must keep its
    // key legend on screen while the command scrolls (c3-tui item 5).
    "fx approve long",
    () => ({
      steps: [
        {
          approval: {
            tool: "shell_exec",
            description: `Run shell command: ${Array.from({ length: 18 }, (_, i) => `echo long-cmd-line-${i + 1}`).join("\n")}`,
          },
        },
      ],
      reply: "APPROVAL-LONG-END",
    }),
  ],
  [
    "fx approve",
    () => ({
      // bridge_server._on_tool_approval: shell_exec asks with the
      // registry's "Run shell command: <cmd>" description.
      steps: [{ approval: { tool: "shell_exec", description: "Run shell command: echo fixture-approval-probe" } }],
      reply: "APPROVAL-TURN-END",
    }),
  ],
  [
    // One ask_user question with two options (bridge_server._on_ask_user):
    // the turn waits for the answer, which becomes the tool's result.
    "fx ask",
    () => ({
      steps: [{ ask: { id: "call_fx_ask", question: "Which velocity model?", options: ["1-D ak135", "3-D local"] } }],
      reply: "ASK-TURN-END",
    }),
  ],
  [
    "fx plan hold",
    () => ({
      steps: [{ chunk: "Proposed plan: 1) read the data 2) fit the model. " }],
      reply: "PLAN-PROPOSED",
      plan: true,
      planExecution: { holdMs: 5_000 },
    }),
  ],
  [
    "fx plan fail before",
    () => ({
      steps: [{ chunk: "Proposed plan: 1) read the data 2) fit the model. " }],
      reply: "PLAN-PROPOSED",
      plan: true,
      planExecution: {
        conflict: { stage: "before_turn", message: "a newer session revision exists", hint: "The new turn was not run." },
        replacementPending: "fx plan owner B",
      },
    }),
  ],
  [
    "fx plan fail after",
    () => ({
      steps: [{ chunk: "Proposed plan: 1) read the data 2) fit the model. " }],
      reply: "PLAN-PROPOSED",
      plan: true,
      planExecution: {
        conflict: {
          stage: "after_turn",
          message: "another owner saved a newer session; do not send it again",
          hint: "Reload this session before continuing.",
        },
        replacementPending: "fx plan owner B",
      },
    }),
  ],
  [
    "fx plan",
    () => ({
      steps: [{ chunk: "Proposed plan: 1) read the data 2) fit the model. " }],
      reply: "PLAN-PROPOSED",
      plan: true,
    }),
  ],
  [
    "fx think",
    () => ({
      steps: [{ thinking: "weighing-fixture-hypotheses " }, { wait: 300 }, { thinking: null }],
      reply: "THOUGHT-TURN-DONE [S1]",
      citations: [
        {
          sid: "S1",
          artifact_id: "fx-artifact-1",
          title: "Fixture Source Paper",
          kind: "passage",
          preview: "fixture passage preview",
        },
      ],
    }),
  ],
  // Answered by the fake remote worker when the session is a frontend one
  // (R4_PTY_FIXTURE_VENUE=frontend); steps never run there.
  ["fx remote", () => ({ steps: [], reply: "REMOTE-TURN-DONE" })],
];

export function scriptFor(text: string): TurnScript {
  const found = SCRIPTS.find(([prefix]) => text.trim().startsWith(prefix));
  if (found) return found[1]();
  return { steps: [{ wait: 150 }], reply: "FIXTURE-REPLY (prior turns: {prior})" };
}

/**
 * Registry names the fixture answers (a subset of the companion's
 * COMPANION_COMMANDS, r4/src/r4/companion/ui/command_bridge.py). Any other
 * name answers `handled: false`, as dispatch_shared_command does for a name
 * it does not know.
 */
const FORWARDED = new Set(["/export", "/artifact", "/skills", "/models"]);

/** dispatch_slash_command replies for catalog commands other than /clear:
 * the line is echoed back verbatim so a journey proves it arrived intact. */
export function slashReply(command: string): { handled: boolean; output: SlashLine[] } {
  const name = command.trim().split(/\s+/)[0] ?? "";
  if (!FORWARDED.has(name)) return { handled: false, output: [] };
  return { handled: true, output: [{ kind: "system", text: `fixture companion ran: ${command.trim()}` }] };
}
