// ADR-115 D-10: the generic media deep link, without mounting React.
import assert from "node:assert/strict";
import { test } from "node:test";

import { parseRoute, routePath, routeSid, sameRoute } from "../../src/lib/route.ts";

const BASE = "/app/";

test("parseRoute recognizes media with an optional trailing slash", () => {
  assert.deepEqual(parseRoute(`${BASE}media`, BASE), { page: "media" });
  assert.deepEqual(parseRoute(`${BASE}media/`, BASE), { page: "media" });
  assert.deepEqual(parseRoute("/app/next/media", "/app/next/"), { page: "media" });
});

test("routePath generates the canonical media deep link", () => {
  assert.equal(routePath({ page: "media" }, BASE), `${BASE}media`);
  assert.deepEqual(parseRoute(routePath({ page: "media" }, BASE), BASE), { page: "media" });
});

test("media has its own route identity and no session id", () => {
  const media = { page: "media" };
  assert.equal(sameRoute(media, { page: "media" }), true);
  for (const other of [
    { page: "home" },
    { page: "models" },
    { page: "workflows" },
    { page: "missing", path: `${BASE}media` },
  ]) {
    assert.equal(sameRoute(media, other), false);
  }
  assert.equal(routeSid(media), undefined);
});

test("workflow route parsing and generation remain unchanged", () => {
  assert.deepEqual(parseRoute(`${BASE}workflows`, BASE), { page: "workflows" });
  assert.deepEqual(parseRoute(`${BASE}workflows/run%2F1`, BASE), {
    page: "workflow",
    executionId: "run/1",
  });
  assert.equal(routePath({ page: "workflows" }, BASE), `${BASE}workflows`);
  assert.equal(routePath({ page: "workflow", executionId: "run/1" }, BASE), `${BASE}workflows/run%2F1`);
  assert.equal(
    sameRoute({ page: "workflow", executionId: "run/1" }, { page: "workflow", executionId: "run/1" }),
    true,
  );
  assert.equal(
    sameRoute({ page: "workflow", executionId: "run/1" }, { page: "workflow", executionId: "run/2" }),
    false,
  );
});

test("the queued media review route and malformed URIs stay missing", () => {
  assert.deepEqual(parseRoute(`${BASE}media/review`, BASE), {
    page: "missing",
    path: `${BASE}media/review`,
  });
  assert.deepEqual(parseRoute(`${BASE}media%`, BASE), {
    page: "missing",
    path: `${BASE}media%`,
  });
});
