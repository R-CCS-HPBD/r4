// /tour is a native, read-only chapter map, never a bridge request or turn.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { registerHooks, stripTypeScriptTypes } from "node:module";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const rootDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith(".") && (!path.extname(specifier) || specifier.endsWith(".gen"))) {
      try {
        return nextResolve(`${specifier}.ts`, context);
      } catch {
        // The package's own resolver handles the other extensionless imports.
      }
    }
    return nextResolve(specifier, context);
  },
  load(specifier, context, nextLoad) {
    if (specifier.endsWith(".ts")) {
      return {
        format: "module",
        shortCircuit: true,
        source: stripTypeScriptTypes(readSource(specifier), { mode: "transform" }),
      };
    }
    return nextLoad(specifier, context);
  },
});

function readSource(specifier) {
  return readFileSync(fileURLToPath(specifier), "utf8");
}

const { BridgeAgentHost } = await import(pathToFileURL(path.join(rootDir, "src/bridge/bridge-agent-host.ts")).href);
const { TOUR_CHAPTERS, tourChapterLines } = await import(
  pathToFileURL(path.join(rootDir, "../packages/r4-tui-v3/src/lib/tour-steps.ts")).href
);
const { buildTourLines } = await import(
  pathToFileURL(path.join(rootDir, "../packages/r4-tui-v3/src/lib/tour.ts")).href
);
const { HOST_VERBS } = await import(pathToFileURL(path.join(rootDir, "src/bridge/console-tools.ts")).href);

class FakeBridge extends EventEmitter {
  calls = [];
  starts = 0;

  async ensureStarted() {
    this.starts += 1;
  }

  async request(method, params, timeoutMs) {
    this.calls.push([method, params, timeoutMs]);
    if (method === "dispatch_slash_command") {
      return { output: [{ kind: "info", text: "bridge tour" }] };
    }
    throw new Error(`unexpected RPC: ${method}`);
  }
}

function makeHost() {
  const bridge = new FakeBridge();
  const posts = [];
  const host = new BridgeAgentHost(bridge, (message) => posts.push(message));
  return { bridge, host, posts };
}

function card(posts) {
  const cards = posts.filter((post) => post.type === "slashOutput");
  assert.equal(cards.length, 1);
  return cards[0];
}

function assertLocal(ctx) {
  assert.equal(ctx.bridge.starts, 0, "the tour must not start the bridge");
  assert.deepEqual(ctx.bridge.calls, [], "the tour must not issue an RPC");
  assert.equal(ctx.posts.some((post) => post.type === "assistantDelta" || post.type === "turnOpened"), false);
  ctx.host.dispose();
}

for (const command of ["/tour", "/tour map"]) {
  const description = command === "/tour" ? "the bounded chapter map" : "the full function index";
  test(`${command} renders ${description} locally without an agent turn`, async () => {
    const ctx = makeHost();

    await ctx.host.send(command, "a-model-that-is-not-selected");

    const result = card(ctx.posts);
    assert.equal(result.command, command);
    assert.deepEqual(result.lines.map((line) => line.kind), ["info"]);
    const text = result.lines[0].text;
    if (command === "/tour map") {
      const entries = HOST_VERBS.map((entry) => ({
        ...entry,
        takesArgs: false,
        subs: (entry.subcommands ?? []).map((name) => ({ name, help: "" })),
      }));
      const expected = buildTourLines({
        entries,
        projectSubs: [],
        endpointSubs: [],
      }).join("\n");
      assert.equal(text, expected);
      assert.ok(text.split("\n").length > TOUR_CHAPTERS.length + 5, "the native map includes the full catalog");
    } else {
      assert.match(text, /^R4 tour — chapters and console functions/);
      assert.ok(text.split("\n").length <= TOUR_CHAPTERS.length + 5, "the bare tour stays bounded");
      assert.match(text, /open the R4 Console with \/term/);
      assert.match(text, /\/tour <chapter> or \/tour <step>/);
      assert.match(text, /full command and function index/);
    }
    for (const line of tourChapterLines()) assert.ok(text.includes(line), `missing shared chapter line: ${line}`);
    assert.ok(TOUR_CHAPTERS.length > 0);
    assertLocal(ctx);
  });
}

test("unsupported /tour arguments receive local usage guidance", async () => {
  for (const args of ["map extra", "unknown"]) {
    const ctx = makeHost();

    await ctx.host.send(`/tour ${args}`);

    const result = card(ctx.posts);
    assert.equal(result.command, `/tour ${args}`);
    assert.deepEqual(result.lines, [{
      kind: "error",
      text: "usage: /tour [map | chapter | step] — chapter id or 1-based global step number",
    }]);
    assertLocal(ctx);
  }
});
