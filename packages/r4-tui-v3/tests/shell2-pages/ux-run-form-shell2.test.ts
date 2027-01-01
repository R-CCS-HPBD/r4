/**
 * The run form asks once before it starts a run, and keeps what was typed
 * (UX review 2026-12-30, findings tui-next rubric-05, persona-11 and the
 * Thread line of rubric-17).
 */

import { describe, expect, it } from "bun:test";
import { rowText } from "../../../r4-console-core/src/render/index";
import { type PagesHost, PagesController, formRef, runFailedText } from "../../src/shell2/pages/controller";
import { FormMemory } from "../../src/shell2/pages/form-memory";
import { applyFormKey, formFooterKeys, formLines, formPromptText } from "../../src/shell2/pages/run-form-view";
import { REVIEW_NO_PROJECT, REVIEW_WHAT, reviewLines } from "../../src/shell2/pages/run-review";
import type { RunField, RunForm } from "../../src/shell2/pages/types";
import { initialNav } from "../../src/shell2/state/nav";
import { SessionRuntime } from "../../src/shell2/state/runtime";
import { composeScreen } from "../../src/shell2/state/screen";
import { FakeBridge, initResult, settle } from "../shell2/helpers";

const T = Date.UTC(2026, 11, 30, 12, 0, 0);

function field(name: string, over: Partial<RunField> = {}): RunField {
  return { name, type: "string", required: false, description: "", value: "", ...over };
}

function form(over: Partial<RunForm> = {}): RunForm {
  return { workflow: "fit-residuals", version: "1.2.0", description: "", fields: [field("picks", { required: true }), field("order", { type: "integer", value: "1" })], selected: 0, error: "", ...over };
}

function press(start: RunForm, chords: readonly string[]): RunForm {
  return chords.reduce((now, chord) => applyFormKey(now, chord).form, start);
}

const texts = (rows: readonly unknown[]): string[] => rows.map((row) => rowText(row as never));

describe("the run form: a default is replaced, not added to (persona-11)", () => {
  it("typing in a field that holds its default replaces it", () => {
    const typed = press(form({ selected: 1 }), ["2"]);
    expect(typed.fields[1]?.value).toBe("2");
    expect(typed.touched).toEqual(["order"]);
    // Once edited, typing adds.
    expect(press(typed, ["5"]).fields[1]?.value).toBe("25");
  });

  it("backspace edits the default instead: what is typed after it is added", () => {
    const start = form({ fields: [field("path", { value: "/data/a" })] });
    expect(press(start, ["backspace", "b"]).fields[0]?.value).toBe("/data/b");
  });

  it("the prompt row says which of the two typing does", () => {
    expect(formPromptText(form())).toBe("type to edit · field 1 of 2");
    expect(formPromptText(form({ selected: 1 }))).toBe("type to replace the default · field 2 of 2");
    expect(formPromptText(press(form({ selected: 1 }), ["2"]))).toBe("type to edit · field 2 of 2");
  });
});

describe("the run form: the review stage (rubric-05)", () => {
  const review = form({ stage: "review", project: "fixture-alpha", fields: [field("picks", { required: true, value: "/data/long/path/picks.csv" }), field("order", { type: "integer", value: "1" }), field("plot")] });

  it("names the workflow, every value and the project, and what Enter does", () => {
    const shown = texts(formLines(review, 80, 12));
    expect(shown[0]).toBe(" ▶ Start fit-residuals @1.2.0?");
    expect(shown).toContain("   picks*   /data/long/path/picks.csv");
    expect(shown).toContain("   order    1");
    expect(shown).toContain("   plot     not set");
    expect(shown).toContain("   project  fixture-alpha");
    expect(shown).toContain(` ${REVIEW_WHAT}`);
    expect(shown).toHaveLength(12);
  });

  it("says whose project applies when the session has none", () => {
    const { project: _project, ...none } = review;
    expect(texts(reviewLines(none, 80, 12))).toContain(`   project  ${REVIEW_NO_PROJECT}`);
  });

  it("a value wider than the page wraps: nothing of it is cut", () => {
    const path = `/data/${"very-long-directory/".repeat(6)}picks.csv`;
    const shown = texts(reviewLines(form({ stage: "review", fields: [field("picks", { value: path })] }), 40, 20));
    expect(shown.join("").replace(/\s+/gu, "")).toContain(path);
    for (const row of shown) expect(row.length).toBeLessThanOrEqual(40);
  });

  it("a narrow page wraps what Enter does, and a short one says that values are left out", () => {
    const narrow = texts(reviewLines(review, 40, 14));
    expect(narrow.join(" ").replace(/\s+/gu, " ")).toContain(REVIEW_WHAT);
    const short = texts(reviewLines(review, 80, 5));
    expect(short).toHaveLength(5);
    expect(short[0]).toBe(" ▶ Start fit-residuals @1.2.0?");
    // 2026-12-31: the first values are on screen, and the last row says how to see the rest.
    expect(short.slice(1, 4)).toEqual(["   picks*   /data/long/path/picks.csv", "   order    1", "   plot     not set"]);
    expect(short.at(-1)).toBe("   up/down shows the rest · 1-3 of 6");
  });

  it("2026-12-31: a short review scrolls to every value and to what Enter does; nothing is out of reach", () => {
    const size = { width: 40, height: 5 };
    const seen = new Set<string>();
    let now = review;
    for (let n = 0; n < 12; n += 1) {
      for (const row of texts(formLines(now, size.width, size.height))) seen.add(row.trim());
      now = applyFormKey(now, "down", size).form;
    }
    for (const part of ["picks*   /data/long/path/picks.csv", "order    1", "plot     not set", "project  fixture-alpha", "this starts a run of the workflow: it", "uses compute time"]) expect([...seen]).toContain(part);
    // The last rows stay on screen at the end; Down there changes nothing.
    expect(applyFormKey(now, "down", size).form).toBe(now);
    expect(texts(formLines(now, 40, 5)).at(-1)).toBe(`   up/down shows the rest · 5-7 of 7`);
    // PgUp is back at the top; Up there changes nothing; every row fits the width.
    const top = applyFormKey(now, "pageup", size).form;
    expect(applyFormKey(applyFormKey(top, "pageup", size).form, "up", size).form.reviewTop ?? 0).toBe(0);
    for (const row of texts(formLines(now, 40, 5))) expect(row.length).toBeLessThanOrEqual(40);
    // A review that fits does not scroll, and Esc forgets the place.
    expect(applyFormKey(review, "down", { width: 80, height: 12 }).form).toBe(review);
    expect(applyFormKey(now, "escape", size).form.reviewTop).toBeUndefined();
    // Two rows: the head and a value. One row: a value.
    expect(texts(reviewLines(review, 80, 2))).toEqual([" ▶ Start fit-residuals @1.2.0?", "   picks*   /data/long/path/picks.csv"]);
    expect(texts(reviewLines(review, 80, 1))).toEqual(["   picks*   /data/long/path/picks.csv"]);
  });

  it("Enter starts, Esc is back at the fields, nothing else acts", () => {
    expect(applyFormKey(review, "enter").effect).toEqual({ kind: "submit" });
    const back = applyFormKey(review, "escape");
    expect(back.effect).toBeUndefined();
    expect(back.form.stage).toBeUndefined();
    expect(back.form.fields).toBe(review.fields);
    for (const chord of ["a", "tab", "backspace", "ctrl+u", "down"]) expect(applyFormKey(review, chord)).toEqual({ form: review });
  });

  it("the footer names the keys of each stage", () => {
    // 2026-12-31: Tab first, the key a narrow footer drops first (`pane.ts`).
    expect(formFooterKeys(2)).toEqual(["tab next", "enter review", "esc back"]);
    expect(formFooterKeys(1)).toEqual(["tab next", "enter review", "esc close"]);
    expect(formFooterKeys(1, "review")).toEqual(["enter start", "esc back"]);
  });
});

describe("FormMemory (persona-11)", () => {
  it("brings the edited values back into a fresh form of the same workflow and version", () => {
    const memory = new FormMemory();
    memory.keep(press(form(), [..."/data/picks.csv"]));
    const again = memory.restore(form());
    expect(again.fields.map((one) => one.value)).toEqual(["/data/picks.csv", "1"]);
    expect(again.restored).toBe(true);
    expect(formPromptText(again)).toBe("your earlier values are back · ^U clears a field · field 1 of 2");
    // A restored value is the user's: typing adds to it.
    expect(press(again, ["x"]).fields[0]?.value).toBe("/data/picks.csvx");
    expect(press(again, ["x"]).restored).toBeUndefined();
    // Another version starts from its defaults.
    expect(memory.restore(form({ version: "2.0.0" })).fields[0]?.value).toBe("");
    // Twice is once.
    expect(memory.restore(again)).toBe(again);
  });

  it("a form nobody edited keeps nothing; forget drops what was kept", () => {
    const memory = new FormMemory();
    memory.keep(form());
    expect(memory.has(form())).toBe(false);
    memory.keep(press(form(), ["a"]));
    expect(memory.has(form())).toBe(true);
    memory.forget(form());
    const fresh = form();
    expect(memory.restore(fresh)).toBe(fresh);
  });
});

// ── on the controller ───────────────────────────────────────────────────────

const DESCRIBE = {
  workflow_name: "fit-residuals",
  version: "1.2.0",
  description: "fit a line",
  parameter_schema: { type: "object", properties: { picks: { type: "string" }, order: { type: "integer", default: 1 } }, required: ["picks"] },
};

async function rig(extra: Partial<PagesHost> = {}) {
  const bridge = new FakeBridge();
  bridge.initResult = initResult();
  const runtime = new SessionRuntime({ bridge, now: () => T });
  const toasts: string[] = [];
  const records: string[] = [];
  /** What Enter on each recorded line runs. */
  const opens: Array<string | undefined> = [];
  const pages = new PagesController({
    host: { request: (m, p, t) => runtime.request(m, p, t), view: () => runtime.view(), bridge: () => runtime.status, exceptions: () => runtime.exceptions(), ...extra },
    now: () => T,
    onChange: () => undefined,
    toast: (text) => toasts.push(text),
    record: (sid, text, open) => {
      records.push(`${sid}: ${text}`);
      opens.push(open);
    },
  });
  await runtime.start();
  await settle();
  const answer = async (method: string, value: unknown): Promise<void> => {
    bridge.requests.findLast((made) => made.method === method)?.resolve(value);
    await settle();
    await settle();
  };
  const fail = async (method: string, message: string): Promise<void> => {
    bridge.requests.findLast((made) => made.method === method)?.reject(new Error(message));
    await settle();
    await settle();
  };
  const frame = (width = 80): string[] => {
    const base = composeScreen({ view: runtime.view(), width, height: 24, now: T, spinnerFrame: 0, nav: initialNav(), queued: [], exceptions: [] });
    const screen = pages.page(base, width, "");
    return [...screen.header, ...screen.thread, ...screen.composer, ...screen.footer].map(rowText);
  };
  const sent = (): number => bridge.requests.filter((made) => made.method === "workflow.run").length;
  const keys = (chords: readonly string[]): void => chords.forEach((chord) => pages.key(chord));
  const openForm = async (): Promise<void> => {
    pages.command("/run fit-residuals");
    await answer("workflow_describe", DESCRIBE);
  };
  return { bridge, runtime, pages, toasts, records, opens, answer, fail, frame, sent, keys, openForm };
}

describe("starting a run asks once (rubric-05)", () => {
  it("Enter in the first field starts nothing: it shows what would start; Enter there starts it", async () => {
    const r = await rig();
    await r.openForm();
    r.keys([..."picks.csv", "enter"]);
    expect(r.sent()).toBe(0);
    const shown = r.frame();
    expect(shown.join("\n")).toContain("▶ Start fit-residuals @1.2.0?");
    expect(shown).toContain("   picks*   picks.csv");
    expect(shown).toContain("   order    1");
    expect(shown).toContain("   project  example");
    expect(shown.at(-1)).toMatch(/ enter start · esc back · f1 help$/u);
    r.keys(["enter"]);
    expect(r.sent()).toBe(1);
  });

  it("Esc in the review is back at the fields with every value; the form is not closed", async () => {
    const r = await rig();
    await r.openForm();
    r.keys([..."picks.csv", "enter", "escape"]);
    expect(r.pages.top()?.kind).toBe("form");
    expect(r.frame().join("\n")).toContain("picks*  picks.csv");
    expect(r.frame().at(-1)).toMatch(/ tab next · enter review · esc close · f1 help$/u);
    expect(r.sent()).toBe(0);
  });

  it("2026-12-31: at 40 columns the footer of the fields still names Enter, the way to the review", async () => {
    const r = await rig();
    await r.openForm();
    const foot = r.frame(40).at(-1) ?? "";
    expect(foot.length).toBeLessThanOrEqual(40);
    // It read `tab next · esc close · f1 help`: the key that starts was the one dropped.
    expect(foot).toContain("enter review · esc close");
    r.keys([..."picks.csv", "enter"]);
    expect(r.frame(40).at(-1)).toContain("enter start · esc back");
  });

  it("a value that cannot be sent is refused on the fields, before any review", async () => {
    const r = await rig();
    await r.openForm();
    r.keys(["enter"]);
    expect(r.frame().join("\n")).toContain("✗ picks is required");
    expect(r.frame().join("\n")).not.toContain("Start fit-residuals");
  });
});

describe("a form that is left keeps its values (persona-11)", () => {
  it("Esc and open again: the typed path and the edited number are back, and the form says so", async () => {
    const r = await rig();
    await r.openForm();
    r.keys([..."/data/long/path/picks.csv", "tab", "3", "escape"]);
    expect(r.pages.isOpen()).toBe(false);
    expect(r.toasts.at(-1)).toBe("left the form: your values are kept for the next time it opens");
    await r.openForm();
    const shown = r.frame().join("\n");
    expect(shown).toContain("picks*  /data/long/path/picks.csv");
    expect(shown).toContain("order   3");
    expect(shown).toContain("your earlier values are back · ^U clears a field · field 1 of 2");
  });

  it("a form nobody typed in closes without a word", async () => {
    const r = await rig();
    await r.openForm();
    r.keys(["escape"]);
    expect(r.toasts).toEqual([]);
  });

  it("a run that started forgets them; one that did not start keeps them and says where they are", async () => {
    const r = await rig();
    await r.openForm();
    r.keys([..."a.csv", "enter", "enter"]);
    await r.fail("workflow.run", "policy: workflows are off");
    expect(r.toasts.at(-1)).toBe("run of fit-residuals did not start: policy: workflows are off · /run fit-residuals@1.2.0 opens the form with your values");
    await r.openForm();
    expect(r.frame().join("\n")).toContain("picks*  a.csv");
    r.keys(["enter", "enter"]);
    await r.answer("workflow.run", { execution_id: "wf-1", status: "submitted" });
    await r.openForm();
    expect(r.frame().join("\n")).toContain("picks*  <string>");
  });
});

describe("2026-12-31: the line of a run that did not start names the form's own version (persona-11)", () => {
  const OLD = { ...DESCRIBE, version: "1.0.0" };

  it("a form of another version: the line's command opens that version, with the values", async () => {
    const r = await rig();
    r.pages.command("/run fit-residuals@1.0.0");
    await r.answer("workflow_describe", OLD);
    r.keys([..."a.csv", "enter", "enter"]);
    await r.fail("workflow.run", "policy: off");
    const text = "run of fit-residuals did not start: policy: off · /run fit-residuals@1.0.0 opens the form with your values";
    expect(r.toasts.at(-1)).toBe(text);
    expect(r.records).toEqual([`${r.runtime.sessionId}: ${text}`]);
    expect(r.opens).toEqual(["/run fit-residuals@1.0.0"]);
    // What Enter on the line runs: the form of that version, the value in it.
    r.pages.command(r.opens[0] as string);
    expect(r.bridge.requests.findLast((made) => made.method === "workflow_describe")?.params).toMatchObject({ workflow_name: "fit-residuals", version: "1.0.0" });
    await r.answer("workflow_describe", OLD);
    const shown = r.frame().join("\n");
    expect(shown).toContain("fit-residuals @1.0.0");
    expect(shown).toContain("picks*  a.csv");
    expect(shown).toContain("your earlier values are back");
  });

  it("the bare name, which opens the default version, does not have them: the line must not name it", async () => {
    const r = await rig();
    r.pages.command("/run fit-residuals@1.0.0");
    await r.answer("workflow_describe", OLD);
    r.keys([..."a.csv", "enter", "enter"]);
    await r.fail("workflow.run", "policy: off");
    await r.openForm();
    expect(r.frame().join("\n")).toContain("picks*  <string>");
    expect(r.opens).not.toContain("/run fit-residuals");
  });

  it("a form without a version names the workflow alone", () => {
    expect(formRef("fit-residuals", "")).toBe("fit-residuals");
    expect(formRef("fit-residuals", "1.2.0")).toBe("fit-residuals@1.2.0");
    expect(runFailedText("fit", "boom", true)).toBe("run of fit did not start: boom · /run fit opens the form with your values");
    expect(runFailedText("fit", "boom", false, "fit@2")).toBe("run of fit did not start: boom · /run fit@2 opens the form again");
  });
});

describe("a started run leaves a line for the Thread (rubric-17)", () => {
  it("names the workflow, the run id and its state, for the session it was started in", async () => {
    const r = await rig({ openRun: () => undefined });
    await r.openForm();
    r.keys([..."a.csv", "enter", "enter"]);
    await r.answer("workflow.run", { execution_id: "wf-fixture-01", status: "submitted" });
    expect(r.records).toEqual([`${r.runtime.sessionId}: started fit-residuals · wf-fixture-01 · submitted · /workflow graph wf-fixture-01 follows it`]);
    // 2026-12-31: Enter on that line opens the run it names.
    expect(r.opens).toEqual(["/workflow graph wf-fixture-01"]);
  });

  it("2026-12-31: a run that did not start leaves a line too (the form is closed, the toast goes), and Enter on it opens the form", async () => {
    const r = await rig();
    await r.openForm();
    r.keys([..."a.csv", "enter", "enter"]);
    expect(r.pages.isOpen()).toBe(false);
    await r.fail("workflow.run", "policy: workflows are off");
    const text = "run of fit-residuals did not start: policy: workflows are off · /run fit-residuals@1.2.0 opens the form with your values";
    expect(r.records).toEqual([`${r.runtime.sessionId}: ${text}`]);
    expect(r.opens).toEqual(["/run fit-residuals@1.2.0"]);
    expect(r.toasts.at(-1)).toBe(text);
  });

  it("2026-12-31: a reply without a run id leaves a line Enter does not open", async () => {
    const r = await rig();
    await r.openForm();
    r.keys([..."a.csv", "enter", "enter"]);
    await r.answer("workflow.run", { status: "submitted" });
    expect(r.records).toEqual([`${r.runtime.sessionId}: started fit-residuals · submitted`]);
    expect(r.opens).toEqual([undefined]);
  });
});
