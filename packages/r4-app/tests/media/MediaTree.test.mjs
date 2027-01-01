import assert from "node:assert/strict";
import { mock, test } from "bun:test";

const Fragment = Symbol("Fragment");

function jsx(type, props, key) {
  return { type, props: { ...(props ?? {}), ...(key === undefined ? {} : { key }) } };
}

mock.module("react/jsx-runtime", () => ({ Fragment, jsx, jsxs: jsx }));
mock.module("react/jsx-dev-runtime", () => ({ Fragment, jsxDEV: jsx }));

const { MediaTree } = await import("../../src/media/MediaTree.tsx");

function renderNode(value, rendered) {
  if (value == null || typeof value === "boolean") return;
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

function renderTree(overrides = {}) {
  const calls = { bucketChanges: [], prefixChanges: [], browses: [], selections: [] };
  const props = {
    bucket: "project-output",
    prefix: "runs/",
    entries: null,
    loading: false,
    error: null,
    onBucketChange: (value) => calls.bucketChanges.push(value),
    onPrefixChange: (value) => calls.prefixChanges.push(value),
    onBrowse: (bucket, prefix) => calls.browses.push([bucket, prefix]),
    onSelect: (source) => calls.selections.push(source),
    ...overrides,
  };
  const rendered = { elements: [], text: [] };
  renderNode(jsx(MediaTree, props), rendered);
  return { ...rendered, calls, text: rendered.text.join(" ") };
}

function elementsOf(rendered, type) {
  return rendered.elements.filter((element) => element.type === type);
}

function textOf(value) {
  if (value === null || value === undefined || typeof value === "boolean") return "";
  if (typeof value === "string" || typeof value === "number") return String(value);
  if (Array.isArray(value)) return value.map(textOf).join(" ");
  return textOf(value.props?.children);
}

function containsType(value, type) {
  if (value === null || value === undefined || typeof value === "boolean") return false;
  if (Array.isArray(value)) return value.some((child) => containsType(child, type));
  if (typeof value !== "object") return false;
  return value.type === type || containsType(value.props?.children, type);
}

test("MediaTree renders controlled bucket and prefix controls and submits their raw values", () => {
  const rendered = renderTree({ bucket: "bucket with spaces", prefix: "a/b ?&=#" });
  const inputs = elementsOf(rendered, "input");
  const labels = elementsOf(rendered, "label");
  const form = elementsOf(rendered, "form")[0];

  assert.equal(labels.length, 2);
  assert.deepEqual(labels.map((label) => [label.props.htmlFor, textOf(label)]), [
    ["r4-media-tree-bucket", "Bucket"],
    ["r4-media-tree-prefix", "Prefix (optional)"],
  ]);
  assert.equal(inputs[0].props.value, "bucket with spaces");
  assert.equal(inputs[1].props.value, "a/b ?&=#");
  inputs[0].props.onChange({ target: { value: "new bucket" } });
  inputs[1].props.onChange({ target: { value: "new/prefix" } });
  assert.deepEqual(rendered.calls.bucketChanges, ["new bucket"]);
  assert.deepEqual(rendered.calls.prefixChanges, ["new/prefix"]);

  let prevented = false;
  form.props.onSubmit({ preventDefault: () => { prevented = true; } });
  assert.equal(prevented, true);
  assert.deepEqual(rendered.calls.browses, [["bucket with spaces", "a/b ?&=#"]]);
  assert.equal(elementsOf(rendered, "button").find((button) => button.props.type === "submit").props.disabled, false);
});

test("MediaTree distinguishes initial, loading, error, empty-success, and populated states", () => {
  const initial = renderTree();
  assert.match(initial.text, /Browse a bucket to see its folders and objects/);
  assert.equal(elementsOf(initial, "ul").length, 0);

  const loading = renderTree({ loading: true, entries: [{ bucket: "b", key: "stale.mov", is_dir: false }] });
  assert.match(loading.text, /Loading folders and objects/);
  assert.equal(elementsOf(loading, "ul").length, 0);
  assert.equal(loading.text.includes("stale.mov"), false);
  assert.equal(elementsOf(loading, "button").find((button) => button.props.type === "submit").props.disabled, true);

  // 2027-01-01 (UX review 2026-12-30, D6): the alert is the sentence it is
  // given, with no "Media tree failed:" in front; the raw detail is apart,
  // in a closed "Technical details".
  const sentence = "The folders and objects could not be listed. Check the bucket and the prefix, then press “Browse” to try again.";
  const error = renderTree({
    error: sentence,
    detail: "media tree request failed: 404",
    entries: [{ bucket: "b", key: "stale.mov", is_dir: false }],
  });
  assert.equal(error.text.includes("Media tree failed"), false);
  const alert = elementsOf(error, "p").find((node) => node.props.role === "alert");
  assert.equal(alert.props.children, sentence);
  const details = elementsOf(error, "details");
  assert.equal(details.length, 1);
  assert.equal(details[0].props.open, undefined);
  assert.equal(elementsOf(error, "summary")[0].props.children, "Technical details");
  assert.equal(elementsOf(error, "code").at(-1).props.children, "media tree request failed: 404");
  const bare = renderTree({ error: sentence });
  assert.equal(elementsOf(bare, "details").length, 0);
  assert.equal(elementsOf(error, "ul").length, 0);
  assert.equal(error.text.includes("stale.mov"), false);

  const empty = renderTree({ entries: [] });
  assert.match(empty.text, /No folders or objects were returned/);
  assert.equal(elementsOf(empty, "ul").length, 0);

  const populated = renderTree({ entries: [{ bucket: "b", key: "folder/", is_dir: true }] });
  assert.equal(elementsOf(populated, "ul").length, 1);
  assert.doesNotMatch(populated.text, /No folders or objects were returned|Browse a bucket to see/);
});

test("MediaTree renders folder browse actions and selects an exact raw object source", () => {
  const folder = { bucket: "project output/?&=#%", key: "runs/a folder/", is_dir: true };
  const object = {
    bucket: "project output/?&=#%",
    key: "runs/a folder/raw file #1?.mov&x=1",
    is_dir: false,
    size: 42,
  };
  const rendered = renderTree({ entries: [folder, object] });
  const rows = elementsOf(rendered, "li");
  const folderRow = rows.find((row) => textOf(row).includes(folder.key));
  const buttons = elementsOf(rendered, "button").filter((button) => button.props.type === "button");
  const folderButton = buttons.find((button) => button.props["aria-label"] === `Browse folder ${folder.key}`);
  const objectButtons = buttons.filter((button) => button.props["aria-label"]?.startsWith("Select object "));

  assert.ok(folderRow);
  assert.match(textOf(folderRow), /Browse folder/);
  assert.equal(containsType(folderRow, "button"), true);
  assert.ok(folderButton);
  assert.equal(objectButtons.length, 1);
  assert.equal(objectButtons[0].props["aria-label"], `Select object ${object.key}`);
  objectButtons[0].props.onClick();
  assert.deepEqual(rendered.calls.selections, [{ bucket: object.bucket, key: object.key }]);
  assert.equal("url" in rendered.calls.selections[0], false);
  assert.equal("playbackUrl" in rendered.calls.selections[0], false);
});

test("MediaTree browses a selected folder without inventing an object location", () => {
  const folder = { bucket: "project output/?&=#%", key: "runs/a folder ?&=#%/", is_dir: true };
  const object = {
    bucket: "project output/?&=#%",
    key: "runs/a folder/raw file #1?.mov&x=1",
    is_dir: false,
  };
  const rendered = renderTree({ entries: [folder, object] });
  const buttons = elementsOf(rendered, "button").filter((button) => button.props.type === "button");
  const folderButton = buttons.find((button) => button.props["aria-label"] === `Browse folder ${folder.key}`);
  const objectButton = buttons.find((button) => button.props["aria-label"] === `Select object ${object.key}`);

  assert.ok(folderButton);
  assert.ok(objectButton);
  folderButton.props.onClick();
  assert.deepEqual(rendered.calls.browses, [[folder.bucket, folder.key]]);
  assert.deepEqual(rendered.calls.selections, []);

  objectButton.props.onClick();
  assert.deepEqual(rendered.calls.browses, [[folder.bucket, folder.key]]);
  assert.deepEqual(rendered.calls.selections, [{ bucket: object.bucket, key: object.key }]);
  assert.equal("url" in rendered.calls.selections[0], false);
  assert.equal("playbackUrl" in rendered.calls.selections[0], false);
});
