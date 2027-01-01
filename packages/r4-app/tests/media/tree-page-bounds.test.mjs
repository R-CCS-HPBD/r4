import assert from "node:assert/strict";
import { test } from "node:test";

import { fetchMediaTreeRecursive } from "../../src/media/tree.ts";

function reply(body) {
  return {
    ok: true,
    status: 200,
    text: async () => JSON.stringify(body),
  };
}

function page(overrides = {}) {
  return { prefixes: [], objects: [], next_token: null, ...overrides };
}

function params(url) {
  return new URL(url, "https://app.invalid").searchParams;
}

test("fresh continuation tokens reject before a request beyond the page limit", async () => {
  let calls = 0;
  const pending = fetchMediaTreeRecursive(async () => {
    calls += 1;
    if (calls > 3) throw new Error("the page budget allowed a fourth request");
    return reply(page({
      objects: [{ key: `object-${calls}` }],
      next_token: `fresh-token-${calls}`,
    }));
  }, "bucket", "", undefined, { maxPages: 3 });

  await assert.rejects(
    pending,
    /Media tree page limit exceeded \(3\); narrow the prefix or request a smaller tree\./,
  );
  assert.equal(calls, 3);
});

test("root and nested pages share the default 256-page budget", async () => {
  let rootCalls = 0;
  let nestedCalls = 0;
  const pending = fetchMediaTreeRecursive(async (url) => {
    if (params(url).get("prefix") === "runs/") {
      rootCalls += 1;
      return reply(page({
        prefixes: rootCalls === 2 ? ["runs/child/"] : [],
        next_token: rootCalls === 1 ? "root-next" : null,
      }));
    }
    nestedCalls += 1;
    if (nestedCalls > 254) throw new Error("the shared page budget allowed request 257");
    return reply(page({ next_token: `nested-next-${nestedCalls}` }));
  }, "bucket", "runs/");

  await assert.rejects(pending, /Media tree page limit exceeded \(256\)/);
  assert.equal(rootCalls, 2);
  assert.equal(nestedCalls, 254);
  assert.equal(rootCalls + nestedCalls, 256);
});

test("a small tree below the default retains its entries and request fields", async () => {
  const calls = [];
  const entries = await fetchMediaTreeRecursive(async (url, init) => {
    const query = params(url);
    calls.push({ query, init });
    if (query.get("prefix") === "runs/") {
      return reply(page({ prefixes: ["runs/child/"], objects: [{ key: "root" }] }));
    }
    return reply(page({ objects: [{ key: "child/object" }] }));
  }, "bucket", "runs/");

  assert.deepEqual(entries, [
    { bucket: "bucket", key: "root", is_dir: false },
    { bucket: "bucket", key: "runs/child/", is_dir: true },
    { bucket: "bucket", key: "child/object", is_dir: false },
  ]);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].query.get("bucket"), "bucket");
  assert.equal(calls[0].query.get("prefix"), "runs/");
  assert.equal(calls[0].query.get("delimiter"), "/");
  assert.equal(calls[0].query.has("token"), false);
  assert.equal(calls[1].query.get("prefix"), "runs/child/");
  assert.equal(calls[1].query.get("bucket"), "bucket");
  assert.equal(calls[1].query.get("delimiter"), "/");
  assert.equal(calls[1].query.has("token"), false);
  assert.deepEqual(calls[0].init, {
    method: "GET",
    headers: { accept: "application/json" },
    credentials: "same-origin",
  });
  assert.deepEqual(calls[1].init, calls[0].init);
});
