// @ts-expect-error -- the production tsconfig does not include Bun's test types.
import { beforeEach, describe, expect, mock, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { plainRouterLinks } from "../test-support/routerLinks";
import { plainShell } from "../test-support/plainShell";

declare const require: (id: string) => any;

const react = require("react") as typeof import("react");
const hookState: unknown[] = [];
let hookCursor = 0;

function useState<T>(initial: T | (() => T)) {
  const index = hookCursor++;
  if (!(index in hookState)) {
    hookState[index] = typeof initial === "function" ? (initial as () => T)() : initial;
  }
  const setState = (next: T | ((previous: T) => T)) => {
    hookState[index] = typeof next === "function"
      ? (next as (previous: T) => T)(hookState[index] as T)
      : next;
  };
  return [hookState[index] as T, setState] as const;
}

function useEffect(effect: () => void, deps?: readonly unknown[]) {
  const index = hookCursor++;
  const previous = hookState[index] as readonly unknown[] | undefined;
  const changed = !previous || !deps || deps.some((value, i) => !Object.is(value, previous[i]));
  if (changed) {
    hookState[index] = deps ?? [];
    effect();
  }
}

mock.module("react", () => ({ ...react, useState, useEffect }));
mock.module("react-router-dom", () => plainRouterLinks(react.createElement));
mock.module("../components/Shell", () => plainShell(react.createElement));

const gatewayFetchMock = mock(async (_path: string, _init?: RequestInit): Promise<Response> =>
  new Response(JSON.stringify({ jobs: [] }), {
    status: 200,
    headers: { "content-type": "application/json" },
  }));
mock.module("../companion/gateway", () => ({ gatewayFetch: gatewayFetchMock }));

Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: { getItem: () => null },
});

const { Jobs, JobDetail } = await import("./Jobs");
const { formatTime, HttpFailure } = await import("../companion/format");

interface TestElement {
  type: unknown;
  props: Record<string, any>;
}

/** Every host element of the page as rendered now, with its handlers. */
function elements(value: unknown): TestElement[] {
  if (!react.isValidElement(value)) return [];
  const element = value as unknown as TestElement;
  if (typeof element.type === "function") {
    return elements((element.type as (props: unknown) => unknown)(element.props));
  }
  const children = react.Children.toArray(element.props.children);
  return [element, ...children.flatMap(elements)];
}

function pageButton(match: (props: Record<string, any>) => boolean): TestElement {
  hookCursor = 0;
  const found = elements(react.createElement(Jobs))
    .find(({ type, props }) => type === "button" && match(props));
  if (!found) throw new Error("no such button");
  return found;
}

function renderNow(): string {
  hookCursor = 0;
  return renderToStaticMarkup(react.createElement(Jobs));
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function responseWithJobs(jobs: unknown[]): Response {
  return new Response(JSON.stringify({ jobs, total: jobs.length }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

async function renderJobs(): Promise<string> {
  hookCursor = 0;
  const loading = renderToStaticMarkup(react.createElement(Jobs));
  expect(loading).toContain("Loading jobs");
  await new Promise((resolve) => setTimeout(resolve, 0));
  hookCursor = 0;
  return renderToStaticMarkup(react.createElement(Jobs));
}

function rowFor(markup: string, jobId: string): string {
  const row = markup.split("<tr").find((part) => part.includes(jobId));
  if (!row) throw new Error(`Missing row for ${jobId}`);
  return row;
}

function cells(row: string): string[] {
  return Array.from(row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g), (match) =>
    match[1].replace(/<[^>]*>/g, ""));
}

beforeEach(() => {
  hookState.length = 0;
  hookCursor = 0;
  gatewayFetchMock.mockClear();
});

describe("Jobs durable-job lineage", () => {
  test("renders the parent and fan-out child identifiers from the server row", async () => {
    gatewayFetchMock.mockImplementation(async () => responseWithJobs([{
      job_id: "job-parent",
      job_type: "workflow",
      status: "running",
      project_id: "project-alpha",
      user_id: "user-alpha",
      venue: "venue-alpha",
      created_at: "2026-01-02T03:04:05Z",
      parent_job_id: "parent-job-001",
      fan_out_child_job_ids: ["child-job-002", "child-job-003"],
    }]));

    const markup = await renderJobs();

    expect(gatewayFetchMock).toHaveBeenCalledTimes(1);
    expect(gatewayFetchMock.mock.calls[0][0]).toBe("/gw/jobs?limit=100");
    expect(markup).toContain("<th>Parent</th><th>Children</th>");
    expect(cells(rowFor(markup, "job-parent"))).toEqual([
      "▸ job-parent",
      "workflow",
      "▶running",
      "project-alpha",
      "venue-alpha",
      formatTime("2026-01-02T03:04:05Z"),
      "parent-job-001",
      "child-job-002, child-job-003",
    ]);
  });

  test("keeps lineage cells blank when parent or children are null or absent", async () => {
    gatewayFetchMock.mockImplementation(async () => responseWithJobs([
      {
        job_id: "job-null-lineage",
        job_type: "ingest",
        status: "completed",
        project_id: "project-beta",
        venue: "venue-beta",
        created_at: "2026-02-03T04:05:06Z",
        parent_job_id: null,
        fan_out_child_job_ids: null,
      },
      {
        job_id: "job-no-lineage",
        job_type: "analysis",
        status: "queued",
        project_id: null,
        venue: null,
        created_at: null,
      },
    ]));

    const markup = await renderJobs();

    expect(cells(rowFor(markup, "job-null-lineage"))).toEqual([
      "▸ job-null-lineage",
      "ingest",
      "✓finished",
      "project-beta",
      "venue-beta",
      formatTime("2026-02-03T04:05:06Z"),
      "",
      "",
    ]);
    expect(cells(rowFor(markup, "job-no-lineage"))).toEqual([
      "▸ job-no-lineage",
      "analysis",
      "○queued",
      "",
      "",
      "",
      "",
      "",
    ]);
  });

  test("an empty list says where a job is started, with the link", async () => {
    gatewayFetchMock.mockImplementation(async () => responseWithJobs([]));

    const markup = await renderJobs();

    expect(markup).toContain("No jobs yet. Start one from");
    expect(markup).toMatch(/<a href="\/media"[^>]*>Workflows<\/a>/);
    expect(markup).not.toContain("No durable jobs returned for this caller");
  });

  test("the page is named as in the menu, says what it lists, and its table has room", async () => {
    gatewayFetchMock.mockImplementation(async () => responseWithJobs([
      { job_id: "job-a", job_type: "workflow_step", status: "cancelled", created_at: "2026-12-30T03:04:05Z" },
      { job_id: "job-b", job_type: "source_import", status: "all_complete" },
    ]));

    const markup = await renderJobs();

    expect(markup).toContain("<h1");
    expect(markup).toMatch(/<h1[^>]*>Jobs<\/h1>/);
    expect(markup).not.toContain("Jobs (durable)");
    expect(markup).toContain("Work the platform is running or has run for you.");
    expect(markup).toContain('<div class="r4-table-wrap"><table class="r4-table">');
    expect(markup).toContain("<th>Site</th>");
    expect(cells(rowFor(markup, "job-a")).slice(1, 3)).toEqual(["workflow step", "■stopped"]);
    expect(cells(rowFor(markup, "job-b")).slice(1, 3)).toEqual(["data import", "✓finished"]);
    // The date names its zone; the same moment in UTC is in the tooltip.
    expect(cells(rowFor(markup, "job-a"))[5]).toMatch(/^2026-12-30 \d\d:\d\d \S+$/);
    expect(markup).toContain('dateTime="2026-12-30T03:04:05.000Z"');
  });

  test("a failed load says why in one sentence, without the route, and Retry asks again", async () => {
    gatewayFetchMock.mockImplementationOnce(async () => new Response(
      "<html><head><title>502 Bad Gateway</title></head><body>nginx</body></html>", { status: 502 },
    ));
    hookCursor = 0;
    renderToStaticMarkup(react.createElement(Jobs));
    await settle();
    const failed = renderNow();

    expect(failed).toContain('role="alert"');
    expect(failed).toContain("<p>The jobs could not be loaded: the server is unreachable (502).</p>");
    expect(failed).not.toContain("Failed to load jobs");
    expect(failed).not.toContain("&lt;html");
    expect(failed).not.toContain("/gw/jobs");
    expect(failed).not.toContain("<details");
    expect(failed).not.toContain("Loading jobs");

    gatewayFetchMock.mockImplementation(async () => responseWithJobs([
      { job_id: "job-after-retry", job_type: "workflow", status: "running" },
    ]));
    pageButton((props) => props.children === "Retry").props.onClick();
    renderNow(); // the hook harness applies the reload effect after this render
    // Asked again: the failure and its button stay until the answer is here.
    const asking = renderNow();
    expect(asking).toContain("<p>The jobs could not be loaded: the server is unreachable (502).</p>");
    expect(asking).toContain('aria-disabled="true">Retrying…</button>');
    expect(asking).not.toContain("Loading jobs");
    await settle();
    const markup = renderNow();
    expect(gatewayFetchMock).toHaveBeenCalledTimes(2);
    expect(markup).toContain("job-after-retry");
    expect(markup).not.toContain("could not be loaded");
  });

  test("a job opens to its details: the run it belongs to, with the link to its outputs and logs", async () => {
    gatewayFetchMock.mockImplementation(async (path: string) => {
      if (path === "/gw/jobs/job-history-1") {
        return new Response(JSON.stringify({
          job_id: "job-history-1", job_type: "workflow", status: "failed",
          spec: { execution_id: "wf-history-1" },
          attempts: [{
            attempt_id: "att-1", attempt_no: 1, status: "failed",
            started_at: "2026-12-30T03:04:05Z", ended_at: "2026-12-30T03:09:05Z",
            exit_reason: "step align exited with code 2",
          }],
        }), { status: 200 });
      }
      return responseWithJobs([{
        job_id: "job-history-1", job_type: "workflow", status: "failed", venue: "site-a",
        created_at: "2026-12-30T03:04:05Z", updated_at: "2026-12-30T03:09:05Z",
        spec: { execution_id: "wf-history-1" },
      }]);
    });

    const closed = await renderJobs();
    expect(closed).toMatch(/<button[^>]*aria-expanded="false"[^>]*aria-label="Show details of job job-history-1"/);
    expect(closed).not.toContain("Outputs and logs");

    pageButton((props) => props["aria-label"] === "Show details of job job-history-1").props.onClick();
    const opening = renderNow();
    expect(opening).toMatch(/<button[^>]*aria-expanded="true"[^>]*aria-label="Hide details of job job-history-1"/);
    expect(opening).toContain("Loading attempts");
    // The link is there before the attempts arrive: it comes from the list's row.
    expect(opening).toMatch(/Run <code>wf-history-1<\/code>/);
    expect(opening).toMatch(/<a href="\/media\?execution=wf-history-1"[^>]*>Outputs and logs<\/a>/);
    await settle();
    const open = renderNow();
    expect(gatewayFetchMock.mock.calls.map((call: unknown[]) => call[0])).toEqual([
      "/gw/jobs?limit=100", "/gw/jobs/job-history-1",
    ]);
    expect(open).toContain("step align exited with code 2");
    expect(open).not.toContain("Loading attempts");

    pageButton((props) => props["aria-label"] === "Hide details of job job-history-1").props.onClick();
    expect(renderNow()).not.toContain("Outputs and logs");
  });
});

describe("Job details", () => {
  async function renderDetail(job: Record<string, unknown>): Promise<string> {
    const element = react.createElement(JobDetail, { job: job as never });
    hookCursor = 0;
    expect(renderToStaticMarkup(element)).toContain("Loading attempts");
    await settle();
    hookCursor = 0;
    return renderToStaticMarkup(element);
  }

  test("a job without a workflow run says so, and advises nothing this console lacks", async () => {
    gatewayFetchMock.mockImplementation(async () => new Response(JSON.stringify({
      job_id: "job-import-07", job_type: "source_import", status: "cancelled", spec: {}, attempts: [],
    }), { status: 200 }));

    const markup = await renderDetail({
      job_id: "job-import-07", job_type: "source_import", status: "cancelled", spec: {},
    });

    expect(markup).toContain("This job has no workflow run; logs are not available in this console.");
    expect(markup).not.toContain("/media?execution=");
    expect(markup).toContain("No attempt has started yet.");
    expect(markup).toContain("data import");
  });

  test("the run named only by the server's detail is linked too", async () => {
    gatewayFetchMock.mockImplementation(async () => new Response(JSON.stringify({
      job_id: "job-x", job_type: "workflow", status: "running",
      spec: { execution_id: "wf id/1" }, attempts: [],
    }), { status: 200 }));

    const markup = await renderDetail({ job_id: "job-x", job_type: "workflow", status: "running" });

    expect(markup).toContain('href="/media?execution=wf%20id%2F1"');
  });

  test("attempts that cannot be loaded are a failure, not an empty list; the run link stays", async () => {
    gatewayFetchMock.mockImplementation(async () => {
      throw new HttpFailure("/gw/jobs/job-y answered 404", 404);
    });

    const markup = await renderDetail({
      job_id: "job-y", job_type: "workflow", status: "completed", spec: { execution_id: "wf-y" },
    });

    expect(markup).toContain("The attempts of this job could not be loaded: not found (404).");
    expect(markup).toMatch(/<button[^>]*>Retry<\/button>/);
    expect(markup).not.toContain("No attempt has started yet.");
    expect(markup).toContain('href="/media?execution=wf-y"');
  });

  test("a run that could not be read is unknown, not absent: the page says where runs are", async () => {
    gatewayFetchMock.mockImplementation(async () => new Response("{}", { status: 502 }));
    const job = { job_id: "job-z", job_type: "workflow_run", status: "failed" };
    const element = react.createElement(JobDetail, { job: job as never });
    hookCursor = 0;
    const asking = renderToStaticMarkup(element);
    expect(asking).toContain("Looking for the run of this job");
    expect(asking).not.toContain("has no workflow run");

    const markup = await renderDetail(job);

    expect(markup).toContain("Whether this job belongs to a workflow run could not be read.");
    expect(markup).toMatch(/<a href="\/media"[^>]*>Workflows<\/a>, each with its job\./);
    expect(markup).not.toContain("has no workflow run");
    expect(markup).not.toContain("Looking for the run");
  });
});
