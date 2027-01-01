/**
 * The Research page, the question on Knowledge and the Catalog's facts, as
 * the shell holds them (2026-12-25; teams RES-1 to RES-4, knowledge K2, K3,
 * K7, C4, C5), through the real `PagesController` over a bridge that answers
 * from a table. Each fails on the code before: `/research` was a toast,
 * Knowledge could not be asked, the Catalog had its assets alone.
 */

import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { rowText } from "../../../r4-console-core/src/render/index";
import { projectDataDir } from "../../src/lib/r4-project-path";
import { NO_EVIDENCE } from "../../src/shell2/pages/answer";
import { type PagesHost, PagesController } from "../../src/shell2/pages/controller";
import { JOBS_KEPT, JOB_SLOW, ProjectJobs, startedLoop } from "../../src/shell2/pages/jobs-watch";
import { readPlanFile } from "../../src/shell2/pages/plan-file";
import { joinDraft } from "../../src/shell2/pages/research-actions";
import { DRAFT_HELD } from "../../src/shell2/pages/research-page";
import { initialNav } from "../../src/shell2/state/nav";
import { SessionRuntime } from "../../src/shell2/state/runtime";
import { composeScreen } from "../../src/shell2/state/screen";
import { FakeBridge, initResult, settle } from "../shell2/helpers";

const T = Date.UTC(2026, 11, 25, 12, 0, 0);
type Answer = unknown | ((params: Record<string, unknown>) => unknown);

const LONG = "Adding polarizable water lowers the error of the solvation free energy of small ions by more than half against the fixed-charge baseline fx-end";
const PLAN = {
  plan_id: "fx-plan", title: "fx title", research_goal: "find the better water model", status: "draft", created_at: "2026-12-20T10:00:00Z", success_probability: 0.6,
  hypotheses: [{ hypothesis_id: "h1", statement: LONG, rationale: "earlier runs", confidence: 0.6 }, { hypothesis_id: "h2", statement: "no number here" }],
  objectives: [{ objective_id: "o1", title: "measure", description: "measure the error", success_criteria: "error under 1" }],
  experiments: [{ experiment_id: "e1", hypothesis_id: "h1", title: "run both models", experiment_type: "simulation", expected_runtime_hours: 2, required_resources: { gpus: 4 }, validation_method: "cross_check" }],
};
const NOT_READY = { readiness_level: "not_ready", can_run: false, blockers: ["no verification report yet; run r4 project verify"], readiness_checks: [{ check: "verification", passed: false, details: "none" }], user_approved: false };

interface Rig {
  pages: PagesController;
  toasts: string[];
  asked: Array<[string, Record<string, unknown>]>;
  lines: string[];
  drafts: string[];
  text(width?: number, height?: number): string;
  press(...chords: string[]): Promise<void>;
  open(line: string): Promise<void>;
}

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function wait(): Promise<void> {
  for (let i = 0; i < 4; i += 1) await settle();
}

async function rig(answers: Record<string, Answer>, extra: Partial<PagesHost> = {}, project = "fx-project"): Promise<Rig> {
  const bridge = new FakeBridge();
  bridge.initResult = initResult({}, { project_id: project });
  const runtime = new SessionRuntime({ bridge, now: () => T });
  const [toasts, lines, drafts]: string[][] = [[], [], []] as string[][];
  const asked: Array<[string, Record<string, unknown>]> = [];
  const request = async (method: string, params: Record<string, unknown> = {}): Promise<unknown> => {
    asked.push([method, params]);
    if (!Object.hasOwn(answers, method)) throw new Error(`unknown method: ${method}`);
    const answer = answers[method];
    return typeof answer === "function" ? (answer as (p: Record<string, unknown>) => unknown)(params) : answer;
  };
  const host: PagesHost = {
    request, view: () => runtime.view(), bridge: () => runtime.status, exceptions: () => runtime.exceptions(),
    researchPlan: async () => PLAN,
    projectCommand: async (line) => void lines!.push(line),
    runCommand: (line) => void lines!.push(line),
    draft: (text) => (drafts!.push(text), true),
    ...extra,
  };
  const pages = new PagesController({ host, now: () => T, onChange: () => undefined, toast: (text) => toasts!.push(text) });
  await runtime.start();
  await wait();
  const text = (width = 100, height = 50): string => {
    const s = pages.page(composeScreen({ view: runtime.view(), width, height, now: T, spinnerFrame: 0, nav: initialNav(), queued: [], exceptions: [] }), width, "");
    return [...s.header, ...s.thread, ...s.live, ...s.dock, ...s.composer, ...s.footer].map(rowText).join("\n");
  };
  return {
    pages, toasts: toasts!, asked, lines: lines!, drafts: drafts!, text,
    press: async (...chords) => {
      for (const chord of chords) pages.key(chord);
      await wait();
    },
    open: async (line) => {
      expect(pages.command(line)).toBe(true);
      await wait();
    },
  };
}

const words = (text: string): string => text.replace(/\s+/gu, " ");

describe("the Research page (RES-1)", () => {
  test("goal, hypotheses, plan and readiness, from the plan file and the server", async () => {
    const r = await rig({ "knowledge.readiness": NOT_READY });
    await r.open("/research");
    const text = r.text();
    for (const part of ["› Research", "find the better water model", "plan: draft", "HYPOTHESES (2)", "confidence 60%", "measure the error", "run both models", "simulation · 2 h · 4 GPUs", "not ready", "not approved", "RESEARCH LOOPS"]) expect(text).toContain(part);
    expect(r.asked).toEqual([["knowledge.readiness", { project_id: "fx-project" }]]);
    // The server's own hint names a command that records nothing.
    expect(words(text)).toContain("r4 project verify_job fx-project");
  });

  test("nothing is invented: no status on a plan step, no confidence the plan does not have", async () => {
    const r = await rig({ "knowledge.readiness": NOT_READY });
    await r.open("/research");
    const text = r.text();
    expect(text).not.toContain("pending");
    expect(text).not.toContain("50%");
    expect(text.split("\n").find((row) => row.includes("no number here"))).not.toContain("confidence");
  });

  test("a hypothesis is read whole at 80 columns", async () => {
    const r = await rig({ "knowledge.readiness": NOT_READY });
    await r.open("/research");
    expect(words(r.text(80))).toContain("fx-end");
    expect(r.text(80)).not.toContain("…");
  });

  test("no plan, an unreadable plan and a readiness that did not come are three different words", async () => {
    const none = await rig({}, { researchPlan: async () => null });
    await none.open("/research");
    expect(none.text()).toContain("none yet: . then plan a goal");
    expect(none.text()).toContain("not known: unknown method: knowledge.readiness");
    const broken = await rig({}, { researchPlan: () => Promise.reject(new Error("fx cut short")) });
    await broken.open("/research");
    expect(broken.text()).toContain("not read: fx cut short");
    expect(broken.text()).not.toContain("none yet: . then");
  });

  test("no project: the page says so and offers the project list; nothing is asked", async () => {
    const r = await rig({ project_list: { projects: [], current: null } }, {}, "");
    await r.open("/research");
    expect(r.text()).toContain("no project");
    expect(r.asked).toEqual([]);
    await r.press(".", "enter");
    expect(r.text()).toContain("› Projects");
  });

  test("Enter: the plan, a hypothesis, an experiment and the readiness have a page", async () => {
    const r = await rig({ "knowledge.readiness": NOT_READY });
    await r.open("/research");
    await r.press("enter");
    expect(r.text()).toContain("› Research › Plan");
    expect(r.text()).toContain("no run changes them");
    await r.press("escape", "down", "enter");
    expect(r.text()).toContain("› Readiness");
    expect(r.text()).toContain("r4 project approve fx-project");
    await r.press("escape", "end", "up", "enter");
    expect(r.text()).toContain("› Experiment 1");
    expect(words(r.text())).toContain("fx-end");
    expect(r.text()).toContain("cross check");
  });

  test("loops stay in Tasks: the row leads there", async () => {
    const r = await rig({ "knowledge.readiness": NOT_READY });
    await r.open("/research");
    await r.press("end", "enter");
    expect(r.lines).toEqual(["/tasks"]);
    expect(r.pages.isOpen()).toBe(false);
  });
});

describe("its actions (RES-3, RES-4)", () => {
  const ready: Record<string, Answer> = { "knowledge.readiness": { readiness_level: "ready", can_run: true, blockers: [] } };

  async function choose(r: Rig, title: string): Promise<void> {
    const rows = r.pages.itemsOf("actions");
    const at = rows.findIndex((row) => row.title === title);
    expect(at).toBeGreaterThanOrEqual(0);
    await r.press("home", ...Array.from({ length: at }, () => "down"), "enter");
  }

  test("a run is asked twice, `do not start` first, and goes through /project run", async () => {
    const r = await rig(ready);
    await r.open("/research");
    await r.press(".");
    await choose(r, "start a loop");
    expect(r.lines).toEqual([]);
    await r.press("enter");
    expect(r.lines).toEqual([]);
    await r.press(".");
    await choose(r, "start a loop");
    await choose(r, "start");
    expect(r.lines).toEqual(["/project run fx-project"]);
    await r.press(".");
    await choose(r, "start a loop");
    await choose(r, "start approved");
    expect(r.lines.at(-1)).toBe("/project run fx-project --approve");
    expect(r.asked.map(([method]) => method)).not.toContain("project_run");
  });

  test("without a goal no run is offered", async () => {
    const r = await rig(ready, { researchPlan: async () => null });
    await r.open("/research");
    await r.press(".");
    expect(r.pages.itemsOf("actions").map((row) => row.title)).not.toContain("start a loop");
  });

  test("plan and ask are drafts: nothing is sent, the page gives way", async () => {
    const r = await rig(ready);
    await r.open("/research");
    await r.press(".");
    await choose(r, "plan a goal");
    expect(r.drafts).toEqual(["/project plan fx-project "]);
    expect(r.pages.isOpen()).toBe(false);
    await r.open("/research");
    await r.press("down", "down", ".");
    await choose(r, "ask about this");
    expect(r.drafts[1]).toContain(LONG);
    expect(r.lines).toEqual([]);
  });

  test("a draft in the composer is not overwritten", async () => {
    const r = await rig(ready, { draft: () => false });
    await r.open("/research");
    await r.press(".");
    await choose(r, "plan a goal");
    expect(r.toasts.at(-1)).toBe(DRAFT_HELD);
    expect(r.pages.isOpen()).toBe(true);
    expect(joinDraft("my words", "/project plan x ", "command")).toBeNull();
    expect(joinDraft("my words", "a question", "question")).toBe("my words\na question");
  });

  test("a command that is refused is said", async () => {
    const r = await rig(ready, { projectCommand: async () => ({ kind: "error", message: "fx refused" }) });
    await r.open("/research");
    await r.press(".");
    await choose(r, "readiness");
    expect(r.toasts.at(-1)).toBe("/project readiness fx-project: fx refused");
  });

  test("a job shows on the page while it runs, can be cancelled, and its report stays", async () => {
    const r = await rig(ready);
    await r.open("/research");
    r.pages.projectJob({ jobId: "j1", operation: "readiness", phase: "started" });
    expect(r.text()).toContain("PROJECT COMMANDS (1)");
    await r.press("end", ".", "enter");
    expect(r.lines).toEqual(["/project cancel j1"]);
    const issue = { severity: "critical", description: "no data for the test", recommendation: "import the test set" };
    r.pages.projectJob({ jobId: "j1", operation: "readiness", phase: "done", result: { project_id: "fx-project", readiness_level: "blocked", recommendation: "wait", issues: [issue] } });
    await wait();
    expect(r.text()).toContain("LAST CHECK ON THIS COMPUTER");
    expect(words(r.text())).toContain("no data for the test. To fix: import the test set");
    expect(r.pages.showsJob("j1")).toBe(true);
  });

  test("a finished run's row opens its loop (RES-2); the bridge's end is said", async () => {
    const r = await rig(ready);
    await r.open("/research");
    r.pages.projectJob({ jobId: "j2", operation: "run", phase: "done", result: { loop_id: "fx-loop" } });
    r.pages.projectJob({ jobId: "j3", operation: "plan", phase: "started" });
    r.pages.projectJob(null);
    await wait();
    expect(r.text()).toContain("the agent restarted: the job is gone");
    await r.press("end", "enter");
    expect(r.lines).toEqual(["/loops status fx-loop"]);
  });
});

describe("the project's jobs", () => {
  test("a job is waited for by its id, also when it ended before the reply", async () => {
    const jobs = new ProjectJobs();
    const end = jobs.wait("a");
    expect(jobs.awaited("a")).toBe(true);
    jobs.note({ jobId: "a", operation: "verify", phase: "done", result: { answer: "fx" } }, "fx-project");
    // Whoever prints results asks about this event after it was noted.
    expect(jobs.awaited("a")).toBe(true);
    expect((await end).result).toEqual({ answer: "fx" });
    expect((await jobs.wait("a")).phase).toBe("done");
    await expect(jobs.wait("never", 5)).rejects.toThrow(JOB_SLOW);
  });

  test("ended jobs are bounded, running ones are kept", () => {
    const jobs = new ProjectJobs();
    jobs.note({ jobId: "live", operation: "plan", phase: "started" }, "p");
    for (let i = 0; i < JOBS_KEPT + 5; i += 1) jobs.note({ jobId: `j${i}`, operation: "plan", phase: "done" }, "p");
    expect(jobs.of("p")).toHaveLength(JOBS_KEPT + 1);
    expect(jobs.of("p").at(-1)?.id).toBe("live");
    expect(jobs.of("other")).toEqual([]);
  });

  test("only a finished run names a loop", () => {
    expect(startedLoop({ operation: "run", phase: "done", result: { loop_id: "l1" } })).toBe("l1");
    expect(startedLoop({ operation: "run", phase: "started", result: { loop_id: "l1" } })).toBe("");
    expect(startedLoop({ operation: "plan", phase: "done", result: { loop_id: "l1" } })).toBe("");
  });

  test("the plan file: absent is null, broken is an error, an id is never a path", async () => {
    const file = join(projectDataDir("fx-plan-file"), "research_plan.json");
    made.push(dirname(file));
    expect(await readPlanFile("fx-plan-file")).toBeNull();
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(PLAN));
    expect(await readPlanFile("fx-plan-file")).toMatchObject({ plan_id: "fx-plan" });
    writeFileSync(file, '{"plan_id": ');
    await expect(readPlanFile("fx-plan-file")).rejects.toThrow("not readable");
    expect(await readPlanFile("../fx-plan-file")).toBeNull();
  });
});

describe("Knowledge: a question and the project's state (K2, K3, K7)", () => {
  const BASE: Record<string, Answer> = {
    "knowledge.artifacts": { artifacts: [{ artifact_id: "fx-a1", kind: "paper", contributions: [{ user_id: "fx-user", title: "Water models" }] }], total: 7 },
    "knowledge.graphs": { graphs: [] },
    "knowledge.readiness": NOT_READY,
  };
  const REPLY = { answered: true, answer: "TIP4P fits best", confidence: 0.8, evidence: [{ source_name: "water.pdf", content: "the fit was best" }] };
  const typed = (words: string): string[] => [...words].map((one) => (one === " " ? "space" : one));

  test("the lines above the rows: readiness (Enter opens Research), what it is built from; the first artifact stays selected", async () => {
    const r = await rig(BASE);
    await r.open("/knowledge");
    const text = r.text();
    expect(text).toContain("THIS PROJECT\n");
    expect(text).toContain("not ready: no verification report yet");
    expect(text).toContain("7 items · 0 graphs");
    expect(text.split("\n").find((row) => row.includes("Water models"))).toContain("▌");
    await r.press("home", "enter");
    expect(r.text()).toContain("› Knowledge › Research");
    await r.press("escape");
    expect(r.text()).toContain("PROJECT KNOWLEDGE (1)");
  });

  test("a typed question is answered on a page with its evidence and confidence", async () => {
    const r = await rig({ ...BASE, "knowledge.verify": REPLY });
    await r.open("/knowledge");
    await r.press(...typed("which water?"));
    expect(r.text()).toContain("enter ask");
    await r.press("enter");
    expect(r.asked.at(-1)).toEqual(["knowledge.verify", { project_id: "fx-project", question: "which water?" }]);
    for (const part of ["› Knowledge › Answer", "TIP4P fits best", "80%", "1. water.pdf", "the fit was best", "the server's copy"]) expect(r.text()).toContain(part);
  });

  test("while it is out the page shows the question; the server failed: this computer's copy answers, and the page says so", async () => {
    const r = await rig({ ...BASE, "knowledge.verify": () => Promise.reject(new Error("503 fx")), project_verify: { jobId: "v1" } });
    await r.open("/knowledge");
    await r.press(...typed("which water?"), "enter");
    expect(r.text()).toContain("which water?");
    expect(r.text()).toContain("this can take a minute");
    expect(r.pages.showsJob("v1")).toBe(true);
    r.pages.projectJob({ jobId: "v1", operation: "verify", phase: "done", result: { ...REPLY, evidence: [{ source_name: "local.txt", text: "fx" }] } });
    await wait();
    expect(r.text()).toContain("the files on this computer · the server did not answer: 503 fx");
  });

  test("neither answered: both reasons; no evidence anywhere: the answer carries a warning", async () => {
    const r = await rig({ ...BASE, "knowledge.verify": () => Promise.reject(new Error("503 fx")), project_verify: () => Promise.reject(new Error("no local copy")) });
    await r.open("/knowledge");
    await r.press(...typed("why?"), "enter");
    expect(words(r.text(140))).toContain("the server: 503 fx; this computer: no local copy");
    const bare = await rig({ ...BASE, "knowledge.verify": { answered: false, answer: "cannot tell", confidence: 0, evidence: [], missing_info: ["fx runs"] } });
    await bare.open("/knowledge");
    await bare.press(...typed("why?"), "enter");
    for (const part of ["Not answered", "cannot tell", NO_EVIDENCE, "fx runs"]) expect(bare.text()).toContain(part);
  });

  test("words that match a row still filter: Enter opens the row", async () => {
    const r = await rig(BASE);
    await r.open("/knowledge");
    await r.press(...typed("water"), "enter");
    expect(r.asked.map(([method]) => method)).not.toContain("knowledge.verify");
    expect(r.text()).toContain("› Knowledge › Knowledge");
  });

  test("ask about an artifact: a question in the composer", async () => {
    const r = await rig(BASE);
    await r.open("/knowledge");
    await r.press(".", "enter");
    expect(r.drafts[0]).toContain('"Water models"');
    expect(r.pages.isOpen()).toBe(false);
  });

  test("nothing ingested: the page says how to add something", async () => {
    const r = await rig({ ...BASE, "knowledge.artifacts": { artifacts: [], total: 0 } });
    await r.open("/knowledge");
    expect(r.text()).toContain("no project knowledge yet");
  });
});

describe("the Catalog's facts (C4, C5)", () => {
  const CATALOG: Record<string, Answer> = {
    catalog_search: (p: Record<string, unknown>) => ({ project_id: "fx-project", results: p.q === "zzz" ? [] : [{ s3_key: "fx-project/a.txt", state: "ready" }] }),
    catalog_stats: { object_count: 12, states: { ready: 10, pending: 2 }, modalities: { text: 12 } },
    scientific_catalogs: { catalogs: [{ catalog_id: "fx-c1", name: "fx water", version: "1.2.0", licence: "CC-BY-4.0", member_graph_ids: ["g1"], skill_ids: [] }] },
    catalog_consistency: { catalogue_available: true, counts: { COMPLETE: 9, PARTIAL: 3 }, assets_sampled: 10, assets: [{ document_id: "fx-doc", state: "PARTIAL", reasons: ["no vectors"] }] },
  };
  const asks = (r: Rig, method: string): number => r.asked.filter(([one]) => one === method).length;

  test("inventory and registered catalogs around the assets; consistency is not asked by itself", async () => {
    const r = await rig(CATALOG);
    await r.open("/catalog");
    const text = r.text();
    for (const part of ["INVENTORY", "12 in all · 10 ready · 2 pending", "not checked", "SCIENCE CATALOG (1)", "REGISTERED CATALOGS (1)", "v1.2.0 · CC-BY-4.0"]) expect(text).toContain(part);
    // A count the server did not send is not drawn.
    expect(text).not.toContain("0 documents");
    expect(asks(r, "catalog_consistency")).toBe(0);
    await r.press("end", "enter");
    expect(r.text()).toContain("› Registered catalog");
    expect(r.text()).toContain("g1");
  });

  test("Enter on the consistency row asks once; its page names what is wrong; the row keeps the result", async () => {
    const r = await rig(CATALOG);
    await r.open("/catalog");
    await r.press("up", "up", "enter");
    expect(r.asked.at(-1)).toEqual(["catalog_consistency", { sample: 500 }]);
    for (const part of ["9 complete · 3 partly written", "fx-doc · no vectors", "2 more are not in the 10 documents"]) expect(r.text()).toContain(part);
    await r.press("escape", "enter");
    expect(asks(r, "catalog_consistency")).toBe(1);
    await r.press("f5");
    expect(asks(r, "catalog_consistency")).toBe(2);
    await r.press("escape");
    expect(r.text()).toContain("9 complete · 3 partly written");
  });

  test("a read that failed is said on its row; a search shows what it found alone", async () => {
    const r = await rig({ catalog_search: CATALOG.catalog_search });
    await r.open("/catalog");
    expect(r.text()).toContain("not known: unknown method: catalog_stats");
    await r.press("z", "z", "z", "enter");
    expect(r.text()).toContain("no assets in this project's science catalog");
    expect(r.text()).not.toContain("INVENTORY");
    expect(asks(r, "catalog_stats")).toBe(1);
  });
});
