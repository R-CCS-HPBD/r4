// Recursive /files bucket uploads use the same files.upload bridge RPC as
// single-file uploads; these tests run without node_modules on Node 22.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { registerHooks, stripTypeScriptTypes } from "node:module";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      if ((!specifier.startsWith(".") && !specifier.startsWith("/")) || !context.parentURL) throw error;
      const base = fileURLToPath(new URL(specifier, context.parentURL));
      for (const candidate of [`${base}.ts`, path.join(base, "index.ts")]) {
        if (existsSync(candidate)) return { url: pathToFileURL(candidate).href, shortCircuit: true };
      }
      throw error;
    }
  },
  load(url, context, nextLoad) {
    if (!url.endsWith(".ts")) return nextLoad(url, context);
    const source = readFileSync(new URL(url), "utf8");
    return { format: "module", source: stripTypeScriptTypes(source, { mode: "transform" }), shortCircuit: true };
  },
});

const { ChatVerbs } = await import("../src/bridge/chat-verbs.ts");

function makeVerbs() {
  const calls = [];
  const outputs = [];
  const verbs = new ChatVerbs({
    request: async (method, params, timeoutMs) => {
      calls.push({ method, params, timeoutMs });
      return method === "files.upload" ? { key: params.key, bucket: params.bucket } : {};
    },
    post: () => undefined,
    sessionId: () => "session-1",
    output: (command, lines) => outputs.push({ command, lines }),
    isRemote: () => false,
    adoptState: () => undefined,
  });
  return { verbs, calls, outputs };
}

function temporaryDirectory(t, name) {
  const directory = mkdtempSync(path.join(os.tmpdir(), name));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

test("/files upload recursively uploads an in-root directory with relative keys", async (t) => {
  const root = temporaryDirectory(t, "r4-recursive-upload-");
  mkdirSync(path.join(root, "nested"));
  writeFileSync(path.join(root, "nested", "b.txt"), "b");
  writeFileSync(path.join(root, "a.txt"), "a");
  const { verbs, calls } = makeVerbs();

  await verbs.files(`upload ${root} prefix --bucket BUCKET --recursive`);

  assert.deepEqual(calls, [
    {
      method: "files.upload",
      params: { path: path.join(root, "a.txt"), key: "prefix/a.txt", bucket: "BUCKET" },
      timeoutMs: 120_000,
    },
    {
      method: "files.upload",
      params: { path: path.join(root, "nested", "b.txt"), key: "prefix/nested/b.txt", bucket: "BUCKET" },
      timeoutMs: 120_000,
    },
  ]);
});

test("/files recursive upload refuses entries that escape the root", async (t) => {
  const root = temporaryDirectory(t, "r4-recursive-root-");
  const outside = temporaryDirectory(t, "r4-recursive-outside-");
  const outsideFile = path.join(outside, "outside.txt");
  writeFileSync(outsideFile, "outside");
  writeFileSync(path.join(root, "a.txt"), "a");
  symlinkSync(outsideFile, path.join(root, "escape.txt"));
  const { verbs, calls, outputs } = makeVerbs();

  await verbs.files(`upload ${root} prefix --bucket BUCKET -r`);

  assert.deepEqual(calls.map(({ params }) => params), [
    { path: path.join(root, "a.txt"), key: "prefix/a.txt", bucket: "BUCKET" },
  ]);
  assert.equal(outputs.length, 1);
  assert.ok(outputs[0].lines.some((line) =>
    line.kind === "error" && line.text.includes("escape.txt") && line.text.includes("outside the selected root"),
  ));
  assert.ok(!calls.some(({ params }) => params.path.includes("escape.txt") || params.path === outsideFile));
});
