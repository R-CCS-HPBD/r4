// Native /catalog read previews use the existing bridge RPC, never an agent turn.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks, stripTypeScriptTypes } from "node:module";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const rootDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith(".") && !path.extname(specifier)) {
      try {
        return nextResolve(`${specifier}.ts`, context);
      } catch {
        // The package's own resolver handles other extensionless imports.
      }
    }
    return nextResolve(specifier, context);
  },
  load(specifier, context, nextLoad) {
    if (specifier.endsWith(".ts")) {
      return {
        format: "module",
        shortCircuit: true,
        source: stripTypeScriptTypes(readFileSync(fileURLToPath(specifier), "utf8"), { mode: "transform" }),
      };
    }
    return nextLoad(specifier, context);
  },
});

const { ChatVerbs } = await import(pathToFileURL(
  path.join(rootDir, "src/bridge/chat-verbs.ts"),
).href);

function catalogHost(...replies) {
  const calls = [];
  const output = [];
  const verbs = new ChatVerbs({
    request: async (method, params, timeout) => {
      calls.push({ method, params, timeout });
      const reply = replies.shift();
      if (reply instanceof Error) throw reply;
      return reply;
    },
    post() {},
    sessionId() { return "session-a"; },
    output(command, lines) { output.push({ command, lines }); },
    isRemote() { return false; },
    adoptState() {},
  });
  return { calls, output, verbs };
}

test("/catalog read renders returned text with byte, truncation, and source metadata", async () => {
  const { calls, output, verbs } = catalogHost({
    text: "first line\nsecond line",
    length: 19,
    total_size: 400,
    truncated: true,
    read_source: "raw",
  });

  await verbs.catalog("read data/asset.txt");

  assert.deepEqual(calls, [{
    method: "catalog_read",
    params: { s3_key: "data/asset.txt" },
    timeout: 15_000,
  }]);
  assert.deepEqual(output, [{
    command: "/catalog read data/asset.txt",
    lines: [{
      kind: "info",
      text: "catalog preview — data/asset.txt\n19 of 400 bytes · truncated · source raw\n\nfirst line\nsecond line",
    }],
  }]);
});

test("/catalog read sends a positive bounded length only when requested", async () => {
  const { calls, verbs } = catalogHost({ text: "default" }, { text: "bounded" });

  await verbs.catalog("read data/asset.txt");
  await verbs.catalog("read data/asset.txt 256");

  assert.deepEqual(calls, [
    { method: "catalog_read", params: { s3_key: "data/asset.txt" }, timeout: 15_000 },
    { method: "catalog_read", params: { s3_key: "data/asset.txt", length: 256 }, timeout: 15_000 },
  ]);
});

test("/catalog read usage errors make no RPC request", async () => {
  const { calls, output, verbs } = catalogHost();
  const invalid = [
    "read",
    "read data/asset.txt extra",
    "read data/asset.txt 256 extra",
    "read data/asset.txt 0",
    "read data/asset.txt -1",
    "read data/asset.txt nope",
    "read data/asset.txt 1.5",
  ];

  for (const args of invalid) await verbs.catalog(args);

  assert.deepEqual(calls, []);
  assert.equal(output.length, invalid.length);
  for (const [index, card] of output.entries()) {
    assert.equal(card.command, `/catalog ${invalid[index]}`);
    assert.deepEqual(card.lines, [{ kind: "error", text: "usage: /catalog read <s3_key> [length]" }]);
  }
});

test("/catalog read honestly reports empty and non-text replies", async () => {
  const { calls, output, verbs } = catalogHost(undefined, {}, { text: null }, { text: "" });

  for (let index = 0; index < 4; index += 1) await verbs.catalog("read data/asset.txt");

  assert.equal(calls.length, 4);
  assert.deepEqual(output.map((card) => card.lines), Array.from({ length: 4 }, () => [{
    kind: "info",
    text: "catalog preview — data/asset.txt\n(no preview available)",
  }]));
});

test("/catalog read bridge failures retain the catalog error-card style", async () => {
  const { calls, output, verbs } = catalogHost(new Error("backend unavailable"));

  await verbs.catalog("read data/asset.txt");

  assert.equal(calls.length, 1);
  assert.deepEqual(output, [{
    command: "/catalog read data/asset.txt",
    lines: [{ kind: "error", text: "catalog read failed: backend unavailable" }],
  }]);
});

test("other /catalog arguments remain an unchanged catalog_search query", async () => {
  const query = "readiness   seismic";
  const { calls, output, verbs } = catalogHost({
    query,
    project_id: "project-a",
    total: 1,
    results: [{ s3_key: "data/asset.txt", state: "ready", summary: "A seismic asset" }],
  });

  await verbs.catalog(query);

  assert.deepEqual(calls, [{ method: "catalog_search", params: { q: query }, timeout: 15_000 }]);
  assert.deepEqual(output, [{
    command: `/catalog ${query}`,
    lines: [
      { kind: "info", text: `Catalog search q=${JSON.stringify(query)} project=project-a — 1 result(s)` },
      { kind: "info", text: "data/asset.txt · ready\n  A seismic asset" },
    ],
  }]);
});
