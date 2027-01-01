// Native, read-only /teamup result <run-id> (D-25/F-16).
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

const { TeamupVerbs } = await import(pathToFileURL(path.join(rootDir, "src/bridge/teamup-verbs.ts")).href);
const { teamupHelpText, teamupUnknownText } = await import(pathToFileURL(path.join(rootDir, "../packages/r4-tui-v3/src/lib/teamup-text.ts")).href);

async function run(command, reply) {
  const calls = [];
  const cards = [];
  const verbs = new TeamupVerbs({
    output: (title, lines) => cards.push({ title, lines }),
    request: async (method, params) => {
      calls.push({ method, params });
      assert.equal(method, "team.plan_result", "result must never run or cancel a plan");
      if (reply instanceof Error) throw reply;
      return typeof reply === "function" ? reply(params) : reply;
    },
    notice: () => assert.fail("a result read must not emit a live-run notice"),
    armed: () => assert.fail("a result read must not arm a team"),
  });
  await verbs.command(command.replace(/^\/(teamup|teams|team)(?:\s+|$)/, ""));
  return { calls, card: cards[0] };
}

test("a completed result reads once and renders stored counts, tokens and output", async () => {
  const { calls, card } = await run("/teamup result run-complete", {
    ok: true,
    run_id: "run-complete",
    plan: "review",
    status: "success",
    steps: { inspect: { ok: 2, null: 1 } },
    budget: { spent_tokens: 1530 },
    output: { summary: "All checks passed" },
  });
  assert.deepEqual(calls, [{ method: "team.plan_result", params: { run_id: "run-complete" } }]);
  assert.equal(card.title, "/teamup result run-complete");
  assert.equal(card.lines.length, 1);
  assert.equal(card.lines[0].kind, "info");
  assert.match(card.lines[0].text, /^plan review — success · 2 ok · 1 null · 1\.5k tok\nresult:/);
  assert.match(card.lines[0].text, /"summary": "All checks passed"/);
});

test("a capped result names its continuation without exposing a result path", async () => {
  const { calls, card } = await run("/teamup result run-capped", {
    ok: true,
    run_id: "run-capped",
    plan: "review",
    status: "success",
    output: { summary: "partial" },
    result_path: "/private/run/result.json",
    truncated: true,
    read_more: "team_plan_result(run_id, path='output.details') reads the rest",
  });
  assert.deepEqual(calls, [{ method: "team.plan_result", params: { run_id: "run-capped" } }]);
  assert.match(card.lines[0].text, /result truncated by the bridge/);
  assert.match(card.lines[0].text, /team_plan_result\(run_id, path='output\.details'\) reads the rest/);
  assert.doesNotMatch(card.lines[0].text, /private\/run/);
});

test("a running result uses live progress and says its output is pending", async () => {
  const { calls, card } = await run("/team result run-pending", {
    ok: true,
    run_id: "run-pending",
    plan: "review",
    status: "running",
    progress: { agents_ok: 1, agents_null: 0, tokens: 240 },
  });
  assert.deepEqual(calls, [{ method: "team.plan_result", params: { run_id: "run-pending" } }]);
  assert.equal(card.lines[0].text, "plan review — running · 1 ok · 0 null · 240 tok\nresult: pending — the run has not stored an output yet");
});

test("a failed lookup is actionable and does not fall back to run or cancel", async () => {
  const { calls, card } = await run("/teams result run-missing", new Error("team.not_found"));
  assert.deepEqual(calls, [{ method: "team.plan_result", params: { run_id: "run-missing" } }]);
  assert.deepEqual(card.lines, [{ kind: "error", text: "team.plan_result failed: team.not_found" }]);
});

test("a missing run id prints usage without any RPC", async () => {
  const { calls, card } = await run("/teamup result   ", {});
  assert.deepEqual(calls, []);
  assert.deepEqual(card.lines, [{ kind: "error", text: "teamup result: a run id is required — /teamup result <run-id>" }]);
});

test("VS Code help adds result without changing the console's verb text", async () => {
  const { card } = await run("/teamup help", {});
  assert.match(card.lines[0].text, /result <run-id>/);
  assert.doesNotMatch(teamupHelpText(), /result <run-id>/);
  assert.doesNotMatch(teamupUnknownText("sideways"), /result <run-id>/);
  const unknown = await run("/teamup sideways", {});
  assert.match(unknown.card.lines[0].text, /result <run-id>/);
});

test("a terminal reply without output says empty and never prints its result path", async () => {
  const { calls, card } = await run("/team result run-empty", {
    ok: true,
    run_id: "run-empty",
    status: "success",
    result_path: "/private/run/result.json",
  });
  assert.deepEqual(calls, [{ method: "team.plan_result", params: { run_id: "run-empty" } }]);
  assert.match(card.lines[0].text, /result: empty — no stored output/);
  assert.doesNotMatch(card.lines[0].text, /result_path|private\/run/);
});

test("an unknown run lookup gives a safe actionable error", async () => {
  const { calls, card } = await run("/teamup result run-unknown", {
    ok: false,
    run_id: "run-unknown",
    status: "unknown",
    error: "no result.json in /private/run/result.json",
  });
  assert.deepEqual(calls, [{ method: "team.plan_result", params: { run_id: "run-unknown" } }]);
  assert.deepEqual(card.lines, [{ kind: "error", text: "plan run-unknown: result unavailable — check the run id and try again" }]);
  assert.doesNotMatch(card.lines[0].text, /private\/run/);
});

test("a start-failed run without output renders its stored status and error", async () => {
  const { calls, card } = await run("/teamup result run-start-failed", {
    ok: false,
    run_id: "run-start-failed",
    plan: "review",
    status: "failed",
    error: "the model was refused",
  });
  assert.deepEqual(calls, [{ method: "team.plan_result", params: { run_id: "run-start-failed" } }]);
  assert.equal(card.lines[0].kind, "info");
  assert.equal(card.lines[0].text, "plan review — failed · 0 ok · 0 null · error: the model was refused\nresult: empty — no stored output");
});

test("a stored failed run still renders its result and error", async () => {
  const { calls, card } = await run("/teamup result run-failed", {
    ok: false,
    run_id: "run-failed",
    plan: "review",
    status: "failed",
    error: "one agent failed",
    steps: { inspect: { ok: 1, null: 1 } },
    budget: { spent_tokens: 80 },
    output: { summary: "partial findings" },
  });
  assert.deepEqual(calls, [{ method: "team.plan_result", params: { run_id: "run-failed" } }]);
  assert.equal(card.lines[0].kind, "info");
  assert.match(card.lines[0].text, /failed · 1 ok · 1 null · 80 tok · error: one agent failed/);
  assert.match(card.lines[0].text, /partial findings/);
});
