// @ts-expect-error -- the production tsconfig does not include Bun's test types.
import { beforeAll, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { Load } from "../components/useLoad";

/**
 * Endpoints, Models, Assets and Graph: what each page says it is, and its
 * four displays (not here yet, failed, empty, rows).
 */

Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: { getItem: () => null, setItem: () => undefined },
});
Object.defineProperty(globalThis, "window", {
  configurable: true,
  value: { location: { search: "" } },
});

type Views = {
  endpoints: typeof import("./Endpoints");
  models: typeof import("./Models");
  assets: typeof import("./Assets");
  graph: typeof import("./Graph");
};
let views: Views;

beforeAll(async () => {
  views = {
    endpoints: await import("./Endpoints"),
    models: await import("./Models"),
    assets: await import("./Assets"),
    graph: await import("./Graph"),
  };
});

function load<T>(part: Partial<Load<T>>): Load<T> {
  return { data: null, failure: null, retry: () => {}, retrying: false, ...part };
}

const FAILED = { sentence: "It could not be loaded: the server is unreachable (502).", detail: "" };

function headers(markup: string): string[] {
  return Array.from(markup.matchAll(/<th>([^<]*)<\/th>/g), (match) => match[1]);
}

describe("page titles and purpose", () => {
  test("each title is the menu's word, followed by what the page lists", () => {
    const pages: Array<[string, () => React.ReactNode, string]> = [
      ["Endpoints", views.endpoints.Endpoints, "Models being served for your projects."],
      ["Models", views.models.Models, "Models your projects can use, and how each one reached you."],
      ["Assets", views.assets.Assets, "Workflows, models and data registered for your projects."],
      ["Graph", views.graph.Graph, "What your project knows: findings, data and methods, and how they connect."],
    ];
    for (const [title, Page, purpose] of pages) {
      const markup = renderToStaticMarkup(<Page />);
      expect(markup).toMatch(new RegExp(`<h1[^>]*>${title}</h1>`));
      expect(markup).toContain(`<p class="r4-purpose">${purpose}</p>`);
    }
    const assets = renderToStaticMarkup(<views.assets.Assets />);
    expect(assets).not.toContain("snapshot");
    expect(renderToStaticMarkup(<views.endpoints.Endpoints />)).not.toContain("(live)");
  });
});

describe("Endpoints", () => {
  test("not here yet, failed and empty are three displays", () => {
    const Body = views.endpoints.EndpointsBody;
    expect(renderToStaticMarkup(<Body load={load({})} />)).toBe('<p role="status">Loading endpoints…</p>');
    const failed = renderToStaticMarkup(<Body load={load({ failure: FAILED })} />);
    expect(failed).toContain('role="alert"');
    expect(failed).toContain(">Retry</button>");
    const empty = renderToStaticMarkup(<Body load={load({ data: [] })} />);
    expect(empty).toBe(
      "<p>No model is being served. Endpoints appear when a workflow or a session starts one.</p>",
    );
    expect(empty).not.toContain("access denied");
  });

  test("rows carry one status word, a zoned date, and cells with room", () => {
    const Body = views.endpoints.EndpointsBody;
    const markup = renderToStaticMarkup(<Body load={load({ data: [
      { job_id: "ep-1", project_id: "p", model: "m-large", host: "10.0.0.1", port: 8000,
        status: "provisioning", ready_at: "2026-12-30T01:10:00Z" },
      { job_id: "ep-2", project_id: "p", model: "m-small", host: "10.0.0.2", port: 8001, status: "expired" },
    ] })} />);
    expect(markup).toContain('<div class="r4-table-wrap"><table class="r4-table">');
    expect(headers(markup)).toEqual(["Instance", "Backend job", "Model", "Status", "Address", "Ready since"]);
    expect(markup).toContain("</span>starting</span>");
    expect(markup).toContain("</span>stopped</span>");
    expect(markup).toContain('dateTime="2026-12-30T01:10:00.000Z"');
    expect(markup).not.toContain(">2026-12-30T01:10<");
  });
});

describe("Models", () => {
  test("the empty list advises nothing this console lacks; the failure is readable", () => {
    const Body = views.models.ModelsBody;
    const empty = renderToStaticMarkup(<Body load={load({ data: [] })} />);
    expect(empty).toContain("No models are available to this project. Ask your project administrator to register one.");
    expect(empty).not.toContain("r4 model stage");
    const failed = renderToStaticMarkup(<Body load={load({ failure: FAILED })} />);
    expect(failed).toContain('class="r4-load-error"');
    expect(failed).not.toContain("#b91c1c");
    expect(renderToStaticMarkup(<Body load={load({})} />)).toBe('<p role="status">Loading models…</p>');
    // Asked again: the failure and its button stay until the answer is here.
    const again = renderToStaticMarkup(<Body load={load({ failure: FAILED, retrying: true })} />);
    expect(again).toContain(FAILED.sentence);
    expect(again).toContain('aria-disabled="true">Retrying…</button>');
    expect(again).not.toContain("Loading models");
  });

  test("the column is Access, the status is the shared word, the table scrolls in its box", () => {
    const Body = views.models.ModelsBody;
    const markup = renderToStaticMarkup(<Body load={load({ data: [{
      model_id: "m1", name: "m-large", scope: "project", model_type: "llm", status: "staging",
      project_id: null, visibility_source: "grant",
    }] })} />);
    expect(headers(markup)).toEqual(["Name", "Scope", "Type", "Status", "Project", "Access"]);
    expect(markup).toContain("</span>starting</span>");
    expect(markup).toContain('<div class="r4-table-wrap"><table class="r4-table">');
    expect(markup).not.toContain("42rem");
    expect(markup).not.toContain("P10-C3");
  });
});

describe("Assets", () => {
  test("the id is shown whole, and the count is in words", () => {
    const id = "workflow:two_step_alignment_with_a_long_name@1.4.2";
    const markup = renderToStaticMarkup(<views.assets.AssetsTable rows={[
      { kind: "workflow", asset_id: id, status: "active", title: "Two-step alignment" },
      { kind: "model", asset_id: "m1", title: "M" },
    ]} />);
    expect(markup).toContain(`<td class="r4-id" title="${id}">${id}</td>`);
    expect(markup).not.toContain("…");
    expect(markup).toContain('<p class="r4-muted">2 items</p>');
    expect(markup).not.toContain("patches applied");
    expect(headers(markup)).toEqual(["Kind", "ID", "Status", "Scope", "Title"]);
    expect(renderToStaticMarkup(<views.assets.AssetsTable rows={[{ kind: "model", asset_id: "m1" }]} />))
      .toContain("1 item<");
  });
});

describe("Graph without a graph", () => {
  test("a failed load is said once, in a sentence, with Retry", () => {
    const { GraphPlaceholder } = views.graph;
    const markup = renderToStaticMarkup(
      <GraphPlaceholder
        loadState={{ status: "error", failure: {
          sentence: "The knowledge graph could not be loaded: the server is unreachable (502).",
          detail: "",
        } }}
        projectId="default"
        onRetry={() => {}}
      />,
    );
    expect(markup).toBe(
      '<div role="alert" class="r4-load-error">'
      + "<p>The knowledge graph could not be loaded: the server is unreachable (502).</p>"
      + '<button type="button" class="r4-action">Retry</button></div>',
    );
  });

  test("asked again, the failure stays with a busy Retry; a first load says Loading", () => {
    const { GraphPlaceholder, retryState } = views.graph;
    const failed = { status: "error" as const, failure: {
      sentence: "The knowledge graph could not be loaded: the server is unreachable (502).", detail: "",
    } };
    const again = retryState(failed, true);
    expect(again).toEqual({ ...failed, retrying: true });
    const markup = renderToStaticMarkup(
      <GraphPlaceholder loadState={again} projectId="default" onRetry={() => {}} />,
    );
    expect(markup).toContain("The knowledge graph could not be loaded");
    expect(markup).toContain('aria-disabled="true">Retrying…</button>');
    // Another project, or the first load: nothing to keep.
    expect(retryState(failed, false)).toEqual({ status: "loading" });
    expect(retryState({ status: "ready" }, true)).toEqual({ status: "loading" });
  });

  test("loading and empty are their own displays", () => {
    const { GraphPlaceholder } = views.graph;
    const props = { projectId: "default", onRetry: () => {} };
    expect(renderToStaticMarkup(<GraphPlaceholder loadState={{ status: "loading" }} {...props} />))
      .toBe('<span role="status">Loading…</span>');
    expect(renderToStaticMarkup(<GraphPlaceholder loadState={{ status: "empty" }} {...props} />))
      .toContain("No knowledge in project “default” yet.");
  });
});
