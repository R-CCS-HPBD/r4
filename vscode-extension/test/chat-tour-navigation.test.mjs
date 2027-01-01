// Chapter and step selectors render shared tour data locally, never a turn.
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
        source: stripTypeScriptTypes(readFileSync(fileURLToPath(specifier), "utf8"), { mode: "transform" }),
      };
    }
    return nextLoad(specifier, context);
  },
});

const { BridgeAgentHost } = await import(
  pathToFileURL(path.join(rootDir, "src/bridge/bridge-agent-host.ts")).href
);
const {
  TOUR_CHAPTERS,
  TOUR_STEPS,
  tourChapterPosition,
  tourChapterStart,
  tourStepAt,
} = await import(
  pathToFileURL(path.join(rootDir, "../packages/r4-tui-v3/src/lib/tour-steps.ts")).href
);

const usage = "usage: /tour [map | chapter | step] — chapter id or 1-based global step number";

class FakeBridge extends EventEmitter {
  calls = [];
  starts = 0;

  async ensureStarted() {
    this.starts += 1;
  }

  async request(method, params, timeoutMs) {
    this.calls.push([method, params, timeoutMs]);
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

function expectedChapterText(chapter) {
  const chapterIndex = TOUR_CHAPTERS.findIndex((row) => row.id === chapter.id);
  const steps = TOUR_STEPS
    .map((step, index) => ({ step, number: index + 1 }))
    .filter(({ step }) => step.chapter === chapter.id);
  return [
    `R4 tour — chapter ${chapterIndex + 1}/${TOUR_CHAPTERS.length}: ${chapter.title}`,
    `Chapter selector: /tour ${chapter.id}`,
    "",
    ...steps.map(({ step, number }) =>
      `  ${String(number).padStart(2, " ")}. ${step.title} — /tour ${number}`),
    "",
    "Open a step with /tour <step>; return with /tour map.",
  ].join("\n");
}

function expectedStepText(index) {
  const step = tourStepAt(index);
  const chapter = tourChapterPosition(index);
  const guidance = [...step.body];
  if (step.command) guidance.push("", `Command: ${step.command}`);
  if (step.commandHint) guidance.push(`Hint: ${step.commandHint}`);
  if (step.shell?.length) guidance.push("", ...step.shell.map((line) => `Shell: ${line}`));
  const navigation = [
    index > 0 ? `Previous: /tour ${index}` : null,
    index < TOUR_STEPS.length - 1 ? `Next: /tour ${index + 2}` : null,
    `Chapter: /tour ${step.chapter}`,
    "Map: /tour map",
  ].filter((line) => line !== null).join(" · ");
  return [
    `R4 tour — step ${index + 1}/${TOUR_STEPS.length}: ${step.title}`,
    `Chapter ${chapter.number}/${TOUR_CHAPTERS.length}: ${chapter.title} (/tour ${step.chapter}) · chapter step ${chapter.stepInChapter}/${chapter.stepsInChapter}`,
    "",
    ...guidance,
    "",
    navigation,
  ].join("\n");
}

test("chapter selectors render their title and ordered shared step navigation", async () => {
  assert.ok(tourChapterStart("start") >= 0);
  for (const chapter of TOUR_CHAPTERS) {
    const ctx = makeHost();

    await ctx.host.send(`/tour ${chapter.id}`);

    const result = card(ctx.posts);
    assert.equal(result.command, `/tour ${chapter.id}`);
    assert.deepEqual(result.lines, [{ kind: "info", text: expectedChapterText(chapter) }]);
    assertLocal(ctx);
  }
});

test("numeric selectors render the shared step, guidance and chapter locally", async () => {
  for (const index of TOUR_STEPS.keys()) {
    const ctx = makeHost();
    const selector = String(index + 1);

    await ctx.host.send(`/tour ${selector}`);

    const result = card(ctx.posts);
    assert.equal(result.command, `/tour ${selector}`);
    assert.deepEqual(result.lines, [{ kind: "info", text: expectedStepText(index) }]);
    assertLocal(ctx);
  }
});

test("chapter selectors are case-insensitive like the console", async () => {
  const ctx = makeHost();

  await ctx.host.send("/tour HPC");

  const chapter = TOUR_CHAPTERS.find((row) => row.id === "hpc");
  assert.deepEqual(card(ctx.posts).lines, [{ kind: "info", text: expectedChapterText(chapter) }]);
  assertLocal(ctx);
});

test("unknown chapters, unknown steps and extra arguments fail closed", async () => {
  const selectors = [
    "unknown",
    "welcome",
    "0",
    String(TOUR_STEPS.length + 1),
    "-1",
    "1.5",
    "start extra",
    "1 extra",
    "map extra",
  ];
  for (const selector of selectors) {
    const ctx = makeHost();

    await ctx.host.send(`/tour ${selector}`);

    const result = card(ctx.posts);
    assert.equal(result.command, `/tour ${selector}`);
    assert.deepEqual(result.lines, [{ kind: "error", text: usage }]);
    assertLocal(ctx);
  }
});
