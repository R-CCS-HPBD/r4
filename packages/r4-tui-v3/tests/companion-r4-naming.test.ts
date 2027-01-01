import { describe, expect, it } from "bun:test";

const projectContextFiles = [
  new URL("../src/stores/index.ts", import.meta.url),
  new URL("./chat-tabs.test.ts", import.meta.url),
];
const umrsGuidance = "Do not describe the UMRS platform unless the user asks.";

describe("companion project-context naming", () => {
  it("uses UMRS in the source guidance and its existing context fixture", async () => {
    for (const file of projectContextFiles) {
      const text = await Bun.file(file).text();
      expect(text).toContain(umrsGuidance);
      expect(text).not.toContain("AI4S");
    }
  });
});
