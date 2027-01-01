import assert from "node:assert/strict";
import { mock, test } from "bun:test";

const Fragment = Symbol("Fragment");
const renderedElements = [];
const renderedText = [];
let playableState;
let reviewNote;
let reviewSave;
let stateIndex = 0;
let stateValues = [];
let refs = [];
let refIndex = 0;

function jsx(type, props, key) {
  return { type, props: { ...(props ?? {}), ...(key === undefined ? {} : { key }) } };
}

function useState(initial) {
  const index = stateIndex++;
  if (!(index in stateValues)) {
    stateValues[index] = typeof initial === "function" ? initial() : initial;
  }
  if (index === 4 && playableState !== undefined) stateValues[index] = playableState;
  if (index === 8 && reviewNote !== undefined) stateValues[index] = reviewNote;
  if (index === 9 && reviewSave !== undefined) stateValues[index] = reviewSave;
  const setValue = (value) => {
    stateValues[index] = typeof value === "function" ? value(stateValues[index]) : value;
    if (index === 8) reviewNote = stateValues[index];
    if (index === 9) reviewSave = stateValues[index];
  };
  return [stateValues[index], setValue];
}

function useRef(initial) {
  const index = refIndex++;
  if (!refs[index]) refs[index] = { current: index === 6 ? source : index === 7 ? "execution-17" : initial };
  return refs[index];
}

function useEffect() {}

function renderChildren(children) {
  if (Array.isArray(children)) {
    for (const child of children) renderNode(child);
    return;
  }
  renderNode(children);
}

function renderNode(value) {
  if (value === null || value === undefined || typeof value === "boolean") return;
  if (["string", "number"].includes(typeof value)) {
    renderedText.push(String(value));
    return;
  }
  if (Array.isArray(value)) return renderChildren(value);
  if (value.type === Fragment) return renderChildren(value.props.children);
  if (typeof value.type === "function") {
    renderNode(value.type(value.props));
    return;
  }
  renderedElements.push(value);
  renderChildren(value.props.children);
}

mock.module("react", () => ({ useEffect, useRef, useState }));
mock.module("react/jsx-runtime", () => ({ Fragment, jsx, jsxs: jsx }));
mock.module("react/jsx-dev-runtime", () => ({ Fragment, jsxDEV: jsx }));

const { MediaPage } = await import("../../src/media/MediaPage.tsx?review-save-test");
const { projectPlayableReview } = await import("../../src/media/review.ts");

const source = { bucket: "source-bucket", key: "runs/source.mov" };
const derivative = {
  bucket: "derivative-bucket",
  key: "runs/derivative.mp4",
  content_type: "video/mp4",
  size: 42,
  etag: "derivative-etag",
  verification: { server_attested: true },
};

function pageProps(upload) {
  const fail = () => Promise.reject(new Error("unused transport"));
  return {
    env: {
      fetch: fail,
      commandFetch: upload,
      eventSource: () => { throw new Error("unused event source"); },
      base: "/app/",
      pathname: () => "/app/",
      push: () => undefined,
      onPopState: () => () => undefined,
      now: () => 0,
      setTitle: () => undefined,
      assign: () => undefined,
    },
    session: {
      user: "researcher",
      email: "",
      admin: false,
      project: "project-a",
      memberships: ["project-a"],
      membershipMode: "live",
      expiresAt: null,
      local: false,
    },
  };
}

function renderPage(upload, result = { playable: true, derivative }) {
  renderedElements.length = 0;
  renderedText.length = 0;
  stateIndex = 0;
  refIndex = 0;
  playableState = {
    loading: false,
    value: projectPlayableReview(result, source, null, null),
    error: null,
  };
  renderNode(jsx(MediaPage, pageProps(upload)));
  return {
    elements: renderedElements.slice(),
    text: renderedText.join(" "),
  };
}

function form(rendered) {
  return rendered.elements.find((element) => element.type === "form" && element.props["aria-label"] === "Review note");
}

function textarea(rendered) {
  return rendered.elements.find((element) => element.type === "textarea");
}

function saveButton(rendered) {
  return rendered.elements.find((element) => element.type === "button" && ["Save review note", "Saving review…"].includes(element.props.children));
}

function reset(note = "A verified review note") {
  stateValues = [];
  refs = [];
  reviewNote = note;
  reviewSave = { status: "idle", key: null, message: null };
}

test("a user saves a note through the injected upload without losing the derivative", async () => {
  reset();
  let request;
  let resolveUpload;
  const upload = (url, init) => {
    request = { url, init };
    return new Promise((resolve) => { resolveUpload = resolve; });
  };
  let rendered = renderPage(upload);
  const reviewForm = form(rendered);
  assert.ok(reviewForm);
  assert.equal(textarea(rendered).props.value, "A verified review note");
  assert.ok(rendered.elements.some((element) => element.type === "video"));

  const submission = reviewForm.props.onSubmit({ preventDefault() {} });
  await Promise.resolve();
  assert.equal(request.url, "/gw/files/upload");
  assert.equal(request.init.body.get("purpose"), "reviews");
  assert.equal(request.init.body.get("create_only"), "true");
  const record = JSON.parse(await request.init.body.get("file").text());
  assert.equal(record.note, "A verified review note");
  assert.equal(record.source.key, source.key);
  assert.equal(record.key, derivative.key);
  assert.equal(record.reviewer, "researcher");
  assert.equal(record.server_attested, true);

  rendered = renderPage(upload);
  assert.equal(saveButton(rendered).props.disabled, true);
  void form(rendered).props.onSubmit({ preventDefault() {} });
  assert.ok(rendered.elements.some((element) => element.type === "video"));

  resolveUpload({ status: 201 });
  await submission;
  rendered = renderPage(upload);
  assert.match(rendered.text, /Review note saved/);
  assert.ok(rendered.elements.some((element) => element.type === "video"));
});

test("a conflict is announced without replacing the verified derivative", async () => {
  reset();
  const rendered = renderPage(async () => ({ status: 409 }));
  await form(rendered).props.onSubmit({ preventDefault() {} });
  const after = renderPage(async () => ({ status: 409 }));
  assert.match(after.text, /already exists/);
  assert.ok(after.elements.some((element) => element.type === "video"));
});

test("no save is attempted without a verified derivative or a non-empty note", async () => {
  let calls = 0;
  const upload = async () => { calls += 1; return { status: 201 }; };
  reset();
  const unverified = renderPage(upload, { playable: false, reason: "No derivative", reason_code: "not_found" });
  assert.equal(form(unverified), undefined);

  reset("   ");
  const blank = renderPage(upload);
  assert.equal(saveButton(blank).props.disabled, true);
  await form(blank).props.onSubmit({ preventDefault() {} });
  assert.equal(calls, 0);
});
