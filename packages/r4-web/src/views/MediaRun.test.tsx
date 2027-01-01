// @ts-expect-error -- the production tsconfig does not include Bun's test types.
import { beforeEach, describe, expect, mock, test } from "bun:test";
import type {
  WorkflowCommitResult,
  WorkflowInput,
  WorkflowPlan,
} from "../companion/workflowRuns";
import type { WorkflowPackage, WorkflowSelection } from "../companion/workflowDefinition";
import { plainRouterLinks } from "../test-support/routerLinks";
import { plainShell } from "../test-support/plainShell";
import type {
  ExecutionOutputsManifest,
  RecentExecutionPage,
} from "../companion/mediaOutputs";

interface TestElement {
  type: unknown;
  props: Record<string, any>;
}

const Fragment = Symbol("Fragment");
const voidElements = new Set(["input", "img", "br", "hr", "meta", "link"]);

function jsx(type: unknown, props: Record<string, any>): TestElement {
  return { type, props: props ?? {} };
}

function isElement(value: unknown): value is TestElement {
  return typeof value === "object" && value !== null && "type" in value && "props" in value;
}

function escapeHtml(value: unknown): string {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function renderAttribute(name: string, value: unknown): string {
  if (value === null || value === undefined || value === false) return "";
  if (name === "style") {
    const css = Object.entries(value as Record<string, unknown>)
      .filter(([, entry]) => entry !== undefined && entry !== null)
      .map(([key, entry]) => `${key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}:${entry}`)
      .join(";");
    return ` style="${escapeHtml(css)}"`;
  }
  if (name === "children" || name === "dangerouslySetInnerHTML") return "";
  if (value === true) return ` ${name}`;
  return ` ${name}="${escapeHtml(value)}"`;
}

function renderChildren(children: unknown): string {
  if (children === null || children === undefined || typeof children === "boolean") return "";
  if (Array.isArray(children)) return children.map(renderChildren).join("");
  if (isElement(children)) return renderElement(children);
  return escapeHtml(children);
}

function renderElement(element: TestElement): string {
  if (element.type === Fragment) return renderChildren(element.props.children);
  if (typeof element.type === "function") {
    return renderChildren(element.type(element.props));
  }
  const attributes = Object.entries(element.props).map(([name, value]) => renderAttribute(name, value)).join("");
  const tag = String(element.type);
  if (voidElements.has(tag)) return `<${tag}${attributes}/>`;
  return `<${tag}${attributes}>${renderChildren(element.props.children)}</${tag}>`;
}

let hookState: unknown[] = [];
let hookCursor = 0;

function useState<T>(initial: T) {
  const index = hookCursor++;
  hookState[index] ??= initial;
  const setState = (next: T | ((previous: T) => T)) => {
    hookState[index] = typeof next === "function"
      ? (next as (previous: T) => T)(hookState[index] as T)
      : next;
  };
  return [hookState[index] as T, setState] as const;
}

function useRef<T>(initial: T) {
  const index = hookCursor++;
  hookState[index] ??= { current: initial };
  return hookState[index] as { current: T };
}

const planWorkflowMock = mock(async (_name: string, _input: WorkflowInput): Promise<WorkflowPlan> => ({}));
const commitWorkflowMock = mock(
  async (_name: string, _plan: WorkflowPlan): Promise<WorkflowCommitResult> => ({}),
);
const fetchWorkflowSelectionMock = mock(
  async (_name: string, _version?: string): Promise<WorkflowSelection | null> => null,
);
const committedManifest: ExecutionOutputsManifest = {
  execution_id: "execution-1",
  execution_status: "succeeded",
  outputs_source: "server",
  outputs: [{
    step: "encode",
    bucket: "project-output",
    key: "runs/execution-1/output.mov",
  }],
};
const fetchExecutionOutputsMock = mock(
  async (_executionId: string): Promise<ExecutionOutputsManifest> => committedManifest,
);
const fetchRecentExecutionsMock = mock(
  async (): Promise<RecentExecutionPage> => ({ executions: [], nextCursor: null }),
);
mock.module("../companion/mediaOutputs", () => ({
  fetchExecutionOutputs: fetchExecutionOutputsMock,
  fetchRecentExecutions: fetchRecentExecutionsMock,
}));
mock.module("../companion/workflowRuns", () => ({
  planWorkflow: planWorkflowMock,
  commitWorkflow: commitWorkflowMock,
}));
/** What the package answers beside the selection; a test sets it. */
let packageExtras: Partial<WorkflowPackage> = {};
async function fetchWorkflowPackage(name: string, version?: string): Promise<WorkflowPackage> {
  return {
    selection: await fetchWorkflowSelectionMock(name, version),
    parameterSchema: null,
    description: "",
    version: "",
    versions: [],
    ...packageExtras,
  };
}
mock.module("../companion/workflowDefinition", () => ({
  fetchWorkflowSelection: fetchWorkflowSelectionMock,
  fetchWorkflowPackage,
}));
mock.module("react-router-dom", () => plainRouterLinks(jsx));
mock.module("../components/Shell", () => plainShell(jsx));
mock.module("react", () => ({ useState, useRef }));
mock.module("react/jsx-runtime", () => ({ jsx, jsxs: jsx, Fragment }));
mock.module("react/jsx-dev-runtime", () => ({ jsxDEV: jsx, Fragment }));

const { Media, RunPane } = await import("./Media");

function resetHooks() {
  hookState = [];
  hookCursor = 0;
}

function renderRunElement(onOpenRun?: (executionId: string) => void): TestElement {
  hookCursor = 0;
  return RunPane({ onOpenRun });
}

function renderRunMarkup(onOpenRun?: (executionId: string) => void): string {
  return renderElement(renderRunElement(onOpenRun));
}

function expandElement(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(expandElement);
  if (!isElement(value)) return value;
  if (typeof value.type === "function") {
    return expandElement(value.type(value.props));
  }
  return {
    ...value,
    props: { ...value.props, children: expandElement(value.props.children) },
  };
}

function renderMediaElement(): TestElement {
  hookCursor = 0;
  return expandElement(Media()) as TestElement;
}

function renderMediaMarkup(): string {
  return renderElement(renderMediaElement());
}

function renderMedia(): string {
  resetHooks();
  return renderElement(jsx(Media, {}));
}

function findElement(value: unknown, predicate: (element: TestElement) => boolean): TestElement | null {
  if (!isElement(value)) return null;
  if (predicate(value)) return value;
  if (typeof value.type === "function") {
    return findElement(value.type(value.props), predicate);
  }
  const children = value.props.children;
  if (Array.isArray(children)) {
    for (const child of children) {
      const found = findElement(child, predicate);
      if (found) return found;
    }
    return null;
  }
  return findElement(children, predicate);
}

function findField(tree: TestElement, id: string): TestElement {
  const field = findElement(tree, (element) => element.props.id === id);
  if (!field) throw new Error(`Missing field ${id}`);
  return field;
}

function findButton(tree: TestElement, label: string): TestElement {
  const button = findElement(
    tree,
    (element) => element.type === "button" && element.props.children === label,
  );
  if (!button) throw new Error(`Missing button ${label}`);
  return button;
}

function changeField(tree: TestElement, id: string, value: string) {
  findField(tree, id).props.onChange({ target: { value } });
}

async function submitPlan(tree: TestElement) {
  const form = findElement(tree, (element) => element.type === "form");
  if (!form) throw new Error("Missing Run form");
  await form.props.onSubmit({ preventDefault() {} });
}

async function flushRequests() {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

beforeEach(() => {
  resetHooks();
  packageExtras = {};
  planWorkflowMock.mockClear();
  commitWorkflowMock.mockClear();
  planWorkflowMock.mockImplementation(async () => ({
    plan_id: "plan-1",
    steps: [{ id: "verify", status: "pending" }],
  }));
  commitWorkflowMock.mockImplementation(async () => ({ execution_id: "execution-1" }));
  fetchWorkflowSelectionMock.mockClear();
  fetchWorkflowSelectionMock.mockImplementation(async () => null);
  fetchExecutionOutputsMock.mockClear();
  fetchExecutionOutputsMock.mockImplementation(async () => committedManifest);
  fetchRecentExecutionsMock.mockClear();
  fetchRecentExecutionsMock.mockImplementation(async () => ({ executions: [], nextCursor: null }));
});

describe("media Run pane", () => {
  test("keeps Outputs and project-bucket navigation alongside the Run controls", () => {
    const markup = renderMedia();

    expect(markup).toContain(">Run a workflow</h2>");
    expect(markup).toContain(">Workflows and outputs</h1>");
    expect(markup).toContain('id="workflow-name"');
    expect(markup).toContain('id="workflow-version"');
    expect(markup).toContain('id="workflow-parameters"');
    expect(markup).toContain(">Plan</button>");
    expect(markup).toContain(">Start run</button>");
    expect(markup).toContain("Workflow output review");
    expect(markup).toContain('id="execution-id"');
    expect(markup).toContain("Project bucket");
    expect(markup).toContain('id="project-bucket"');
    expect(markup).toContain('id="project-prefix"');
    expect(markup).toContain(">List level</button>");
    // The whole page and the pane alone use different hook slots: the page's
    // first slot is the shell's project, which the pane would read as its own.
    resetHooks();
    expect(findButton(renderRunElement(), "Start run").props.disabled).toBe(true);
  });

  test("shows the returned plan before a separate explicit commit", async () => {
    const order: string[] = [];
    const reviewedPlan: WorkflowPlan = {
      plan_id: "plan-123",
      steps: [{ id: "inspect", status: "pending" }],
    };
    planWorkflowMock.mockImplementation(async (name: string, input: WorkflowInput) => {
      order.push("plan");
      expect(name).toBe("seismic-review");
      expect(input).toEqual({
        version: "2.1.0",
        parameters: { threshold: 0.75, labels: ["p-wave"] },
      });
      return reviewedPlan;
    });
    commitWorkflowMock.mockImplementation(async (name: string, plan: WorkflowPlan) => {
      order.push("commit");
      expect(name).toBe("seismic-review");
      expect(plan).toBe(reviewedPlan);
      return { execution_id: "execution-123" };
    });

    let tree = renderRunElement();
    expect(findButton(tree, "Start run").props.disabled).toBe(true);
    changeField(tree, "workflow-name", "seismic-review");
    changeField(tree, "workflow-version", "2.1.0");
    changeField(tree, "workflow-parameters", '{"threshold":0.75,"labels":["p-wave"]}');
    tree = renderRunElement();
    await submitPlan(tree);

    expect(planWorkflowMock).toHaveBeenCalledTimes(1);
    expect(commitWorkflowMock).not.toHaveBeenCalled();
    expect(order).toEqual(["plan"]);

    const planMarkup = renderRunMarkup();
    expect(planMarkup).toContain("Review plan");
    expect(planMarkup).toContain("&quot;plan_id&quot;: &quot;plan-123&quot;");
    expect(planMarkup).toContain("&quot;id&quot;: &quot;inspect&quot;");
    tree = renderRunElement();
    const commit = findButton(tree, "Start run");
    expect(commit.props.disabled).toBe(false);
    expect(planWorkflowMock).toHaveBeenCalledTimes(1);

    await commit.props.onClick();

    expect(order).toEqual(["plan", "commit"]);
    expect(planWorkflowMock).toHaveBeenCalledTimes(1);
    expect(commitWorkflowMock).toHaveBeenCalledTimes(1);
    expect(renderRunMarkup()).toContain("&quot;execution_id&quot;: &quot;execution-123&quot;");
  });

  test("omits an empty workflow version from the plan input", async () => {
    let tree = renderRunElement();
    changeField(tree, "workflow-name", "seismic-review");
    changeField(tree, "workflow-parameters", "{}");
    tree = renderRunElement();

    await submitPlan(tree);

    expect(planWorkflowMock).toHaveBeenCalledWith("seismic-review", { parameters: {} });
  });

  test("shows a plan request error without enabling commit", async () => {
    planWorkflowMock.mockImplementation(async () => { throw new Error("Plan service unavailable."); });
    let tree = renderRunElement();
    changeField(tree, "workflow-name", "seismic-review");
    tree = renderRunElement();
    await submitPlan(tree);

    expect(planWorkflowMock).toHaveBeenCalledTimes(1);
    expect(commitWorkflowMock).not.toHaveBeenCalled();
    const markup = renderRunMarkup();
    expect(markup).toContain('role="alert"');
    expect(markup).toContain("Plan service unavailable.");
    expect(markup).not.toContain("Review plan");
    expect(findButton(renderRunElement(), "Start run").props.disabled).toBe(true);
  });

  test("rejects malformed JSON parameters without planning or committing", async () => {
    let tree = renderRunElement();
    changeField(tree, "workflow-name", "seismic-review");
    changeField(tree, "workflow-parameters", "{");
    tree = renderRunElement();
    await submitPlan(tree);

    expect(planWorkflowMock).not.toHaveBeenCalled();
    expect(commitWorkflowMock).not.toHaveBeenCalled();
    expect(renderRunMarkup()).toContain('role="alert"');
    expect(findButton(renderRunElement(), "Start run").props.disabled).toBe(true);
  });

  test("does not restore a stale plan after the workflow inputs change", async () => {
    let resolvePlan!: (plan: WorkflowPlan) => void;
    planWorkflowMock.mockImplementation(() => new Promise<WorkflowPlan>((resolve) => {
      resolvePlan = resolve;
    }));
    let tree = renderRunElement();
    changeField(tree, "workflow-name", "seismic-review");
    tree = renderRunElement();
    const pending = submitPlan(tree);
    changeField(tree, "workflow-version", "2.0.0");
    resolvePlan({ plan_id: "stale-plan" });
    await pending;

    expect(renderRunMarkup()).not.toContain("stale-plan");
    expect(findButton(renderRunElement(), "Start run").props.disabled).toBe(true);
    expect(commitWorkflowMock).not.toHaveBeenCalled();
  });

  test("includes selected refs in the reviewed workflow plan", async () => {
    const declaration = {
      param: "selected_media",
      form: "refs",
      accept: [".mp4"],
      max_items: 4,
    };
    const reviewedPlan: WorkflowPlan = { plan_id: "selection-plan", steps: [] };
    fetchWorkflowSelectionMock.mockImplementation(async () => declaration);
    planWorkflowMock.mockImplementation(async () => reviewedPlan);
    let tree = renderRunElement();
    changeField(tree, "workflow-name", "media-review");
    changeField(tree, "workflow-version", "2.1.0");
    changeField(tree, "workflow-parameters", '{"threshold":0.8,"labels":["event"]}');
    changeField(tree, "workflow-selected-refs", "s3://media/one.mp4\ns3://media/two.mp4");
    tree = renderRunElement();

    findButton(tree, "Show inputs").props.onClick();
    await flushRequests();
    tree = renderRunElement();

    expect(fetchWorkflowSelectionMock).toHaveBeenCalledWith("media-review", "2.1.0");
    expect(renderRunMarkup()).toContain("The input files go into the parameter");
    expect(renderRunMarkup()).toContain("selected_media");
    expect(renderRunMarkup()).toContain("s3://media/one.mp4");
    expect(renderRunMarkup()).toContain("s3://media/two.mp4");
    expect(planWorkflowMock).not.toHaveBeenCalled();

    await submitPlan(tree);

    expect(planWorkflowMock).toHaveBeenCalledWith("media-review", {
      version: "2.1.0",
      parameters: {
        threshold: 0.8,
        labels: ["event"],
        selected_media: ["s3://media/one.mp4", "s3://media/two.mp4"],
      },
    });
    expect(renderRunMarkup()).toContain("selection-plan");
    expect(commitWorkflowMock).not.toHaveBeenCalled();

    await findButton(renderRunElement(), "Start run").props.onClick();

    expect(commitWorkflowMock).toHaveBeenCalledWith("media-review", reviewedPlan);
    expect(renderRunMarkup()).toContain("execution-1");

    changeField(renderRunElement(), "workflow-selected-refs", "s3://media/changed.mp4");

    expect(renderRunMarkup()).not.toContain("selection-plan");
    expect(renderRunMarkup()).not.toContain("execution-1");
    expect(findButton(renderRunElement(), "Start run").props.disabled).toBe(true);
  });

  test("includes the frozen selection digest in the reviewed workflow plan", async () => {
    const digest = `sha256:${"0123456789abcdef".repeat(4)}`;
    fetchWorkflowSelectionMock.mockImplementation(async () => ({
      param: "selected_media",
      form: "refs",
      selection_digest: digest,
    }));
    let tree = renderRunElement();
    changeField(tree, "workflow-name", "media-review");
    changeField(tree, "workflow-selected-refs", "s3://media/one.mp4\ns3://media/two.mp4");
    tree = renderRunElement();

    findButton(tree, "Show inputs").props.onClick();
    await flushRequests();
    tree = renderRunElement();
    await submitPlan(tree);

    expect(planWorkflowMock).toHaveBeenCalledWith("media-review", {
      parameters: {
        selected_media: {
          refs: ["s3://media/one.mp4", "s3://media/two.mp4"],
          selection_digest: digest,
        },
      },
    });
  });

  test("accepts an explicit frozen selection digest", async () => {
    const digest = `sha256:${"0123456789abcdef".repeat(4)}`;
    fetchWorkflowSelectionMock.mockImplementation(async () => ({
      param: "selected_media",
      form: "refs",
    }));
    let tree = renderRunElement();
    changeField(tree, "workflow-name", "media-review");
    changeField(tree, "workflow-selected-refs", "s3://media/one.mp4\ns3://media/two.mp4");
    tree = renderRunElement();
    findButton(tree, "Show inputs").props.onClick();
    await flushRequests();
    tree = renderRunElement();
    changeField(tree, "workflow-selection-digest", digest);
    tree = renderRunElement();

    await submitPlan(tree);

    expect(planWorkflowMock).toHaveBeenCalledWith("media-review", {
      parameters: {
        selected_media: {
          refs: ["s3://media/one.mp4", "s3://media/two.mp4"],
          selection_digest: digest,
        },
      },
    });

    resetHooks();
    planWorkflowMock.mockClear();
    tree = renderRunElement();
    changeField(tree, "workflow-name", "media-review");
    changeField(tree, "workflow-selected-refs", "s3://media/one.mp4");
    tree = renderRunElement();
    findButton(tree, "Show inputs").props.onClick();
    await flushRequests();
    tree = renderRunElement();
    changeField(tree, "workflow-selection-digest", "sha256:not-a-digest");
    tree = renderRunElement();
    await submitPlan(tree);

    expect(renderRunMarkup()).toContain("selection.selection_digest must be sha256");
    expect(planWorkflowMock).not.toHaveBeenCalled();
    expect(commitWorkflowMock).not.toHaveBeenCalled();
  });

  test("rejects an explicit selection digest without selected refs", async () => {
    const digest = `sha256:${"0123456789abcdef".repeat(4)}`;
    fetchWorkflowSelectionMock.mockImplementation(async () => ({ param: "selected_media" }));
    let tree = renderRunElement();
    changeField(tree, "workflow-name", "media-review");
    tree = renderRunElement();
    findButton(tree, "Show inputs").props.onClick();
    await flushRequests();
    tree = renderRunElement();
    changeField(tree, "workflow-selection-digest", digest);
    tree = renderRunElement();

    await submitPlan(tree);

    expect(renderRunMarkup()).toContain("requires selected refs");
    expect(planWorkflowMock).not.toHaveBeenCalled();
  });

  test("rejects an explicit selection digest with an input batch", async () => {
    const digest = `sha256:${"0123456789abcdef".repeat(4)}`;
    fetchWorkflowSelectionMock.mockImplementation(async () => ({ param: "selected_media" }));
    let tree = renderRunElement();
    changeField(tree, "workflow-name", "media-review");
    changeField(tree, "workflow-input-batch", "batch-123");
    tree = renderRunElement();
    findButton(tree, "Show inputs").props.onClick();
    await flushRequests();
    tree = renderRunElement();
    changeField(tree, "workflow-selection-digest", digest);
    tree = renderRunElement();

    await submitPlan(tree);

    expect(renderRunMarkup()).toContain("cannot be combined with an input batch");
    expect(planWorkflowMock).not.toHaveBeenCalled();
  });

  test("rejects an explicit selection digest conflicting with the declaration", async () => {
    const digest = `sha256:${"0123456789abcdef".repeat(4)}`;
    const registeredDigest = `sha256:${"fedcba9876543210".repeat(4)}`;
    fetchWorkflowSelectionMock.mockImplementation(async () => ({
      param: "selected_media",
      selection_digest: registeredDigest,
    }));
    let tree = renderRunElement();
    changeField(tree, "workflow-name", "media-review");
    changeField(tree, "workflow-selected-refs", "s3://media/one.mp4");
    tree = renderRunElement();
    findButton(tree, "Show inputs").props.onClick();
    await flushRequests();
    tree = renderRunElement();
    changeField(tree, "workflow-selection-digest", digest);
    tree = renderRunElement();

    await submitPlan(tree);

    expect(renderRunMarkup()).toContain("does not match the registered selection.selection_digest");
    expect(planWorkflowMock).not.toHaveBeenCalled();
  });

  test("blocks planning while a declaration loads and invalidates an earlier plan", async () => {
    let resolveDeclaration!: (declaration: { param: string }) => void;
    fetchWorkflowSelectionMock.mockImplementation(() => new Promise<{ param: string }>((resolve) => {
      resolveDeclaration = resolve;
    }));
    let tree = renderRunElement();
    changeField(tree, "workflow-name", "media-review");
    await submitPlan(renderRunElement());
    expect(findButton(renderRunElement(), "Start run").props.disabled).toBe(false);

    const loading = findButton(renderRunElement(), "Show inputs").props.onClick();
    tree = renderRunElement();
    expect(findButton(tree, "Plan").props.disabled).toBe(true);
    expect(findButton(tree, "Start run").props.disabled).toBe(true);
    await submitPlan(tree);
    expect(planWorkflowMock).toHaveBeenCalledTimes(1);

    resolveDeclaration({ param: "videos" });
    await loading;
    await flushRequests();

    expect(renderRunMarkup()).toContain("videos");
    expect(renderRunMarkup()).not.toContain("plan-1");
    expect(findButton(renderRunElement(), "Start run").props.disabled).toBe(true);
    expect(commitWorkflowMock).not.toHaveBeenCalled();
  });

  test("shows a chunked run's parent and a link to each of its runs", async () => {
    const chunk = (index: number, status: string) => ({
      index, execution_id: `wf-c${index}`, durable_job_id: `job-c${index}`, status, items: 200,
    });
    commitWorkflowMock.mockImplementation(async () => ({
      execution_id: "wf-parent",
      chunks: [chunk(0, "running"), chunk(1, "submitted")],
    }));
    changeField(renderRunElement(), "workflow-name", "media-review");
    await submitPlan(renderRunElement());
    expect(renderRunMarkup()).not.toContain("Runs of this selection");
    await findButton(renderRunElement(), "Start run").props.onClick();

    const markup = renderRunMarkup(() => {});
    expect(markup).toContain("Parent run: <code>wf-parent</code>");
    expect(markup.match(/<a href="#media-review-heading"/g)).toHaveLength(2);
    expect(markup).toContain(">wf-c1</a>");
    expect(markup).toContain("<td>submitted</td>");
    expect(markup).not.toContain("Review outputs");
  });

  test("shows no chunks for one run", async () => {
    changeField(renderRunElement(), "workflow-name", "media-review");
    await submitPlan(renderRunElement());
    await findButton(renderRunElement(), "Start run").props.onClick();

    expect(renderRunMarkup()).toContain("execution-1");
    expect(renderRunMarkup()).not.toContain("Runs of this selection");
    expect(renderRunMarkup()).not.toContain("This plan starts");
  });

  test("does not offer single-run review without an execution id", async () => {
    commitWorkflowMock.mockImplementation(async () => ({ status: "queued" }));
    changeField(renderRunElement(), "workflow-name", "media-review");
    await submitPlan(renderRunElement());
    await findButton(renderRunElement(), "Start run").props.onClick();

    const tree = renderRunElement(() => {});
    expect(renderRunMarkup(() => {})).toContain("The server answered without a run id");
    expect(renderRunMarkup(() => {})).not.toContain("Run started");
    expect(findElement(tree, (element) =>
      element.type === "button" && element.props.children === "Review outputs")).toBeNull();
  });

  test("opens committed execution in output review", async () => {
    let tree = renderMediaElement();
    changeField(tree, "workflow-name", "media-review");
    tree = renderMediaElement();
    await submitPlan(tree);
    tree = renderMediaElement();
    await findButton(tree, "Start run").props.onClick();

    tree = renderMediaElement();
    const review = findButton(tree, "Review outputs");
    expect(fetchExecutionOutputsMock).not.toHaveBeenCalled();
    expect(review.props.type).toBe("button");

    review.props.onClick();
    await flushRequests();

    expect(fetchExecutionOutputsMock).toHaveBeenCalledTimes(1);
    expect(fetchExecutionOutputsMock).toHaveBeenCalledWith("execution-1");
    const reviewed = renderMediaElement();
    expect(findField(reviewed, "execution-id").props.value).toBe("execution-1");
    const markup = renderMediaMarkup();
    expect(markup).toContain("runs/execution-1/output.mov");
    expect(markup).toContain("Workflow output review");
  });

  test("Show inputs lists what the workflow declares and fills a template", async () => {
    packageExtras = {
      description: "Two-step fixture",
      parameterSchema: {
        type: "object",
        required: ["bucket"],
        properties: {
          bucket: { type: "string", description: "Bucket the run writes to" },
          marker: { type: "string", default: "fixture" },
        },
      },
    };
    changeField(renderRunElement(), "workflow-name", "steplane_two_step_fixture");
    expect(renderRunMarkup()).not.toContain("Inputs this workflow takes");

    findButton(renderRunElement(), "Show inputs").props.onClick();
    await flushRequests();

    const markup = renderRunMarkup();
    expect(markup).toContain("Inputs this workflow takes");
    expect(markup).toContain("Two-step fixture");
    expect(markup).toContain(
      "<td><code>bucket</code></td><td>string</td><td>required</td><td>Bucket the run writes to</td>",
    );
    expect(markup).toContain("<td><code>marker</code></td><td>string</td><td>optional</td>");
    expect(markup).toContain("<code>&quot;fixture&quot;</code>");

    changeField(renderRunElement(), "workflow-parameters", '{"bucket":"mine"}');
    findButton(renderRunElement(), "Fill template").props.onClick();
    expect(JSON.parse(findField(renderRunElement(), "workflow-parameters").props.value)).toEqual({
      bucket: "mine",
      marker: "fixture",
    });

    // Text that is not JSON is kept, and the page says why nothing was added.
    changeField(renderRunElement(), "workflow-parameters", '{"bucket":');
    findButton(renderRunElement(), "Fill template").props.onClick();
    expect(findField(renderRunElement(), "workflow-parameters").props.value).toBe('{"bucket":');
    const refused = renderRunMarkup();
    expect(refused).toContain("Fix the JSON in Input parameters first");
    // Said at the button, inside the inputs section, and not as a failed request.
    const inputs = refused.slice(
      refused.indexOf('data-testid="workflow-inputs"'),
      refused.indexOf('id="workflow-parameters"'),
    );
    expect(inputs).toContain('id="workflow-template-error" role="alert"');
    expect(inputs).toContain("Fix the JSON in Input parameters first");
    expect(refused).not.toContain("Request error:");
    expect(findButton(renderRunElement(), "Fill template").props["aria-describedby"])
      .toBe("workflow-template-error");

    // It goes away as soon as the parameters change.
    changeField(renderRunElement(), "workflow-parameters", "{}");
    expect(renderRunMarkup()).not.toContain("Fix the JSON in Input parameters first");
  });

  test("a missing workflow name is said at the name field, not as a failed request", async () => {
    await submitPlan(renderRunElement());

    const markup = renderRunMarkup();
    expect(markup).toContain('id="workflow-name-error" role="alert"');
    expect(markup).not.toContain("Request error:");
    const field = findField(renderRunElement(), "workflow-name");
    expect(field.props["aria-invalid"]).toBe(true);
    expect(field.props["aria-describedby"]).toContain("workflow-name-error");
    expect(planWorkflowMock).not.toHaveBeenCalled();

    changeField(renderRunElement(), "workflow-name", "media-review");
    expect(renderRunMarkup()).not.toContain('id="workflow-name-error"');
    expect(findField(renderRunElement(), "workflow-name").props["aria-invalid"]).toBeUndefined();
  });

  test("Load outputs without a run id says so at the field and keeps the outputs area unchanged", async () => {
    const form = findElement(renderMediaElement(), (element) =>
      element.type === "form" && findElement(element, (child) => child.props.id === "execution-id") !== null);
    await form?.props.onSubmit({ preventDefault() {} });

    const field = findField(renderMediaElement(), "execution-id");
    expect(field.props["aria-invalid"]).toBe(true);
    expect(field.props["aria-describedby"]).toBe("execution-id-error");
    const markup = renderMediaMarkup();
    expect(markup).toContain('id="execution-id-error" role="alert"');
    expect(markup).toContain("Enter a run id, or pick one under Recent runs.");
    expect(markup).not.toContain("Request error:");
    expect(markup).toContain("Enter a run id to review its outputs.");
    expect(fetchExecutionOutputsMock).not.toHaveBeenCalled();

    changeField(renderMediaElement(), "execution-id", "execution-1");
    expect(renderMediaMarkup()).not.toContain('id="execution-id-error"');
  });

  test("the outputs area names the thing a run throughout", () => {
    const markup = renderMedia();
    expect(markup).toContain('htmlFor="execution-id">Run id</label>');
    expect(markup).toContain("<h3>Recent runs</h3>");
    expect(markup).toContain('aria-label="Workflows and outputs sections"');
    expect(markup).not.toMatch(/>[^<]*[Ee]xecution[^<]*</);
    expect(markup).not.toContain("Media sources");
  });

  test("a workflow without a schema is said to declare no inputs", async () => {
    packageExtras = {};
    changeField(renderRunElement(), "workflow-name", "media-review");
    findButton(renderRunElement(), "Show inputs").props.onClick();
    await flushRequests();

    const markup = renderRunMarkup();
    expect(markup).toContain("This workflow declares no inputs.");
    expect(markup).not.toContain(">Fill template<");
    expect(markup).toContain("This workflow takes no input files of its own.");
  });

  test("an unknown workflow name says what to do next", async () => {
    fetchWorkflowSelectionMock.mockImplementation(async () => {
      throw Object.assign(new Error("Workflow definition package request failed: 404 Not Found"), {
        status: 404,
      });
    });
    changeField(renderRunElement(), "workflow-name", "Two-step fixture");
    findButton(renderRunElement(), "Show inputs").props.onClick();
    await flushRequests();

    const markup = renderRunMarkup();
    expect(markup).toContain("No workflow named &quot;Two-step fixture&quot; is registered.");
    expect(markup).toContain("Pick a name from the list or check the spelling.");
    expect(markup).toContain("404 Not Found");
  });

  test("the name field offers a list and says so while it is loading", () => {
    const tree = renderRunElement();

    expect(findField(tree, "workflow-name").props.list).toBe("workflow-names");
    expect(renderRunMarkup()).toContain('<datalist id="workflow-names">');
    expect(renderRunMarkup()).toContain("Loading the workflow list…");
  });

  test("the expert fields sit in a folded section, each with an explanation", () => {
    const markup = renderRunMarkup();
    const advanced = /<details[^>]*data-testid="workflow-advanced"[^>]*>[\s\S]*?<\/details>/.exec(markup)?.[0] ?? "";

    expect(advanced).toContain("<summary>Advanced: choose input files</summary>");
    for (const id of ["workflow-selected-refs", "workflow-input-batch", "workflow-selection-digest"]) {
      expect(advanced).toContain(`id="${id}"`);
      expect(advanced).toContain(`id="${id}-note"`);
      expect(markup.replace(advanced, "")).not.toContain(`id="${id}"`);
    }
    for (const label of ["Input files (one address per line)", "Saved input set id (optional)",
      "Selection checksum (optional)"]) {
      expect(advanced).toContain(`>${label}</label>`);
    }
    for (const old of ["Selected refs", "Durable input batch", "Frozen selection digest"]) {
      expect(markup).not.toContain(old);
    }
  });

  test("Start run is disabled with its reason until a plan is on screen, then names the run", async () => {
    let tree = renderRunElement();
    const start = findField(tree, "workflow-start");
    expect(start.props.disabled).toBe(true);
    expect(findField(tree, start.props["aria-describedby"]).props.children).toBe("Request a plan first.");

    planWorkflowMock.mockImplementation(async () => ({
      plan_id: "plan-1", workflow_name: "media-review", version: "2.1.0", max_wall_seconds: 7200,
    }));
    changeField(tree, "workflow-name", "media-review");
    await submitPlan(renderRunElement());

    tree = renderRunElement();
    expect(findField(tree, "workflow-start").props.disabled).toBe(false);
    const markup = renderRunMarkup();
    expect(markup).not.toContain("Request a plan first.");
    expect(markup).toContain("Start run: media-review 2.1.0.");
    // Words first, the server's JSON after them and folded.
    expect(markup.indexOf("<dt>Wall time, at most</dt><dd>2 h</dd>")).toBeGreaterThan(-1);
    expect(markup.indexOf("<dt>Wall time, at most</dt>"))
      .toBeLessThan(markup.indexOf('data-testid="workflow-plan"'));
    expect(markup.indexOf('data-testid="workflow-plan"')).toBeLessThan(markup.indexOf('id="workflow-start"'));
  });

  test("after Start run the page says the run started before any JSON", async () => {
    commitWorkflowMock.mockImplementation(async () => ({
      execution_id: "wf-1", durable_job_id: "job-1", existing_run: false,
    }));
    changeField(renderRunElement(), "workflow-name", "media-review");
    await submitPlan(renderRunElement());
    await findButton(renderRunElement(), "Start run").props.onClick();

    const markup = renderRunMarkup(() => {});
    expect(markup).toContain(">Run started</h3>");
    expect(markup).toContain("<dt>Job id</dt><dd><code>job-1</code></dd>");
    expect(markup).toContain(">Follow it in Jobs</a>");
    expect(markup.indexOf(">Run started</h3>"))
      .toBeLessThan(markup.indexOf('data-testid="workflow-commit-result"'));
    expect(markup).not.toContain("Commit result");
  });

  test("one plan starts one run: Start run is disabled once the start has answered", async () => {
    changeField(renderRunElement(), "workflow-name", "media-review");
    await submitPlan(renderRunElement());
    await findButton(renderRunElement(), "Start run").props.onClick();

    const start = findField(renderRunElement(), "workflow-start");
    expect(start.props.disabled).toBe(true);
    expect(renderRunMarkup()).toContain(
      "This plan has been started. Request a new plan to start another run.",
    );
    await start.props.onClick();
    expect(commitWorkflowMock).toHaveBeenCalledTimes(1);

    // A new plan is a new question: it can be started again.
    await submitPlan(renderRunElement());
    expect(findField(renderRunElement(), "workflow-start").props.disabled).toBe(false);
  });

  test("a start that failed can be tried again with the same plan", async () => {
    commitWorkflowMock.mockImplementationOnce(async () => { throw new Error("503 try later"); });
    changeField(renderRunElement(), "workflow-name", "media-review");
    await submitPlan(renderRunElement());
    await findButton(renderRunElement(), "Start run").props.onClick();

    expect(renderRunMarkup()).toContain("Request error: 503 try later");
    expect(findField(renderRunElement(), "workflow-start").props.disabled).toBe(false);
  });
});
