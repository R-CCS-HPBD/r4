/**
 * `/btw` (2026-12-25; audit chat G33, slash A12 and A34): nothing was on
 * screen until the bridge had answered, then a page took the keys; only the
 * last answer could be read, and bare `/btw` did nothing.
 */

import { describe, expect, test } from "bun:test";
import { createRoot, createSignal } from "solid-js";
import { sessionView } from "../../../r4-console-core/src/view/index";
import { KEY } from "../../src/shell2/keys-vocab";
import { type SideRuntime, createSideController } from "../../src/shell2/tasks/controller";
import { createViewerController } from "../../src/shell2/viewers/controller";
import { btwBody } from "../../src/shell2/viewers/render-btw";
import { BTW_ANSWERED, BTW_CLEARED, BTW_NONE, BTW_OFFLINE } from "../../src/shell2/viewers/side-questions";
import { runsState } from "../shell2-tasks/fixtures";

interface Call {
  method: string;
  params?: Record<string, unknown>;
  resolve(value: unknown): void;
  reject(error: Error): void;
}

function mount(online = true) {
  return createRoot((dispose) => {
    const [version, setVersion] = createSignal(0);
    const calls: Call[] = [];
    const runtime: SideRuntime & { sessionId: string } = {
      sessionId: "s1",
      view: () => sessionView(runsState(), "s1")!,
      viewState: () => runsState(),
      request: (method: string, params?: Record<string, unknown>) => new Promise((resolve, reject) => calls.push({ method, params, resolve, reject })),
      answerApproval: () => undefined,
      answerQuestion: () => undefined,
      inspectAgent: () => false,
    };
    const toasts: string[] = [];
    const base = { runtime, toast: (text: string) => void toasts.push(text), width: () => 120, height: () => 30, version, spinnerFrame: () => 0 };
    const viewers = createViewerController({ ...base, online: () => online });
    const sides = viewers.wrap(createSideController({ ...base, copy: () => undefined, now: () => 0 }));
    const rows = (): string[] => sides.frame().panel.map((row) => row.spans.map((part) => part.text).join("").replace("│", "").trimEnd());
    return { viewers, sides, runtime, calls, toasts, rows, dispose, bump: () => void setVersion((n) => n + 1) };
  });
}
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

describe("/btw", () => {
  test("the page is there at once and says it is answering; the answer comes into it", async () => {
    const app = mount();
    app.viewers.sideQuestion(" what is 2+2 ");
    await settle();
    expect(app.calls.map((call) => [call.method, call.params])).toEqual([["session.side_question", { question: "what is 2+2" }]]);
    expect(app.rows().join("\n")).toMatch(/▌ what is 2\+2\n.*⠋ answering…/u);
    app.calls[0]!.resolve({ answer: "4" });
    await settle();
    expect(app.rows()).toContain("    4");
    expect(app.toasts).toEqual([]);
    app.dispose();
  });

  test("the last five, newest first; the older ones are folded and Enter opens one", async () => {
    const app = mount();
    for (let n = 1; n <= 6; n += 1) {
      app.viewers.sideQuestion(`question ${n}`);
      app.calls.at(-1)!.resolve({ answer: `answer ${n}` });
      await settle();
    }
    const asked = app.rows().filter((text) => text.includes("question ")).map((text) => /question \d/u.exec(text)?.[0]);
    expect(asked).toEqual([6, 5, 4, 3, 2].map((n) => `question ${n}`));
    expect(app.rows().join("\n")).toContain("answer 6");
    expect(app.rows().join("\n")).not.toContain("answer 5");
    app.sides.key("down");
    expect(app.sides.ui().keys).toEqual([KEY.actions, KEY.open, KEY.close]);
    app.sides.key("enter");
    expect(app.rows().join("\n")).toContain("answer 5");
    app.dispose();
  });

  test("closed while it answers: a toast says it is there, no key is taken; bare /btw shows it", async () => {
    const app = mount();
    app.viewers.sideQuestion("why");
    await settle();
    app.sides.key("escape");
    app.calls[0]!.reject(new Error("model is busy"));
    await settle();
    expect(app.viewers.state()).toBeNull();
    expect(app.toasts).toEqual([BTW_ANSWERED]);
    app.viewers.sideQuestion("");
    await settle();
    expect(app.rows().join("\n")).toContain("✗ failed: model is busy");
    app.dispose();
  });

  test("clear forgets them, an answer on its way included; bare /btw then says there is none", async () => {
    const app = mount();
    app.viewers.sideQuestion("why");
    await settle();
    app.sides.key(".");
    app.sides.key(app.viewers.state()!.menu!.items.find((item) => item.id === "clear")!.key);
    app.calls[0]!.resolve({ answer: "late" });
    await settle();
    app.viewers.sideQuestion("");
    expect(app.toasts).toEqual([BTW_CLEARED, BTW_NONE]);
    expect(app.viewers.state()).toBeNull();
    app.dispose();
  });

  test("each session has its own; offline says why", async () => {
    const app = mount();
    app.viewers.sideQuestion("why");
    (app.runtime as { sessionId: string }).sessionId = "s2";
    app.bump();
    app.calls[0]!.resolve({ answer: "for s1" });
    await settle();
    app.viewers.sideQuestion("");
    expect(app.toasts).toEqual([BTW_NONE]);
    app.dispose();
    const off = mount(false);
    off.viewers.sideQuestion("why");
    expect([off.toasts, off.calls]).toEqual([[BTW_OFFLINE], []]);
    off.dispose();
  });

  test("ASCII mode, and an answer with an escape sequence, are safe; rows hold the width", () => {
    const { lines } = btwBody([{ id: 1, question: "q ".repeat(80), state: "failed", text: "\u001b]0;x\u0007 no" }], 40, { ascii: true });
    const rows = lines.map((line) => line.spans.map((part) => part.text).join(""));
    expect(rows.join("\n")).toContain("x failed:");
    for (const text of rows) {
      expect(text.length).toBeLessThanOrEqual(40);
      expect(text).not.toContain("\u001b");
    }
  });
});
