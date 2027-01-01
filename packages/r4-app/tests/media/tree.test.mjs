import assert from "node:assert/strict";
import { test } from "node:test";

import { fetchMediaTreeLevel } from "../../src/media/tree.ts";

function reply(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => typeof body === "string" ? body : JSON.stringify(body),
  };
}

function query(url) {
  return new URL(url, "https://app.invalid").searchParams;
}

function envelope(overrides = {}) {
  return {
    bucket: "project-output",
    prefix: "runs/",
    objects: [],
    prefixes: [],
    delimiter: "/",
    next_token: null,
    ...overrides,
  };
}

test("an empty level is successful and omits a null continuation token", async () => {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, init });
    return reply(envelope({ prefix: "empty/" }));
  };

  const page = await fetchMediaTreeLevel(fetch, "project-output", "empty/");

  assert.deepEqual(page, { prefixes: [], objects: [], nextToken: null });
  assert.equal(calls.length, 1);
  const [{ url, init }] = calls;
  assert.ok(url.startsWith("/gw/files/list?"));
  assert.equal(url.includes("/umrs/"), false);
  const params = query(url);
  assert.equal(params.get("bucket"), "project-output");
  assert.equal(params.get("prefix"), "empty/");
  assert.equal(params.get("delimiter"), "/");
  assert.equal(params.has("token"), false);
  assert.equal(init.method, "GET");
  assert.equal(init.credentials, "same-origin");
  assert.deepEqual(init.headers, { accept: "application/json" });
  assert.equal("signal" in init, false);
});

test("one page preserves server strings and object metadata and encodes an opaque token", async () => {
  const object = {
    key: "runs/a folder/raw + file?.mov#original",
    size: 42,
    last_modified: "2026-12-01T00:00:00Z",
    etag: "server-etag",
    provenance: { state: "verified", source: "server" },
    server_extension: { retained: true },
  };
  const prefix = "runs/a folder/+?&=#%";
  const token = "next /+?=&%#";
  let request;
  const fetch = async (url, init) => {
    request = { url, init };
    return reply(envelope({
      prefix,
      prefixes: [`${prefix}/child + one/?&=#%`],
      objects: [object],
      next_token: "following-token",
    }));
  };

  const page = await fetchMediaTreeLevel(
    fetch,
    "project output/?&=#%",
    prefix,
    token,
  );

  assert.deepEqual(page, {
    prefixes: [`${prefix}/child + one/?&=#%`],
    objects: [object],
    nextToken: "following-token",
  });
  const params = query(request.url);
  assert.equal(params.get("bucket"), "project output/?&=#%");
  assert.equal(params.get("prefix"), prefix);
  assert.equal(params.get("delimiter"), "/");
  assert.equal(params.get("token"), token);
  assert.deepEqual([...params.keys()], ["bucket", "prefix", "delimiter", "token"]);
  assert.equal(request.url.includes(token), false);
});

test("non-2xx replies and invalid JSON reject instead of returning a level", async () => {
  await assert.rejects(
    fetchMediaTreeLevel(async () => reply({ detail: "denied" }, 403), "project-output", "runs/"),
    /Media tree request failed: 403/,
  );
  await assert.rejects(
    fetchMediaTreeLevel(async () => reply("{not-json"), "project-output", "runs/"),
    /Malformed media tree response: invalid JSON/,
  );
});

test("malformed envelopes, prefixes, objects, and continuation tokens reject", async () => {
  const cases = [
    [null, /response must be a JSON object/],
    [[], /response must be a JSON object/],
    [envelope({ prefixes: null }), /prefixes must be an array/],
    [envelope({ prefixes: ["runs/a/", 7] }), /prefixes\[1\] must be a string/],
    [envelope({ objects: null }), /objects must be an array/],
    [envelope({ objects: ["not-an-object"] }), /objects\[0\] must be an object/],
    [envelope({ objects: [{ key: 7 }] }), /objects\[0\]\.key must be a string/],
    [envelope({ objects: [{ key: "runs/a", provenance: "bad" }] }), /provenance must be an object or null/],
    [envelope({ next_token: 7 }), /next_token must be a string or null/],
    [envelope({ next_token: [] }), /next_token must be a string or null/],
    [envelope({ next_token: {} }), /next_token must be a string or null/],
  ];

  for (const [body, expected] of cases) {
    await assert.rejects(
      fetchMediaTreeLevel(async () => reply(body), "project-output", "runs/"),
      expected,
    );
  }
});

test("an already-aborted signal performs no fetch", async () => {
  const controller = new AbortController();
  controller.abort();
  let called = false;

  await assert.rejects(
    fetchMediaTreeLevel(async () => {
      called = true;
      return reply(envelope());
    }, "project-output", "runs/", null, controller.signal),
    (error) => error?.name === "AbortError",
  );
  assert.equal(called, false);
});

test("an abort observed while reading a reply cannot resolve a successful level", async () => {
  const controller = new AbortController();
  const abortError = new DOMException("stop reading", "AbortError");
  let startReading;
  let finishReading;
  const reading = new Promise((resolve) => { startReading = resolve; });
  const fetch = async () => ({
    ok: true,
    status: 200,
    text: () => {
      startReading();
      return new Promise((resolve) => { finishReading = resolve; });
    },
  });

  const pending = fetchMediaTreeLevel(
    fetch,
    "project-output",
    "runs/",
    null,
    controller.signal,
  );
  await reading;
  controller.abort(abortError);
  finishReading(JSON.stringify(envelope({ objects: [{ key: "runs/never-returned.mov" }] })));

  await assert.rejects(pending, (error) => error === abortError);
});
