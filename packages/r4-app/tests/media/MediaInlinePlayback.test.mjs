import assert from "node:assert/strict";
import { mock, test } from "bun:test";

const Fragment = Symbol("Fragment");
const renderedElements = [];
const renderedText = [];
let playableState = null;
let stateIndex = 0;

function jsx(type, props, key) {
  return { type, props: { ...(props ?? {}), ...(key === undefined ? {} : { key }) } };
}

function useState(initial) {
  const index = stateIndex++;
  const value = index === 4
    ? playableState
    : (typeof initial === "function" ? initial() : initial);
  return [value, () => undefined];
}

function useRef(initial) {
  return { current: initial };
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
  if (Array.isArray(value)) {
    renderChildren(value);
    return;
  }
  if (value.type === Fragment) {
    renderChildren(value.props.children);
    return;
  }
  if (typeof value.type === "function") {
    renderNode(value.type(value.props));
    return;
  }
  renderedElements.push(value);
  renderChildren(value.props.children);
}

// Keep this server-rendered test independent of a DOM and React's type packages.
mock.module("react", () => ({ useEffect, useRef, useState }));
mock.module("react/jsx-runtime", () => ({ Fragment, jsx, jsxs: jsx }));
mock.module("react/jsx-dev-runtime", () => ({ Fragment, jsxDEV: jsx }));

const { MediaPage } = await import("../../src/media/MediaPage.tsx");
const { playbackMediaUrl, projectPlayableReview } = await import("../../src/media/review.ts");

const source = { bucket: "source-bucket", key: "runs/source.mov" };
const derivative = {
  bucket: "derivative bucket/&?",
  key: "runs/wf 1/derivative #1?.mp4",
};
const mediaUrl = "/gw/files/download/runs/wf%201/derivative%20%231%3F.mp4"
  + "?bucket=derivative+bucket%2F%26%3F&disposition=inline";

function pageProps() {
  const fail = () => Promise.reject(new Error("unused transport"));
  return {
    env: {
      fetch: fail,
      commandFetch: fail,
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

function renderPage(result, classicBase = null) {
  renderedElements.length = 0;
  renderedText.length = 0;
  stateIndex = 0;
  playableState = {
    loading: false,
    value: projectPlayableReview(result, source, null, classicBase),
    error: null,
  };
  renderNode(jsx(MediaPage, pageProps()));
  return {
    elements: renderedElements.slice(),
    text: renderedText.join(" "),
  };
}

function mediaElement(rendered, type) {
  return rendered.elements.find((element) => element.type === type);
}

test("playbackMediaUrl encodes only a complete verified derivative location", () => {
  assert.equal(playbackMediaUrl(derivative), mediaUrl);
  for (const location of [
    {},
    { bucket: "derivative-bucket" },
    { key: "runs/derivative.mp4" },
    { bucket: "", key: "runs/derivative.mp4" },
    { bucket: "derivative-bucket", key: "" },
    { bucket: null, key: "runs/derivative.mp4" },
    { bucket: "derivative-bucket", key: null },
  ]) {
    assert.equal(playbackMediaUrl(location), null);
  }

  const review = projectPlayableReview({
    playable: true,
    status: "playable",
    derivative: { ...derivative, content_type: "video/mp4" },
  }, source);
  assert.equal(review.kind, "playable");
  assert.equal(playbackMediaUrl(review.derivative), mediaUrl);
  assert.equal(mediaUrl.includes(source.bucket), false);
  assert.equal(mediaUrl.includes(source.key), false);
});

test("MediaPage renders an accessible video from the verified derivative URL", () => {
  const rendered = renderPage({
    playable: true,
    status: "playable",
    derivative: { ...derivative, content_type: "video/mp4" },
  });
  const video = mediaElement(rendered, "video");

  assert.ok(video);
  assert.equal(video.props["aria-label"], "Verified video derivative");
  assert.equal(video.props.src, mediaUrl);
  assert.equal(video.props.controls, true);
  assert.equal(mediaElement(rendered, "audio"), undefined);
  // The app is at /app/ here (no classic console beside it): no review link,
  // and never one at the site root (UX review 2026-12-30, web-next-rubric-33).
  assert.equal(rendered.elements.some((element) => element.type === "a"), false);
  const beside = renderPage({
    playable: true,
    status: "playable",
    derivative: { ...derivative, content_type: "video/mp4" },
  }, "/app/");
  const link = beside.elements.find((element) => element.type === "a");
  assert.ok(link);
  assert.equal(link.props.href.startsWith("/app/media/review?"), true);
  assert.equal(link.props.target, "_blank");
  assert.match(beside.text, /in the classic console \(opens a new tab\)/);
  assert.match(rendered.text, /derivative bucket\/&\?/);
  assert.equal(video.props.src.includes(source.bucket), false);
  assert.equal(video.props.src.includes(source.key), false);
});

test("MediaPage renders accessible audio from the verified derivative URL", () => {
  const audioDerivative = { ...derivative, key: "runs/wf 1/derivative #1?.mp3", content_type: "audio/mpeg" };
  const rendered = renderPage({ playable: true, status: "playable", derivative: audioDerivative });
  const audio = mediaElement(rendered, "audio");

  assert.ok(audio);
  assert.equal(audio.props["aria-label"], "Verified audio derivative");
  assert.equal(audio.props.src, playbackMediaUrl(audioDerivative));
  assert.equal(audio.props.controls, true);
  assert.equal(mediaElement(rendered, "video"), undefined);
});

test("MediaPage recognizes mixed-case verified media content types", () => {
  for (const [contentType, type] of [["Video/MP4", "video"], ["Audio/MPEG", "audio"]]) {
    const rendered = renderPage({
      playable: true,
      status: "playable",
      derivative: { ...derivative, content_type: contentType },
    });
    const media = mediaElement(rendered, type);
    assert.ok(media);
    assert.equal(media.props.src, mediaUrl);
    assert.equal(media.props["aria-label"], `Verified ${type} derivative`);
  }
});

test("MediaPage renders a verified image derivative inline", () => {
  for (const contentType of ["image/png", "Image/PNG; charset=binary"]) {
    const imageDerivative = {
      ...derivative,
      key: "runs/derivative.png",
      content_type: contentType,
    };
    const rendered = renderPage({
      playable: true,
      status: "playable",
      derivative: imageDerivative,
      verification: { server_attested: true },
    }, "/app/");
    const image = mediaElement(rendered, "img");

    assert.ok(image);
    assert.equal(image.props.src, playbackMediaUrl(imageDerivative));
    assert.equal(image.props.alt, "Verified derivative: runs/derivative.png");
    assert.equal(mediaElement(rendered, "video"), undefined);
    assert.equal(mediaElement(rendered, "audio"), undefined);
    // The review page is the classic console's, at its deployed base
    // (UX review 2026-12-30, web-next-rubric-33): never at the site root.
    const reviewLink = rendered.elements.find((element) => element.type === "a");
    assert.ok(reviewLink);
    assert.match(rendered.text, /Review derivative/);
    assert.equal(
      reviewLink.props.href,
      "/app/media/review?bucket=derivative%20bucket%2F%26%3F&key=runs%2Fderivative.png",
    );
    assert.match(rendered.text, /"server_attested": true/);
    assert.ok(rendered.text.includes(`"content_type": "${contentType}"`));
  }
});

test("MediaPage renders no media element for a not-playable result", () => {
  const rendered = renderPage({
    playable: false,
    status: "not_playable",
    reason: "No browser-compatible derivative exists.",
  });

  assert.equal(mediaElement(rendered, "video"), undefined);
  assert.equal(mediaElement(rendered, "audio"), undefined);
  assert.match(rendered.text, /Not playable:\s+No browser-compatible derivative exists/);
});

test("MediaPage does not invent a media URL for an incomplete derivative", () => {
  const rendered = renderPage({
    playable: true,
    status: "playable",
    derivative: { key: "runs/derivative.mp4", content_type: "video/mp4" },
  });

  assert.equal(mediaElement(rendered, "video"), undefined);
  assert.equal(mediaElement(rendered, "audio"), undefined);
  assert.match(rendered.text, /Review unavailable: the derivative location is incomplete/);
});
