import assert from "node:assert/strict";
import test from "node:test";

import { collectLocalFiles } from "../../src/files/index.ts";

test("exports the local intake inventory", async () => {
  assert.equal(typeof collectLocalFiles, "function");

  const root = {
    kind: "directory",
    name: "selected-root",
    async *values() {},
  };

  assert.deepEqual(await collectLocalFiles(root), []);
});
