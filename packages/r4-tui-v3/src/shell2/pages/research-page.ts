/**
 * The Research page as the shell holds it (2026-12-25): what it reads, what
 * Enter and `.` do, and the project jobs that change it. The rows are
 * `research.ts`, the pages of a row `research-details.ts`, the actions
 * `research-actions.ts`; `extra.ts` mounts it beside its other pages.
 */

import { tableList } from "../../../../r4-console-core/src/view/index";
import { failureText } from "../sessions/feed";
import type { RowDetail } from "./details";
import { ProjectJobs } from "./jobs-watch";
import { isRec, text } from "./read";
import { type PlanRead, type ResearchRead, goalOf, loopOfRow, researchItems } from "./research";
import { researchAct, researchActionItems, researchActionOf } from "./research-actions";
import { researchCrumb, researchDetail } from "./research-details";
import type { PagesHost, PickerItem } from "./types";

export interface ResearchPort {
  ask(method: string, params?: Record<string, unknown>, timeoutMs?: number): Promise<unknown>;
  toast(text: string): void;
  host(): PagesHost;
  setItems(page: "research", items: readonly PickerItem[]): void;
  openDetail(detail: RowDetail): void;
  showActions(row: PickerItem, items: readonly PickerItem[]): void;
  push(page: "projects"): void;
  reload(page: "research"): void;
  closeAll(): void;
}

export const DRAFT_HELD = "the composer holds a draft: send it or clear it first";
export const NO_COMMANDS = "this console cannot run a command from a page";
export const ROW_GONE = "that row is no longer on the page";

export class ResearchPage {
  private read: ResearchRead | null = null;
  readonly jobs: ProjectJobs;
  private readonly port: ResearchPort;

  constructor(port: ResearchPort, jobs: ProjectJobs) {
    this.port = port;
    this.jobs = jobs;
  }

  reset(): void {
    this.read = null;
  }

  private project(): string {
    return this.port.host().view().session.project;
  }

  async load(): Promise<() => void> {
    const project = this.project();
    const [plan, readiness] = project === "" ? [{ kind: "none" } as const, null] : await Promise.all([this.plan(project), this.readiness(project)]);
    return () => {
      // The project was switched while this was read: read the new one.
      if (this.project() !== project) return this.port.reload("research");
      this.read = { project, plan, readiness: readiness?.reply, readinessError: readiness?.error ?? "", check: null, jobs: [], loops: [] };
      this.draw();
    };
  }

  private async plan(project: string): Promise<PlanRead> {
    try {
      const plan = await (this.port.host().researchPlan?.(project) ?? Promise.resolve(null));
      return isRec(plan) ? { kind: "plan", plan } : { kind: "none" };
    } catch (err) {
      return { kind: "failed", why: failureText(err) };
    }
  }

  private async readiness(project: string): Promise<{ reply: unknown; error: string }> {
    return this.port.ask("knowledge.readiness", { project_id: project }).then(
      (reply) => ({ reply, error: "" }),
      (err: unknown) => ({ reply: undefined, error: failureText(err) }),
    );
  }

  /** What was read, with the jobs and the loops as they stand now. */
  private now(): ResearchRead | null {
    if (this.read === null) return null;
    const { project } = this.read;
    const loops = tableList(this.port.host().view().tasks).filter((task) => task.kind === "loop");
    return { ...this.read, check: this.jobs.lastCheck(project), jobs: this.jobs.of(project), loops };
  }

  /** The rows again, without a read: a job or a loop moved. */
  draw(): void {
    const read = this.now();
    if (read !== null) this.port.setItems("research", researchItems(read));
  }

  /** A project job said something; null: the bridge ended. */
  job(raw: unknown): void {
    if (raw === null) this.jobs.lost();
    else if (this.jobs.note(raw, this.project())?.phase === "done") this.port.reload("research");
    this.draw();
  }

  // ── Enter ──────────────────────────────────────────────────────────────

  choose(id: string): boolean {
    const read = this.now();
    if (read === null) return false;
    if (id === "loops:all") return this.leave("/tasks");
    const loop = loopOfRow(read, id);
    if (loop !== "") return this.leave(`/loops status ${loop}`);
    return this.openRow(id, read);
  }

  /** The pages give way to what the line opens. */
  private leave(line: string): boolean {
    const run = this.port.host().runCommand;
    if (run === undefined) this.port.toast(NO_COMMANDS);
    else {
      this.port.closeAll();
      void run(line);
    }
    return true;
  }

  private openRow(id: string, read: ResearchRead): boolean {
    if (researchDetail(read, id, 80) === null) return false;
    const row = researchItems(read).find((one) => one.id === id) ?? null;
    this.port.openDetail({
      crumb: researchCrumb(id),
      still: true,
      lines: (width) => researchDetail(this.now() ?? read, id, width) ?? [],
      verbs: () => row,
    });
    return true;
  }

  // ── actions ────────────────────────────────────────────────────────────

  private context(): { project: string; goal: string } {
    return { project: this.read?.project ?? "", goal: this.read === null ? "" : goalOf(this.read.plan) };
  }

  actionItems(row: PickerItem): PickerItem[] {
    return this.read === null ? [] : researchActionItems(row, this.context());
  }

  /** true: the action is one of this page's. */
  run(actionId: string): boolean {
    const action = researchActionOf(actionId);
    if (action === null) return false;
    const read = this.now();
    const row = read === null ? undefined : researchItems(read).find((one) => one.id === action.rowId);
    if (row === undefined) this.port.toast(ROW_GONE);
    else this.act(action.verb, row);
    return true;
  }

  private act(verb: string, row: PickerItem): void {
    const act = researchAct(verb, row, this.context());
    if (act.kind === "run") void this.command(act.line);
    else if (act.kind === "draft") this.draft(act.text, act.as);
    else if (act.kind === "confirm") this.port.showActions(row, act.items);
    else if (act.kind === "projects") this.port.push("projects");
  }

  private draft(words: string, as: "command" | "question"): void {
    const draft = this.port.host().draft;
    if (draft === undefined) return this.port.toast(NO_COMMANDS);
    if (!draft(words, as)) return this.port.toast(DRAFT_HELD);
    this.port.closeAll();
  }

  /** The `/project` command, the page still open: its job shows on it. */
  private async command(line: string): Promise<void> {
    const run = this.port.host().projectCommand;
    if (run === undefined) return this.port.toast(NO_COMMANDS);
    try {
      const outcome = await run(line);
      if (isRec(outcome) && outcome.kind === "error") this.port.toast(`${line}: ${text(outcome.message)}`);
    } catch (err) {
      this.port.toast(`${line} failed: ${failureText(err)}`);
    }
  }
}
