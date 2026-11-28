/**
 * Golden files of shell2's PTY screens (lane UX-S1). A golden that is not
 * there is a failure, never a pass: a check that writes the missing file
 * and then compares the frame with itself proves nothing, and in CI it
 * would hide a golden that was never committed. Only an explicit update
 * (`R4_UPDATE_GOLDENS=1`) writes.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export const UPDATE_GOLDENS_ENV = "R4_UPDATE_GOLDENS";

/** The text to compare `text` with: the file's, or `text` itself after an
 * update wrote it. Throws when the file is missing and `update` is off. */
export function goldenText(path: string, text: string, update: boolean): string {
  if (update) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
    return text;
  }
  if (!existsSync(path)) {
    throw new Error(`golden file missing: ${path} (${UPDATE_GOLDENS_ENV}=1 writes it; read the diff, then commit it)`);
  }
  return readFileSync(path, "utf8");
}
