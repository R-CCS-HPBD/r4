/** lib/route.ts (task ux-w2-01): deep links of plan section 5. */

import { describe, expect, test } from "vitest";

import { appBase, parseRoute, routePath, routeSid, sameRoute } from "../../src/lib/route";
import type { Route } from "../../src/types";

const NEXT = "/app/next/";

describe("route", () => {
  test.each([
    ["/app/next/", "/app/next/"],
    ["/app/next", "/app/next/"],
    ["app/", "/app/"],
    ["", "/"],
    ["./", "/"],
    ["/", "/"],
    ["/app/", "/app/"],
  ])("appBase(%j) is %j", (raw, base) => {
    expect(appBase(raw)).toBe(base);
  });

  test("home is the base, with or without its trailing slash", () => {
    expect(parseRoute("/app/next/", NEXT)).toEqual({ page: "home" });
    expect(parseRoute("/app/next", NEXT)).toEqual({ page: "home" });
    expect(parseRoute("/", "/")).toEqual({ page: "home" });
  });

  test("a session and a task deep link", () => {
    expect(parseRoute("/app/next/s/abc", NEXT)).toEqual({ page: "session", sid: "abc" });
    expect(parseRoute("/app/next/s/abc/t/t-1", NEXT)).toEqual({ page: "task", sid: "abc", taskId: "t-1" });
  });

  test("the same links under the r4 web base", () => {
    expect(parseRoute("/app/s/abc", "/app/")).toEqual({ page: "session", sid: "abc" });
    expect(parseRoute("/app/s/abc/t/x", "/app/")).toEqual({ page: "task", sid: "abc", taskId: "x" });
    expect(parseRoute("/app/models", "/app/")).toEqual({ page: "models" });
    expect(parseRoute("/app/workflows/run%2F1", "/app/")).toEqual({ page: "workflow", executionId: "run/1" });
  });

  test("model, workflow library and workflow execution deep links", () => {
    expect(parseRoute("/app/next/models", NEXT)).toEqual({ page: "models" });
    expect(parseRoute("/app/next/workflows", NEXT)).toEqual({ page: "workflows" });
    expect(parseRoute("/app/next/workflows/wf-123", NEXT)).toEqual({ page: "workflow", executionId: "wf-123" });
    expect(parseRoute("/app/next/workflows/a%2Fb", NEXT)).toEqual({ page: "workflow", executionId: "a/b" });
  });

  test("a trailing or doubled slash changes nothing", () => {
    expect(parseRoute("/app/next/s/abc/", NEXT)).toEqual({ page: "session", sid: "abc" });
    expect(parseRoute("/app/next//s//abc", NEXT)).toEqual({ page: "session", sid: "abc" });
  });

  test("a query or a hash is ignored", () => {
    expect(parseRoute("/app/next/s/abc?x=1", NEXT)).toEqual({ page: "session", sid: "abc" });
    expect(parseRoute("/app/next/s/abc/t/t1#top", NEXT)).toEqual({ page: "task", sid: "abc", taskId: "t1" });
  });

  test("ids are decoded", () => {
    expect(parseRoute("/app/next/s/a%2Fb/t/%E3%81%82", NEXT)).toEqual({ page: "task", sid: "a/b", taskId: "あ" });
  });

  test.each([
    "/elsewhere/s/abc",
    "/app/nextx/s/abc",
    "/app/next/s",
    "/app/next/s/abc/t",
    "/app/next/s/abc/x/y",
    "/app/next/x/abc",
    "/app/next/s/abc/t/t1/more",
    "/app/next/s/%",
    "/app/next/s/%E0%A4%A",
    "/app/next/s/%20%20",
    "/app/next/s/a%0Ab",
    "/app/next/s/a/t/%09",
    "/app/next/models/unknown",
    "/app/next/workflows/a/b",
    "/app/next/workflows/%20%20",
    "/app/next/workflows/%E0%A4%A",
    "/elsewhere/models",
  ])("%s is missing", (path) => {
    expect(parseRoute(path, NEXT)).toEqual({ page: "missing", path });
  });

  test("routePath builds the deep links with encoded ids", () => {
    expect(routePath({ page: "home" }, NEXT)).toBe("/app/next/");
    expect(routePath({ page: "session", sid: "abc" }, NEXT)).toBe("/app/next/s/abc");
    expect(routePath({ page: "task", sid: "a/b", taskId: "t 1" }, NEXT)).toBe("/app/next/s/a%2Fb/t/t%201");
    expect(routePath({ page: "models" }, NEXT)).toBe("/app/next/models");
    expect(routePath({ page: "workflows" }, NEXT)).toBe("/app/next/workflows");
    expect(routePath({ page: "workflow", executionId: "wf/a 1" }, NEXT)).toBe("/app/next/workflows/wf%2Fa%201");
    expect(routePath({ page: "media" }, NEXT)).toBe("/app/next/media");
    expect(routePath({ page: "media", executionId: "wf/a 1" }, NEXT)).toBe("/app/next/media/run/wf%2Fa%201");
    expect(routePath({ page: "missing", path: "/x" }, NEXT)).toBe("/app/next/");
    expect(routePath({ page: "session", sid: "abc" }, "/")).toBe("/s/abc");
  });

  const roundTrips: Route[] = [
    { page: "home" },
    { page: "session", sid: "abc" },
    { page: "session", sid: "with space/and?query#hash" },
    { page: "task", sid: "s-1", taskId: "あ%" },
    { page: "models" },
    { page: "workflows" },
    { page: "workflow", executionId: "wf/a ?#" },
    { page: "media" },
    { page: "media", executionId: "wf/a ?#" },
  ];
  test.each(roundTrips)("parseRoute(routePath(r)) is r: %j", (route) => {
    expect(parseRoute(routePath(route, NEXT), NEXT)).toEqual(route);
    expect(parseRoute(routePath(route, "/app/"), "/app/")).toEqual(route);
  });

  test("media/run/<id> is one run's outputs; other paths under media are missing", () => {
    expect(parseRoute("/app/next/media/run/wf-1", NEXT)).toEqual({ page: "media", executionId: "wf-1" });
    for (const path of ["/app/next/media/review", "/app/next/media/run", "/app/next/media/run/%20", "/app/next/media/run/a/b"]) {
      expect(parseRoute(path, NEXT)).toEqual({ page: "missing", path });
    }
    expect(sameRoute({ page: "media" }, { page: "media", executionId: "wf-1" })).toBe(false);
    expect(sameRoute({ page: "media", executionId: "wf-1" }, { page: "media", executionId: "wf-1" })).toBe(true);
  });

  test("sameRoute compares page and ids", () => {
    expect(sameRoute({ page: "home" }, { page: "home" })).toBe(true);
    expect(sameRoute({ page: "session", sid: "a" }, { page: "session", sid: "a" })).toBe(true);
    expect(sameRoute({ page: "session", sid: "a" }, { page: "session", sid: "b" })).toBe(false);
    expect(sameRoute({ page: "session", sid: "a" }, { page: "task", sid: "a", taskId: "t" })).toBe(false);
    expect(sameRoute({ page: "task", sid: "a", taskId: "t" }, { page: "task", sid: "a", taskId: "t" })).toBe(true);
    expect(sameRoute({ page: "task", sid: "a", taskId: "t" }, { page: "task", sid: "a", taskId: "u" })).toBe(false);
    expect(sameRoute({ page: "missing", path: "/x" }, { page: "missing", path: "/x" })).toBe(true);
    expect(sameRoute({ page: "missing", path: "/x" }, { page: "missing", path: "/y" })).toBe(false);
    expect(sameRoute({ page: "home" }, { page: "missing", path: "/x" })).toBe(false);
    expect(sameRoute({ page: "models" }, { page: "models" })).toBe(true);
    expect(sameRoute({ page: "models" }, { page: "workflows" })).toBe(false);
    expect(sameRoute({ page: "workflows" }, { page: "workflows" })).toBe(true);
    expect(sameRoute({ page: "workflow", executionId: "a" }, { page: "workflow", executionId: "a" })).toBe(true);
    expect(sameRoute({ page: "workflow", executionId: "a" }, { page: "workflow", executionId: "b" })).toBe(false);
    expect(sameRoute({ page: "workflow", executionId: "a" }, { page: "workflows" })).toBe(false);
  });

  test("routeSid", () => {
    expect(routeSid({ page: "home" })).toBeUndefined();
    expect(routeSid({ page: "missing", path: "/x" })).toBeUndefined();
    expect(routeSid({ page: "session", sid: "a" })).toBe("a");
    expect(routeSid({ page: "task", sid: "b", taskId: "t" })).toBe("b");
    expect(routeSid({ page: "models" })).toBeUndefined();
    expect(routeSid({ page: "workflows" })).toBeUndefined();
    expect(routeSid({ page: "workflow", executionId: "wf-1" })).toBeUndefined();
  });
});
