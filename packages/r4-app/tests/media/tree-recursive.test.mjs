import assert from "node:assert/strict";
import { test } from "node:test";

import { fetchMediaTreeRecursive } from "../../src/media/tree.ts";

function reply(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => typeof body === "string" ? body : JSON.stringify(body),
  };
}

function page(overrides = {}) {
  return { prefixes: [], objects: [], next_token: null, ...overrides };
}

function params(url) {
  return new URL(url, "https://app.invalid").searchParams;
}

function listingFetch(pages, calls) {
  return async (url, init) => {
    const query = params(url);
    const prefix = query.get("prefix") ?? "";
    const token = query.get("token");
    const key = `${prefix}\u0000${token ?? ""}`;
    const next = pages.get(key)?.shift();
    calls.push({ url, init, prefix, token });
    if (!next) throw new Error(`unexpected listing request: ${key}`);
    return reply(next);
  };
}

test("recursive listing paginates root and nested levels and forwards opaque tokens", async () => {
  const rootObject = { key: "runs/root file.txt?version=1#raw", size: 12, etag: "root" };
  const childObject = { key: "runs/alpha/child.mov", size: 34, provenance: null };
  const pages = new Map([
    ["runs/\u0000", [page({
      prefixes: ["runs/alpha/"], objects: [rootObject], next_token: "next /+?=&",
    })]],
    ["runs/\u0000next /+?=&", [page({
      prefixes: ["runs/alpha/"], objects: [{ key: "runs/root-2.txt" }],
    })]],
    ["runs/alpha/\u0000", [page({
      prefixes: ["runs/alpha/nested/"], objects: [childObject], next_token: "child token",
    })]],
    ["runs/alpha/\u0000child token", [page({ prefixes: ["runs/"] })]],
    ["runs/alpha/nested/\u0000", [page()]],
  ]);
  const calls = [];

  const entries = await fetchMediaTreeRecursive(
    listingFetch(pages, calls),
    "project output/?&=#%",
    "runs/",
  );

  assert.deepEqual(entries, [
    { ...rootObject, bucket: "project output/?&=#%", is_dir: false },
    { key: "runs/root-2.txt", bucket: "project output/?&=#%", is_dir: false },
    { bucket: "project output/?&=#%", key: "runs/alpha/", is_dir: true },
    { ...childObject, bucket: "project output/?&=#%", is_dir: false },
    { bucket: "project output/?&=#%", key: "runs/alpha/nested/", is_dir: true },
  ]);
  assert.deepEqual(calls.map(({ prefix, token }) => [prefix, token]), [
    ["runs/", null],
    ["runs/", "next /+?=&"],
    ["runs/alpha/", null],
    ["runs/alpha/", "child token"],
    ["runs/alpha/nested/", null],
  ]);
  for (const { url, init } of calls) {
    assert.equal(params(url).get("bucket"), "project output/?&=#%");
    assert.equal(params(url).get("delimiter"), "/");
    assert.equal(init.method, "GET");
    assert.equal(init.credentials, "same-origin");
    assert.deepEqual(init.headers, { accept: "application/json" });
  }
});

test("an empty recursive result is an empty array", async () => {
  const entries = await fetchMediaTreeRecursive(
    async () => reply(page()),
    "project-output",
    "empty/",
  );
  assert.deepEqual(entries, []);
});

test("repeated and cyclic prefixes do not cause duplicate subtree visits", async () => {
  const calls = [];
  const pages = new Map([
    ["\u0000", [page({ prefixes: ["a/", "a/"] })]],
    ["a/\u0000", [page({ prefixes: ["", "a/"], objects: [{ key: "a/object" }] })]],
  ]);

  const entries = await fetchMediaTreeRecursive(listingFetch(pages, calls), "bucket", "");

  assert.deepEqual(calls.map(({ prefix }) => prefix), ["", "a/"]);
  assert.deepEqual(entries, [
    { bucket: "bucket", key: "a/", is_dir: true },
    { key: "a/object", bucket: "bucket", is_dir: false },
  ]);
});

test("a malformed later page rejects the whole recursive operation", async () => {
  let calls = 0;
  const pending = fetchMediaTreeRecursive(async () => {
    calls += 1;
    if (calls === 1) return reply(page({ prefixes: ["child/"], objects: [{ key: "root" }] }));
    return reply(page({ objects: [{ no_key: true }] }));
  }, "bucket", "");

  await assert.rejects(pending, /objects\[0\]\.key must be a string/);
  assert.equal(calls, 2);
});

test("a non-2xx later response rejects instead of resolving accumulated entries", async () => {
  let calls = 0;
  const pending = fetchMediaTreeRecursive(async () => {
    calls += 1;
    if (calls === 1) return reply(page({ prefixes: ["child/"], objects: [{ key: "root" }] }));
    return reply({ detail: "denied" }, 403);
  }, "bucket", "");

  await assert.rejects(pending, /Media tree request failed: 403/);
  assert.equal(calls, 2);
});

test("a transport failure rejects instead of resolving accumulated entries", async () => {
  let calls = 0;
  const failure = new Error("connection lost");
  const pending = fetchMediaTreeRecursive(async () => {
    calls += 1;
    if (calls === 1) return reply(page({ prefixes: ["child/"], objects: [{ key: "root" }] }));
    throw failure;
  }, "bucket", "");

  await assert.rejects(pending, (error) => error === failure);
  assert.equal(calls, 2);
});

test("a repeated pagination token rejects rather than looping", async () => {
  let calls = 0;
  const pending = fetchMediaTreeRecursive(async () => {
    calls += 1;
    return reply(page({ next_token: "repeat" }));
  }, "bucket", "runs/");

  await assert.rejects(pending, /repeated pagination token/);
  assert.equal(calls, 2);
});

test("an already-aborted recursive read performs no request", async () => {
  const controller = new AbortController();
  controller.abort();
  let called = false;

  await assert.rejects(
    fetchMediaTreeRecursive(async () => {
      called = true;
      return reply(page());
    }, "bucket", "", controller.signal),
    (error) => error?.name === "AbortError",
  );
  assert.equal(called, false);
});

test("an in-flight abort rejects and never resolves a partial tree", async () => {
  const controller = new AbortController();
  const abortError = new DOMException("stop browsing", "AbortError");
  let seenSignal;
  let calls = 0;
  let startNestedRequest;
  const nestedRequestStarted = new Promise((resolve) => { startNestedRequest = resolve; });
  const pending = fetchMediaTreeRecursive(async (url, init) => {
    calls += 1;
    seenSignal = init.signal;
    if (calls === 1) {
      return reply(page({ prefixes: ["child/"], objects: [{ key: "root" }] }));
    }
    startNestedRequest();
    return new Promise((resolve, reject) => {
      init.signal.addEventListener("abort", () => reject(init.signal.reason), { once: true });
    });
  }, "bucket", "runs/", controller.signal);
  await nestedRequestStarted;
  controller.abort(abortError);

  await assert.rejects(pending, (error) => error === abortError);
  assert.equal(calls, 2);
  assert.equal(seenSignal, controller.signal);
  assert.equal(seenSignal.aborted, true);
});
