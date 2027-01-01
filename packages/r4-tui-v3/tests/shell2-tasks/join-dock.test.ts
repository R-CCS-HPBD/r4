/** The join of lanes UX-S3 and UX-S4 (2026-11-27): with the dock mounted,
 * Ctrl+G and a Needs you row open the card through the dock (`SideAsks`),
 * never through `ThreadUi.answering`. Pure controller, fake dock. */

import { describe, expect, test } from "bun:test";
import { createRoot, createSignal } from "solid-js";

import { type ViewState, sessionView } from "../../../r4-console-core/src/view/index";
import { NO_ASK_WAITING, type SideAsks, type SideRuntime, createSideController } from "../../src/shell2/tasks/controller";
import { Log, NOW, TEAM, fold, mouse, paperReview } from "./fixtures";

/** A dock that records what the Tasks region asked of it. */
class FakeAsks implements SideAsks {
  calls: string[] = [];
  card = false;
  constructor(private readonly open_: number) {}
  next(): boolean {
    this.calls.push("next");
    if (this.open_ > 0) this.card = !this.card;
    return this.open_ > 0;
  }
  open(askId: string, grant?: string): void {
    this.calls.push(grant === undefined ? `open ${askId}` : `open ${askId} on ${grant}`);
    this.card = true;
  }
  hasCard(): boolean {
    return this.card;
  }
}

function mount(state: ViewState, asks: FakeAsks) {
  return createRoot((dispose) => {
    const [version] = createSignal(0);
    const runtime: SideRuntime = {
      sessionId: "s1",
      view: () => sessionView(state, "s1")!,
      viewState: () => state,
      request: () => Promise.resolve(null),
      answerApproval: () => undefined,
      answerQuestion: () => undefined,
      inspectAgent: () => false,
    };
    const toasts: string[] = [];
    const sides = createSideController({
      runtime,
      toast: (text) => toasts.push(text),
      copy: () => undefined,
      width: () => 80,
      height: () => 24,
      now: () => NOW,
      spinnerFrame: () => 0,
      version,
      asks,
    });
    return { sides, toasts, dispose };
  });
}

describe("Ctrl+G with the dock mounted", () => {
  test("from the composer: the dock's next Ask; the side state names no card", () => {
    const asks = new FakeAsks(1);
    const app = mount(fold(paperReview()), asks);
    expect(app.sides.globalKey("ctrl+g")).toBe(true);
    expect(asks.calls).toEqual(["next"]);
    expect(app.sides.ui().answering).toBeUndefined();
    app.dispose();
  });

  test("from the list with no card: the list closes and the dock opens the oldest Ask", () => {
    const asks = new FakeAsks(1);
    const app = mount(fold(paperReview()), asks);
    app.sides.globalKey("ctrl+t");
    app.sides.key("ctrl+g");
    expect(asks.calls).toEqual(["next"]);
    expect(asks.card).toBe(true);
    expect(app.sides.hasKeys()).toBe(false);
    app.dispose();
  });

  test("from the list over a card: the list and its menu close, the card keeps the keys", () => {
    const asks = new FakeAsks(1);
    asks.card = true;
    const app = mount(fold(paperReview()), asks);
    app.sides.globalKey("ctrl+t");
    app.sides.key("down");
    app.sides.key(".");
    expect(app.sides.side().menu).not.toBeNull();
    app.sides.key("ctrl+g");
    expect(asks.calls).toEqual([]);
    expect(asks.card).toBe(true);
    expect(app.sides.side().menu).toBeNull();
    expect(app.sides.hasKeys()).toBe(false);
    app.dispose();
  });

  test("no Ask here, one in another session: a toast names it and the list keeps the keys", () => {
    const asks = new FakeAsks(0);
    const app = mount(fold(new Log("s1"), mouse().ask("approval:9", NOW - 30_000)), asks);
    app.sides.globalKey("ctrl+t");
    app.sides.key("ctrl+g");
    expect(app.toasts).toEqual(['a request waits in session "mouse"']);
    expect(app.sides.hasKeys()).toBe(true);
    app.dispose();
  });

  test("no Ask anywhere: the dock's words", () => {
    const app = mount(fold(new Log("s1")), new FakeAsks(0));
    app.sides.globalKey("ctrl+g");
    expect(app.toasts).toEqual([NO_ASK_WAITING]);
    app.dispose();
  });
});

describe("a Needs you row with the dock mounted", () => {
  test("Enter enters the asking Task and the dock opens its card", () => {
    const asks = new FakeAsks(1);
    const app = mount(fold(paperReview()), asks);
    app.sides.globalKey("ctrl+t");
    app.sides.key("enter");
    expect(app.sides.taskId()).toBe("role:reviewer");
    expect(app.sides.side().path.taskIds).toEqual([TEAM, "role:reviewer"]);
    expect(asks.calls).toEqual(["open a1"]);
    expect(app.sides.side().answering).toBeUndefined();
    expect(app.sides.ui().answering).toBeUndefined();
    app.dispose();
  });
});

// UX review 2026-12-30 (decision D1, review of slice 1): the digit of
// `always` closed the list and showed the choices with `once` selected and
// no word of why nothing was sent.
describe("the digit of a standing grant with the dock mounted", () => {
  test("`2` on an approval sends nothing and opens its card on the grant's own question", () => {
    const options = ["once", "always", "reject"].map((id) => ({ id, label: id }));
    const ask = { id: "approval:7", kind: "approval", prompt: "run this?", options, allowNote: false };
    const asks = new FakeAsks(1);
    const app = mount(fold(new Log("s1", "x").push("ask.open", NOW - 1000, { ask })), asks);
    app.sides.globalKey("ctrl+t");
    app.sides.key("2");
    expect(asks.calls).toEqual(["open approval:7 on always"]);
    expect(app.sides.side().granting).toBeUndefined();
    expect(app.sides.hasKeys()).toBe(false);
    app.dispose();
  });
});
