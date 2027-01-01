// @ts-expect-error -- the production tsconfig does not include Bun's test types.
import { beforeEach, describe, expect, mock, test } from "bun:test";
import {
  fetchRecentExecutions,
  RECENT_EXECUTIONS_PAGE_LIMIT,
  type RecentExecution,
} from "./mediaOutputs";
import type { ReactNode } from "react";
import { plainRouterLinks } from "../test-support/routerLinks";

const gatewayFetchMock = mock(async (_path: string) => jsonResponse({}));
mock.module("./gateway", () => ({ gatewayFetch: gatewayFetchMock }));

declare const require: (id: string) => any;

const react = require("react") as typeof import("react");
const { renderToStaticMarkup } = require("react-dom/server") as typeof import("react-dom/server");

// Exercise Media's real click handlers without adding a DOM test dependency.
let hookState: unknown[] = [];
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

function useRef<T>(initial: T) {
  const index = hookCursor++;
  hookState[index] ??= { current: initial };
  return hookState[index] as { current: T };
}

function useEffect(effect: () => void | (() => void), deps: unknown[]) {
  const index = hookCursor++;
  const previous = hookState[index] as { deps: unknown[] } | undefined;
  if (previous && deps.every((dep, i) => Object.is(dep, previous.deps[i]))) return;
  const cleanup = effect();
  hookState[index] = { deps, cleanup };
}

function resetHooks() {
  hookState = [];
  hookCursor = 0;
}

// Load dependencies with the real React runtime before installing the harness.
require("../views/Media.tsx?pagination-dependencies");
mock.module("react", () => ({ ...react, useEffect, useRef, useState }));
mock.module("react-router-dom", () => plainRouterLinks(react.createElement));
const { Media, appendRecentExecutionPage } = require("../views/Media.tsx?pagination-test") as typeof import("../views/Media");

type TestElement = { type: any; props: Record<string, any> };

function findElement(value: unknown, predicate: (element: TestElement) => boolean): TestElement | null {
  if (!react.isValidElement(value)) return null;
  const element = value as unknown as TestElement;
  if (predicate(element)) return element;
  if (element.type?.name === "OlderExecutionsControl") {
    const nested = findElement(element.type(element.props), predicate);
    if (nested) return nested;
  }
  for (const child of react.Children.toArray(element.props.children as ReactNode)) {
    const found = findElement(child, predicate);
    if (found) return found;
  }
  return null;
}

function requiredElement(value: unknown, predicate: (element: TestElement) => boolean): TestElement {
  const element = findElement(value, predicate);
  if (!element) throw new Error("Expected media test element");
  return element;
}

function requiredComponent(value: unknown, name: string): TestElement {
  return requiredElement(value, (element) =>
    typeof element.type === "function" && element.type.name === name);
}

function renderComponent(element: TestElement): unknown {
  return (element.type as (props: Record<string, unknown>) => unknown)(element.props);
}

function renderMedia() {
  hookCursor = 0;
  return Media();
}

function renderRecentPicker(tree: unknown): unknown {
  return renderComponent(requiredComponent(tree, "RecentExecutionPicker"));
}

function outputPane(tree: unknown): TestElement {
  const outputState = renderComponent(requiredComponent(tree, "OutputState"));
  return requiredComponent(outputState, "OutputsPane");
}

function outputManifest(tree: unknown) {
  return outputPane(tree).props.manifest as import("./mediaOutputs").ExecutionOutputsManifest;
}

function outputMarkup(tree: unknown): string {
  return renderToStaticMarkup(renderComponent(outputPane(tree)) as ReactNode);
}

async function flushRequests() {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

function execution(executionId: string): RecentExecution {
  return { execution_id: executionId, status: "succeeded" };
}

beforeEach(() => {
  resetHooks();
  gatewayFetchMock.mockClear();
  gatewayFetchMock.mockImplementation(async () => jsonResponse({
    status: "ok", count: 0, executions: [], next_cursor: null,
  }));
});

describe("bounded workflow execution pages", () => {
  test("sends the cursor and bounded limit and retains next_cursor", async () => {
    const executions = [execution("older-1")];
    gatewayFetchMock.mockResolvedValue(jsonResponse({
      status: "ok",
      count: 1,
      executions,
      next_cursor: "next opaque cursor",
    }));

    await expect(fetchRecentExecutions({ limit: 25, cursor: "older cursor" })).resolves.toEqual({
      executions,
      nextCursor: "next opaque cursor",
    });
    expect(gatewayFetchMock).toHaveBeenCalledWith(
      "/gw/workflows/executions?limit=25&cursor=older+cursor",
    );
  });

  test("Load older appends unique runs and preserves the selected manifest and review URL", async () => {
    const firstPath = `/gw/workflows/executions?limit=${RECENT_EXECUTIONS_PAGE_LIMIT}`;
    const olderPath = `${firstPath}&cursor=cursor-1`;
    gatewayFetchMock.mockImplementation(async (path: string) => {
      if (path === firstPath) return jsonResponse({
        status: "ok", count: 2,
        executions: [execution("new-1"), execution("new-2")], next_cursor: "cursor-1",
      });
      if (path === olderPath) return jsonResponse({
        status: "ok", count: 2,
        executions: [execution("new-2"), execution("old-1")], next_cursor: null,
      });
      if (path === "/gw/workflows/executions/new-1/outputs") return jsonResponse({
        status: "ok", execution_id: "new-1", execution_status: "succeeded",
        outputs_source: "run_record",
        outputs: [{
          step: "encode", bucket: "project-output", key: "runs/new-1/movie.mov",
          playback_candidates: [{ bucket: "project-output", key: "runs/new-1/movie.mov" }],
        }],
      });
      throw new Error(`Unexpected gateway path: ${path}`);
    });

    let tree = renderMedia();
    await flushRequests();
    tree = renderMedia();
    let picker = renderRecentPicker(tree);
    await requiredElement(picker, (element) =>
      element.props["aria-label"] === "Review recent run new-1").props.onClick();
    await flushRequests();
    tree = renderMedia();

    const selectedManifest = outputManifest(tree);
    const selectedMarkup = outputMarkup(tree);
    expect(selectedManifest.execution_id).toBe("new-1");
    expect(selectedMarkup).toContain(
      "/media/review?bucket=project-output&amp;key=runs%2Fnew-1%2Fmovie.mov&amp;execution_id=new-1",
    );

    picker = renderRecentPicker(tree);
    await requiredElement(picker, (element) =>
      element.type === "button" && element.props.children === "Load older").props.onClick();
    await flushRequests();
    tree = renderMedia();

    expect(gatewayFetchMock).toHaveBeenCalledWith(olderPath);
    expect(outputManifest(tree)).toBe(selectedManifest);
    expect(outputMarkup(tree)).toBe(selectedMarkup);
    picker = renderRecentPicker(tree);
    const pickerMarkup = renderToStaticMarkup(picker as ReactNode);
    expect(pickerMarkup.match(/Review recent run new-2/g)).toHaveLength(1);
    expect(pickerMarkup).toContain("Review recent run old-1");
    expect(findElement(picker, (element) =>
      element.type === "button" && element.props.children === "Load older")).toBeNull();
  });

  test("reports an empty older page and clears a terminal cursor", () => {
    const current = { executions: [execution("new-1")], nextCursor: "cursor-1", error: "" };
    const state = appendRecentExecutionPage(current, { executions: [], nextCursor: null }, true);
    expect(state.executions).toEqual(current.executions);
    expect(state.nextCursor).toBeNull();
    expect(state.error).toContain("older page is empty");
  });

  test("retains a null cursor for a terminal page and accepts an empty page", async () => {
    gatewayFetchMock.mockResolvedValue(jsonResponse({
      status: "ok", count: 0, executions: [], next_cursor: null,
    }));
    await expect(fetchRecentExecutions({ limit: RECENT_EXECUTIONS_PAGE_LIMIT })).resolves.toEqual({
      executions: [],
      nextCursor: null,
    });
    expect(gatewayFetchMock).toHaveBeenCalledWith(
      `/gw/workflows/executions?limit=${RECENT_EXECUTIONS_PAGE_LIMIT}`,
    );
  });

  test("rejects malformed pages instead of inventing executions", async () => {
    gatewayFetchMock.mockResolvedValue(jsonResponse({
      status: "ok", executions: [{ execution_id: 42 }], next_cursor: null,
    }));
    await expect(fetchRecentExecutions({ limit: 50 })).rejects.toThrow(
      "Malformed workflow execution list:",
    );
    expect(gatewayFetchMock).toHaveBeenCalledTimes(1);
  });
});
