/**
 * The row shapes the task projection reads (plan section 2.6, UI-D9).
 *
 * They are structural copies of the rows the classic stores of
 * `packages/r4-tui-v3` already hold, limited to the fields the projection
 * uses. The core cannot import that package (the framework ban), and a store
 * row with more fields is still assignable. Checked against the code on
 * 2026-11-26 at parent `99466ed0c`:
 *
 * | Shape here | Row in the TUI package |
 * |---|---|
 * | `AgentSource` | `AgentRuntime` in `src/types.ts` (store `src/stores/agent-runtime.ts`) |
 * | `TeamSource`, `TeamRoleSource` | `TeamSessionStatus`, `TeamSessionRow`, `TeamAgentRow` in `src/stores/teams.ts` |
 * | `LoopSource`, `LoopIterationSource` | `LoopRow` and the `recent_iterations` of the loop detail in `src/stores/loops.ts` |
 * | `WorkflowSource`, `WorkflowStepSource` | `UmrsWorkflowExecution` in `src/stores/umrs-workflow.ts` and the `workflow.detail` result |
 * | `JobSource` | `UiJob` in `src/types.ts` |
 *
 * Every status is a plain string here: the stores pass through whatever the
 * server sent, so the projection maps the words it knows. What an unknown
 * word means follows the store of the kind: a loop is live unless its word
 * is a terminal one (`loopIsLive` is a blacklist), a workflow run is live
 * only under a known live word (`executionIsLive` is a whitelist,
 * `_NON_TERMINAL`), so an unknown word there is an ended run.
 *
 * Times: a number is epoch seconds or milliseconds; a string is ISO 8601.
 * A string without a zone (the team rows: `datetime.now().isoformat()` in
 * `r4/teamup/session.py`) is read as the client's local time, which is right
 * only when the client and the bridge share a zone (README, "Choices").
 */

/** A companion sub-agent, with the lineage the bridge sends. */
export interface AgentSource {
  id: string;
  role?: string;
  goal?: string;
  state: string;
  currentTask?: string;
  errorMessage?: string;
  /** ISO 8601. */
  createdAt?: string;
  updatedAt?: string;
  /** The child session the agent runs in. */
  sessionId?: string;
  /** The console session that started it: the key of its tree. */
  parentSessionId?: string;
  parentAgentId?: string;
}

/** One role of a team-up (`teamup.status`, `agents[role]`). */
export interface TeamRoleSource {
  role: string;
  /** `thinking`, `idle` or `error`. */
  status: string;
  current_task?: string | null;
  last_action_at?: string | null;
  errors?: string[];
}

/** A team-up: a `teamup.status` result, or a `teamup.list` row (no `agents`). */
export interface TeamSource {
  session_id: string;
  name: string;
  status: string;
  iteration: number;
  max_iterations?: number | null;
  agents?: Record<string, TeamRoleSource>;
  started_at?: string;
  created_at?: string;
  updated_at?: string;
}

/** One entry of the loop detail's `recent_iterations`. */
export interface LoopIterationSource {
  iteration_number?: number;
  phase?: string;
  status?: string;
  hypothesis?: string;
}

export interface LoopSource {
  loop_id: string;
  status: string;
  phase?: string;
  current_iteration: number;
  max_iterations: number;
  research_goal: string;
  /** ISO 8601, in the `loops.status` result (`UmrsLoopStatus`); `""` when
   * the loop has not got there. The `loops.list` rows carry neither. */
  started_at?: string | null;
  completed_at?: string | null;
  recent_iterations?: LoopIterationSource[];
}

/** One step of a run (`WorkflowStepProgress` in the TUI's `rpc-types.gen.ts`). */
export interface WorkflowStepSource {
  name: string;
  status?: string;
  /** Epoch seconds on the wire. */
  started_at?: number | string | null;
  finished_at?: number | string | null;
  error?: string | null;
}

/** A workflow run. Times are epoch seconds on the wire (`workflow.detail`);
 * epoch milliseconds and ISO strings are read too. */
export interface WorkflowSource {
  execution_id: string;
  workflow_name?: string | null;
  status: string;
  error?: string | null;
  started_at?: number | string | null;
  finished_at?: number | string | null;
  steps?: WorkflowStepSource[];
  /** Set by the store when the server no longer knows the run (a 404 on the
   * live poll): the last status stays, the run is not running any more. */
  _stale?: boolean;
}

export interface JobSource {
  id: string;
  type?: string;
  status: string;
  createdAt?: string;
  updatedAt?: string;
  stateReason?: string;
  terminalReason?: string;
}

/** A TeamService plan or spec run as `team.runs` lists it (`TeamRunRow` in
 * the TUI's `src/lib/plan-live.ts`; ADR-092). A `kind: "team"` row is a
 * team-up and is listed by `teamup.list`, not here. */
export interface TeamRunSource {
  run_id: string;
  kind?: string;
  name?: string | null;
  status?: string;
  phase?: string | null;
  error?: string | null;
  /** ISO 8601. */
  updated_at?: string | null;
}

/** Everything the stores hold after one fetch. */
export interface TaskSources {
  agents?: readonly AgentSource[];
  teams?: readonly TeamSource[];
  loops?: readonly LoopSource[];
  workflows?: readonly WorkflowSource[];
  jobs?: readonly JobSource[];
  /** TeamService plan runs (`team.runs`), 2026-12-04. */
  plans?: readonly TeamRunSource[];
}
