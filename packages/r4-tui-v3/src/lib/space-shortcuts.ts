/**
 * Space-scoped letter shortcuts shared by route handlers and the global keymap.
 * Letter keys must not fire while the user is typing in chat or an overlay is open.
 */

import { workspace, actions, activeTab } from "../stores";
import { keyClaimants, keyClaimed } from "../keymap/key-claims";
import "../keymap/store-claims";
import { agentRuntime } from "../stores/agent-runtime";
import { getActiveProjectJobs } from "../commands/project-job-events";
import { PUBLIC_ENDPOINT_STATE, endpointLabel } from "./endpoint-label";
import type { UiEndpoint, UiJob } from "../types";
import { armConfirm, type ConfirmRequest } from "./confirm-action";
import { runPaneAction } from "./backend-outcome";
import { paneLayout } from "./pane-layout";
import { termWidth } from "./term-width";

export type InfraShortcutKey = "s" | "c" | "r" | "l";

/** True when letter shortcuts should be ignored (typing / overlays).
 * Plan H-6 (2026-10-18): one question to the claims registry. The
 * `letters` claimants are the store layers in keymap/store-claims.ts
 * (modal overlays, pickers, the splash, a focused verify input, the
 * composer's draft while the composer owns the keys, r2 #67) and the
 * composer's Ctrl+R search (its query never lands in chatDraft; r2 #9). */
export function letterShortcutsBlocked(): boolean {
  return keyClaimed("letters");
}

/** The composer's draft holds the letters (not a focused pane). */
function draftHoldsKeys(): boolean {
  return keyClaimants("letters").includes("composer-draft");
}

export type InfraSelectionKind = "endpoint" | "job" | "none";

export function getInfraSelection(): {
  kind: InfraSelectionKind;
  endpoint?: (typeof workspace.endpoints)[number];
  job?: (typeof workspace.jobs)[number];
} {
  const id = workspace.selectedObjectId;
  if (!id) return { kind: "none" };
  const endpoint = workspace.endpoints.find((e) => e.id === id);
  if (endpoint) return { kind: "endpoint", endpoint };
  const job = workspace.jobs.find((j) => j.id === id);
  if (job) return { kind: "job", job };
  return { kind: "none" };
}

function endpointActionsLine(ep: UiEndpoint): string {
  // A configured public source is not a provisioned endpoint: nothing to
  // stop, and its models are picked with /models (wave 82).
  if (ep.isPublic) return `Public source · ${endpointLabel(ep)} · ${PUBLIC_ENDPOINT_STATE} · /models picks its models`;
  const stop = ep.status !== "stopped" ? "[s] stop" : "s (already stopped)";
  return `Endpoint · ${ep.status} · ${stop} · Tab → Jobs`;
}

/** One-line hint of keys that apply to the current Infra selection. */
export function infraAvailableActionsLine(): string {
  const sel = getInfraSelection();
  if (sel.kind === "endpoint" && sel.endpoint) return endpointActionsLine(sel.endpoint);
  if (sel.kind === "job" && sel.job) {
    const job = sel.job;
    const parts: string[] = ["[Enter] details"];
    if (job.status === "running" || job.status === "queued") parts.unshift("[c] cancel");
    if (job.status === "failed") parts.unshift("[r] retry");
    return `Job · ${job.status} · ${parts.join(" · ")}`;
  }
  return "Select an endpoint or job (Tab / ↑↓) · then s/c/r/Enter";
}

function infraFeedback(message: string) {
  actions.setSpaceFeedback(message);
  actions.sendSystemNotice(message);
  actions.appendTerminalLine(message);
}

type InfraSelection = ReturnType<typeof getInfraSelection>;

function infraBlockedFeedback() {
  const why =
    draftHoldsKeys()
      ? "Letter shortcuts blocked — clear the Dashboard chat draft (or Esc), then retry"
      : "Letter shortcuts blocked — close overlays / slash bar, then retry";
  infraFeedback(why);
}

/** `fx-endpoint-model (fx-ep-1)`: the name the row shows and the full id. */
export function endpointFullName(ep: UiEndpoint): string {
  const label = endpointLabel(ep);
  return label && label !== ep.id ? `${label} (${ep.id})` : ep.id;
}

/** `fx-job-1 (fx-train-job, running)`: the full id, what it runs, its state. */
export function jobFullName(job: UiJob): string {
  return `${job.id} (${job.type}, ${job.status})`;
}

/** Where a pane action was started: on its own row with the pane's key
 * ("row"), or by a control that has no such key in reach (the command
 * palette, a button of another pane: "control"). The next step after a
 * failure must exist where the user is (D6, D8). */
export type ActionOrigin = "row" | "control";

/** "Press s to try again." on the row; from a control, where to find the
 * row first (the confirmation left the keys in a pane, so `s` alone would
 * act on whatever row is selected there). */
export function retryHint(origin: ActionOrigin, key: string, list: "Endpoints" | "Jobs"): string {
  if (origin === "row") return `Press ${key} to try again.`;
  return `To try again, select it under ${list} in the Infrastructure pane and press ${key}.`;
}

/** D5 (UX review 2026-12-30, tui-classic-rubric-05): stopping a serving
 * endpoint asks first, names it in full and says what stops. */
export function stopEndpointConfirm(ep: UiEndpoint, origin: ActionOrigin = "row"): ConfirmRequest {
  const name = endpointFullName(ep);
  const key = `stop-endpoint:${ep.id}`;
  return {
    key,
    question: `Stop endpoint ${name}?`,
    effect: "It stops serving; requests that are running on it fail.",
    yes: "stop it",
    no: "keep it serving",
    kept: `Endpoint ${name} was not stopped.`,
    home: "infrastructure",
    run: () =>
      runPaneAction(
        {
          key,
          doing: `Stopping endpoint ${name}…`,
          done: `Endpoint ${name}: stop accepted. Its row shows "stopped" when the platform reports it.`,
          what: `Stopping endpoint ${name}`,
          retry: retryHint(origin, "s", "Endpoints"),
        },
        () => actions.stopEndpoint(ep.id),
      ),
  };
}

export function cancelJobConfirm(job: UiJob, origin: ActionOrigin = "row"): ConfirmRequest {
  const name = jobFullName(job);
  const key = `cancel-job:${job.id}`;
  return {
    key,
    question: `Cancel job ${name}?`,
    effect: "The run ends and cannot be resumed.",
    yes: "cancel the job",
    no: "let it run",
    kept: `Job ${job.id} was not cancelled.`,
    home: "infrastructure",
    run: () =>
      runPaneAction(
        {
          key,
          doing: `Cancelling job ${job.id} (${job.type})…`,
          done: `Job ${job.id} (${job.type}): cancel accepted. Its row shows "cancelled" when the platform reports it.`,
          what: `Cancelling job ${job.id} (${job.type})`,
          retry: retryHint(origin, "c", "Jobs"),
        },
        () => actions.cancelJob(job.id),
      ),
  };
}

/** A retry starts a new run (compute is spent): it asks too. */
export function retryJobConfirm(job: UiJob, origin: ActionOrigin = "row"): ConfirmRequest {
  const name = jobFullName(job);
  const key = `retry-job:${job.id}`;
  return {
    key,
    question: `Retry job ${name}?`,
    effect: "A new run of it starts on the platform.",
    yes: "start the run",
    no: "leave it as it is",
    kept: `Job ${job.id} was not retried.`,
    home: "infrastructure",
    run: () =>
      runPaneAction(
        {
          key,
          doing: `Retrying job ${job.id} (${job.type})…`,
          done: `Job ${job.id} (${job.type}): retry accepted.`,
          what: `Retrying job ${job.id} (${job.type})`,
          retry: retryHint(origin, "r", "Jobs"),
        },
        () => actions.retryJob(job.id),
      ),
  };
}

function infraStopEndpoint(sel: InfraSelection): boolean {
  if (sel.kind !== "endpoint" || !sel.endpoint) {
    infraFeedback("Stop needs an endpoint — Tab to Endpoints, ↑↓ select, then s");
    return true;
  }
  if (sel.endpoint.isPublic) {
    infraFeedback(`Nothing to stop — ${endpointLabel(sel.endpoint)} is a configured public source`);
    return true;
  }
  if (sel.endpoint.status === "stopped") {
    infraFeedback(`Endpoint ${endpointFullName(sel.endpoint)} is already stopped.`);
    return true;
  }
  armConfirm(stopEndpointConfirm(sel.endpoint));
  return true;
}

function infraCancelJob(sel: InfraSelection): boolean {
  if (sel.kind !== "job" || !sel.job) {
    infraFeedback("Cancel needs a job — Tab to Jobs, ↑↓ select, then c");
    return true;
  }
  if (sel.job.status !== "running" && sel.job.status !== "queued") {
    infraFeedback(`Job ${sel.job.id} is ${sel.job.status}: only a running or queued job can be cancelled.`);
    return true;
  }
  armConfirm(cancelJobConfirm(sel.job));
  return true;
}

function infraRetryJob(sel: InfraSelection): boolean {
  if (sel.kind !== "job" || !sel.job) {
    infraFeedback("Retry needs a failed job — Tab to Jobs, ↑↓ select, then r");
    return true;
  }
  if (sel.job.status !== "failed") {
    infraFeedback(`Job ${sel.job.id} is ${sel.job.status}: only a failed job can be retried.`);
    return true;
  }
  armConfirm(retryJobConfirm(sel.job));
  return true;
}

/** `l` and Enter on a job: its details, in the job overlay (in place). */
function infraJobLogs(sel: InfraSelection): boolean {
  if (sel.kind !== "job" || !sel.job) {
    infraFeedback("Details need a job — Tab to Jobs, ↑↓ select, then Enter");
    return true;
  }
  void actions.showJobLogs(sel.job.id);
  return true;
}

/** Enter on the selected row: a job's details. Returns false for an
 * endpoint row (Enter has no meaning there; the caller only selects). */
export function openSelectedJobDetails(): boolean {
  const sel = getInfraSelection();
  if (sel.kind !== "job" || !sel.job) return false;
  void actions.showJobLogs(sel.job.id);
  return true;
}

/**
 * Infra letter shortcuts. Always consumes the key on this space and explains
 * when the action does not apply (no more silent no-ops).
 */
export function handleInfrastructureShortcut(key: InfraShortcutKey): boolean {
  if (workspace.paneView !== "infrastructure") return false;
  if (letterShortcutsBlocked()) {
    infraBlockedFeedback();
    return true;
  }

  const sel = getInfraSelection();
  switch (key) {
    case "s":
      return infraStopEndpoint(sel);
    case "c":
      return infraCancelJob(sel);
    case "r":
      return infraRetryJob(sel);
    case "l":
      return infraJobLogs(sel);
  }
  return false;
}

export function handleResearchRunDemo(): boolean {
  if (workspace.paneView !== "research") return false;
  if (letterShortcutsBlocked()) return false;
  const id = activeTab().project?.id;
  if (!id) {
    actions.sendSystemNotice("No project selected — /project switch <id> first");
    return true;
  }
  void actions.dispatchSlashFromChat(
    `/project run ${id} --simulate --approve --max-iterations 2`,
  );
  return true;
}

/** Real mode — requires durable workflow port; fails with structured error if missing. */
export function handleResearchRunReal(): boolean {
  if (workspace.paneView !== "research") return false;
  if (letterShortcutsBlocked()) return false;
  const id = activeTab().project?.id;
  if (!id) {
    actions.sendSystemNotice("No project selected — /project switch <id> first");
    return true;
  }
  actions.sendSystemNotice(
    "[project run] real mode — needs Gateway durable workflow port; use Run demo if unavailable",
  );
  void actions.dispatchSlashFromChat(
    `/project run ${id} --real --approve --max-iterations 2`,
  );
  return true;
}

export function handleResearchCancelJob(): boolean {
  if (workspace.paneView !== "research") return false;
  if (letterShortcutsBlocked()) return false;
  const jobs = [...getActiveProjectJobs().entries()];
  const first = jobs[0];
  if (!first) {
    actions.sendSystemNotice("No active project job to cancel");
    return true;
  }
  void actions.dispatchSlashFromChat(`/project cancel ${first[0]}`);
  return true;
}

/** Open numbered Start actions menu (WSL / no-mouse). */
export function handleResearchStartMenu(): boolean {
  if (workspace.paneView !== "research") return false;
  if (letterShortcutsBlocked()) return false;
  actions.openStartActionsMenu();
  return true;
}

export type TaskShortcutKey = "enter" | "a" | "r" | "k";

/** Draft chat about a plan task, then open Dashboard chat. */
export function askAboutSelectedTask(): boolean {
  const id = workspace.selectedObjectId;
  const task = id ? workspace.tasks.find((t) => t.id === id) : undefined;
  if (!task) {
    actions.sendSystemNotice("Select a task first (↑↓)");
    return false;
  }
  const draft = [
    `Help with this research task: ${task.title}`,
    `(status: ${task.status}; goal: ${task.goalId})`,
    "Suggest next steps or how to advance it via /project run.",
  ].join(" ");
  return showDraftInChat(draft);
}

/** Hand a draft to the composer where the user can see it. Beside a docked
 *  pane the Overview opens and the composer keeps the keys. A full-screen
 *  pane hides the composer (and so would the Overview, opened as the next
 *  full-screen pane): it closes instead (UX review 2026-12-30,
 *  tui-classic-rubric-11). */
function showDraftInChat(draft: string): boolean {
  actions.setPendingChatDraft(draft);
  if (paneLayout(termWidth()) === "sheet") {
    actions.closePane();
    return true;
  }
  actions.setSpace("dashboard");
  if (!workspace.contextPanelOpen) actions.toggleContextPanel();
  return true;
}

/** Research Project graph: Enter asks; k opens Knowledge. */
export type ResearchGraphKey = "enter" | "k";

/** Draft chat about a goal/hypothesis/knowledge row; null when id matches none. */
function researchObjectDraft(id: string): string | null {
  const goal = workspace.goals.find((g) => g.id === id);
  if (goal) {
    return [
      `Help with this research goal: ${goal.statement}`,
      `(status: ${goal.status})`,
      "Suggest how to advance via /project plan or /project run.",
    ].join(" ");
  }

  // Hypotheses live on missionControl.
  const hyp = agentRuntime.missionControl.hypotheses.find((h) => h.id === id);
  if (hyp) {
    return [
      `Help evaluate this hypothesis: ${hyp.statement}`,
      `(confidence: ${Math.round(hyp.confidence * 100)}%)`,
      "Suggest experiments or next /project run steps.",
    ].join(" ");
  }

  const knowledge = workspace.knowledge.find((k) => k.id === id);
  if (knowledge) {
    return [
      `Help with this local project file: ${knowledge.name} (status: ${knowledge.status}).`,
      "Prefer knowledge_show or r4 project verify. lab_catalog_search is the Gateway catalog — if it is empty, do not retry.",
    ].join(" ");
  }

  return null;
}

/** Push a draft into Dashboard chat and make sure the panel is visible. */
function sendResearchDraft(draft: string): boolean {
  return showDraftInChat(draft);
}

export function askAboutSelectedResearchObject(): boolean {
  const id = workspace.selectedObjectId;
  if (!id || id.startsWith("wf:") || id.startsWith("agent:")) {
    actions.sendSystemNotice("Select a graph row first (↑↓)");
    return false;
  }

  if (workspace.tasks.some((t) => t.id === id)) return askAboutSelectedTask();

  const draft = researchObjectDraft(id);
  if (draft) return sendResearchDraft(draft);

  actions.sendSystemNotice("Select a graph task/goal/hypothesis first (↑↓)");
  return false;
}

export function handleResearchGraphShortcut(key: ResearchGraphKey): boolean {
  if (workspace.paneView !== "research") return false;
  if (letterShortcutsBlocked()) return false;
  // Only when graph pane is focused (Tab cycle) — avoid stealing Enter from verify/approvals.
  const focus = workspace.researchFocus ?? "graph";
  if (focus !== "graph") return false;

  if (key === "enter") {
    return askAboutSelectedResearchObject();
  }
  if (key === "k") {
    if (!workspace.selectedObjectId) {
      actions.sendSystemNotice("Select a graph row first (↑↓)");
      return false;
    }
    actions.setSpace("knowledge");
    return true;
  }
  return false;
}

/**
 * Tasks space: plan-task monitor + handoffs.
 * Enter/a → ask in chat · r → Research · k → Knowledge
 */
export function handleTaskShortcut(key: TaskShortcutKey): boolean {
  if (workspace.paneView !== "tasks") return false;
  if (letterShortcutsBlocked()) return false;

  if (key === "enter" || key === "a") {
    return askAboutSelectedTask();
  }
  if (key === "r") {
    actions.setSpace("research");
    return true;
  }
  if (key === "k") {
    actions.setSpace("knowledge");
    return true;
  }
  return false;
}
