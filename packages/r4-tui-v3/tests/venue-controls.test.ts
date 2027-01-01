/**
 * SH-V1 (decisions 2026-11-24 SH-D7, ADR-065): `/venue pause` and
 * `/venue resume` ride session.venue_pause / session.venue_resume (the
 * route `r4 session pause|resume` uses), land the row on the tab (chip
 * `remote:paused`, warn), keep the status poller armed while paused, and
 * refuse a local session by name: a local chat has no pause.
 *
 * Before SH-V1 `/venue pause` fell through to the usage error, the chip
 * showed a paused row dim like a stopped one, and the poller let a paused
 * runtime go stale (a resume from another client never reached the chip).
 */

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { createRoot } from "solid-js";
import { actions, activeTab, resetWorkspace, setScopedField, setWorkspace, workspace } from "../src/stores";
import { BridgeRequestError, setCompanionBridgeForTests } from "../src/bridge/jsonl-client";
import { dispatchSlashCommand } from "../src/commands/slash";
import { LOCAL_SESSION_REFUSAL, venueControlError } from "../src/lib/venue-control";
import { formatVenueChip, type VenueRuntime } from "../src/lib/venue-runtime";
import {
  stopRemoteSession,
  stopVenueStatusPolling,
  trackVenueStatusPolling,
  venueStatusPollingActive,
  venueStatusTick,
} from "../src/bridge/venue-bridge";
import { resetTabsRegistryForTests } from "../src/tabs/registry";

type Call = { method: string; params: Record<string, unknown> };

function fakeBridge(answers: Record<string, unknown>): Call[] {
  const calls: Call[] = [];
  setCompanionBridgeForTests({
    ensureStarted: async () => {},
    request: async (method: string, params?: Record<string, unknown>) => {
      calls.push({ method, params: params ?? {} });
      const answer = answers[method];
      if (answer instanceof Error) throw answer;
      return answer ?? {};
    },
  } as never);
  return calls;
}

/** bridge_server._venue_pause_verb's answer for a row in `state`. */
function verbAnswer(state: string) {
  return { venue: { state, source_names: ["openai-main"], web_policy: "public", reason: "" }, lease_remaining_sec: 3540 };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 10));

function lastNotice(): string {
  return workspace.chatMessages.filter((m) => m.role === "system").at(-1)?.content ?? "";
}

function runningRuntime(): VenueRuntime {
  return { state: "running", phase: "idle", leaseRemainingSec: 3600 } as VenueRuntime;
}

beforeEach(() => {
  resetWorkspace();
  resetTabsRegistryForTests();
  setWorkspace("sessionId", "S-remote-1");
  setScopedField("sessionVenue", "frontend");
  actions.setVenueRuntime(runningRuntime());
});

afterEach(() => {
  stopVenueStatusPolling();
  setCompanionBridgeForTests(null);
  resetWorkspace();
});

describe("/venue pause|resume on a venue session", () => {
  it("pause posts the verb, lands remote:paused on the chip, resume brings it back", async () => {
    const calls = fakeBridge({
      "session.venue_pause": verbAnswer("paused"),
      "session.venue_resume": verbAnswer("running"),
    });

    expect(await dispatchSlashCommand("/venue pause")).toEqual({ kind: "handled" });
    await flush();
    expect(calls.map((c) => c.method)).toEqual(["session.venue_pause"]);
    expect(calls[0]!.params).toEqual({});
    expect(activeTab().venueRuntime?.state).toBe("paused");
    expect(formatVenueChip(activeTab().venueRuntime)).toEqual({ label: "remote:paused · lease 59m", state: "warn" });
    expect(lastNotice()).toContain("remote session paused");
    expect(lastNotice()).toContain("/venue resume");

    expect(await dispatchSlashCommand("/venue resume")).toEqual({ kind: "handled" });
    await flush();
    expect(calls.map((c) => c.method)).toEqual(["session.venue_pause", "session.venue_resume"]);
    expect(activeTab().venueRuntime?.state).toBe("running");
    expect(formatVenueChip(activeTab().venueRuntime)?.label).toBe("remote:running · lease 59m");
    expect(lastNotice()).toContain("remote session resumed");
  });

  it("a named session id is sent and leaves this tab's runtime alone", async () => {
    const calls = fakeBridge({ "session.venue_pause": verbAnswer("paused") });
    expect(await dispatchSlashCommand("/venue pause S-other-9")).toEqual({ kind: "handled" });
    await flush();
    expect(calls[0]).toEqual({ method: "session.venue_pause", params: { session_id: "S-other-9" } });
    expect(activeTab().venueRuntime?.state).toBe("running");
    expect(lastNotice()).toContain("(S-other-");
  });

  it("re-tells the server's refusal (resume from running is a conflict)", async () => {
    fakeBridge({
      "session.venue_resume": new BridgeRequestError("venue.conflict: cannot resume from state 'running'"),
    });
    const result = await dispatchSlashCommand("/venue resume");
    expect(result).toEqual({ kind: "error", message: "venue resume refused: cannot resume from state 'running'" });
    expect(activeTab().venueRuntime?.state).toBe("running");
  });

  it("names a missing runtime and an unexpected failure", () => {
    expect(venueControlError("pause", "venue.not_found: no venue runtime for this session")).toBe(
      "venue pause: no remote runtime for this session (/venue start)",
    );
    expect(venueControlError("resume", "bridge closed")).toBe("venue resume failed: bridge closed");
  });

  it("the usage line names both verbs", async () => {
    fakeBridge({});
    const result = await dispatchSlashCommand("/venue bogus");
    expect(result.kind).toBe("error");
    expect((result as { message: string }).message).toContain("pause [<id>]|resume [<id>]");
  });
});

describe("a local session has no pause (ADR-065)", () => {
  it("refuses by name and calls nothing", async () => {
    setScopedField("sessionVenue", "local");
    actions.setVenueRuntime(null);
    const calls = fakeBridge({});
    expect(await dispatchSlashCommand("/venue pause")).toEqual({ kind: "error", message: LOCAL_SESSION_REFUSAL });
    expect(await dispatchSlashCommand("/venue resume")).toEqual({ kind: "error", message: LOCAL_SESSION_REFUSAL });
    expect(calls).toEqual([]);
  });
});

describe("a paused runtime stays polled", () => {
  it("the chip warns on a paused row instead of reading dim like a stopped one", () => {
    const chip = formatVenueChip({ ...runningRuntime(), state: "paused", leaseRemainingSec: 1800 });
    expect(chip).toEqual({ label: "remote:paused · lease 30m", state: "warn" });
  });


  it("arms the status poller for a paused row (another client may resume it)", () => {
    fakeBridge({ "session.venue_status": verbAnswer("paused") });
    stopVenueStatusPolling();
    actions.setVenueRuntime({ ...runningRuntime(), state: "paused" });
    let dispose = () => {};
    createRoot((d) => {
      dispose = d;
      trackVenueStatusPolling();
    });
    expect(venueStatusPollingActive()).toBe(true);
    dispose();
  });
});

describe("remote stop confirmation", () => {
  function armPolling(): () => void {
    stopVenueStatusPolling();
    actions.setVenueRuntime(runningRuntime());
    let dispose = () => {};
    createRoot((d) => {
      dispose = d;
      trackVenueStatusPolling();
    });
    expect(venueStatusPollingActive()).toBe(true);
    return dispose;
  }

  it("keeps polling an unconfirmed stop and lands the following stopped row", async () => {
    const calls: string[] = [];
    setCompanionBridgeForTests({
      request: async (verb: string) => {
        calls.push(verb);
        if (verb === "session.venue_stop") {
          return { venue: { state: "running", reason: "stopping: owner" } };
        }
        if (verb === "session.venue_status") {
          return { venue: { state: "stopped", reason: "stopping: owner" } };
        }
        throw new Error(`unexpected verb: ${verb}`);
      },
    } as never);
    const dispose = armPolling();

    expect(await stopRemoteSession()).toBe(true);
    expect(lastNotice()).toContain("remote session is stopping");
    expect(lastNotice()).toContain("owner");
    expect(lastNotice()).not.toContain("stopped");
    expect(venueStatusPollingActive()).toBe(true);

    venueStatusTick();
    await flush();
    expect(calls.filter((verb) => verb === "session.venue_status")).toHaveLength(1);
    expect(workspace.venueRuntime?.state).toBe("stopped");
    dispose();
  });

  it("keeps the confirmed-stop notice, transcript adoption, and polling shutdown", async () => {
    const calls: string[] = [];
    setCompanionBridgeForTests({
      request: async (verb: string) => {
        calls.push(verb);
        if (verb === "session.venue_stop") {
          return {
            venue: { state: "stopped" },
            adopted: true,
            state: { messages: [{ role: "assistant", content: "REMOTE-DONE" }] },
          };
        }
        throw new Error(`unexpected verb: ${verb}`);
      },
    } as never);
    const dispose = armPolling();

    expect(await stopRemoteSession()).toBe(true);
    expect(lastNotice()).toBe("remote session stopped");
    expect(workspace.chatMessages.some((message) => message.content === "REMOTE-DONE")).toBe(true);
    expect(venueStatusPollingActive()).toBe(false);

    venueStatusTick();
    await flush();
    expect(calls).toEqual(["session.venue_stop"]);
    dispose();
  });
});
