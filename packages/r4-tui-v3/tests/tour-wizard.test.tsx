/**
 * /tour wizard contract: steps sit in named chapters and reference real
 * commands, Enter hands command to the composer and advances, n/b navigate,
 * Esc closes, args route.
 *
 * 2026-12-04 (whole-product tour): no count is pinned; every slash line is
 * checked against the catalog manifest, the Python registry fixture and the
 * subcommand tables; every shell line against the CLI reference; a step
 * that needs a system demo workflow is rendered with the catalog present,
 * absent, unreadable and offline.
 */
import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { testRender } from "@opentui/solid";
import { TourWizardOverlay } from "../src/components/tour-wizard";
import { actions, resetWorkspace, workspace } from "../src/stores";
import { setUmrsWorkflowStore } from "../src/stores/umrs-workflow";
import {
  DEMO_WORKFLOWS,
  DEMO_WORKFLOW_NOTES,
  TOUR_CHAPTERS,
  TOUR_STEPS,
  demoWorkflowAvailability,
  tourChapterPosition,
  tourChapterStart,
  tourProgressBar,
  tourStepCount,
  type TourStep,
} from "../src/lib/tour-steps";
import { handleTourCommand } from "../src/commands/tour-command";
import { ENDPOINT_SUBCOMMANDS, PROJECT_SUBCOMMANDS, localSlashCommands } from "../src/commands/slash";
import manifest from "../src/commands/catalog.manifest.json";
import registryFixture from "./fixtures/python-slash-registry.json";

const CLI_REFERENCE = readFileSync(
  join(import.meta.dir, "..", "..", "..", "docs", "user-manual", "13-cli-reference.md"),
  "utf8",
);

interface ManifestRow {
  name: string;
  aliases?: string[];
  localVerbs?: string[];
}
interface RegistryRow {
  name: string;
  aliases: string[];
  subcommands: string[];
}
const MANIFEST_ROWS = manifest.rows as ManifestRow[];
const REGISTRY_ROWS = registryFixture.registry as RegistryRow[];

/** Every slash name the console answers: v3 manifest rows and companion rows. */
function knownSlashNames(): Set<string> {
  const names = new Set<string>();
  for (const row of [...MANIFEST_ROWS, ...REGISTRY_ROWS]) {
    names.add(row.name);
    for (const alias of row.aliases ?? []) names.add(alias);
  }
  return names;
}

/** The verbs a slash name takes, from every table that declares them. */
function knownVerbs(name: string): Set<string> {
  const tables: Record<string, Array<{ name: string }>> = {
    project: PROJECT_SUBCOMMANDS,
    endpoint: ENDPOINT_SUBCOMMANDS,
  };
  const local = MANIFEST_ROWS.filter((row) => row.name === name).flatMap((row) => row.localVerbs ?? []);
  const companion = REGISTRY_ROWS.filter((row) => row.name === name).flatMap((row) => row.subcommands);
  return new Set([...(tables[name] ?? []).map((sub) => sub.name), ...local, ...companion]);
}

/** A verb is real when a table lists it, or the catalog row's help spells `/name verb`. */
function verbIsKnown(name: string, verb: string): boolean {
  if (knownVerbs(name).has(verb)) return true;
  const row = localSlashCommands().find((entry) => entry.name === name);
  return Boolean(row?.help.includes(`/${name} ${verb}`));
}

function stepIndex(id: string): number {
  const at = TOUR_STEPS.findIndex((step) => step.id === id);
  expect(at, `step ${id} exists`).toBeGreaterThanOrEqual(0);
  return at;
}

function commandSteps(): Array<TourStep & { command: string }> {
  return TOUR_STEPS.filter((step): step is TourStep & { command: string } => Boolean(step.command));
}

const savedBackend = process.env.R4_TUI_BACKEND;

function restoreBackend(): void {
  if (savedBackend === undefined) delete process.env.R4_TUI_BACKEND;
  else process.env.R4_TUI_BACKEND = savedBackend;
}

function resetAll(): void {
  resetWorkspace();
  actions.closeAllOverlays();
  setUmrsWorkflowStore({ catalog: [], lastError: null, loading: false });
}

beforeEach(() => {
  delete process.env.R4_TUI_BACKEND;
  resetAll();
});

afterEach(() => {
  resetAll();
  restoreBackend();
});

/** Mount the wizard with a catalog reader that never touches the bridge. */
async function mountWizard(loadCatalog: () => Promise<void> = async () => {}, size = { width: 120, height: 30 }) {
  const setup = await testRender(() => <TourWizardOverlay loadCatalog={loadCatalog} />, size);
  await setup.renderOnce();
  await new Promise((r) => setTimeout(r, 10));
  await setup.renderOnce();
  return setup;
}

function catalogRow(name: string, scope: string) {
  return { workflow_name: name, name, description: "", tags: [scope], scope, owner: "admin", shared: false, access: [] };
}

describe("tour step data", () => {
  it("chapters come in the documented order and every one has steps", () => {
    expect(TOUR_CHAPTERS.map((chapter) => chapter.title)).toEqual([
      "Start",
      "Project",
      "Data",
      "Run a workflow",
      "Write your own",
      "Models and endpoints",
      "Vision",
      "Your own HPC account",
      "Knowledge and research",
      "Sessions, loops, memory",
      "Done",
    ]);
    const order = TOUR_CHAPTERS.map((chapter) => chapter.id as string);
    const seen = [...new Set(TOUR_STEPS.map((step) => step.chapter as string))];
    expect(seen).toEqual(order);
    // Steps of one chapter are contiguous: the chapter index never goes back.
    const indexes = TOUR_STEPS.map((step) => order.indexOf(step.chapter));
    expect(indexes).toEqual([...indexes].sort((a, b) => a - b));
  });

  it("step ids are unique and every body is two to four short lines", () => {
    const ids = TOUR_STEPS.map((step) => step.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const step of TOUR_STEPS) {
      expect(step.body.length, `step ${step.id} body lines`).toBeGreaterThanOrEqual(2);
      expect(step.body.length, `step ${step.id} body lines`).toBeLessThanOrEqual(4);
      for (const line of step.body) expect(line.length, `step ${step.id}: ${line}`).toBeLessThanOrEqual(80);
    }
    // setTourStep clamps at 99 (stores/index.ts).
    expect(tourStepCount()).toBeLessThanOrEqual(100);
  });

  it("every step command is one real slash line", () => {
    const names = knownSlashNames();
    for (const step of commandSteps()) {
      // One command per step: the old "/project run demo && /work" ran one.
      expect(step.command, `step ${step.id}`).not.toContain("&&");
      const [head, verb] = step.command.trim().slice(1).split(/\s+/);
      expect(step.command.startsWith("/"), `step ${step.id} starts with /`).toBe(true);
      expect(names.has(head!), `step ${step.id} uses /${head}`).toBe(true);
      if (verb && !verb.startsWith("-")) {
        expect(verbIsKnown(head!, verb), `step ${step.id} uses /${head} ${verb}`).toBe(true);
      }
    }
  });

  it("every slash command a body or title names exists", () => {
    const names = knownSlashNames();
    for (const step of TOUR_STEPS) {
      const text = [step.title, ...step.body].join("\n");
      for (const match of text.matchAll(/(?:^|[\s(])\/([a-z][a-z-]*)/gm)) {
        expect(names.has(match[1]!), `step ${step.id} names /${match[1]}`).toBe(true);
      }
    }
  });

  it("every project verb used exists in the project subcommand table", () => {
    const known = new Set(PROJECT_SUBCOMMANDS.map((s) => s.name));
    const used = commandSteps()
      .map((step) => /^\/project (\w+)/.exec(step.command)?.[1])
      .filter((verb): verb is string => Boolean(verb));
    expect(used.length).toBeGreaterThan(5);
    expect(used.filter((verb) => !known.has(verb))).toEqual([]);
  });

  it("no step names a fixed project id: the user appends their own", () => {
    const takesId = /^\/project (create|register|import|init|readiness|verify|plan|run)\b(.*)$/;
    for (const step of commandSteps()) {
      const tail = takesId.exec(step.command)?.[2];
      if (tail === undefined) continue;
      expect(tail, `step ${step.id} leaves the id to the user`).toBe(" ");
      expect(step.commandHint, `step ${step.id} says what to append`).toBeTruthy();
    }
    expect(commandSteps().some((step) => /\bdemo\b(?!-)/.test(step.command))).toBe(false);
  });

  it("the shared project default is named as shared, with nothing private in it", () => {
    const step = TOUR_STEPS[stepIndex("project-default")]!;
    const text = step.body.join(" ");
    expect(text).toContain('"default"');
    expect(text).toContain("nothing private belongs there");
  });

  it("every shell line is an r4 command the CLI reference lists", () => {
    const shellSteps = TOUR_STEPS.filter((step) => step.shell);
    expect(shellSteps.length).toBeGreaterThan(5);
    for (const step of shellSteps) {
      // Shell lines are text: a step never hands one to the composer.
      for (const line of step.shell!) {
        expect(line.startsWith("r4 "), `step ${step.id}: ${line}`).toBe(true);
        const words = line.split(" ");
        expect(CLI_REFERENCE.includes(words.slice(0, 2).join(" ")), `step ${step.id}: ${line}`).toBe(true);
        // A step marked `since` names a command newer than the reference.
        if (step.since) continue;
        expect(CLI_REFERENCE.includes(words.slice(0, 3).join(" ")), `step ${step.id}: ${line}`).toBe(true);
      }
    }
  });

  it("the HPC chapter covers sites, add, verify, link, status and grant, and says what delegation is", () => {
    const steps = TOUR_STEPS.filter((step) => step.chapter === "hpc");
    const lines = steps.flatMap((step) => step.shell ?? []).join("\n");
    for (const verb of ["sites", "add", "verify", "link", "status", "grant"]) {
      expect(lines).toContain(`r4 hpc ${verb}`);
    }
    const text = steps.flatMap((step) => step.body).join(" ");
    expect(text).toContain("you sign each run");
    expect(text).toContain("checks every run");
    expect(text).toContain("usage is recorded");
  });

  it("the grant line carries every flag r4 hpc grant requires", () => {
    // r4/src/r4/_cli/hpc.py marks these required=True: without one, argparse exits 2.
    const line = TOUR_STEPS[stepIndex("hpc-grant")]!.shell!.find((entry) => entry.startsWith("r4 hpc grant "))!;
    for (const flag of ["--site", "--project", "--workflow", "--max-jobs", "--max-gpu-hours", "--days"]) {
      expect(line, `r4 hpc grant needs ${flag}`).toContain(`${flag} <`);
      expect(CLI_REFERENCE, flag).toContain(`${flag} `);
    }
  });

  it("the four system demo workflows are named exactly and each is used", () => {
    expect(Object.values(DEMO_WORKFLOWS)).toEqual([
      "demo-hello",
      "demo-pipeline",
      "demo-custom-model",
      "demo-vision-bentoml",
    ]);
    for (const name of Object.values(DEMO_WORKFLOWS)) {
      const steps = TOUR_STEPS.filter((step) => step.requiresWorkflow === name);
      expect(steps.length, name).toBeGreaterThan(0);
      for (const step of steps) expect(step.command, `step ${step.id}`).toContain(name);
    }
    // A command that names a demo workflow always declares it.
    for (const step of commandSteps()) {
      const named = Object.values(DEMO_WORKFLOWS).find((name) => step.command.endsWith(` ${name}`));
      expect(step.requiresWorkflow, `step ${step.id}`).toBe(named);
    }
  });

  it("progress bar marks chapters behind/current/ahead", () => {
    const chapters = TOUR_CHAPTERS.length;
    expect(tourProgressBar(0)).toBe(`▶${"□".repeat(chapters - 1)}`);
    expect(tourProgressBar(tourChapterStart("project")).startsWith("■▶")).toBe(true);
    expect(tourProgressBar(tourStepCount() - 1)).toBe(`${"■".repeat(chapters - 1)}▶`);
  });

  it("chapter position counts the step inside its chapter", () => {
    const first = tourChapterStart("data");
    expect(tourChapterPosition(first)).toMatchObject({ number: 3, title: "Data", stepInChapter: 1 });
    const at = tourChapterPosition(first + 1);
    expect(at.stepInChapter).toBe(2);
    expect(at.stepsInChapter).toBe(TOUR_STEPS.filter((step) => step.chapter === "data").length);
    expect(tourChapterStart("no-such-chapter")).toBe(-1);
  });
});

describe("demo workflow availability", () => {
  const view = { offline: false, loaded: true, error: null, rows: [] as Array<{ workflow_name: string; scope?: string }> };

  it("needs a system-scope row of that exact name", () => {
    expect(demoWorkflowAvailability("demo-hello", { ...view, rows: [catalogRow("demo-hello", "system")] })).toBe(
      "available",
    );
    expect(demoWorkflowAvailability("demo-hello", { ...view, rows: [catalogRow("demo-hello", "user")] })).toBe(
      "missing",
    );
    expect(demoWorkflowAvailability("demo-hello", { ...view, rows: [catalogRow("demo-pipeline", "system")] })).toBe(
      "missing",
    );
  });

  it("is unknown, never missing, when the catalog was not read", () => {
    expect(demoWorkflowAvailability("demo-hello", { ...view, loaded: false })).toBe("checking");
    expect(demoWorkflowAvailability("demo-hello", { ...view, offline: true, loaded: false })).toBe("offline");
    expect(demoWorkflowAvailability("demo-hello", { ...view, error: "bridge down" })).toBe("unreadable");
  });
});

describe("tour command routing", () => {
  it("bare /tour opens the wizard at 0", () => {
    const result = handleTourCommand("");
    expect(result.kind).toBe("handled");
    expect(workspace.tourOpen).toBe(true);
    expect(workspace.tourStep).toBe(0);
  });

  it("/tour 3 jumps to step 2 (1-based)", () => {
    const result = handleTourCommand("3");
    expect(result.kind).toBe("handled");
    expect(workspace.tourOpen).toBe(true);
    expect(workspace.tourStep).toBe(2);
  });

  it("/tour <chapter> jumps to the chapter's first step", () => {
    const result = handleTourCommand("HPC");
    expect(result.kind).toBe("handled");
    expect(workspace.tourOpen).toBe(true);
    expect(TOUR_STEPS[workspace.tourStep]!.chapter).toBe("hpc");
    expect(TOUR_STEPS[workspace.tourStep - 1]!.chapter).not.toBe("hpc");
  });

  it("/tour with an unknown word resumes where the user was", () => {
    actions.setTourStep(4);
    const result = handleTourCommand("nonsense");
    expect(result.kind).toBe("handled");
    expect([workspace.tourOpen, workspace.tourStep]).toEqual([true, 4]);
  });

  it("/tour map prints the function index instead of opening the wizard", async () => {
    const result = handleTourCommand("map");
    expect(result.kind).toBe("handled");
    await new Promise((r) => setTimeout(r, 50));
    expect(workspace.tourOpen).toBe(false);
    const notice = String(workspace.chatMessages.at(-1)?.content ?? "");
    expect(notice).toContain("chat with registered endpoints");
  });
});

describe("wizard overlay", () => {
  it("shows the chapter name and step i of n", async () => {
    const at = stepIndex("bucket-create");
    actions.openTour(at);
    const setup = await mountWizard();
    const frame = setup.captureCharFrame();
    expect(frame).toContain("3. Data");
    expect(frame).toContain(`step ${at + 1} of ${tourStepCount()}`);
    setup.renderer.destroy();
  });

  it("Enter on a command step prefills composer-equivalent draft and advances", async () => {
    const at = stepIndex("project-create");
    actions.openTour(at);
    const setup = await mountWizard();
    const frame = setup.captureCharFrame();
    expect(frame).toContain(`step ${at + 1} of ${tourStepCount()}`);
    expect(frame).toContain("/project create");
    expect(frame).toContain("append an id of your own");

    setup.mockInput.pressEnter();
    await setup.renderOnce();
    expect(workspace.tourOpen).toBe(false);
    expect(workspace.tourStep).toBe(at + 1);
    // The trailing space stays: the user types the id right after it.
    expect(workspace.pendingChatDraft).toBe("/project create ");
    setup.renderer.destroy();
  });

  it("a shell step shows its lines as text and Enter only advances", async () => {
    const at = stepIndex("hpc-add");
    actions.openTour(at);
    const setup = await mountWizard();
    const frame = setup.captureCharFrame();
    expect(frame).toContain("$ r4 hpc add <site>");
    expect(frame).toContain("$ r4 hpc verify <site> --login <login>");
    expect(frame).toContain("run these in a shell");

    setup.mockInput.pressEnter();
    await setup.renderOnce();
    expect([workspace.tourOpen, workspace.tourStep]).toEqual([true, at + 1]);
    expect(workspace.pendingChatDraft ?? "").toBe("");
    setup.renderer.destroy();
  });

  it("a step newer than the CLI reference says from when", async () => {
    actions.openTour(stepIndex("project-owned"));
    const setup = await mountWizard();
    const frame = setup.captureCharFrame();
    expect(frame).toContain("$ r4 project owned");
    expect(frame).toContain("$ r4 project retire <id>");
    expect(frame).toContain("from 2026-12-04");
    setup.renderer.destroy();
  });

  it("every step fits an 80x24 terminal: nothing is cut, the footer is whole", async () => {
    // The catalog stays empty, so the demo steps show their "not published" note.
    for (const [at, step] of TOUR_STEPS.entries()) {
      actions.openTour(at);
      const setup = await mountWizard(undefined, { width: 80, height: 24 });
      const frame = setup.captureCharFrame();
      expect(frame, `step ${step.id}`).toContain(`step ${at + 1} of ${tourStepCount()}`);
      expect(frame, `step ${step.id}`).toContain("Esc quit");
      expect(frame.includes("…"), `step ${step.id} is cut:\n${frame}`).toBe(false);
      // A long shell line wraps at a word; its words still read in order.
      const flat = frame.replace(/\s+/g, " ");
      for (const line of step.shell ?? []) expect(flat, `step ${step.id}`).toContain(`$ ${line}`);
      setup.renderer.destroy();
      actions.closeTour();
    }
  });

  it("n advances, b goes back, Esc closes", async () => {
    actions.openTour(0);
    const setup = await mountWizard();
    setup.mockInput.pressKey("n" as never);
    await setup.renderOnce();
    expect(workspace.tourStep).toBe(1);
    setup.mockInput.pressKey("b" as never);
    await setup.renderOnce();
    expect(workspace.tourStep).toBe(0);
    setup.mockInput.pressEscape();
    await setup.renderOnce();
    await new Promise((r) => setTimeout(r, 200));
    await setup.renderOnce();
    expect(workspace.tourOpen).toBe(false);
    setup.renderer.destroy();
  });
});

describe("wizard overlay: steps that need a system demo workflow", () => {
  const HELLO = `/workflow trigger ${DEMO_WORKFLOWS.hello}`;

  async function openHelloTrigger(loadCatalog: () => Promise<void>) {
    const at = stepIndex("hello-trigger");
    actions.openTour(at);
    const setup = await mountWizard(loadCatalog);
    return { at, setup, frame: setup.captureCharFrame() };
  }

  it("catalog has the system row: the command is offered", async () => {
    const { at, setup, frame } = await openHelloTrigger(async () => {
      setUmrsWorkflowStore("catalog", [catalogRow(DEMO_WORKFLOWS.hello, "system")]);
    });
    expect(frame).toContain(HELLO);
    expect(frame).not.toContain("not published");
    expect(frame).toContain("Enter = put command in composer");

    setup.mockInput.pressEnter();
    await setup.renderOnce();
    expect(workspace.pendingChatDraft).toBe(HELLO);
    expect([workspace.tourOpen, workspace.tourStep]).toEqual([false, at + 1]);
    setup.renderer.destroy();
  });

  it("catalog read, no such system row: says so and offers no command", async () => {
    const { at, setup, frame } = await openHelloTrigger(async () => {
      // A user-scope workflow of the same name is not the system demo.
      setUmrsWorkflowStore("catalog", [catalogRow(DEMO_WORKFLOWS.hello, "user"), catalogRow("other", "system")]);
    });
    expect(frame).toContain("not published on this platform yet: ask an admin, or skip (n)");
    expect(frame).not.toContain(HELLO);
    expect(frame).not.toContain("put command in composer");

    // Enter has nothing to hand over: it advances like n and stays open.
    setup.mockInput.pressEnter();
    await setup.renderOnce();
    expect(workspace.pendingChatDraft ?? "").toBe("");
    expect([workspace.tourOpen, workspace.tourStep]).toEqual([true, at + 1]);
    setup.renderer.destroy();
  });

  it("catalog could not be read: unknown, said so, command still offered", async () => {
    const { setup, frame } = await openHelloTrigger(async () => {
      setUmrsWorkflowStore("lastError", "bridge down");
    });
    expect(frame).toContain(DEMO_WORKFLOW_NOTES.unreadable);
    expect(frame).not.toContain("not published");
    expect(frame).toContain(HELLO);
    setup.renderer.destroy();
  });

  it("offline backend: unknown, said so, and the catalog is never read", async () => {
    process.env.R4_TUI_BACKEND = "offline";
    let reads = 0;
    const { setup, frame } = await openHelloTrigger(async () => {
      reads += 1;
    });
    expect(reads).toBe(0);
    expect(frame).toContain(DEMO_WORKFLOW_NOTES.offline);
    expect(frame).not.toContain("not published");
    expect(frame).toContain(HELLO);
    setup.renderer.destroy();
  });

  it("a step without requiresWorkflow shows no catalog note", async () => {
    actions.openTour(stepIndex("workflows"));
    const setup = await mountWizard(async () => {});
    const frame = setup.captureCharFrame();
    expect(frame).toContain("/workflow list");
    expect(frame).not.toContain("not published");
    setup.renderer.destroy();
  });
});
