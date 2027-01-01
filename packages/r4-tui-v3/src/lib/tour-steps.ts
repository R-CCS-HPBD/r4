/**
 * /tour wizard steps: a guided walkthrough of the whole product, in named
 * chapters. Pure data + predicates, unit-testable without a renderer.
 *
 * 2026-12-04 rewrite (maintainer: "update the /tour to guide how to use
 * completely"). The earlier tour had 10 steps on one local project named
 * `demo`; it covered the knowledge build only, and its ninth step chained
 * two commands with `&&`, which no slash parser reads. Now: eleven chapters,
 * one command per step, CLI-only features as shell lines, and the demo
 * workflow steps name the four system demo workflows (DEMO_WORKFLOWS).
 *
 * Rules the tests hold (tests/tour-wizard.test.tsx):
 *  - `command` is a real slash line (catalog manifest, Python registry, or
 *    the project / endpoint subcommand tables);
 *  - every `shell` line starts with "r4 " and its first two words are in
 *    docs/user-manual/13-cli-reference.md, unless the step carries `since`
 *    (a command newer than that reference);
 *  - no server-side act uses a fixed project id: the user appends their own.
 */

import { tourShell } from "./tour-shell";

/** The four system-scope demo workflows the tour runs, by exact name. */
export const DEMO_WORKFLOWS = {
  hello: "demo-hello",
  pipeline: "demo-pipeline",
  customModel: "demo-custom-model",
  visionBentoml: "demo-vision-bentoml",
} as const;

export type DemoWorkflowName = (typeof DEMO_WORKFLOWS)[keyof typeof DEMO_WORKFLOWS];

export interface TourChapter {
  /** Stable key: `/tour <id>` jumps to the chapter's first step. */
  id: string;
  title: string;
}

/** Chapters in tour order. */
export const TOUR_CHAPTERS = [
  { id: "start", title: "Start" },
  { id: "project", title: "Project" },
  { id: "data", title: "Data" },
  { id: "run", title: "Run a workflow" },
  { id: "write", title: "Write your own" },
  { id: "models", title: "Models and endpoints" },
  { id: "vision", title: "Vision" },
  { id: "hpc", title: "Your own HPC account" },
  { id: "knowledge", title: "Knowledge and research" },
  { id: "sessions", title: "Sessions, loops, memory" },
  { id: "done", title: "Done" },
] as const satisfies readonly TourChapter[];

export type TourChapterId = (typeof TOUR_CHAPTERS)[number]["id"];

export interface TourStep {
  id: string;
  chapter: TourChapterId;
  title: string;
  /** Two to four short lines, plain words. */
  body: string[];
  /** Slash line handed to the composer (Enter runs it there). In the
   * first-run tour it may be a question for the agent instead. */
  command?: string;
  /** When set, the user types the tail themselves (an id, a path…). */
  commandHint?: string;
  /** CLI-only feature: exact shell lines, shown as text and never run here. */
  shell?: string[];
  /** The `shell` lines exist from this date on (newer than the CLI reference). */
  since?: string;
  /** System demo workflow the step needs; the wizard checks the catalog. */
  requiresWorkflow?: DemoWorkflowName;
}

const OWN_PROJECT = "append your project id";

const START_STEPS: TourStep[] = [
  {
    id: "welcome",
    chapter: "start",
    title: "Welcome to R4",
    body: [
      "R4 is an optional agent client for UMRS. It builds project knowledge and",
      "guides research. UMRS owns models, workflows, durable jobs and scheduling.",
      "This tour shows each part. Nothing runs by itself: Enter puts a command",
      "in the composer, and you press Enter again to run it.",
    ],
  },
  {
    id: "modes",
    chapter: "start",
    title: "Modes: who approves what",
    body: [
      "chat: read-only tools run, anything else asks you first.",
      "plan: the agent plans first, without tools, and you choose how to go on.",
      "autopilot: tool calls run without asking; deletions still ask.",
      "/mode shows the mode, /mode <name> sets it, Shift+Tab cycles.",
    ],
    command: "/mode",
  },
  {
    id: "help",
    chapter: "start",
    title: "Where help is",
    body: [
      "/help (or F12) lists the keys and every slash command.",
      "/tour map prints the same list with the tour's chapters on top.",
      "/tour <chapter> comes back to one chapter, for example /tour hpc.",
    ],
    command: "/help",
  },
];

const PROJECT_STEPS: TourStep[] = [
  {
    id: "project-create",
    chapter: "project",
    title: "Create a project on this machine",
    body: [
      "A project keeps a corpus, a knowledge graph and sessions together.",
      "Pick a short id of your own. This step is local: nothing is sent yet.",
    ],
    command: "/project create ",
    commandHint: "append an id of your own, e.g. <your-name>-tour",
  },
  {
    id: "project-register",
    chapter: "project",
    title: "Register it on the platform",
    body: [
      "Loops, jobs, buckets and server knowledge need a registered project.",
      "You become its owner. Running this again is safe.",
    ],
    command: "/project register ",
    commandHint: OWN_PROJECT,
  },
  {
    id: "project-default",
    chapter: "project",
    title: "The shared project \"default\"",
    body: [
      "Every account can use the project \"default\". It is for trying things.",
      "Everyone shares it: nothing private belongs there.",
      "Use your own project for real data, models and results.",
    ],
    command: "/project list",
  },
  {
    id: "project-owned",
    chapter: "project",
    title: "See and retire the projects you own",
    body: [
      "List the projects you own on the platform,",
      "and retire one you have finished with.",
    ],
    shell: ["r4 project owned", "r4 project retire <id>"],
    since: "2026-12-04",
  },
];

const DATA_STEPS: TourStep[] = [
  {
    id: "bucket-create",
    chapter: "data",
    title: "Make a bucket for your data",
    body: [
      "A bucket is your storage on the platform. Creating one also makes",
      "its \"-output\" pair, where workflow results land.",
    ],
    command: "/bucket create ",
    commandHint: "append your project id and a short alias, e.g. myproj data",
  },
  {
    id: "bucket-list",
    chapter: "data",
    title: "List your buckets",
    body: ["The list shows the full bucket names.", "The next steps need one of them."],
    command: "/bucket list",
  },
  {
    id: "files-upload",
    chapter: "data",
    title: "Upload files",
    body: [
      "Upload one file, or a folder with -r. The folder layout is kept.",
      "Only you can read the bucket until you share it.",
    ],
    command: "/files upload ",
    commandHint: "append <path> --bucket <bucket>; add -r for a folder",
  },
  {
    id: "files-list",
    chapter: "data",
    title: "Check what is there",
    body: ["Lists the objects in a bucket.", "/files download <key> <dest> brings one back."],
    command: "/files list --bucket ",
    commandHint: "append the bucket name",
  },
];

const RUN_STEPS: TourStep[] = [
  {
    id: "workflows",
    chapter: "run",
    title: "Workflows on this platform",
    body: [
      "A workflow is a set of steps the platform runs for you on HPC.",
      "This list shows the system workflows and your own.",
    ],
    command: "/workflow list",
  },
  {
    id: "hello-show",
    chapter: "run",
    title: "Look at demo-hello",
    body: [
      "The smallest demo workflow. Start here.",
      "The card shows its steps, its parameters and the line that runs it.",
    ],
    command: `/workflow show ${DEMO_WORKFLOWS.hello}`,
    requiresWorkflow: DEMO_WORKFLOWS.hello,
  },
  {
    id: "hello-trigger",
    chapter: "run",
    title: "Run demo-hello",
    body: [
      "Trigger it. The reply carries an execution id; the status bar",
      "shows the run while it is queued and running.",
    ],
    command: `/workflow trigger ${DEMO_WORKFLOWS.hello}`,
    requiresWorkflow: DEMO_WORKFLOWS.hello,
  },
  {
    id: "hello-results",
    chapter: "run",
    title: "Read the results",
    body: [
      "Shows what each step wrote, and the line that downloads it.",
      "/workflow status <id> tells you whether the run has finished.",
    ],
    command: "/workflow results ",
    commandHint: "append the execution id the trigger printed",
  },
  {
    id: "pipeline-show",
    chapter: "run",
    title: "A pipeline: demo-pipeline",
    body: [
      "A demo with several steps that depend on each other.",
      "The card lists the steps and what each one waits for.",
    ],
    command: `/workflow show ${DEMO_WORKFLOWS.pipeline}`,
    requiresWorkflow: DEMO_WORKFLOWS.pipeline,
  },
  {
    id: "pipeline-trigger",
    chapter: "run",
    title: "Run demo-pipeline",
    body: ["Trigger it like demo-hello.", "The next step of this tour shows its steps while they run."],
    command: `/workflow trigger ${DEMO_WORKFLOWS.pipeline}`,
    requiresWorkflow: DEMO_WORKFLOWS.pipeline,
  },
  {
    id: "pipeline-graph",
    chapter: "run",
    title: "Watch the steps",
    body: [
      "Opens the live graph of your latest run: one box per step.",
      "Alt+W opens the same view from anywhere.",
    ],
    command: "/workflow graph",
  },
];

const WRITE_STEPS: TourStep[] = [
  {
    id: "wf-lint",
    chapter: "write",
    title: "Write a workflow, then check it",
    body: [
      "A workflow is a folder: workflow.json and your step code.",
      "lint checks the folder against the upload rules, offline.",
      "The demo workflows are good examples to copy from.",
    ],
    shell: ["r4 workflow lint <folder>"],
  },
  {
    id: "wf-upload",
    chapter: "write",
    title: "Upload it",
    body: [
      "Any user can upload a workflow. It is private to you at first,",
      "and it runs on the HPC sites you are allowed to use.",
    ],
    shell: ["r4 workflow upload <folder>"],
  },
  {
    id: "wf-share",
    chapter: "write",
    title: "Share it",
    body: [
      "Give one person or one circle of a project the right to run it.",
      "--private takes every share back.",
    ],
    shell: [
      "r4 workflow access <name> --set user:<id>",
      "r4 workflow access <name> --set circle:<project>/<id>",
    ],
  },
];

const MODEL_STEPS: TourStep[] = [
  {
    id: "models",
    chapter: "models",
    title: "Pick the model you chat with",
    body: [
      "The picker lists the models this platform serves.",
      "A ready row answers at once; other rows start an endpoint first.",
    ],
    command: "/models",
  },
  {
    id: "model-stage",
    chapter: "models",
    title: "Bring your own model",
    body: [
      "stage copies a model from Hugging Face to the platform.",
      "register names a model that already sits on the cluster.",
      "list shows the models you can serve.",
    ],
    shell: [
      "r4 model list",
      "r4 model stage <hf-repo> --name <name>",
      "r4 model register <name> --path <path>",
    ],
  },
  {
    id: "endpoint-up",
    chapter: "models",
    title: "Start an endpoint",
    body: [
      "An endpoint is one running copy of a model on HPC.",
      "Pick a model from the list; the platform starts it for you.",
      "/endpoint list shows what runs, /endpoint down <id> stops yours.",
    ],
    command: "/endpoint up",
  },
  {
    id: "custom-model-show",
    chapter: "models",
    title: "A workflow that serves its own model",
    body: [
      "demo-custom-model shows how a workflow serves a model you bring",
      "yourself. Look at its steps before you run it.",
    ],
    command: `/workflow show ${DEMO_WORKFLOWS.customModel}`,
    requiresWorkflow: DEMO_WORKFLOWS.customModel,
  },
  {
    id: "custom-model-trigger",
    chapter: "models",
    title: "Run demo-custom-model",
    body: ["Trigger it and note the execution id.", "/workflow results <id> shows what each step wrote."],
    command: `/workflow trigger ${DEMO_WORKFLOWS.customModel}`,
    requiresWorkflow: DEMO_WORKFLOWS.customModel,
  },
];

const VISION_STEPS: TourStep[] = [
  {
    id: "vision-show",
    chapter: "vision",
    title: "Vision: demo-vision-bentoml",
    body: [
      "This demo shows how a workflow serves a vision model with BentoML.",
      "Use it as the pattern for image and video work.",
    ],
    command: `/workflow show ${DEMO_WORKFLOWS.visionBentoml}`,
    requiresWorkflow: DEMO_WORKFLOWS.visionBentoml,
  },
  {
    id: "vision-trigger",
    chapter: "vision",
    title: "Run demo-vision-bentoml",
    body: ["Trigger it and note the execution id.", "/workflow results <id> shows what each step wrote."],
    command: `/workflow trigger ${DEMO_WORKFLOWS.visionBentoml}`,
    requiresWorkflow: DEMO_WORKFLOWS.visionBentoml,
  },
];

const HPC_STEPS: TourStep[] = [
  {
    id: "hpc-sites",
    chapter: "hpc",
    title: "Run under your own HPC account",
    body: [
      "Runs can use your own account and allocation at a site.",
      "This is delegation: you sign each run, a gate in your HPC home",
      "checks every run before it submits, and usage is recorded.",
      "The platform never holds your password or your real SSH key.",
    ],
    shell: ["r4 hpc sites"],
  },
  {
    id: "hpc-add",
    chapter: "hpc",
    title: "Connect a site",
    body: [
      "add makes your signing key and installs the gate over your own ssh.",
      "verify proves the site reaches your gate and reads your allocations.",
    ],
    shell: ["r4 hpc add <site>", "r4 hpc verify <site> --login <login>"],
  },
  {
    id: "hpc-link",
    chapter: "hpc",
    title: "Link a project to an allocation",
    body: [
      "link says which allocation pays for a project's runs at a site.",
      "status shows your account, your links and the gate's state.",
    ],
    shell: ["r4 hpc link --project <id> --account <allocation>", "r4 hpc status"],
  },
  {
    id: "hpc-grant",
    chapter: "hpc",
    title: "Let named workflows run without you",
    body: [
      "A grant lets the workflows you name run unattended, within limits you set.",
      "The gate still checks each run. r4 hpc usage shows what was used.",
    ],
    shell: ["r4 hpc grant --site <site> --project <id> --workflow <name> --max-jobs <n> --max-gpu-hours <h> --days <d>"],
  },
];

const KNOWLEDGE_STEPS: TourStep[] = [
  {
    id: "import-sources",
    chapter: "knowledge",
    title: "Import sources",
    body: ["Feed the project's corpus: files, folders, URLs.", "Type the path after your project id, then press Enter."],
    command: "/project import ",
    commandHint: "append your project id, then a path: a folder of papers, a repo",
  },
  {
    id: "init-graph",
    chapter: "knowledge",
    title: "Build the knowledge graph",
    body: [
      "Reads the corpus into entities and relations.",
      "Answers are checked against this graph.",
    ],
    command: "/project init ",
    commandHint: OWN_PROJECT,
  },
  {
    id: "readiness",
    chapter: "knowledge",
    title: "Check readiness",
    body: ["A plain report: what the build knows and what is missing.", "Read it before you trust an answer."],
    command: "/project readiness ",
    commandHint: OWN_PROJECT,
  },
  {
    id: "first-query",
    chapter: "knowledge",
    title: "Ask the graph a real question",
    // No chat reply carries structured citations yet (no adapter yields a
    // citations chunk), so the step promises no transcript drill (TUI audit r2 #66).
    body: [
      "The answer names the graph evidence behind it.",
      "Check that each claim points at a source you imported.",
    ],
    command: "/project verify ",
    commandHint: "append your project id, then your question",
  },
  {
    id: "plan",
    chapter: "knowledge",
    title: "Plan the research",
    body: ["Give a goal; R4 writes a research plan.", "Read it before anything runs."],
    command: "/project plan ",
    commandHint: "append your project id, then a goal, e.g. improve graph coverage",
  },
  {
    id: "run",
    chapter: "knowledge",
    title: "Run the research loop",
    body: [
      "The loop repeats: find, think, act, check. It runs on the platform,",
      "so the project must be registered. Approvals ask once per tool.",
    ],
    command: "/project run ",
    commandHint: OWN_PROJECT,
  },
  {
    id: "watch-work",
    chapter: "knowledge",
    title: "Watch it work",
    body: [
      "One view for approvals, local agent runs, remote jobs and workflow runs.",
      "r retries a job, c cancels one, t triggers a workflow.",
    ],
    command: "/work",
  },
];

const SESSION_STEPS: TourStep[] = [
  {
    id: "sessions",
    chapter: "sessions",
    title: "Sessions",
    body: [
      "Every conversation is saved as a session.",
      "Browse, resume, rename, pin or archive them here.",
    ],
    command: "/sessions",
  },
  {
    id: "loops",
    chapter: "sessions",
    title: "Loops",
    body: [
      "Research loops keep running on the platform after you close R4.",
      "List them here; stop, pause or resume one.",
    ],
    command: "/loops",
  },
  {
    id: "memory",
    chapter: "sessions",
    title: "Memory",
    body: [
      "Notes R4 keeps between sessions, as plain files on this machine.",
      "/memory lists them; /memory add <text> saves one.",
    ],
    command: "/memory",
  },
];

const DONE_STEPS: TourStep[] = [
  {
    id: "done",
    chapter: "done",
    title: "Done: where to go next",
    body: [
      "/tour map lists every command; /tour <chapter> returns to a chapter.",
      "User manual: 02 quickstart, 09 workflows, 10 vision, 22 demos,",
      "26 research, 31 own HPC accounts, 13 CLI reference, 15 this console.",
    ],
  },
];

/** The walkthrough, chapter by chapter, in TOUR_CHAPTERS order. */
export const TOUR_STEPS: TourStep[] = [
  ...START_STEPS,
  ...PROJECT_STEPS,
  ...DATA_STEPS,
  ...RUN_STEPS,
  ...WRITE_STEPS,
  ...MODEL_STEPS,
  ...VISION_STEPS,
  ...HPC_STEPS,
  ...KNOWLEDGE_STEPS,
  ...SESSION_STEPS,
  ...DONE_STEPS,
];

/**
 * The first-run tour of the next shell (UX review 2026-12-30,
 * tui-next-rubric-24): `New here? /tour` opened `step 1 of 43`, whose first
 * sentences were about R4 and UMRS, not about anything to do. These few
 * steps are what a researcher does first, in the words the screen uses
 * (`composer/slash-order.ts` FIRST_ACTIONS); the first one is an action.
 * The product tour above stays whole and is reached by chapter (`/tour
 * project`, `/tour full`). Each body line is one whole sentence or two, so
 * the box wraps it once at any width.
 */
export const FIRST_TOUR_TITLE = "First steps";

export const FIRST_STEPS: TourStep[] = [
  {
    id: "first-ask",
    chapter: "start",
    title: "Ask R4 something",
    body: [
      "Type what you want to know and press Enter: R4 reads your files and answers here.",
      "Enter now puts a first question in the message box; change it or send it as it is.",
    ],
    command: "What is in this folder, and what could I do with it?",
  },
  {
    id: "first-approve",
    chapter: "start",
    title: "R4 asks before it changes anything",
    body: [
      "Reading runs without a question. Before a command runs or a file changes, a card asks you.",
      "Answer with its number, or ↑↓ and Enter. /mode says who approves what; Shift+Tab changes it.",
    ],
    command: "/mode",
  },
  {
    id: "first-run",
    chapter: "start",
    title: "Run a workflow",
    body: [
      "/run lists the workflows you may run. Pick one and fill in its form.",
      "Nothing starts until you confirm the form.",
    ],
    command: "/run",
  },
  {
    id: "first-tasks",
    chapter: "start",
    title: "See what is running",
    body: [
      "^T (or /tasks) lists what is running and what has run: agents, workflow runs, jobs.",
      "Enter opens a row, Esc comes back to the chat.",
    ],
    command: "/tasks",
  },
  {
    id: "first-more",
    chapter: "start",
    title: "Where to go from here",
    body: [
      "? lists the keys and every command. ^K lists your sessions. /status says who is signed in.",
      "The full tour goes on by chapter: /tour project, /tour data, /tour run, /tour models, /tour hpc.",
      "/tour map lists every chapter; /tour full starts the full tour at its first step.",
    ],
    command: "/help",
  },
];

/** Which list the wizard walks: the product tour, or the first-run tour. */
export type TourTrack = "full" | "first";

let chosenTrack: TourTrack | null = null;

/** Choose the list; null: the shell's own (next: first-run, classic: full). */
export function setTourTrack(next: TourTrack | null): void {
  chosenTrack = next;
}

export function tourTrack(): TourTrack {
  return chosenTrack ?? (tourShell() === "next" ? "first" : "full");
}

function trackSteps(): TourStep[] {
  return tourTrack() === "first" ? FIRST_STEPS : TOUR_STEPS;
}

/** The steps of the list the wizard walks now. */
export function tourStepCount(): number {
  return trackSteps().length;
}

/** A step's body as paragraphs to wrap once: a line that ends inside a
 * sentence is joined with the next. The product tour's lines are broken
 * near 76 columns; wrapped again at a narrower box they read `It builds /
 * project knowledge and / guides research.` (tui-next-rubric-24). A line
 * that ends a sentence (`.`, `:`, `?`, `!`, `)`) ends its paragraph, so a
 * list of one-line items stays a list. */
export function tourParagraphs(body: readonly string[]): string[] {
  const out: string[] = [];
  let open = false;
  for (const line of body) {
    if (open) out[out.length - 1] = `${out[out.length - 1]} ${line}`;
    else out.push(line);
    open = !/[.:?!)]$/.test(line.trim());
  }
  return out;
}

/** Lines that name a key only the classic shell has, as shell2 says them
 * (2026-12-04): F12 and Alt+W are not keys there. */
const NEXT_SHELL_LINES: ReadonlyMap<string, string> = new Map([
  ["/help (or F12) lists the keys and every slash command.", "/help (or ?) lists the keys and every slash command."],
  ["Alt+W opens the same view from anywhere.", "/workflow graph <run id> opens it from anywhere; ^T lists the runs."],
]);

/** The step as the running shell says it; the classic shell's is the step
 * itself. */
function forShell(step: TourStep): TourStep {
  if (tourShell() === "classic") return step;
  return { ...step, body: step.body.map((line) => NEXT_SHELL_LINES.get(line) ?? line) };
}

function rawStepAt(index: number): TourStep {
  const steps = trackSteps();
  const clamped = Math.max(0, Math.min(steps.length - 1, index));
  return steps[clamped]!;
}

export function tourStepAt(index: number): TourStep {
  return forShell(rawStepAt(index));
}

/** Index of a chapter's first step in the product tour, or -1 for an
 * unknown chapter id. */
export function tourChapterStart(chapterId: string): number {
  return TOUR_STEPS.findIndex((step) => step.chapter === chapterId);
}

/** The first-run tour is one unnumbered chapter (`number` 0). */
function firstTourPosition(index: number): { number: number; title: string; stepInChapter: number; stepsInChapter: number } {
  const at = Math.max(0, Math.min(FIRST_STEPS.length - 1, index));
  return { number: 0, title: FIRST_TOUR_TITLE, stepInChapter: at + 1, stepsInChapter: FIRST_STEPS.length };
}

/** Where a step sits: its chapter's number and title, and its place inside it. */
export function tourChapterPosition(index: number): {
  number: number;
  title: string;
  stepInChapter: number;
  stepsInChapter: number;
} {
  if (tourTrack() === "first") return firstTourPosition(index);
  const step = rawStepAt(index);
  const at = TOUR_CHAPTERS.findIndex((chapter) => chapter.id === step.chapter);
  const first = tourChapterStart(step.chapter);
  return {
    number: at + 1,
    title: TOUR_CHAPTERS[at]?.title ?? step.chapter,
    stepInChapter: TOUR_STEPS.indexOf(step) - first + 1,
    stepsInChapter: TOUR_STEPS.filter((other) => other.chapter === step.chapter).length,
  };
}

/** The chapter list `/tour map` opens with: number, title, key, first step. */
export function tourChapterLines(): string[] {
  return TOUR_CHAPTERS.map((chapter, i) => {
    const first = tourChapterStart(chapter.id) + 1;
    return `  ${String(i + 1).padStart(2, " ")}. ${chapter.title}: /tour ${chapter.id} (step ${first})`;
  });
}

/** Progress bar, one cell per chapter: behind ■, current ▶, ahead □. */
export function tourProgressBar(index: number): string {
  if (tourTrack() === "first") return "";
  const current = tourChapterPosition(index).number - 1;
  return TOUR_CHAPTERS.map((_, i) => (i < current ? "■" : i === current ? "▶" : "□")).join("");
}

/** Whether a system demo workflow is published, as far as this console knows. */
export type DemoWorkflowAvailability = "available" | "missing" | "checking" | "offline" | "unreadable";

export interface TourCatalogView {
  offline: boolean;
  /** The catalog was read at least once since the tour opened. */
  loaded: boolean;
  /** The last read failed (bridge down, gateway error). */
  error: string | null;
  rows: ReadonlyArray<{ workflow_name: string; scope?: string }>;
}

/** A step may offer its command only when this says "available" or the
 * answer is unknown ("checking", "offline", "unreadable"); "missing" means
 * the catalog was read and has no system-scope row of that name. */
export function demoWorkflowAvailability(name: string, view: TourCatalogView): DemoWorkflowAvailability {
  if (view.rows.some((row) => row.workflow_name === name && row.scope === "system")) return "available";
  if (view.offline) return "offline";
  if (view.error) return "unreadable";
  return view.loaded ? "missing" : "checking";
}

/** The line the wizard shows under a step for each non-available answer. */
export const DEMO_WORKFLOW_NOTES: Record<Exclude<DemoWorkflowAvailability, "available">, string> = {
  missing: "not published on this platform yet: ask an admin, or skip (n)",
  checking: "checking whether this platform publishes it…",
  offline: "offline: cannot check whether this platform publishes it",
  unreadable: "could not read the workflow catalog: it may not be published here",
};
