/**
 * Child test file for tests/tmp-leak.test.ts (not picked up by the suite:
 * no .test. in its name; run by explicit path). R4_TMP_LEAK_SLOW_MS keeps
 * it running so the guard can interrupt the run mid-test.
 */
import { expect, it } from "bun:test";

it("runs under the scratch config base", async () => {
  expect(process.env.R4_TEST_SCRATCH_XDG ?? "").not.toBe("");
  const slow = Number(process.env.R4_TMP_LEAK_SLOW_MS ?? 0);
  if (slow > 0) await Bun.sleep(slow);
});
