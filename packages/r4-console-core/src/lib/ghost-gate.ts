/**
 * The ghost-update gate: an answer that says "I've updated …" in a turn
 * where no state-changing tool ran. A copy of the classic shell's
 * `packages/r4-tui-v3/src/lib/ghost-gate.ts` rules (2026-12-24, next-shell
 * parity row G14); the core imports nothing outside `src/`, and
 * `tests/project/ghost.test.ts` holds the two tool sets equal.
 */

import { isWriteFamilyTool } from "./modified-files";

/** Tools whose run is evidence that something changed (the RISKY_TOOLS of
 * `r4/src/r4/companion/permissions.py`, as the classic copy lists them). */
export const STATE_CHANGE_TOOLS: ReadonlySet<string> = new Set([
  "shell_exec", "python_exec", "nodejs_exec", "file_write", "file_edit",
  "hpc_submit", "workflow_run", "workflow_trigger", "workflow_cancel",
  "workflow_upload", "workflow_approve_gate", "job_cancel",
  "job_retry", "rag_upload", "job_commit",
  "teamup_start", "teamup_run", "team_plan_run", "team_plan_cancel",
  "research_loop_start", "research_loop_stop", "research_loop_decide",
  "research_session_create", "knowledge_ingest", "knowledge_build_from_context",
  "knowledge_graph_decide", "project_ensure", "compile_code", "run_code",
  "test_code", "start_language_servers", "source_add", "source_use",
  "source_remove", "pool_up", "pool_down", "demo_prepare", "endpoint_upgrade",
  "hpc_use",
  "endpoint_provision", "endpoint_stop", "mcp_register_server",
  "mcp_unregister_server", "apply_patch",
  "worktree_exit",
]);

const CLAIM_VERBS =
  "created|updated|implemented|fixed|applied|changed|modified|wrote|written|" +
  "added|edited|deleted|removed|refactored|reorganized|replaced|installed|" +
  "deployed|committed|patched|saved|renamed|moved|submitted";
const ADVERBS = "(?:\\s+(?:just|now|also|already|successfully|then|finally))*";

/** "I've updated", "we just added", "has been applied", or a bare "Done."
 * line. Negations ("I haven't changed") do not match. */
const CLAIM_PATTERNS = [
  new RegExp(`\\b(?:i|we)(?:['’]ve|\\s+have)?${ADVERBS}\\s+(?:${CLAIM_VERBS})\\b`, "i"),
  new RegExp(`\\b(?:has|have)${ADVERBS}\\s+been\\s+(?:${CLAIM_VERBS})\\b`, "i"),
  /^\s*(?:all\s+)?done[.!]*\s*$/im,
];

/** A tool whose run can change state. */
export function isStateChangeTool(name: string): boolean {
  return STATE_CHANGE_TOOLS.has(name.trim().toLowerCase()) || isWriteFamilyTool(name);
}

/** Does the text claim, in the agent's own voice, that it changed something? */
export function textClaimsChange(text: string): boolean {
  return text !== "" && CLAIM_PATTERNS.some((pattern) => pattern.test(text));
}

/** The canned refusal texts of the classic adapter are not an answer. */
export function isCannedReply(text: string): boolean {
  return text.startsWith("[Offline]") || text.startsWith("[Chat unavailable]");
}
