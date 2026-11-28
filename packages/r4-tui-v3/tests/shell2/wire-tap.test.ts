/**
 * The wire tap (lane UX-S1): the bridge client's channel events and
 * promises put back together as the lines `project()` reads.
 */

import { describe, expect, it } from "bun:test";
import type { WireEntry } from "../../../r4-console-core/src/project/index";
import { BridgeRequestError, routeBridgeLine } from "../../src/bridge/wire";
import { TAPPED_CHANNELS, WireTap, channelLine } from "../../src/shell2/state/wire-tap";
import { FakeBridge, type Rec, recording, settle } from "./helpers";

function tapped() {
  const bridge = new FakeBridge();
  const seen: WireEntry[] = [];
  let at = 1_000;
  const tap = new WireTap(bridge, (entry) => seen.push(entry), () => (at += 1));
  tap.attach();
  return { bridge, tap, seen, lines: (): Rec[] => seen.map((entry) => entry.line) };
}

describe("channelLine: the inverse of the client's routing", () => {
  for (const name of ["fx-rich", "fx-fail", "fx-quota", "fx-work"]) {
    it(`${name}: every one-way line of the recording comes back unchanged`, () => {
      const oneWay = recording(name)
        .filter((entry) => entry.dir === "out")
        .map((entry) => ({ line: entry.line, routed: routeBridgeLine(entry.line) }))
        .filter(({ routed }) => routed.kind === "notification");
      expect(oneWay.length).toBeGreaterThan(0);
      for (const { line, routed } of oneWay) {
        if (routed.kind !== "notification") continue;
        expect(TAPPED_CHANNELS).toContain(routed.channel);
        expect(channelLine(routed.channel, routed.payload)).toEqual(line);
      }
    });
  }

  it("a stop and the two asks map to their wire keys", () => {
    expect(channelLine("turn_stopped", true)).toEqual({ turn_stopped: true });
    expect(channelLine("approval", { id: "a1" })).toEqual({ approval_request: { id: "a1" } });
    expect(channelLine("ask_user", { id: "q1" })).toEqual({ ask_user_request: { id: "q1" } });
  });

  it("a channel the wire does not have gives no line", () => {
    expect(channelLine("stderr", "noise")).toBeUndefined();
    expect(channelLine("control_event", "not an envelope")).toBeUndefined();
    expect(channelLine("__proto__", {})).toBeUndefined();
  });
});

describe("WireTap", () => {
  it("writes a request and its reply down with one id, in order", async () => {
    const { bridge, tap, seen } = tapped();
    const reply = tap.traced("send_message", { text: "hi" });
    bridge.deliver({ event: { type: "turn_opened", message: "", data: { turn_id: "t1" } } });
    bridge.last().resolve({ response: "hello" });
    expect(await reply).toEqual({ response: "hello" });
    expect(seen.map((entry) => entry.dir)).toEqual(["in", "out", "out"]);
    expect(seen[0]?.line).toEqual({ id: "s2-1", method: "send_message", params: { text: "hi" } });
    expect(seen[2]?.line).toEqual({ id: "s2-1", ok: true, result: { response: "hello" } });
    expect(seen.map((entry) => entry.at)).toEqual([1_001, 1_002, 1_003]);
  });

  it("a failed request keeps the server's type, hint and data, and still rejects", async () => {
    const { bridge, tap, lines } = tapped();
    const reply = tap.traced("send_message", { text: "hi" });
    bridge.last().reject(new BridgeRequestError("Rate limit exceeded", "check /quota", "RateLimitError", { code: "x" }));
    await expect(reply).rejects.toThrow("Rate limit exceeded");
    expect(lines()[1]).toEqual({
      id: "s2-1",
      ok: false,
      error: { message: "Rate limit exceeded", type: "RateLimitError", hint: "check /quota", data: { code: "x" } },
    });
  });

  it("a failure that is not a bridge reply is a message only", async () => {
    const { bridge, tap, lines } = tapped();
    const reply = tap.traced("skills.list");
    bridge.last().reject(new Error("bridge request timed out: skills.list"));
    await expect(reply).rejects.toThrow("timed out");
    expect(lines()[1]).toEqual({ id: "s2-1", ok: false, error: { message: "bridge request timed out: skills.list" } });
  });

  it("the client's own initialize is written down from init_state", () => {
    const { bridge, lines } = tapped();
    bridge.emit("init_state", { session: { id: "s1" } });
    expect(lines()).toEqual([
      { id: "s2-1", method: "initialize", params: {} },
      { id: "s2-1", ok: true, result: { session: { id: "s1" } } },
    ]);
  });

  it("answers and a stop go to the bridge and are written down as sent", () => {
    const { bridge, tap, seen } = tapped();
    tap.answerApproval("a1", "once");
    tap.answerQuestion("q1", "1-D ak135");
    tap.cancelTurn();
    const sent = [{ approval_response: { id: "a1", decision: "once" } }, { ask_user_response: { id: "q1", answer: "1-D ak135" } }, { cancel_turn: true }];
    expect(bridge.sent).toEqual(sent);
    expect(seen.map((entry) => entry.line)).toEqual(sent);
    expect(seen.every((entry) => entry.dir === "in")).toBe(true);
  });

  it("detach stops listening", async () => {
    const { bridge, tap, seen } = tapped();
    tap.detach();
    bridge.deliver({ event: { type: "turn_opened", message: "", data: {} } });
    bridge.emit("init_state", {});
    await settle();
    expect(seen).toEqual([]);
    expect(bridge.listenerCount("event")).toBe(0);
  });
});
