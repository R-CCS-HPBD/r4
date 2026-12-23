import assert from "node:assert/strict";
import test from "node:test";

import { collectLocalFiles } from "../../src/files/local-intake.ts";

function directory(name, entries) {
  return {
    kind: "directory",
    name,
    async *values() {
      yield* entries;
    },
  };
}

function forbiddenBodyMethod(fileName, method, calls) {
  return () => {
    calls.push(`${fileName}:${method}`);
    throw new Error(`${method}() must not be called during local intake`);
  };
}

function file(name, size, type, lastModified, bodyMethodCalls, bytes = new Uint8Array(size)) {
  return {
    kind: "file",
    name,
    async getFile() {
      return {
        size,
        type,
        lastModified,
        text: forbiddenBodyMethod(name, "text", bodyMethodCalls),
        arrayBuffer: async () => {
          bodyMethodCalls.push(`${name}:arrayBuffer`);
          return bytes.slice().buffer;
        },
        stream: forbiddenBodyMethod(name, "stream", bodyMethodCalls),
        slice: forbiddenBodyMethod(name, "slice", bodyMethodCalls),
      };
    },
  };
}

test("collectLocalFiles recursively returns sorted root-relative file metadata", async () => {
  const bodyMethodCalls = [];
  const root = directory("selected-root", [
    file("z-last.bin", 9, "application/octet-stream", 900, bodyMethodCalls),
    directory("beta", [file("two.txt", 2, "text/plain", 200, bodyMethodCalls), directory("empty", [])]),
    directory("alpha", [
      file("z.png", 8, "image/png", 800, bodyMethodCalls),
      directory("deep", [file("a.jpg", 1, "image/jpeg", 100, bodyMethodCalls)]),
    ]),
    file("middle.csv", 5, "text/csv", 500, bodyMethodCalls),
  ]);

  const records = await collectLocalFiles(root);

  assert.deepEqual(records, [
    {
      path: "alpha/deep/a.jpg",
      name: "a.jpg",
      size: 1,
      type: "image/jpeg",
      lastModified: 100,
      sha256: "6e340b9cffb37a989ca544e6bb780a2c78901d3fb33738768511a30617afa01d",
    },
    {
      path: "alpha/z.png",
      name: "z.png",
      size: 8,
      type: "image/png",
      lastModified: 800,
      sha256: "af5570f5a1810b7af78caf4bc70a660f0df51e42baf91d4de5b2328de0e83dfc",
    },
    {
      path: "beta/two.txt",
      name: "two.txt",
      size: 2,
      type: "text/plain",
      lastModified: 200,
      sha256: "96a296d224f285c67bee93c30f8a309157f0daa35dc5b87e410b78630a09cfc7",
    },
    {
      path: "middle.csv",
      name: "middle.csv",
      size: 5,
      type: "text/csv",
      lastModified: 500,
      sha256: "8855508aade16ec573d21e6a485dfd0a7624085c1a14b5ecdd6485de0c6839a4",
    },
    {
      path: "z-last.bin",
      name: "z-last.bin",
      size: 9,
      type: "application/octet-stream",
      lastModified: 900,
      sha256: "3e7077fd2f66d689e0cee6a7cf5b37bf2dca7c979af356d0a31cbc5c85605c7d",
    },
  ]);
  assert.deepEqual([...bodyMethodCalls].sort(), [
    "a.jpg:arrayBuffer",
    "middle.csv:arrayBuffer",
    "two.txt:arrayBuffer",
    "z-last.bin:arrayBuffer",
    "z.png:arrayBuffer",
  ]);
});

test("collectLocalFiles hashes local file content", async () => {
  const bodyMethodCalls = [];
  const root = directory("selected-root", [
    file("hello.txt", 11, "text/plain", 1234, bodyMethodCalls, new TextEncoder().encode("hello world")),
  ]);

  const records = await collectLocalFiles(root);

  assert.deepEqual(records, [
    {
      path: "hello.txt",
      name: "hello.txt",
      size: 11,
      type: "text/plain",
      lastModified: 1234,
      sha256: "b94d27b9934d3e08a52e52d7da7dabfac484efe37a5380ee9088f7ace2efcde9",
    },
  ]);
  assert.deepEqual(bodyMethodCalls, ["hello.txt:arrayBuffer"]);
});

test("collectLocalFiles returns no records for empty directories", async () => {
  const root = directory("selected-root", [
    directory("empty", []),
    directory("nested", [directory("also-empty", [])]),
  ]);

  assert.deepEqual(await collectLocalFiles(root), []);
});
