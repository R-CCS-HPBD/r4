/**
 * Plan 2026-12-04 gaps S11 and G5: before a frozen dispatch, shell2's
 * session id, busy flag and project are written into the classic active
 * tab, which `/fork`, `/session …` and `/save` read.
 */
import { afterAll, afterEach, describe, expect, it } from "bun:test";
import { type Classic, OutputCollector, loadClassic } from "../../src/shell2/commands";
import type { ClassicRail } from "../../src/shell2/commands/classic";
import { type MirrorField, mirrorSession, mirrorValues } from "../../src/shell2/commands/mirror";
import { railThrough } from "../../src/shell2/commands/rail";
import { activeTab, resetWorkspace } from "../../src/stores";

function source(sid: string, busy: boolean, project: string) {
  return { sessionId: () => sid, busy: () => busy, project: () => project };
}

describe("mirrorSession", () => {
  it("writes the session id, the busy flag and the project", () => {
    const written: Array<[MirrorField, string | boolean]> = [];
    const rail = railThrough({ request: async () => undefined } as ClassicRail, { request: async () => undefined, ...source("fx-1", true, "alpha") });
    expect(mirrorSession(rail, (field, value) => written.push([field, value]))).toBe(true);
    expect(written).toEqual([
      ["sessionId", "fx-1"],
      ["chatStreaming", true],
      ["identityProjectId", "alpha"],
    ]);
  });

  it("a bridge that is not a rail (offline, a stand-in) writes nothing", () => {
    const written: unknown[] = [];
    expect(mirrorSession(null, () => written.push(1))).toBe(false);
    expect(mirrorSession({ request: async () => undefined }, () => written.push(1))).toBe(false);
    expect(written).toEqual([]);
  });

  it("the values follow the source at each call", () => {
    let busy = false;
    const live = { sessionId: () => "s", busy: () => busy, project: () => "" };
    expect(mirrorValues(live)[1]).toEqual(["chatStreaming", false]);
    busy = true;
    expect(mirrorValues(live)[1]).toEqual(["chatStreaming", true]);
  });
});

describe("the frozen dispatch reads shell2's session", () => {
  let loaded: Classic | null = null;
  afterEach(() => resetWorkspace());
  afterAll(async () => {
    loaded?.release();
    (await import("../../src/commands/slash")).resetSlashCatalogCache();
  });

  it("/fork reaches session.fork with shell2's session id (no 'no active session')", async () => {
    resetWorkspace();
    const made: Array<[string, unknown]> = [];
    const raw = { request: async () => ({}) } as ClassicRail;
    const rail = railThrough(raw, {
      request: async (method, params) => {
        made.push([method, params]);
        if (method === "list_slash_commands") return { commands: [] };
        return { session_id: "fx-2", name: "fork" };
      },
      ...source("fx-1", false, "alpha"),
    });
    const shown: string[] = [];
    const output = new OutputCollector((one) => shown.push(JSON.stringify(one)));
    const sinks = { output, route: () => undefined, toast: (t: string) => shown.push(t), submit: () => undefined, setDraft: () => undefined };
    loaded = await loadClassic({ bridge: () => rail, sinks });
    output.begin("/fork");
    await loaded.backend.dispatch("/fork");
    for (let wait = 0; wait < 50 && !made.some(([m]) => m === "session.fork"); wait += 1) await new Promise((r) => setTimeout(r, 10));
    output.end();
    expect(activeTab().sessionId).toBe("fx-1");
    expect(activeTab().identityProjectId).toBe("alpha");
    expect(made).toContainEqual(["session.fork", { session_id: "fx-1" }]);
    expect(shown.join("\n")).not.toContain("no active session");
  });

  it("G5: /save is refused while shell2's turn runs (the classic busy flag is mirrored)", async () => {
    resetWorkspace();
    const made: string[] = [];
    const rail = railThrough({ request: async () => ({}) } as ClassicRail, {
      request: async (method) => {
        made.push(method);
        return method === "list_slash_commands" ? { commands: [] } : {};
      },
      ...source("fx-1", true, "alpha"),
    });
    const shown: string[] = [];
    const output = new OutputCollector((one) => shown.push(JSON.stringify(one)));
    const sinks = { output, route: () => undefined, toast: (t: string) => shown.push(t), submit: () => undefined, setDraft: () => undefined };
    loaded = await loadClassic({ bridge: () => rail, sinks });
    output.begin("/save");
    await loaded.backend.dispatch("/save");
    output.end();
    expect(activeTab().chatStreaming).toBe(true);
    const { SAVE_WHILE_RUNNING } = await import("../../src/commands/save-command");
    expect(shown.join("\n")).toContain(SAVE_WHILE_RUNNING.slice(0, 20));
    expect(made.filter((method) => method.startsWith("knowledge"))).toEqual([]);
  });
});
