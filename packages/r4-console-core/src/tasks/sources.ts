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

/** One role of a team-up (`teamup.status`, `agents[role]`:
 * `TeamupAgentRow`). 2026-12-24 (audit TEAM-5): the model, the message
 * counts and the prompt are kept; they were dropped, so no surface of the
 * next shell could show them. */
export interface TeamRoleSource {
  role: string;
  /** `thinking`, `idle` or `error`. */
  status: string;
  current_task?: string | null;
  last_action_at?: string | null;
  errors?: string[];
  model?: string | null;
  messages_sent?: number;
  messages_received?: number;
  /** The role's prompt, verbatim. */
  prompt?: string;
  /** `default` or `override`. */
  prompt_source?: string;
}

/** What the `team_event` lines said last about one role (`live.ts`). */
export interface TeamRoleLive {
  /** `thinking`, `idle`, `error`: the last `agent_status`. */
  status?: string;
  /** The last fact on one line: a message's first words, a tool call. */
  line?: string;
}

/** What the `team_event` lines said last about a team-up (`live.ts`,
 * 2026-12-24, audit TEAM-2). Not in any reply, so a list or status merge
 * (`{ ...old, ...row }`) keeps it. The key is `fromEvents`, a name no reply
 * uses (`team.runs` rows have a boolean `live`). */
export interface TeamLiveSource {
  /** The role that is thinking now. */
  activeRole?: string;
  /** How the last run ended: `iteration 2 done, continues`. */
  outcome?: string;
  /** The run failed or a role did: `outcome` is a failure. */
  failed?: boolean;
  roles?: Record<string, TeamRoleLive>;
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
  /** `teamup.status` (TEAM-1): the crew the roles came from. */
  crew_pack?: string | null;
  /** `teamup.list`: the role names, before a status read names the agents. */
  roles?: string[];
  project_id?: string | null;
  /** What the `team_event` lines added (`live.ts`); in no reply. */
  fromEvents?: TeamLiveSource;
}

/** One parallel track of a loop (`research_loop.status`, `tracks[]`). */
export interface LoopTrackSource {
  track_id?: string;
  status?: string;
  hypothesis?: string;
  turns?: number;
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
  /** 2026-12-24 (audit LOOP-1): the totals of `loops.status`
   * (`UmrsLoopStatus`) and the tracks of `research_loop.status`. */
  project_id?: string | null;
  total_hypotheses_tested?: number;
  total_experiments_run?: number;
  total_findings?: number;
  success_rate?: number;
  tracks?: LoopTrackSource[] | null;
  max_tracks?: number | null;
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
  /** The version the run pinned (ADR-113); the row's title is then
   * `name@version` (2026-12-24, audit WJ-09: two runs of two versions
   * looked the same). */
  workflow_version?: string | null;
  /** The record's own step count: the `m` of `n/m`, so a run that lists
   * only the steps that started does not read `2/2` (WJ-09). */
  steps_total?: number | null;
  steps_done?: number | null;
  /** `results.steps` (a list, or a map by step name): read when the record
   * has no `steps` list (2026-12-24: such a run had no step rows). */
  results?: { steps?: unknown } | null;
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
  /** Of the durable owner list (`DurableJobListRow` in the TUI's
   * `rpc-types.gen.ts`), kept on the row by the poll; the row's activity
   * names the venue and the attempt (2026-12-24, audit WJ-08). */
  venue?: string | null;
  desired_max_attempts?: number | null;
  attempts?: readonly unknown[] | null;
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
  /** 2026-12-24 (audit PRUN-1): the counts and the cost of the row
   * (`TeamRunsRow`), which the Tasks row dropped. */
  engine?: string;
  project_id?: string | null;
  attempt?: string;
  agents?: { started?: number | null; ok?: number | null; null?: number | null; roles?: string[] };
  cost?: { tokens?: number | null; llm_calls?: number | null };
  /** `team.runs`: the run is going on in this bridge. */
  live?: boolean;
  /** What the `team_event` lines added (`live.ts`); in no reply. */
  fromEvents?: PlanRunLive;
}

/** One agent of a plan run, as its `team_event` lines told it (`live.ts`,
 * audit PRUN-2): a child Task of the run. */
export interface PlanAgentSource {
  /** `<step>[<item>]#<replica>`. */
  agent: string;
  /** `running`, `ok`, `failed` or `cancelled`. */
  status: string;
  model?: string | null;
  tokens?: number | null;
  /** The answer's first words, or why it has none. */
  line?: string;
  /** ISO 8601. */
  started_at?: string;
  ended_at?: string;
}

/** What the `team_event` lines of a plan run said (`live.ts`). Not in the
 * `team.runs` reply, so it is carried over by `foldPlans`. */
export interface PlanRunLive {
  /** ISO 8601: `plan_started`. */
  started_at?: string;
  agents?: PlanAgentSource[];
  /** The last run-level fact: a gate that asks, the budget, the end. */
  line?: string;
  /** Polls in a row whose `team.runs` did not list the run (a client's
   * poll counts them: a run that just started is not listed yet). */
  unlisted?: number;
}

/** One step of the plan of record (`get_session_plan` → `TaskRow`,
 * src/bridge/rpc-types.gen.ts). */
export interface PlanStepSource {
  id: string;
  parent_id?: string | null;
  title?: string | null;
  /** `pending`, `in_progress`, `completed`, `failed`, `blocked`, `cancelled`. */
  status?: string | null;
  /** Percent, 0 to 100. */
  progress?: number | null;
  notes?: string | null;
  /** The ids of the steps this one waits for. */
  depends_on?: readonly string[] | null;
  child_ids?: readonly string[] | null;
  created_at?: string | null;
  updated_at?: string | null;
  completed_at?: string | null;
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
  /** The session's plan of record (`get_session_plan`), 2026-12-24, audit
   * TODO-2. Absent: never read; `[]`: the session has no plan. */
  record?: readonly PlanStepSource[];
}
