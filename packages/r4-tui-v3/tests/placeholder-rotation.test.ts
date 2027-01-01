import { describe, expect, it } from "bun:test";
import { IDLE_PLACEHOLDER, idlePlaceholder } from "../src/lib/placeholder-rotation";

describe("the message box's idle placeholder", () => {
  it("is one stable line that names the message box", () => {
    expect(idlePlaceholder()).toBe(IDLE_PLACEHOLDER);
    expect(IDLE_PLACEHOLDER.startsWith("Message R4…")).toBe(true);
  });

  it("takes the caller's wording when one is given", () => {
    expect(idlePlaceholder("Ask the team…")).toBe("Ask the team…");
  });
});
