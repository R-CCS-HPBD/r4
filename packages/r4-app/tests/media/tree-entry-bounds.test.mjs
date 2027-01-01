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

test("objects beyond the entry limit reject after one fetch without a partial tree", async () => {
  let calls = 0;
  const pending = fetchMediaTreeRecursive(async () => {
    calls += 1;
    return reply(page({ objects: [{ key: "one" }, { key: "two" }] }));
  }, "bucket", "", undefined, { maxEntries: 1 });

  await assert.rejects(
    pending,
    /Media tree entry limit exceeded \(1\); narrow the prefix or request a smaller tree\./,
  );
  assert.equal(calls, 1);
});

test("an emitted folder consumes the entry budget before its nested objects", async () => {
  const calls = [];
  const pending = fetchMediaTreeRecursive(async (url) => {
    const prefix = params(url).get("prefix");
    calls.push(prefix);
    if (prefix === "") return reply(page({ prefixes: ["child/"] }));
    return reply(page({ objects: [{ key: "child/object" }] }));
  }, "bucket", "", undefined, { maxEntries: 1 });

  await assert.rejects(pending, /Media tree entry limit exceeded \(1\)/);
  assert.deepEqual(calls, ["", "child/"]);
});

test("a tree exactly at the entry limit succeeds with its depth-first entries", async () => {
  const calls = [];
  const entries = await fetchMediaTreeRecursive(async (url) => {
    const prefix = params(url).get("prefix");
    calls.push(prefix);
    if (prefix === "") {
      return reply(page({ prefixes: ["child/"], objects: [{ key: "root" }] }));
    }
    return reply(page({ objects: [{ key: "child/object" }] }));
  }, "bucket", "", undefined, { maxEntries: 3 });

  assert.deepEqual(calls, ["", "child/"]);
  assert.deepEqual(entries, [
    { bucket: "bucket", key: "root", is_dir: false },
    { bucket: "bucket", key: "child/", is_dir: true },
    { bucket: "bucket", key: "child/object", is_dir: false },
  ]);
});

test("visited and repeated prefixes do not consume the folder entry budget", async () => {
  const calls = [];
  const entries = await fetchMediaTreeRecursive(async (url) => {
    const prefix = params(url).get("prefix");
    calls.push(prefix);
    if (prefix === "") return reply(page({ prefixes: ["a/", "a/"] }));
    return reply(page({ prefixes: ["", "a/"] }));
  }, "bucket", "", undefined, { maxEntries: 1 });

  assert.deepEqual(calls, ["", "a/"]);
  assert.deepEqual(entries, [{ bucket: "bucket", key: "a/", is_dir: true }]);
});
