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

const queueLimitError = /Media tree queued-prefix limit exceeded \(1\); narrow the prefix or request a smaller tree\./;

test("two actual pending pushes reject before a nested listing without a partial tree", async () => {
  const calls = [];
  const pending = fetchMediaTreeRecursive(async (url) => {
    calls.push(params(url).get("prefix"));
    return reply(page({ prefixes: ["one/", "two/"], objects: [{ key: "root" }] }));
  }, "bucket", "", undefined, { maxQueuedPrefixes: 1 });

  await assert.rejects(pending, queueLimitError);
  assert.deepEqual(calls, [""]);
});

test("actual pending pushes accumulate across pages of one level", async () => {
  const calls = [];
  const pending = fetchMediaTreeRecursive(async (url) => {
    const query = params(url);
    calls.push({ prefix: query.get("prefix"), token: query.get("token") });
    if (query.get("token") === null) {
      return reply(page({ prefixes: ["one/"], next_token: "next" }));
    }
    return reply(page({ prefixes: ["two/"] }));
  }, "bucket", "", undefined, { maxQueuedPrefixes: 1 });

  await assert.rejects(pending, queueLimitError);
  assert.deepEqual(calls, [
    { prefix: "", token: null },
    { prefix: "", token: "next" },
  ]);
});

test("a repeated unvisited prefix on a later page cannot bypass the queue limit", async () => {
  let calls = 0;
  const pending = fetchMediaTreeRecursive(async () => {
    calls += 1;
    return reply(page({
      prefixes: ["child/"],
      next_token: calls === 1 ? "next" : null,
    }));
  }, "bucket", "", undefined, { maxQueuedPrefixes: 1 });

  await assert.rejects(pending, queueLimitError);
  assert.equal(calls, 2);
});

test("visited back-references do not consume the sole queued-prefix slot", async () => {
  const calls = [];
  const entries = await fetchMediaTreeRecursive(async (url) => {
    const prefix = params(url).get("prefix");
    calls.push(prefix);
    if (prefix === "") {
      return reply(page({ prefixes: ["", "child/"], objects: [{ key: "root" }] }));
    }
    return reply(page({ prefixes: ["", "child/"], objects: [{ key: "child/object" }] }));
  }, "bucket", "", undefined, { maxQueuedPrefixes: 1 });

  assert.deepEqual(calls, ["", "child/"]);
  assert.deepEqual(entries, [
    { bucket: "bucket", key: "root", is_dir: false },
    { bucket: "bucket", key: "child/", is_dir: true },
    { bucket: "bucket", key: "child/object", is_dir: false },
  ]);
});

test("a tree exactly at the queue limit retains depth-first order", async () => {
  const calls = [];
  const entries = await fetchMediaTreeRecursive(async (url) => {
    const prefix = params(url).get("prefix");
    calls.push(prefix);
    if (prefix === "") {
      return reply(page({ prefixes: ["a/", "b/"], objects: [{ key: "root" }] }));
    }
    return reply(page({ objects: [{ key: `${prefix}object` }] }));
  }, "bucket", "", undefined, { maxQueuedPrefixes: 2 });

  assert.deepEqual(calls, ["", "a/", "b/"]);
  assert.deepEqual(entries, [
    { bucket: "bucket", key: "root", is_dir: false },
    { bucket: "bucket", key: "a/", is_dir: true },
    { bucket: "bucket", key: "a/object", is_dir: false },
    { bucket: "bucket", key: "b/", is_dir: true },
    { bucket: "bucket", key: "b/object", is_dir: false },
  ]);
});
