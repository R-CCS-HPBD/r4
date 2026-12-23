// Recursive /files bucket downloads list first, then reuse the single-object
// files.download bridge RPC; these tests run without node_modules on Node 22.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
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

function temporaryDirectory(t, prefix) {
  const directory = mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

function makeVerbs(objects, failures = new Map()) {
  const calls = [];
  const outputs = [];
  const verbs = new ChatVerbs({
    output: (command, lines) => outputs.push({ command, lines }),
    request: async (method, params, timeoutMs) => {
      calls.push({ method, params, timeoutMs });
      if (method === "files.list") return { bucket: params.bucket, objects };
      if (failures.has(params.key)) throw new Error(failures.get(params.key));
      return { ok: true, key: params.key, dest: params.dest };
    },
  });
  return { verbs, calls, outputs };
}

test("/files recursive download mirrors nested keys below the destination", async (t) => {
  const destination = temporaryDirectory(t, "r4-recursive-download-");
  const { verbs, calls, outputs } = makeVerbs([
    { key: "runs/wf-1/agg/results.tsv" },
    { key: "runs/wf-1/cnn/a.csv" },
  ]);

  await verbs.files(`download runs/wf-1/ ${destination} --bucket BUCKET --recursive`);

  assert.deepEqual(calls, [
    {
      method: "files.list",
      params: { bucket: "BUCKET", prefix: "runs/wf-1/" },
      timeoutMs: 120_000,
    },
    {
      method: "files.download",
      params: {
        key: "runs/wf-1/agg/results.tsv",
        dest: path.join(destination, "agg", "results.tsv"),
        bucket: "BUCKET",
      },
      timeoutMs: 120_000,
    },
    {
      method: "files.download",
      params: {
        key: "runs/wf-1/cnn/a.csv",
        dest: path.join(destination, "cnn", "a.csv"),
        bucket: "BUCKET",
      },
      timeoutMs: 120_000,
    },
  ]);
  assert.equal(outputs.length, 1);
  assert.ok(outputs[0].lines.some((line) => line.kind === "info" && line.text.includes("2/2 object(s) downloaded")));
});

test("/files recursive download reports one failure and keeps the other downloads", async (t) => {
  const destination = temporaryDirectory(t, "r4-recursive-download-");
  const failedKey = "session/nested/broken.txt";
  const { verbs, calls, outputs } = makeVerbs(
    [{ key: "session/a.txt" }, { key: failedKey }, { key: "session/c.txt" }],
    new Map([[failedKey, "gateway unavailable"]]),
  );

  await verbs.files(`download session/ ${destination} --bucket BUCKET -r`);

  assert.deepEqual(
    calls.filter(({ method }) => method === "files.download").map(({ params }) => params.key),
    ["session/a.txt", failedKey, "session/c.txt"],
  );
  const lines = outputs[0].lines;
  assert.ok(lines.some((line) =>
    line.kind === "error" && line.text.includes(failedKey) && line.text.includes("gateway unavailable"),
  ));
  assert.ok(lines.some((line) => line.kind === "info" && line.text.includes("session/a.txt")));
  assert.ok(lines.some((line) => line.kind === "info" && line.text.includes("session/c.txt")));
  assert.ok(lines.some((line) => line.kind === "info" && line.text.includes("2/3 object(s) downloaded")));
});

test("/files recursive download accepts prefix/output options and creates the destination", async (t) => {
  const parent = temporaryDirectory(t, "r4-recursive-download-options-");
  const destination = path.join(parent, "new", "downloads");
  const { verbs, calls } = makeVerbs([{ key: "runs/wf/nested/result.txt" }]);

  await verbs.files(`download --bucket=BUCKET --prefix runs/wf/ --recursive -o ${destination}`);

  assert.deepEqual(calls.map(({ method, params }) => ({ method, params })), [
    { method: "files.list", params: { bucket: "BUCKET", prefix: "runs/wf/" } },
    {
      method: "files.download",
      params: {
        key: "runs/wf/nested/result.txt",
        dest: path.join(destination, "nested", "result.txt"),
        bucket: "BUCKET",
      },
    },
  ]);
});

test("/files recursive download refuses keys and symlinked children outside the root", async (t) => {
  const destination = temporaryDirectory(t, "r4-recursive-download-");
  const outside = temporaryDirectory(t, "r4-recursive-download-outside-");
  symlinkSync(outside, path.join(destination, "linked"), "dir");
  const { verbs, calls, outputs } = makeVerbs([
    { key: "session/../escape.txt" },
    { key: "session/linked/escape.txt" },
    { key: "session/nested/ok.txt" },
  ]);

  await verbs.files(`download session/ ${destination} --bucket BUCKET -r`);

  assert.deepEqual(calls.filter(({ method }) => method === "files.download").map(({ params }) => params), [
    {
      key: "session/nested/ok.txt",
      dest: path.join(destination, "nested", "ok.txt"),
      bucket: "BUCKET",
    },
  ]);
  assert.equal(outputs[0].lines.filter((line) => line.kind === "error").length, 2);
  assert.ok(outputs[0].lines.every((line) =>
    line.kind !== "error" || line.text.includes("outside the destination root"),
  ));
});
