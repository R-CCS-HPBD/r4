/** The verb menu of a viewer (2026-12-24): what `.` offers, by what is shown. */

import { describe, expect, test } from "bun:test";
import type { ViewerState, ViewerTarget } from "../../src/shell2/viewers/types";
import { CONFIRM_PREFIX, KEEP_ID, KEEP_LABEL, KIND_VERBS, chosenVerb, verbsTitle, viewerVerbs } from "../../src/shell2/viewers/verbs";

const of = (target: ViewerTarget, zoom?: boolean): ViewerState => ({ target, load: { phase: "loading" }, scroll: 0, follow: false, ...(zoom === undefined ? {} : { zoom }) });

const RUN: ViewerTarget = { kind: "dag", sid: "s1", title: "run fxwf-run-0001", executionId: "fxwf-run-0001" };
const FILE: ViewerTarget = { kind: "file", sid: "s1", title: "src/fit.py", path: "src/fit.py" };
const REPORT: ViewerTarget = { kind: "report", sid: "s1", title: "team fx", source: "teamup", id: "t1" };

describe("viewerVerbs", () => {
  test("a kind's own verbs come first, then the whole page and read again", () => {
    // 2026-12-24 (WJ-10): a run has its own verbs (`run-verbs.test.ts`); the common ones close the list.
    expect(viewerVerbs(of(RUN), { zoomable: true }).slice(-3)).toEqual([
      { id: "copy", label: "copy run id", run: { kind: "copy", text: "fxwf-run-0001", done: "copied fxwf-run-0001" } },
      { id: "zoom", label: "wide: the whole page", run: { kind: "zoom" } },
      { id: "reload", label: "read again", run: { kind: "reload" } },
    ]);
    expect(viewerVerbs(of(FILE), { zoomable: true })[0]).toMatchObject({ label: "copy path", run: { kind: "copy", text: "src/fit.py" } });
  });

  test("the zoom verb names where the viewer goes, and is absent where it has no column", () => {
    expect(viewerVerbs(of(RUN, true), { zoomable: true }).find((verb) => verb.id === "zoom")?.label).toBe("side: beside the chat");
    expect(viewerVerbs(of(RUN), { zoomable: false }).map((verb) => verb.id)).toEqual(["logs", "traces", "results", "copy", "reload"]);
  });

  test("a kind with no verb of its own still has the common ones; ids are unique", () => {
    expect(KIND_VERBS.report).toBeUndefined();
    expect(viewerVerbs(of(REPORT), { zoomable: false })).toEqual([{ id: "reload", label: "read again", run: { kind: "reload" } }]);
    for (const target of [RUN, FILE, REPORT]) {
      const ids = viewerVerbs(of(target), { zoomable: true }).map((verb) => verb.id);
      expect(new Set(ids).size).toBe(ids.length);
    }
  });

  test("the menu's title is the head row's title", () => {
    expect(verbsTitle(RUN)).toBe("run fxwf-run-0001");
  });
});

describe("chosenVerb (2026-12-24): a verb that cannot be taken back asks first", () => {
  const stop = { id: "stop", label: "stop the run", confirm: "stop run r1? it cannot be resumed", run: { kind: "rpc" as const, method: "workflow.cancel", params: { execution_id: "r1" }, done: "stop requested" } };
  const copy = { id: "copy", label: "copy run id", run: { kind: "copy" as const, text: "r1", done: "copied r1" } };

  test("a plain verb runs; a verb with a question opens a second menu of it and a way out", () => {
    expect(chosenVerb([stop, copy], "copy")).toEqual({ run: copy });
    expect(chosenVerb([stop, copy], "stop")).toEqual({
      ask: { title: "stop run r1? it cannot be resumed", verbs: [{ id: KEEP_ID, label: KEEP_LABEL }, { id: `${CONFIRM_PREFIX}stop`, label: "stop the run" }] },
    });
  });

  test("the confirmed id runs the verb; the way out and an id that is no verb any more do nothing", () => {
    expect(chosenVerb([stop, copy], `${CONFIRM_PREFIX}stop`)).toEqual({ run: stop });
    expect(chosenVerb([stop, copy], KEEP_ID)).toBeUndefined();
    // The run ended between the question and the answer: `stop` is no longer offered.
    expect(chosenVerb([copy], `${CONFIRM_PREFIX}stop`)).toBeUndefined();
  });
});
