/** `focusAsk` (the join of lanes UX-S3 and UX-S4, 2026-11-27): Enter on a
 * Needs you row of the Tasks list opens that Ask's card in the dock. */

import { describe, expect, it } from "bun:test";
import { focusAsk } from "../../src/shell2/dock/focus";
import { initialDock } from "../../src/shell2/dock/types";
import { approval, question } from "./helpers";

describe("focusAsk", () => {
  it("an open Ask takes the focus, fresh; `seen` stays", () => {
    const state = { ...initialDock(), seen: ["approval:7"] };
    const next = focusAsk(state, [approval(), question()], question().id);
    expect(next).toEqual({ focus: question().id, stage: "choose", selected: 0, note: "", seen: ["approval:7"] });
  });

  it("the Ask that has the focus keeps its card as it is", () => {
    const state = { ...initialDock(), focus: "approval:7", selected: 2 };
    expect(focusAsk(state, [approval()], "approval:7")).toBe(state);
  });

  it("an Ask that is not open changes nothing", () => {
    const state = initialDock();
    expect(focusAsk(state, [approval()], "approval:99")).toBe(state);
  });
});
