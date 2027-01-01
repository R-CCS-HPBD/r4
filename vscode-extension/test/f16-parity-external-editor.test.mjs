// F-16: the native external editor is recorded in the generated parity matrix.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  PARITY_MD_PATH,
  loadMatrix,
  renderMarkdown,
  validateMatrix,
} from "../scripts/parity-matrix.mjs";

test("external-editor parity names the native host and stale-safe composer evidence", () => {
  const row = loadMatrix().rows.find((candidate) => candidate.id === "interaction:external-editor");
  assert.ok(row, "interaction:external-editor must have a parity row");
  assert.equal(row.kind, "interaction");
  assert.equal(row.source, "console");
  assert.equal(row.status, "native");
  assert.equal(row.wave, undefined);
  assert.equal(row.evidence, "vscode-extension/src/bridge/editor-hooks.ts");
  assert.match(row.note, /openComposerDraftEditor/);
  assert.match(row.note, /vscode-extension\/webview-ui\/src\/lib\/external-editor\.ts/);
  assert.match(row.note, /vscode-extension\/test\/f16-composer-editor\.test\.mjs/);
  assert.match(row.note, /Ctrl\+E/);
  assert.match(row.note, /untitled/);
  assert.match(row.note, /saved/);
  assert.match(row.note, /cancelled/);
  assert.match(row.note, /error/);
  assert.match(row.note, /session/);
  assert.match(row.note, /revision/);
  assert.match(row.note, /stale/);
});

test("external-editor parity report and missing ceiling agree with the matrix", () => {
  const matrix = loadMatrix();
  assert.equal(matrix.missing_max, 29);
  assert.ok(matrix.rows.filter((row) => row.status === "missing").length <= matrix.missing_max);
  assert.deepEqual(validateMatrix(matrix), []);

  const report = readFileSync(PARITY_MD_PATH, "utf8");
  assert.equal(report, renderMarkdown(matrix));
  assert.match(report, /Missing ceiling: \*\*29\*\*/);
  assert.match(report, /\| `interaction:external-editor` \| console \| native \|  \| `vscode-extension\/src\/bridge\/editor-hooks\.ts`/);
});
