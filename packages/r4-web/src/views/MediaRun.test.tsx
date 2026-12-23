// @ts-expect-error -- the production tsconfig does not include Bun's test types.
import { beforeEach, describe, expect, mock, test } from "bun:test";
import type {
  WorkflowCommitResult,
  WorkflowInput,
  WorkflowPlan,
} from "../companion/workflowRuns";
import type { WorkflowSelection } from "../companion/workflowDefinition";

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
mock.module("../companion/workflowRuns", () => ({
  planWorkflow: planWorkflowMock,
  commitWorkflow: commitWorkflowMock,
}));
mock.module("../companion/workflowDefinition", () => ({
  fetchWorkflowSelection: fetchWorkflowSelectionMock,
}));
mock.module("react", () => ({ useState, useRef }));
mock.module("react/jsx-runtime", () => ({ jsx, jsxs: jsx, Fragment }));
mock.module("react/jsx-dev-runtime", () => ({ jsxDEV: jsx, Fragment }));

const { Media, RunPane } = await import("./Media");

function resetHooks() {
  hookState = [];
  hookCursor = 0;
}

function renderRunElement(): TestElement {
  hookCursor = 0;
  return RunPane();
}

function renderRunMarkup(): string {
  return renderElement(renderRunElement());
}

function renderMedia(): string {
  resetHooks();
  return renderElement(jsx(Media, {}));
}

function findElement(value: unknown, predicate: (element: TestElement) => boolean): TestElement | null {
  if (!isElement(value)) return null;
  if (predicate(value)) return value;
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

beforeEach(() => {
  resetHooks();
  planWorkflowMock.mockClear();
  commitWorkflowMock.mockClear();
  planWorkflowMock.mockImplementation(async () => ({
    plan_id: "plan-1",
    steps: [{ id: "verify", status: "pending" }],
  }));
  commitWorkflowMock.mockImplementation(async () => ({ execution_id: "execution-1" }));
  fetchWorkflowSelectionMock.mockClear();
  fetchWorkflowSelectionMock.mockImplementation(async () => null);
});

describe("media Run pane", () => {
  test("keeps Outputs and project-bucket navigation alongside the Run controls", () => {
    const markup = renderMedia();

    expect(markup).toContain(">Run</h2>");
    expect(markup).toContain('id="workflow-name"');
    expect(markup).toContain('id="workflow-version"');
    expect(markup).toContain('id="workflow-parameters"');
    expect(markup).toContain(">Plan</button>");
    expect(markup).toContain(">Commit</button>");
    expect(markup).toContain("Workflow output review");
    expect(markup).toContain('id="execution-id"');
    expect(markup).toContain("Project bucket");
    expect(markup).toContain('id="project-bucket"');
    expect(markup).toContain('id="project-prefix"');
    expect(markup).toContain(">List level</button>");
    // The whole page and the pane alone use different hook slots: the page's
    // first slot is the shell's project, which the pane would read as its own.
    resetHooks();
    expect(findButton(renderRunElement(), "Commit").props.disabled).toBe(true);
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
    expect(findButton(tree, "Commit").props.disabled).toBe(true);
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
    const commit = findButton(tree, "Commit");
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
    expect(findButton(renderRunElement(), "Commit").props.disabled).toBe(true);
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
    expect(findButton(renderRunElement(), "Commit").props.disabled).toBe(true);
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
    expect(findButton(renderRunElement(), "Commit").props.disabled).toBe(true);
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

    await findButton(tree, "Load declaration").props.onClick();
    tree = renderRunElement();

    expect(fetchWorkflowSelectionMock).toHaveBeenCalledWith("media-review", "2.1.0");
    expect(renderRunMarkup()).toContain("Target parameter:");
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

    await findButton(renderRunElement(), "Commit").props.onClick();

    expect(commitWorkflowMock).toHaveBeenCalledWith("media-review", reviewedPlan);
    expect(renderRunMarkup()).toContain("execution-1");

    changeField(renderRunElement(), "workflow-selected-refs", "s3://media/changed.mp4");

    expect(renderRunMarkup()).not.toContain("selection-plan");
    expect(renderRunMarkup()).not.toContain("execution-1");
    expect(findButton(renderRunElement(), "Commit").props.disabled).toBe(true);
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

    await findButton(tree, "Load declaration").props.onClick();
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
    await findButton(tree, "Load declaration").props.onClick();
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
    await findButton(tree, "Load declaration").props.onClick();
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
    await findButton(tree, "Load declaration").props.onClick();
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
    await findButton(tree, "Load declaration").props.onClick();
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
    await findButton(tree, "Load declaration").props.onClick();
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
    expect(findButton(renderRunElement(), "Commit").props.disabled).toBe(false);

    const loading = findButton(renderRunElement(), "Load declaration").props.onClick();
    tree = renderRunElement();
    expect(findButton(tree, "Plan").props.disabled).toBe(true);
    expect(findButton(tree, "Commit").props.disabled).toBe(true);
    await submitPlan(tree);
    expect(planWorkflowMock).toHaveBeenCalledTimes(1);

    resolveDeclaration({ param: "videos" });
    await loading;

    expect(renderRunMarkup()).toContain("videos");
    expect(renderRunMarkup()).not.toContain("plan-1");
    expect(findButton(renderRunElement(), "Commit").props.disabled).toBe(true);
    expect(commitWorkflowMock).not.toHaveBeenCalled();
  });
});
