/** The pages of one row, the document kit, the machine rows, the start page
 * (src/shell2/pages/details.ts, doc-kit.ts, machine.ts, start.ts; next-shell
 * parity wave 2026-12-24, audit rows IC-03, IC-04, IC-06, IC-15, IC-16,
 * IC-28). None of these pages existed before the wave. */

import { describe, expect, it } from "bun:test";
import { modeLines, problemLines, projectStatusLines, sandboxLines, sandboxVerbs } from "../../src/shell2/pages/details";
import { heading, knownRow, note, row, stateRow, wrapDoc } from "../../src/shell2/pages/doc-kit";
import { machineHost, machineItems, machineSummary } from "../../src/shell2/pages/machine";
import { startItems, startModelOf } from "../../src/shell2/pages/start";
import type { DocLine, SettingsSnapshot } from "../../src/shell2/pages/types";

const texts = (lines: readonly DocLine[]): string[] => lines.map((line) => line.map((one) => one.text).join("").trimEnd());

describe("the document kit", () => {
  it("a row wider than the page continues under its value, a note under its words: nothing is cut", () => {
    const doc = [heading("Head"), row("label", "one two three four five six seven eight nine ten"), note("a note that is longer than the page is wide by some words")];
    const wrapped = texts(wrapDoc(doc, 40));
    expect(wrapped).toEqual([" Head", "   label           one two three four", "                   five six seven eight", "                   nine ten", "   a note that is longer than the page", "   is wide by some words"]);
    expect(Math.max(...wrapped.map((one) => one.length))).toBeLessThanOrEqual(40);
    expect(wrapped.join(" ").replace(/\s+/gu, " ")).toContain("one two three four five six seven eight nine ten");
  });

  it("rows", () => {
    expect(knownRow("x", "")).toEqual([]);
    expect(knownRow("x", "y")).toHaveLength(1);
    expect(stateRow("umrs", "ok").at(-1)).toEqual({ text: "ok", style: "done" });
    expect(stateRow("umrs", "down").at(-1)).toEqual({ text: "down", style: "failed" });
    expect(texts([row("a-label-that-is-long", "v")])).toEqual(["   a-label-that-is-long v"]);
  });
});

describe("a source whose probe failed (IC-04)", () => {
  it("the whole error and what to do", () => {
    expect(texts(problemLines("fx-lab", "401"))).toEqual([
      " Probe of fx-lab",
      "   source          fx-lab",
      "   error           401",
      "",
      "   its models are not offered until the probe works: check the key and the address with /source, then f5 on the model list",
    ]);
  });
});

describe("what each mode runs (IC-15)", () => {
  const snap: SettingsSnapshot = { model: "", profileDefault: "", mode: "autopilot", venue: "", project: "", webAccess: "", sandbox: "", trustSource: "server", writeNeedsPlan: true };

  it("this session's mode with its trust source and the write rule, then a block per mode", () => {
    const lines = texts(modeLines(snap));
    expect(lines.slice(0, 6)).toEqual([" What each mode runs without asking", "   this session    autopilot(policy)", "   writes          refused outside a plan", "", " chat", "   read-only tools run; every other tool asks (card)"]);
    expect(lines).toContain(" plan");
    expect(lines).toContain(" autopilot (this session)");
    expect(lines.at(-1)).toContain("switch: Shift+Tab or /mode");
  });

  it("no snapshot: unknown, and the blocks all the same", () => {
    const lines = texts(modeLines(null));
    expect(lines[1]).toBe("   this session    unknown");
    expect(lines).toContain(" autopilot");
  });
});

describe("the sandbox page (IC-16)", () => {
  const on = { sandbox: { mode: "on", source: "session", backend: "bwrap", available: true, write_roots: ["/fx/work"], network: "blocked", tmp_dir: "/tmp/fx", detail: ["a", "b"] } };

  it("mode, backend, roots, network, and what it confines", () => {
    expect(texts(sandboxLines(on))).toEqual([
      " Local sandbox",
      "   mode            on (session)",
      "   backend         bwrap",
      "   writes          /fx/work",
      "   network         blocked",
      "   temp dir        /tmp/fx",
      "",
      " What the sandbox confines",
      "   a",
      "   b",
    ]);
  });

  it("the verbs are the other mode; none for a remote session or without a backend", () => {
    expect(sandboxVerbs(on)).toEqual(["off", "default-off"]);
    expect(sandboxVerbs({ sandbox: { mode: "off", available: true } })).toEqual(["on", "default-on"]);
    expect(sandboxVerbs({ sandbox: { mode: "remote" } })).toEqual([]);
    expect(sandboxVerbs({ sandbox: { mode: "off", available: false } })).toEqual([]);
    expect(sandboxVerbs(undefined)).toEqual([]);
  });

  it("remote, absent, unavailable", () => {
    expect(texts(sandboxLines({ sandbox: { mode: "remote" } }))[1]).toContain("runs on the server");
    expect(texts(sandboxLines(null))).toEqual([" Local sandbox", "   this bridge reports no sandbox"]);
    expect(texts(sandboxLines({ sandbox: { mode: "off", available: false, reason: "no bwrap" } }))).toEqual([" Local sandbox", "   mode            off", "   backend         unavailable: no bwrap"]);
  });
});

describe("a project's status (IC-28, slash A16)", () => {
  it("the server's summary field by field, lists shortened, records as blocks", () => {
    const reply = { status: { registered: true, sessions: 4, members: ["u1", "u2"], knowledge: { documents: 12 }, many: [1, 2, 3, 4, 5, 6, 7, 8] } };
    expect(texts(projectStatusLines("fx-a", reply, "fx-a"))).toEqual([
      " Project fx-a",
      "   current         yes",
      "   registered      true",
      "   sessions        4",
      "   members         u1, u2",
      "   many            1, 2, 3, 4, 5, 6, and 2 more",
      "",
      " knowledge",
      "   documents       12",
    ]);
  });

  it("no summary says so", () => {
    for (const reply of [{ status: {} }, {}, undefined, { status: "x" }]) {
      expect(texts(projectStatusLines("fx-a", reply, "fx-b"))).toEqual([" Project fx-a", "   current         no", "   the server has no summary of this project yet"]);
    }
  });
});

describe("this machine (IC-06)", () => {
  const reply = { resources: { cpu: { percent: 31 }, memory: { percent: 96, used: 61.4, total: 64 }, gpu: [{ index: 0, utilization: 85, temperature: 70 }], hostname: "fx-front" } };

  it("a state per row from the classic thresholds: 80 is high, 95 critical", () => {
    expect(machineItems(reply).map((one) => [one.title, one.state, one.right])).toEqual([
      ["CPU", "waiting", ""],
      ["Memory", "failed", "critical"],
      ["GPU 0", "blocked", "high"],
    ]);
    expect(machineItems(reply).every((one) => one.enterable === false)).toBe(true);
  });

  it("the host and the one-line summary of /status", () => {
    expect(machineHost(reply)).toBe("fx-front");
    expect(machineSummary(reply)).toEqual({ words: "CPU 31% · RAM 96%", level: "red" });
    expect(machineSummary(undefined)).toEqual({ words: "", level: "green" });
    expect(machineHost(undefined)).toBe("");
  });
});

describe("the models an endpoint can serve (IC-03)", () => {
  it("a model that runs already is not started again; any other starts on Enter", () => {
    const reply = { models: [{ name: "a", label: "A", source: "registry", running: true }, { name: "b", label: "b", running: false }, { name: "a" }, { name: "" }, 3] };
    expect(startItems(reply)).toEqual([
      { id: "start:a", group: "start", title: "a", detail: "A · registry", right: "running already", state: "running", enterable: false },
      { id: "start:b", group: "start", title: "b", detail: "", right: "enter starts it", state: "stopped" },
    ]);
    expect(startItems(undefined)).toEqual([]);
    expect([startModelOf("start:a"), startModelOf("models:a"), startModelOf("start:")]).toEqual(["a", null, null]);
  });
});
