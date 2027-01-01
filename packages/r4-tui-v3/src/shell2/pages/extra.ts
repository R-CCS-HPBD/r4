/**
 * The pages of lane knowledge (next-shell parity wave, 2026-12-24): Changes
 * (`changes.ts`), the science catalog (`catalog.ts`), Knowledge
 * (`knowledge.ts`), and one detail page any of them, and the Library's
 * skills, MCP servers and memory rows (`skill.ts`), open on Enter.
 *
 * Not pure: like `controller.ts` it asks the bridge, through the port the
 * controller hands in. It keeps the last reply of each page (a detail is
 * drawn from the row that was on screen) and nothing else; every read is
 * the user's own key (a page opening, F5, Enter, an action).
 *
 * `PagesController` owns the stack, the keys and the drawing; it calls
 * this for what these pages load and what Enter and an action do; a detail
 * is handed over as a `RowDetail` (`details.ts`), the one page of a row.
 */

import { KEY, escKey } from "../keys-vocab";
import { failureText } from "../sessions/feed";
import { CATALOG_EMPTY, CATALOG_GROUPS, CATALOG_LIMIT, assetLines, assetOf, assetRowOf, catalogItems, previewLines } from "./catalog";
import { CHANGES_EMPTY, CHANGES_GROUPS, type ChangeRef, type TreeChange, changeActionItems, changeActionOf, changeOf, sessionChangeItems, sessionRevertText, treeChangeItems } from "./changes";
import {
  ARTIFACTS_PAGE_SIZE,
  GRAPH_EDGE_LIMIT,
  GRAPH_NODE_LIMIT,
  KNOWLEDGE_EMPTY,
  KNOWLEDGE_GROUPS,
  PROPOSAL_GRAPHS_MAX,
  artifactItems,
  artifactQuestion,
  artifactLines,
  decidedText,
  graphIds,
  graphItems,
  graphLines,
  knowledgeLeadItems,
  knowledgeRefOf,
  memoryLines,
  proposalActionItems,
  proposalActionOf,
  proposalItems,
  proposalLines,
} from "./knowledge";
import { type ToggleAction, mcpLines, mcpOf, mcpToggledText, skillLines, skillOf, toggleActionItems, toggleActionOf } from "./skill";
import { ProjectJobs } from "./jobs-watch";
import { type Answer, answerLines, askProject, askingLines, isQuestion } from "./answer";
import { CONSISTENCY_ID, CONSISTENCY_SAMPLE, CONSISTENCY_TIMEOUT_MS, type CatalogFacts, NO_FACTS, type Side, catalogFactItems, consistencyLines, registeredLines, registeredOf, reportOf } from "./catalog-facts";
import type { ReconcileReport } from "../../types/science";
import { RESEARCH_EMPTY, RESEARCH_GROUPS, readinessRow } from "./research";
import { ResearchPage } from "./research-page";
import type { RowDetail } from "./details";
import type { DocLine, PagesHost, PickerGroup, PickerItem } from "./types";

export type ExtraPicker = "changes" | "catalog" | "knowledge" | "research";

export const EXTRA_PICKERS: Readonly<Record<ExtraPicker, { groups: readonly PickerGroup[]; empty: string; enter: string }>> = {
  changes: { groups: CHANGES_GROUPS, empty: CHANGES_EMPTY, enter: KEY.open },
  catalog: { groups: CATALOG_GROUPS, empty: CATALOG_EMPTY, enter: KEY.open },
  knowledge: { groups: KNOWLEDGE_GROUPS, empty: KNOWLEDGE_EMPTY, enter: KEY.open },
  research: { groups: RESEARCH_GROUPS, empty: RESEARCH_EMPTY, enter: KEY.open },
};

/** What the controller hands these pages. */
export interface ExtraPort {
  ask(method: string, params?: Record<string, unknown>, timeoutMs?: number): Promise<unknown>;
  toast(text: string): void;
  host(): PagesHost;
  setItems(page: ExtraPicker, items: readonly PickerItem[]): void;
  /** Why a part of the last read did not come; "" when all of it did. */
  setPartial(page: ExtraPicker, partial: string): void;
  /** Show the page of one row and read it. */
  openDetail(detail: RowDetail): void;
  /** The row `id` as the page lists it now; null when it is gone. */
  row(page: ExtraPicker | "library", id: string): PickerItem | null;
  /** The page of one row closes (its row was decided). */
  closeDetail(): void;
  /** Read a page again when it is open, and the page of a row over it. */
  reload(page: ExtraPicker | "library"): void;
  /** Every page closes (a viewer takes the place). */
  closeAll(): void;
  /** The Actions page over `row` with these rows (a second question). */
  showActions(row: PickerItem, items: readonly PickerItem[]): void;
  /** A page over the one on screen. */
  push(page: "projects" | "research"): void;
  /** Something came beside a read: draw again. */
  changed(): void;
}

/** The lines of a detail page at a width. */
type Lines = (width: number) => DocLine[];

/** The width a fresh read is drawn at once, so a row the server no longer
 * lists fails the read (a state row) and never the drawing (2026-12-25). */
const PROBE_WIDTH = 80;

/** What a detail says when its row is gone from the server's answer. */
export const GONE = "no longer listed: esc back, f5 on the list";
/** A cited artifact that is not among the newest the page lists. */
export const NOT_ON_PAGE = "that artifact is not among the ones listed here";
export const NO_DIFF_VIEWER = "the diff viewer is not available here";
export const NO_EDITOR_HOST = "this console cannot start an editor";
export const NO_ROOT = "the session's folder is not known (f5 on the list reads it again)";
export const NOT_A_REPOSITORY = "the workspace is not a git work tree";

function valueOf<T>(result: PromiseSettledResult<T>): T | undefined {
  return result.status === "fulfilled" ? result.value : undefined;
}

function reasonOf(results: ReadonlyArray<PromiseSettledResult<unknown>>): unknown {
  return results.find((one): one is PromiseRejectedResult => one.status === "rejected")?.reason;
}

/** `n of m sources did not answer (why)`; "" when all did. */
function partialText(results: ReadonlyArray<PromiseSettledResult<unknown>>): string {
  const failed = results.filter((one) => one.status === "rejected").length;
  return failed === 0 ? "" : `${failed} of ${results.length} sources did not answer (${failureText(reasonOf(results))})`;
}

/** Lines that must exist: a row the server no longer lists fails the read. */
function must(lines: DocLine[] | null): DocLine[] {
  if (lines === null) throw new Error(GONE);
  return lines;
}

export class ExtraPages {
  /** The words the catalog was last searched for; "" lists everything. */
  private query = "";
  private catalogReply: unknown = undefined;
  private artifactsReply: unknown = undefined;
  private proposalReplies: unknown[] = [];
  /** The artifact a route asked for; "" for none. */
  private wanted = "";
  /** The folder the Changes rows were read in ("": not known), and the one
   * the open Actions rows are for: a revert or an edit acts there and is
   * never looked up again (2026-12-25: a lookup that failed in between fell
   * back to another checkout, and the revert ran in it). */
  private listedRoot = "";
  private actionRoot = "";
  private readonly port: ExtraPort;
  // 2026-12-25 (lane research): the catalog's inventory, and what is beside it.
  private facts: CatalogFacts = NO_FACTS;
  /** A search changes the assets alone: the inventory is not read again. */
  private keepFacts = false;
  private graphsReply: unknown = undefined;
  private readiness: PickerItem | null = null;
  /** Counts the resets: a beside-read of an older session is dropped. */
  private epoch = 0;
  private readonly jobs = new ProjectJobs();
  private readonly research: ResearchPage;

  constructor(port: ExtraPort) {
    this.port = port;
    this.research = new ResearchPage(port, this.jobs);
  }

  /** A project job event (null: the bridge ended). */
  projectJob(raw: unknown): void {
    this.research.job(raw);
  }

  /** An open page waits for this job and shows its result itself. */
  awaits(jobId: string): boolean {
    return this.jobs.awaited(jobId);
  }

  /** A beat of the page poll: the Research page's loops, without a read. */
  beat(page: string): void {
    if (page === "research") this.research.draw();
  }

  /** The session changed: nothing read for the old one is kept. */
  reset(): void {
    this.listedRoot = "";
    this.catalogReply = undefined;
    this.artifactsReply = undefined;
    this.proposalReplies = [];
    this.graphsReply = undefined;
    this.readiness = null;
    this.facts = NO_FACTS;
    this.keepFacts = false;
    this.epoch += 1;
    this.research.reset();
  }

  /** A read beside a page's own: the page does not wait for it. */
  private beside(method: string, params: Record<string, unknown>, take: (side: Side) => void): void {
    const epoch = this.epoch;
    const got = (side: Side): void => {
      if (epoch !== this.epoch) return;
      take(side);
      this.port.changed();
    };
    this.port.ask(method, params).then(
      (reply) => got({ kind: "read", reply }),
      (err: unknown) => got({ kind: "failed", why: failureText(err) }),
    );
  }

  /** A route's target: `/catalog <words>` searches; a bare `/catalog`
   * lists. `knowledge` with an artifact id opens that artifact once the page
   * is read (a citation's `open in Knowledge`, 2026-12-25). */
  setTarget(page: string, target: string): void {
    if (page === "catalog") this.query = target.trim();
    this.wanted = page === "knowledge" ? target.trim() : "";
  }

  /** Open the artifact the page was opened for, once. */
  private openWanted(): void {
    const id = this.wanted;
    this.wanted = "";
    if (id === "") return;
    if (artifactLines(this.artifactsReply, id, PROBE_WIDTH) === null) return this.port.toast(NOT_ON_PAGE);
    this.openKnowledge(`artifacts:${id}`);
  }

  /** The crumb of a page that says more than its title, else null. */
  crumb(page: string): string | null {
    return page === "catalog" && this.query !== "" ? `Catalog "${this.query}"` : null;
  }

  // ── reading ────────────────────────────────────────────────────────────

  readonly loaders: Readonly<Record<ExtraPicker, () => Promise<() => void>>> = {
    changes: () => this.loadChanges(),
    catalog: () => this.loadCatalog(),
    knowledge: () => this.loadKnowledge(),
    research: () => this.research.load(),
  };

  private async loadChanges(): Promise<() => void> {
    const none: { root: string; changes: readonly TreeChange[] | null } = { root: "", changes: null };
    const tree = this.port.host().gitChanges?.() ?? Promise.resolve(none);
    const results = await Promise.allSettled([this.port.ask("get_session_changes"), tree]);
    const [session, git] = results;
    const { root, changes } = valueOf(git) ?? none;
    // Nothing to show and the session's read failed: the page says why.
    if (session.status === "rejected" && (changes ?? []).length === 0) throw session.reason;
    return () => {
      this.listedRoot = root;
      this.port.setItems("changes", [...sessionChangeItems(valueOf(session)), ...treeChangeItems(changes)]);
      this.port.setPartial("changes", partialText(results));
    };
  }

  private async loadCatalog(): Promise<() => void> {
    const reply = await this.port.ask("catalog_search", { q: this.query, limit: CATALOG_LIMIT });
    return () => {
      this.catalogReply = reply;
      this.drawCatalog();
      if (!this.keepFacts) this.readFacts();
      this.keepFacts = false;
    };
  }

  private readFacts(): void {
    this.beside("catalog_stats", {}, (stats) => this.setFacts({ stats }));
    this.beside("scientific_catalogs", {}, (registered) => this.setFacts({ registered }));
  }

  private setFacts(change: Partial<CatalogFacts>): void {
    this.facts = { ...this.facts, ...change };
    this.drawCatalog();
  }

  /** The assets, with the inventory around the whole list; a search shows
   * what it found alone. */
  private drawCatalog(): void {
    const assets = catalogItems(this.catalogReply);
    if (this.query !== "") return this.port.setItems("catalog", assets);
    const { above, below } = catalogFactItems(this.facts);
    this.port.setItems("catalog", [...above, ...assets, ...below]);
  }

  private async loadKnowledge(): Promise<() => void> {
    const results = await Promise.allSettled([this.port.ask("knowledge.artifacts", { page_size: ARTIFACTS_PAGE_SIZE }), this.port.ask("knowledge.graphs", {})]);
    if (results.every((one) => one.status === "rejected")) throw reasonOf(results);
    const [artifacts, graphs] = results.map(valueOf);
    const asked = graphIds(graphs).slice(0, PROPOSAL_GRAPHS_MAX);
    const proposals = await Promise.allSettled(asked.map((id) => this.port.ask("knowledge.graph_proposals", { graph_id: id })));
    const replies = proposals.map(valueOf).filter((reply) => reply !== undefined);
    return () => {
      this.artifactsReply = artifacts;
      this.proposalReplies = replies;
      this.graphsReply = graphs;
      this.drawKnowledge();
      this.readReadiness();
      this.port.setPartial("knowledge", partialText([...results, ...proposals]));
      this.openWanted();
    };
  }

  private drawKnowledge(): void {
    const readiness = this.readiness ?? { id: "project:readiness", group: "project", title: "readiness", detail: "asking…", right: "", state: "waiting" };
    this.port.setItems("knowledge", [
      ...(this.project() === "" ? [] : knowledgeLeadItems({ readiness, artifacts: this.artifactsReply, graphs: this.graphsReply })),
      ...proposalItems(this.proposalReplies),
      ...artifactItems(this.artifactsReply),
      ...graphItems(this.graphsReply),
    ]);
  }

  private project(): string {
    return this.port.host().view().session.project;
  }

  /** K7: the readiness in one line; Enter opens the Research page. */
  private readReadiness(): void {
    const project = this.project();
    if (project === "") return;
    this.beside("knowledge.readiness", { project_id: project }, (side) => {
      if (this.project() !== project) return;
      this.readiness = readinessRow("project:readiness", "project", side.kind === "read" ? side.reply : undefined, side.kind === "failed" ? side.why : "");
      this.drawKnowledge();
    });
  }

  // ── Enter ──────────────────────────────────────────────────────────────

  /** Enter on a row of one of these pages, or of the Library: true when
   * the row is one this module opens. */
  choose(page: ExtraPicker | "library", id: string): boolean {
    return this.choosers[page](id);
  }

  private readonly choosers: Readonly<Record<ExtraPicker | "library", (id: string) => boolean>> = {
    changes: (id) => this.openChange(id),
    catalog: (id) => this.openAsset(id),
    knowledge: (id) => this.openKnowledge(id),
    research: (id) => this.research.choose(id),
    library: (id) => this.openLibraryRow(id),
  };

  /** `row`: the list's row, whose verbs `.` offers here too (2026-12-25). */
  private show(title: string, read: () => Promise<Lines>, row?: () => PickerItem | null): boolean {
    let drawn: Lines | null = null;
    const load = async (): Promise<void> => {
      const next = await read();
      next(PROBE_WIDTH);
      drawn = next;
    };
    this.port.openDetail({ crumb: title, still: true, lines: (width) => drawn?.(width) ?? [], load, ...(row === undefined ? {} : { verbs: row }) });
    return true;
  }

  private openChange(id: string): boolean {
    const change = changeOf(id);
    if (change === null) return false;
    const open = this.port.host().openDiff;
    if (open === undefined) return (this.port.toast(NO_DIFF_VIEWER), true);
    this.port.closeAll();
    open(change.path, change.source);
    return true;
  }

  /** The inventory's consistency row and a registered catalog (C4, C5). */
  private openFact(id: string): boolean {
    if (id === CONSISTENCY_ID) return this.openConsistency();
    const catalog = registeredOf(id);
    if (catalog === null) return false;
    const side = this.facts.registered;
    return this.show("Registered catalog", async () => (width) => must(registeredLines(side, catalog, width)));
  }

  /** The server compares its records only when this page asks: at its first
   * opening and on F5. Opened again it shows the last report. */
  private openConsistency(): boolean {
    const known = this.facts.consistency;
    let report: ReconcileReport | null = known;
    let first = known !== null;
    this.port.openDetail({
      crumb: "Consistency",
      still: true,
      lines: (width) => (report === null ? [] : consistencyLines(report, width)),
      load: async () => {
        if (first) return void (first = false);
        report = await this.readConsistency();
      },
    });
    return true;
  }

  private async readConsistency(): Promise<ReconcileReport> {
    const epoch = this.epoch;
    const report = reportOf(await this.port.ask("catalog_consistency", { sample: CONSISTENCY_SAMPLE }, CONSISTENCY_TIMEOUT_MS));
    if (epoch === this.epoch) this.setFacts({ consistency: report });
    return report;
  }

  private openAsset(id: string): boolean {
    const key = assetOf(id);
    if (key === null) return this.openFact(id);
    const reply = this.catalogReply;
    return this.show(key.split("/").at(-1) ?? key, async () => {
      const row = assetRowOf(reply, key);
      if (row === null) throw new Error(GONE);
      // The preview is an addition: a bridge without `catalog_read` still shows the row.
      const preview = await this.port.ask("catalog_read", { s3_key: key }).catch(() => undefined);
      return (width) => [...assetLines(row, width), ...previewLines(preview, width)];
    });
  }

  /** K2: the answer to a typed question, with its evidence. */
  private openAnswer(question: string): boolean {
    const project = this.project();
    let answer: Answer | null = null;
    let asking = false;
    this.port.openDetail({
      crumb: "Answer",
      still: true,
      lines: (width) => (asking ? askingLines(question, width) : answer === null ? [] : answerLines(answer, width)),
      load: async () => {
        asking = true;
        answer = null;
        try {
          answer = await askProject({ ask: (method, params, ms) => this.port.ask(method, params, ms), wait: (jobId) => this.jobs.wait(jobId) }, project, question);
        } finally {
          asking = false;
        }
      },
    });
    return true;
  }

  private openKnowledge(id: string): boolean {
    if (id === "project:readiness") return (this.port.push("research"), true);
    const ref = knowledgeRefOf(id);
    if (ref === null) return false;
    const artifacts = this.artifactsReply;
    const proposals = this.proposalReplies;
    if (ref.kind === "artifact") return this.show("Knowledge", async () => (width) => must(artifactLines(artifacts, ref.id, width)));
    if (ref.kind === "proposal") return this.show("Proposal", async () => (width) => must(proposalLines(proposals, ref.id, width)), () => this.port.row("knowledge", id));
    return this.show("Graph", async () => {
      const reply = await this.port.ask("knowledge_graph_content", { graph_id: ref.id, node_limit: GRAPH_NODE_LIMIT, edge_limit: GRAPH_EDGE_LIMIT });
      return (width) => graphLines(reply, width);
    });
  }

  private openLibraryRow(id: string): boolean {
    const skill = skillOf(id);
    if (skill !== null) return this.show(`Skill ${skill}`, async () => this.skillDetail(skill), () => this.port.row("library", id));
    const mcp = mcpOf(id);
    if (mcp !== null) return this.show(`MCP ${mcp.name}`, async () => this.mcpDetail(mcp), () => this.port.row("library", id));
    if (!id.startsWith("knowledge:")) return false;
    return this.show("Memory", async () => {
      const reply = await this.port.ask("get_knowledge");
      return (width) => must(memoryLines(reply, id, width));
    });
  }

  private async skillDetail(name: string): Promise<Lines> {
    const reply = await this.port.ask("list_skills");
    return (width) => must(skillLines(reply, name, width));
  }

  private async mcpDetail(ref: { source: string; name: string }): Promise<Lines> {
    const [servers, tools] = await Promise.allSettled([this.port.ask("list_mcp_servers"), this.port.ask("list_mcp_tools", { server: ref.name })]);
    if (servers.status === "rejected") throw servers.reason;
    return (width) => must(mcpLines(servers.value, valueOf(tools), ref, width));
  }

  // ── the catalog's server search ────────────────────────────────────────

  /** A key these pages take before the picker: on the catalog, Enter with
   * words that match no row here searches the server for them, and Esc
   * with a search on screen goes back to the whole list. true: taken (the
   * picker starts again). */
  key(page: string, chord: string, filter: string, shown: number): boolean {
    if (page === "knowledge") return this.askKey(chord, filter, shown);
    if (page !== "catalog") return false;
    if (chord === "enter" && this.searchable(filter, shown)) return this.search(filter.trim());
    return chord === "escape" && filter === "" && this.query !== "" ? this.search("") : false;
  }

  private askKey(chord: string, filter: string, shown: number): boolean {
    return chord === "enter" && this.askable(filter, shown) && this.openAnswer(filter.trim());
  }

  /** Typed words on Knowledge that Enter asks: a project is needed. */
  private askable(filter: string, shown: number): boolean {
    return this.project() !== "" && isQuestion(filter, shown);
  }

  private searchable(filter: string, shown: number): boolean {
    return filter.trim() !== "" && shown === 0;
  }

  private search(words: string): boolean {
    this.query = words;
    this.keepFacts = true;
    this.port.reload("catalog");
    return true;
  }

  /** The footer of the catalog while Enter would search, or Esc would
   * leave a search; null: the picker's own keys. */
  footerKeys(page: string, filter: string, shown: number): string[] | null {
    if (page === "knowledge" && this.askable(filter, shown)) return [KEY.ask, escKey({ filter })];
    if (page !== "catalog") return null;
    if (this.searchable(filter, shown)) return [KEY.search, escKey({ filter })];
    return this.query !== "" && filter === "" && shown > 0 ? [KEY.open, KEY.allRows] : null;
  }

  // ── actions ────────────────────────────────────────────────────────────

  /** The Actions rows these pages add for `row` ([] for any other row). */
  actionItems(row: PickerItem): PickerItem[] {
    const changes = changeActionItems(row).filter((item) => this.offered(item.id));
    this.actionRoot = this.listedRoot;
    return [...changes, ...proposalActionItems(row), ...toggleActionItems(row), ...this.artifactActions(row), ...this.research.actionItems(row)];
  }

  /** `ask about it` on an artifact: a question in the composer, not sent. */
  private artifactActions(row: PickerItem): PickerItem[] {
    if (row.group !== "artifacts" || this.port.host().draft === undefined) return [];
    return [{ id: `do:ask-artifact:${row.id}`, group: "actions", title: "ask about it", detail: "a question in the composer; you send it", right: "" }];
  }

  private askArtifact(actionId: string): boolean {
    const id = /^do:ask-artifact:(.+)$/u.exec(actionId)?.[1];
    if (id === undefined) return false;
    const row = artifactItems(this.artifactsReply).find((one) => one.id === id);
    if (row !== undefined && this.port.host().draft?.(artifactQuestion(row), "question") === true) this.port.closeAll();
    return true;
  }

  /** An editor needs the host's; a working-tree revert needs git's. */
  private offered(actionId: string): boolean {
    const action = changeActionOf(actionId);
    const host = this.port.host();
    if (action?.verb === "edit") return host.editFile !== undefined;
    return action?.change.source !== "git" || host.gitRevert !== undefined;
  }

  /** An action row of these pages (`do:…`). */
  owns(actionId: string): boolean {
    return actionId.startsWith("do:");
  }

  /** Run an action row; each says what happened, and failed is said. */
  runAction(actionId: string): void {
    if (this.research.run(actionId) || this.askArtifact(actionId)) return;
    const change = changeActionOf(actionId);
    if (change !== null) return void (change.verb === "revert" ? this.revert(change.change) : this.edit(change.change.path));
    const decision = proposalActionOf(actionId);
    if (decision !== null) return void this.decide(decision.proposalId, decision.approved);
    const toggle = toggleActionOf(actionId);
    if (toggle !== null) void this.toggle(toggle);
  }

  private async revert(change: ChangeRef): Promise<void> {
    try {
      this.port.toast(change.source === "session" ? await this.revertSession(change.path) : await this.revertTree(change.path));
    } catch (err) {
      this.port.toast(`${change.path} not reverted: ${failureText(err)}`);
    }
    this.port.reload("changes");
  }

  private async revertSession(path: string): Promise<string> {
    return sessionRevertText(path, await this.port.ask("revert_session_change", { path }));
  }

  private async revertTree(path: string): Promise<string> {
    if (this.actionRoot === "") throw new Error(NO_ROOT);
    const result = await (this.port.host().gitRevert?.(this.actionRoot, path) ?? Promise.resolve({ ok: false, error: NOT_A_REPOSITORY }));
    return result.ok ? `reverted ${path} to HEAD` : `${path} not reverted: ${result.error ?? "git refused"}`;
  }

  private async edit(path: string): Promise<void> {
    const edit = this.port.host().editFile;
    if (this.actionRoot === "") return this.port.toast(`${path} not opened: ${NO_ROOT}`);
    this.port.toast(edit === undefined ? NO_EDITOR_HOST : await edit(this.actionRoot, path).catch((err: unknown) => `editor: ${failureText(err)}`));
    this.port.reload("changes");
  }

  private async decide(proposalId: string, approved: boolean): Promise<void> {
    try {
      this.port.toast(decidedText(approved, await this.port.ask("knowledge.graph_decide", { proposal_id: proposalId, approved })));
      this.port.closeDetail();
    } catch (err) {
      this.port.toast(`proposal not ${approved ? "approved" : "rejected"}: ${failureText(err)}`);
    }
    this.port.reload("knowledge");
  }

  private async toggle(action: ToggleAction): Promise<void> {
    try {
      this.port.toast(action.kind === "skill" ? await this.toggleSkill(action) : await this.toggleMcp(action));
    } catch (err) {
      this.port.toast(`${action.name} not changed: ${failureText(err)}`);
    }
    this.port.reload("library");
  }

  private async toggleSkill(action: ToggleAction): Promise<string> {
    await this.port.ask("activate_skill", { name: action.name, active: action.on });
    return `skill ${action.on ? "activated" : "deactivated"}: ${action.name}`;
  }

  private async toggleMcp(action: ToggleAction): Promise<string> {
    return mcpToggledText(action.name, action.on, await this.port.ask("set_mcp_server_enabled", { name: action.name, enabled: action.on }));
  }
}
