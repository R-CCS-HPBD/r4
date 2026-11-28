/**
 * The golden-file rule of shell2's PTY screens (lane UX-S1): a missing
 * golden fails unless the run was asked to write it.
 */

import { afterAll, describe, expect, it } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { goldenText } from "./golden-file";

const dir = mkdtempSync(join(tmpdir(), "shell2-golden-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("goldenText", () => {
  it("a missing golden is an error and is not written", () => {
    const path = join(dir, "missing", "idle.80x24.txt");
    expect(() => goldenText(path, "a frame\n", false)).toThrow(/golden file missing: .*idle\.80x24\.txt \(R4_UPDATE_GOLDENS=1/);
    expect(existsSync(path)).toBe(false);
  });

  it("an existing golden is read, and never rewritten by a check", () => {
    const path = join(dir, "kept.txt");
    writeFileSync(path, "the committed frame\n");
    expect(goldenText(path, "another frame\n", false)).toBe("the committed frame\n");
    expect(readFileSync(path, "utf8")).toBe("the committed frame\n");
  });

  it("an update writes the file, making its directory", () => {
    const path = join(dir, "new", "streaming.120x40.txt");
    expect(goldenText(path, "a new frame\n", true)).toBe("a new frame\n");
    expect(readFileSync(path, "utf8")).toBe("a new frame\n");
  });
});
