/**
 * Typed errors: a rate limit is `rate_limit` whether the model endpoint
 * answered 429 or the platform's own quota refused, and nothing a live
 * bridge says is `bridge_exit` (plan section 2.5, principle 6).
 */

import { describe, expect, test } from "bun:test";
import { classifyError, createProjection, projectBridgeExit, retryAfterOf } from "../../src/project";
import { blocksOf, recording, replay, wire } from "./helpers";

const HINT = "Rate limited — check /quota first (owner-scoped gauge), or switch models.";

function errorBlock(name: string) {
  const { view } = replay(recording(name));
  return blocksOf(view, "t1").find((block) => block.kind === "error");
}

describe("rate_limit covers both refusals", () => {
  test("the provider's 429 (fx-fail)", () => {
    const block = errorBlock("fx-fail");
    expect(block?.error).toEqual({ kind: "rate_limit" });
    expect(block?.state).toBe("failed");
    expect(block?.summary).toBe("Rate limit exceeded: 429 Too Many Requests (requests per minute)");
    expect(block?.body).toBe(HINT);
  });

  test("the platform's quota refusal, with the delay its message names (fx-quota)", () => {
    const block = errorBlock("fx-quota");
    expect(block?.error).toEqual({ kind: "rate_limit", retryAfterS: 20 });
    expect(block?.summary).toStartWith("Request rate limit reached (60 requests/minute for user alice)");
    expect(block?.body).toBe(HINT);
  });

  test.each(["fx-fail", "fx-quota"])("%s: the turn fails, the bridge is not blamed", (name) => {
    const { view, ops } = replay(recording(name));
    expect(view.turns.byId.t1?.status).toBe("failed");
    expect(view.session.state).toBe("error");
    expect(JSON.stringify(ops)).not.toContain("bridge_exit");
    // 2026-12-24 (parity row G06): the two model rounds of the turn; the
    // second one failed before it used a token.
    const rounds = [{ tokIn: 9160, tokOut: 0 }, { tokIn: 0, tokOut: 0 }];
    expect(view.turns.byId.t1?.usage).toEqual({ tokIn: 9160, tokOut: 0, cost: 0.0031, rounds });
  });

  test("by type alone, and by text when the type is generic", () => {
    expect(classifyError({ type: "RateLimitError", message: "slow down" })).toEqual({ kind: "rate_limit" });
    expect(classifyError({ type: "QuotaRefusedError", message: "Daily token limit reached. A platform admin can raise it." })).toEqual({ kind: "rate_limit" });
    expect(classifyError({ type: "APIError", message: "API error 429: Too Many Requests" })).toEqual({ kind: "rate_limit" });
    expect(classifyError({ type: "APIError", message: "quota.rpm_exceeded; retry in 7s" })).toEqual({ kind: "rate_limit", retryAfterS: 7 });
  });
});

describe("the other kinds", () => {
  test.each([
    ["AuthenticationError", "token expired", "auth"],
    ["APIError", "API error 401: Unauthorized", "auth"],
    ["R4TimeoutError", "no answer", "timeout"],
    ["APIError", "the request timed out after 600s", "timeout"],
    ["ModelRouteRefusedError", "route refused", "policy"],
    ["APIError", "API error 500: upstream", "model"],
    ["ModelNotFoundError", "no model glm-9", "model"],
    ["", "", "model"],
  ])("%s %p → %s", (type, message, kind) => {
    expect(classifyError({ type, message })).toEqual({ kind: kind as "model" });
  });

  test("a retry delay is read for a rate limit only", () => {
    expect(retryAfterOf("try again in 20s.")).toBe(20);
    expect(retryAfterOf("retry after 1.5 s")).toBe(1.5);
    expect(retryAfterOf("Too Many Requests")).toBeUndefined();
    expect(classifyError({ type: "R4TimeoutError", message: "timed out; retry in 5s" })).toEqual({ kind: "timeout" });
  });

  test("no reply text makes a bridge_exit", () => {
    const texts = ["bridge exited", "R4 bridge exited (code 1)", "bridge_exit", "bridge request failed", "Broken pipe"];
    for (const message of texts) expect(classifyError({ type: "BridgeError", message }).kind).not.toBe("bridge_exit");
  });
});

describe("bridge_exit comes from the client only", () => {
  test("the open turn fails with the one bridge_exit row", () => {
    const w = wire();
    w.init();
    w.turn("hello");
    w.event("response_chunk", "Starting. ");
    const { projection, view: before } = replay(w.entries);
    expect(before.turns.byId.t1?.status).toBe("running");

    const ops = projectBridgeExit(projection, 99, 1);
    expect(ops.map((op) => op.op)).toEqual(["block.add", "turn.close", "session.patch"]);
    expect(ops[0]).toMatchObject({ block: { kind: "error", state: "failed", summary: "R4 bridge exited (code 1)", error: { kind: "bridge_exit" } } });
    expect(ops[1]).toMatchObject({ turnId: "t1", status: "failed" });
    expect(ops[2]).toMatchObject({ patch: { state: "error" } });
  });

  test("with no turn open only the session state changes", () => {
    const w = wire();
    w.init();
    const { projection } = replay(w.entries);
    const ops = projectBridgeExit(projection, 99);
    expect(ops.map((op) => op.op)).toEqual(["session.patch"]);
    expect(projectBridgeExit(createProjection(), 99)).toEqual([]);
  });
});
