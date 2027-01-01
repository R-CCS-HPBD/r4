import assert from "node:assert/strict";
import { mock, test } from "bun:test";

const Fragment = Symbol("Fragment");
let hookStates = [];
let hookRefs = [];
let hookEffects = [];
let stateIndex = 0;
let refIndex = 0;
let effectIndex = 0;

function jsx(type, props, key) {
  return { type, props: { ...(props ?? {}), ...(key === undefined ? {} : { key }) } };
}

function useState(initial) {
  const index = stateIndex++;
  if (index >= hookStates.length) {
    hookStates[index] = typeof initial === "function" ? initial() : initial;
  }
  const setState = (update) => {
    hookStates[index] = typeof update === "function" ? update(hookStates[index]) : update;
  };
  return [hookStates[index], setState];
}

function useRef(initial) {
  const index = refIndex++;
  if (index >= hookRefs.length) hookRefs[index] = { current: initial };
  return hookRefs[index];
}

function useEffect(effect) {
  const index = effectIndex++;
  if (index >= hookEffects.length) hookEffects[index] = { cleanup: effect() };
}

mock.module("react", () => ({ useEffect, useRef, useState }));
mock.module("react/jsx-runtime", () => ({ Fragment, jsx, jsxs: jsx }));
mock.module("react/jsx-dev-runtime", () => ({ Fragment, jsxDEV: jsx }));

const { MediaPage } = await import("../../src/media/MediaPage.tsx");

function renderNode(value, rendered) {
  if (value === null || value === undefined || typeof value === "boolean") return;
  if (typeof value === "string" || typeof value === "number") {
    rendered.text.push(String(value));
    return;
  }
  if (Array.isArray(value)) {
    for (const child of value) renderNode(child, rendered);
    return;
  }
  if (value.type === Fragment) {
    renderNode(value.props.children, rendered);
    return;
  }
  if (typeof value.type === "function") {
    renderNode(value.type(value.props), rendered);
    return;
  }
  rendered.elements.push(value);
  renderNode(value.props.children, rendered);
}

function createPage(fetch, executionId) {
  hookStates = [];
  hookRefs = [];
  hookEffects = [];
  const props = {
    env: { fetch },
    session: { user: "reviewer", project: "project" },
    executionId,
    fetch,
  };
  let rendered;
  function rerender() {
    stateIndex = 0;
    refIndex = 0;
    effectIndex = 0;
    rendered = { elements: [], text: [] };
    renderNode(jsx(MediaPage, props), rendered);
    return rendered;
  }
  rerender();
  return {
    get rendered() { return rendered; },
    rerender,
    unmount() {
      for (const effect of hookEffects) effect?.cleanup?.();
    },
  };
}

function outputManifest(executionId, key) {
  return {
    execution_id: executionId,
    execution_status: "succeeded",
    outputs_source: "run_record",
    outputs: [{ step: "render", bucket: "project-output", key }],
  };
}

function submitExecution(page, executionId) {
  input(page.rendered, "r4-media-execution-id").props.onChange({ target: { value: executionId } });
  page.rerender();
  const form = elementWhere(
    page.rendered,
    (node) => node.props["aria-label"] === "Execution outputs lookup",
    "outputs form",
  );
  form.props.onSubmit({ preventDefault() {} });
}

function elementsWhere(rendered, predicate) {
  return rendered.elements.filter(predicate);
}

function elementWhere(rendered, predicate, description) {
  const element = rendered.elements.find(predicate);
  assert.ok(element, `Missing rendered ${description}`);
  return element;
}

function input(rendered, id) {
  return elementWhere(rendered, (node) => node.props.id === id, `input ${id}`);
}

function objectButton(rendered, key) {
  return rendered.elements.find((node) => node.props["aria-label"] === `Select object ${key}`);
}

function browse(page, bucket, prefix) {
  input(page.rendered, "r4-media-tree-bucket").props.onChange({ target: { value: bucket } });
  input(page.rendered, "r4-media-tree-prefix").props.onChange({ target: { value: prefix } });
  page.rerender();
  const form = elementWhere(
    page.rendered,
    (node) => node.props["aria-label"] === "Browse media tree",
    "browse form",
  );
  let prevented = false;
  form.props.onSubmit({ preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  page.rerender();
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function reply(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body),
  };
}

function query(url) {
  return new URLSearchParams(url.slice(url.indexOf("?") + 1));
}

async function settle() {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

test("rendered tree browsing lists a server object and selects it through the existing playable lookup", async () => {
  const bucket = "project output/?&=#%";
  const prefix = "runs/a b/#1?&=/";
  const key = "runs/a b/source #1?.mov&x=1";
  const listing = deferred();
  const playable = deferred();
  const requests = [];
  const fetch = (url, init) => {
    requests.push({ url, init });
    if (url.startsWith("/gw/files/list?")) return listing.promise;
    if (url.startsWith("/gw/media/playable?")) return playable.promise;
    throw new Error(`Unexpected request: ${url}`);
  };
  const page = createPage(fetch);

  browse(page, bucket, prefix);
  assert.equal(requests.length, 1);
  assert.deepEqual(
    [query(requests[0].url).get("bucket"), query(requests[0].url).get("prefix")],
    [bucket, prefix],
  );
  assert.equal(query(requests[0].url).get("delimiter"), "/");
  assert.equal(input(page.rendered, "r4-media-tree-bucket").props.value, bucket);
  assert.equal(input(page.rendered, "r4-media-tree-prefix").props.value, prefix);

  listing.resolve(reply({ prefixes: [], objects: [{ key, size: 42 }], next_token: null }));
  await settle();
  page.rerender();
  const select = elementWhere(
    page.rendered,
    (node) => node.props["aria-label"] === `Select object ${key}`,
    "returned object selection",
  );
  select.props.onClick();
  page.rerender();

  assert.equal(input(page.rendered, "r4-media-source-bucket").props.value, bucket);
  assert.equal(input(page.rendered, "r4-media-source-key").props.value, key);
  assert.equal(requests.length, 2);
  assert.ok(requests[1].url.startsWith("/gw/media/playable?"));
  assert.deepEqual(
    [query(requests[1].url).get("bucket"), query(requests[1].url).get("key")],
    [bucket, key],
  );
  assert.equal(requests[1].init.method, "GET");
  assert.equal(requests[1].init.credentials, "same-origin");

  playable.resolve(reply({ playable: false, status: "not_playable", reason: "No derivative." }));
  await settle();
  page.rerender();
  assert.equal(requests.length, 2);
  page.unmount();
});

test("a newer rendered browse aborts and ignores the obsolete result", async () => {
  const first = deferred();
  const second = deferred();
  const requests = [];
  const page = createPage((url, init) => {
    requests.push({ url, init });
    return requests.length === 1 ? first.promise : second.promise;
  });

  browse(page, "project-output", "runs/old/");
  browse(page, "project-output", "runs/new/");
  assert.equal(requests.length, 2);
  assert.equal(requests[0].init.signal.aborted, true);
  assert.equal(requests[1].init.signal.aborted, false);

  second.resolve(reply({ prefixes: [], objects: [{ key: "runs/new/current.mov" }] }));
  await settle();
  page.rerender();
  assert.ok(objectButton(page.rendered, "runs/new/current.mov"));

  first.resolve(reply({ prefixes: [], objects: [{ key: "runs/old/stale.mov" }] }));
  await settle();
  page.rerender();
  assert.equal(objectButton(page.rendered, "runs/old/stale.mov"), undefined);
  assert.ok(objectButton(page.rendered, "runs/new/current.mov"));
  assert.equal(elementsWhere(page.rendered, (node) => node.props.role === "alert").length, 0);
  page.unmount();
});

test("a failed browse shows no partial tree and an empty success uses the normal empty state", async () => {
  const page = createPage(async (url) => {
    const prefix = query(url).get("prefix");
    if (prefix === "runs/") {
      return reply({ prefixes: ["runs/child/"], objects: [{ key: "runs/partial.mov" }] });
    }
    if (prefix === "runs/child/") return reply({ detail: "unavailable" }, 500);
    return reply({ prefixes: [], objects: [], next_token: null });
  });

  browse(page, "project-output", "runs/");
  await settle();
  page.rerender();
  const alert = elementWhere(page.rendered, (node) => node.props.role === "alert", "browse error");
  // 2027-01-01 (UX review 2026-12-30, D6): a sentence with the next step;
  // the status code is in the closed technical details, not in the alert.
  assert.equal(
    alert.props.children,
    "The folders and objects could not be listed. Check the bucket and the prefix, then press “Browse” to try again.",
  );
  const details = elementWhere(page.rendered, (node) => node.type === "details", "technical details");
  assert.equal(details.props.open, undefined);
  const raw = elementsWhere(page.rendered, (node) => node.type === "code").map((node) => String(node.props.children));
  assert.ok(raw.some((text) => /500/.test(text)), raw.join(" | "));
  assert.equal(objectButton(page.rendered, "runs/partial.mov"), undefined);

  browse(page, "project-output", "empty/");
  await settle();
  page.rerender();
  assert.equal(elementsWhere(page.rendered, (node) => node.props.role === "alert").length, 0);
  assert.match(page.rendered.text.join(" "), /No folders or objects were returned\./);
  assert.equal(elementsWhere(page.rendered, (node) => node.props["aria-label"]?.startsWith("Select object ")).length, 0);
  page.unmount();
});

test("stale output responses cannot replace a newer run", async () => {
  const requests = new Map();
  const fetch = (url, init) => {
    const match = url.match(/\/executions\/([^/]+)\/outputs$/);
    assert.ok(match, `Unexpected request: ${url}`);
    const request = deferred();
    requests.set(decodeURIComponent(match[1]), { ...request, init });
    return request.promise;
  };
  const page = createPage(fetch, "old-run");
  const oldRequest = requests.get("old-run");
  assert.ok(oldRequest);

  submitExecution(page, "new-run");
  const newRequest = requests.get("new-run");
  assert.ok(newRequest);
  assert.equal(oldRequest.init.signal.aborted, true);
  page.rerender();
  assert.match(page.rendered.text.join(" "), /Loading workflow outputs/);

  newRequest.resolve(reply(outputManifest("new-run", "runs/new.mov")));
  await settle();
  page.rerender();
  assert.match(page.rendered.text.join(" "), /Execution\s+new-run/);
  assert.match(page.rendered.text.join(" "), /runs\/new\.mov/);
  assert.doesNotMatch(page.rendered.text.join(" "), /Loading workflow outputs/);

  oldRequest.resolve(reply(outputManifest("old-run", "runs/old.mov")));
  await settle();
  page.rerender();
  assert.match(page.rendered.text.join(" "), /Execution\s+new-run/);
  assert.doesNotMatch(page.rendered.text.join(" "), /Execution\s+old-run/);
  assert.match(page.rendered.text.join(" "), /runs\/new\.mov/);
  assert.doesNotMatch(page.rendered.text.join(" "), /runs\/old\.mov/);
  assert.doesNotMatch(page.rendered.text.join(" "), /Loading workflow outputs/);
  assert.equal(elementsWhere(page.rendered, (node) => node.props.role === "alert").length, 0);

  submitExecution(page, "stale-error");
  const staleErrorRequest = requests.get("stale-error");
  assert.ok(staleErrorRequest);
  submitExecution(page, "latest-error");
  const latestErrorRequest = requests.get("latest-error");
  assert.ok(latestErrorRequest);
  assert.equal(staleErrorRequest.init.signal.aborted, true);

  latestErrorRequest.reject(new Error("latest failure"));
  await settle();
  page.rerender();
  assert.match(page.rendered.text.join(" "), /The outputs of this run could not be loaded/);
  assert.match(page.rendered.text.join(" "), /latest failure/);

  staleErrorRequest.reject(new Error("stale failure"));
  await settle();
  page.rerender();
  assert.match(page.rendered.text.join(" "), /The outputs of this run could not be loaded/);
  assert.match(page.rendered.text.join(" "), /latest failure/);
  assert.doesNotMatch(page.rendered.text.join(" "), /stale failure/);
  page.unmount();
});
