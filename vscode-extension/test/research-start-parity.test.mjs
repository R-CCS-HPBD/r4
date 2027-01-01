// The parity matrix records native /research start without overstating parity.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const rootDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const matrix = JSON.parse(readFileSync(path.join(rootDir, "parity/console-parity.json"), "utf8"));
const researchRow = matrix.rows.find((row) => row.id === "slash:/research");

test("slash:/research records native start and its merged regression evidence", () => {
  assert.ok(researchRow, "the slash:/research parity row exists");
  assert.equal(researchRow.status, "partial");
  assert.match(researchRow.note, /native start sends research_loop\.start/);
  assert.doesNotMatch(researchRow.note, /start still rides dispatch_slash_command/);

  for (const evidence of [
    "vscode-extension/test/research-start-verb.test.mjs",
    "vscode-extension/test/research-start-host.test.mjs",
    "vscode-extension/test/research-publication-verb.test.mjs",
  ]) {
    assert.ok(researchRow.note.includes(evidence), `parity evidence names ${evidence}`);
  }

  assert.match(researchRow.note, /live research cards/);
  assert.match(researchRow.note, /native workflow execution\/start surfaces remain gaps/);
});

test("test:unit explicitly includes this parity regression file", () => {
  const manifest = JSON.parse(readFileSync(path.join(rootDir, "package.json"), "utf8"));
  const files = manifest.scripts["test:unit"].match(/test\/\S+\.test\.mjs/g) ?? [];
  assert.ok(files.includes("test/research-start-parity.test.mjs"));
});
