/** Stepping through a turn's citations (audit Ci4) and the preview of a
 * passage that cannot be read (Ci3); 2026-12-25. */

import { describe, expect, test } from "bun:test";
import { createRoot, createSignal } from "solid-js";
import { sessionView } from "../../../r4-console-core/src/view/index";
import { KEY } from "../../src/shell2/keys-vocab";
import { createSideController } from "../../src/shell2/tasks/controller";
import { citationSteps } from "../../src/shell2/viewers/citation-steps";
import { createViewerController } from "../../src/shell2/viewers/controller";
import type { ViewerTarget } from "../../src/shell2/viewers/types";
import { Log as CoreLog } from "../../../r4-console-core/tests/render/fixtures";

function cited() {
  const log = new CoreLog().turn(0, "t1", "cite");
  for (const n of [1, 2, 3]) {
    log.op(n, "artifact.add", { artifact: { id: `cite:a${n}`, kind: "citation", title: `[S${n}] doc ${n}`, ref: `S${n}`, producedBy: { turnId: "t1" } } });
    log.add(n, `t1/c${n}`, "artifact", { summary: `[S${n}] doc ${n}`, body: n === 3 ? "" : `preview ${n}\nsource: src-${n}`, ref: { artifactId: `cite:a${n}` } });
  }
  log.turn(10, "t2", "again");
  // Turn 2 cites passage 1 again: the artifact now names turn 2.
  log.op(11, "artifact.add", { artifact: { id: "cite:a1", kind: "citation", title: "[S1] doc 1", ref: "S1", producedBy: { turnId: "t2" } } });
  log.add(11, "t2/c1", "artifact", { summary: "[S1] doc 1", ref: { artifactId: "cite:a1" } });
  return log.view();
}

const first: ViewerTarget = { kind: "citation", sid: "s1", title: "[S1] doc 1", artifactId: "cite:a1", citeSid: "S1", turnId: "t1", sourceId: "src-1", preview: "preview 1" };

describe("citationSteps", () => {
  test("the citations of the turn it was opened from, in order, with their handles", () => {
    const steps = citationSteps(cited(), first)!;
    expect([steps.at, steps.of, steps.previous]).toEqual([1, 3, undefined]);
    expect(steps.next).toMatchObject({ citeSid: "S2", sourceId: "src-2", preview: "preview 2", turnId: "t1" });
    expect(citationSteps(cited(), steps.next!)).toMatchObject({ at: 2, of: 3, previous: { citeSid: "S1" }, next: { citeSid: "S3" } });
  });

  test("a turn with one citation, an unknown one and another kind have no steps", () => {
    expect(citationSteps(cited(), { ...first, turnId: "t2" } as ViewerTarget)).toBeUndefined();
    expect(citationSteps(cited(), { ...first, artifactId: "gone" } as ViewerTarget)).toBeUndefined();
    expect(citationSteps(cited(), { kind: "file", sid: "s1", title: "a", path: "a" })).toBeUndefined();
  });
});

function mount(answer: (sid: string) => Promise<unknown>) {
  return createRoot((dispose) => {
    const [version] = createSignal(0);
    const view = cited();
    const runtime = {
      sessionId: "s1",
      view: () => view,
      viewState: () => ({ order: ["s1"], sessions: { s1: view } }) as never,
      request: (_method: string, params?: Record<string, unknown>) => answer(String(params?.sid)),
      answerApproval: () => undefined,
      answerQuestion: () => undefined,
      inspectAgent: () => false,
    };
    const base = { runtime, toast: () => undefined, width: () => 80, height: () => 24, version, spinnerFrame: () => 0 };
    const viewers = createViewerController(base);
    const sides = viewers.wrap(createSideController({ ...base, copy: () => undefined, now: () => 0 }));
    const text = (): string => sides.frame().panel.map((row) => row.spans.map((part) => part.text).join("")).join("\n");
    return { viewers, sides, text, dispose };
  });
}
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));
const passage = async (sid: string) => ({ title: `doc ${sid}`, source_id: "src", text: `passage ${sid}` });

describe("the citation viewer", () => {
  test("the head says 1 of 3; `.` Enter goes to the next; Esc closes from any", async () => {
    const app = mount(passage);
    app.viewers.open(first);
    await settle();
    expect(app.text().split("\n")[0]).toContain("citation 1 of 3");
    for (const n of [2, 3]) {
      app.sides.key(".");
      app.sides.key("enter");
      await settle();
      expect(app.text()).toContain(`citation ${n} of 3`);
      expect(app.text()).toContain(`passage S${n}`);
    }
    app.sides.key(".");
    expect(app.viewers.state()?.menu?.items.map((item) => item.label)).toEqual(["previous citation", "read again"]);
    app.sides.key("escape");
    app.sides.key("escape");
    expect(app.viewers.state()).toBeNull();
    app.dispose();
  });

  test("a failed read shows the row's preview and why; F5 reads the passage", async () => {
    let down = true;
    const app = mount(async (sid) => (down ? Promise.reject(new Error("gateway unreachable")) : passage(sid)));
    app.viewers.open(first);
    await settle();
    expect(app.text().replace(/\s+/gu, " ")).toContain("preview only: the full passage could not be read: gateway unreachable · f5 retry");
    expect(app.text()).toContain("preview 1");
    expect(app.sides.ui().keys).toEqual([KEY.retry, KEY.actions, KEY.close]);
    down = false;
    app.sides.key("f5");
    await settle();
    expect(app.text()).toContain("passage S1");
    expect(app.text()).not.toContain("preview only");
    app.dispose();
  });

  test("a reply that is no passage shows the preview too; without a preview the plain error stays", async () => {
    const app = mount(async () => ({ nothing: true }));
    app.viewers.open(first);
    await settle();
    expect(app.text()).toContain("preview only");
    app.viewers.open({ ...first, preview: undefined } as ViewerTarget);
    await settle();
    expect(app.text()).toContain("could not load the citation: the citation is not readable");
    expect(app.sides.ui().keys).toEqual([KEY.retry, KEY.close]);
    app.dispose();
  });
});
