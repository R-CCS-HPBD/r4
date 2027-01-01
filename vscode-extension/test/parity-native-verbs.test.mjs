// Keep the parity records for the landed native chat verbs tied to their evidence.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { PARITY_MD_PATH, loadMatrix } from "../scripts/parity-matrix.mjs";

const rootDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "../..");
const expectedRows = [
  {
    id: "slash:/statusline",
    status: "native",
    implementation: "StatuslineCommand",
    focusedTest: "vscode-extension/test/statusline-command.test.mjs",
  },
  {
    id: "slash:/codeview",
    status: "native",
    implementation: "ChatVerbs.codeview",
    focusedTest: "vscode-extension/test/chat-editor-verbs.test.mjs",
  },
  {
    id: "slash:/term",
    status: "partial",
    implementation: "ChatVerbs.term",
    focusedTest: "vscode-extension/test/chat-editor-verbs.test.mjs",
  },
];

test("landed native chat verbs keep their status, implementation and focused test evidence", () => {
  const rows = new Map(loadMatrix().rows.map((row) => [row.id, row]));

  for (const expected of expectedRows) {
    const row = rows.get(expected.id);
    assert.ok(row, `${expected.id} is missing from the parity matrix`);
    assert.equal(row.status, expected.status, `${expected.id} status`);
    assert.equal(row.evidence, "vscode-extension/src/bridge/chat-verbs.ts", `${expected.id} implementation evidence`);
    assert.ok(row.note.includes(expected.implementation), `${expected.id} names ${expected.implementation}`);
    assert.ok(row.note.includes(expected.focusedTest), `${expected.id} names its focused test`);
    assert.ok(existsSync(path.join(rootDir, row.evidence)), `${expected.id} implementation evidence exists`);
    assert.ok(existsSync(path.join(rootDir, expected.focusedTest)), `${expected.id} focused test exists`);
  }
});

test("the generated parity summary carries the native chat verb evidence", () => {
  const markdown = readFileSync(PARITY_MD_PATH, "utf8");

  for (const expected of expectedRows) {
    const line = markdown.split("\n").find((candidate) => candidate.startsWith(`| \`${expected.id}\` |`));
    assert.ok(line, `${expected.id} is missing from PARITY.md`);
    assert.ok(line.includes(`| console | ${expected.status} |`), `${expected.id} summary status`);
    assert.ok(line.includes(expected.implementation), `${expected.id} summary implementation`);
    assert.ok(line.includes(expected.focusedTest), `${expected.id} summary focused test`);
  }
});
