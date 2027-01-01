/** The merged model list (src/lib/models-merge.ts, a pure helper both
 * shells use; next-shell parity wave 2026-12-24, audit rows IC-04, IC-05,
 * C-3, slash A14). On the old code: `problems` (objects on the wire) were
 * read as strings, so a failed probe was never reported; a registry model
 * nobody served was listed as if it ran; the profile default was dropped. */

import { describe, expect, it } from "bun:test";
import { REGISTRY_SOURCE, mergeModels, probeProblems, problemText } from "../../src/lib/models-merge";

describe("probeProblems", () => {
  it("the wire's objects, a bare string, nothing else", () => {
    const reply = { problems: [{ source: "s3", error: "boom" }, "bare", { source: "", error: "" }, 7, null, "  "] };
    expect(probeProblems(reply)).toEqual([{ source: "s3", error: "boom" }, { source: "", error: "bare" }]);
    expect(probeProblems({ problems: "x" })).toEqual([]);
    expect(probeProblems(undefined)).toEqual([]);
    expect([problemText({ source: "s", error: "e" }), problemText({ source: "", error: "e" })]).toEqual(["s: e", "e"]);
  });
});

describe("mergeModels", () => {
  it("the profile default and a granted model keep their flags", () => {
    const merged = mergeModels({ models: { models: [{ name: "a", source: "s1", is_profile_default: true, visibility_source: "grant" }, { name: "b", source: "s1" }], current: "b" } });
    expect(merged.models).toEqual([
      { name: "b", label: "", source: "s1", status: "" },
      { name: "a", label: "", source: "s1", status: "", is_profile_default: true, shared: true },
    ]);
  });

  it("a registry model that does not run is stopped and startable, never `running`", () => {
    const merged = mergeModels({ models: { models: [] }, up: { models: [{ name: "c", running: false, label: "C" }, { name: "d", running: true, source: "fx" }] } });
    expect(merged.models).toEqual([
      { name: "c", label: "C", source: REGISTRY_SOURCE, status: "stopped", startable: true },
      { name: "d", label: "", source: "fx", status: "running" },
    ]);
  });

  it("a bare name is dropped for its qualified twin: `provider/name` and `name@source`", () => {
    const merged = mergeModels({ models: { models: [{ name: "p/b", source: "s2" }, { name: "k@s1", source: "s1" }] }, up: { models: [{ name: "b", running: true }, { name: "k", running: true }, { name: "z", running: true }] } });
    expect(merged.models.map((one) => one.name)).toEqual(["p/b", "k@s1", "z"]);
  });

  it("an empty list says why: the first problem, with its source", () => {
    const merged = mergeModels({ models: { models: [], problems: [{ source: "s3", error: "boom" }, { source: "s4", error: "x" }] } });
    expect(merged.empty).toBe("s3: boom");
    expect(merged.problems).toHaveLength(2);
    expect(mergeModels({ models: { models: [{ name: "a" }], problems: [{ source: "s3", error: "boom" }] } }).empty).toBe("");
  });
});
