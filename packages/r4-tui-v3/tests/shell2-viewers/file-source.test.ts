/**
 * Lane UX-S6b: a file artifact is read only from inside the workspace.
 * Every probe runs in a scratch directory this test makes and removes.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readWorkspaceFile } from "../../src/shell2/viewers/file-source";

let scratch = "";
let root = "";

beforeAll(() => {
  scratch = mkdtempSync(join(tmpdir(), "r4-viewer-file-"));
  root = join(scratch, "work");
  mkdirSync(join(root, "fit_out"), { recursive: true });
  writeFileSync(join(root, "fit_out", "report.md"), "# Fit\nrms = 0.213\n");
  writeFileSync(join(root, "big.txt"), "x".repeat(50));
  writeFileSync(join(root, "blob.bin"), Buffer.from([0x50, 0x4b, 0x00, 0x01]));
  writeFileSync(join(scratch, "secret.txt"), "outside");
  writeFileSync(join(scratch, "work-sibling.txt"), "sibling");
  symlinkSync(join(scratch, "secret.txt"), join(root, "link-out.txt"));
  symlinkSync(join(root, "fit_out", "report.md"), join(root, "link-in.md"));
  writeFileSync(join(root, "..notes"), "dots");
});

afterAll(() => {
  if (scratch !== "") rmSync(scratch, { recursive: true, force: true });
});

describe("readWorkspaceFile", () => {
  test("a file inside the workspace, relative or absolute", async () => {
    expect(await readWorkspaceFile(root, "fit_out/report.md")).toEqual({ ok: true, text: "# Fit\nrms = 0.213\n", truncated: false });
    expect(await readWorkspaceFile(root, join(root, "fit_out/report.md"))).toMatchObject({ ok: true });
    expect(await readWorkspaceFile(root, "link-in.md")).toMatchObject({ ok: true, text: "# Fit\nrms = 0.213\n" });
    expect(await readWorkspaceFile(root, "..notes")).toMatchObject({ ok: true, text: "dots" });
  });

  test("outside the workspace: by dots, by an absolute path, by a symlink, by a sibling prefix", async () => {
    for (const path of ["../secret.txt", join(scratch, "secret.txt"), "link-out.txt", "../work-sibling.txt", "/etc/hostname"]) {
      const read = await readWorkspaceFile(root, path);
      expect(read.ok).toBe(false);
      if (!read.ok && path !== "/etc/hostname") expect(read.reason).toContain("outside the workspace");
    }
  });

  test("missing, a directory, binary, empty names", async () => {
    expect(await readWorkspaceFile(root, "nope.txt")).toEqual({ ok: false, reason: "nope.txt: no such file" });
    expect(await readWorkspaceFile(root, "fit_out")).toEqual({ ok: false, reason: "fit_out: not a file" });
    expect(await readWorkspaceFile(root, "blob.bin")).toEqual({ ok: false, reason: "blob.bin: a binary file" });
    expect(await readWorkspaceFile(root, "")).toEqual({ ok: false, reason: ": no file named" });
    expect(await readWorkspaceFile("", "a.txt")).toEqual({ ok: false, reason: "a.txt: no file named" });
  });

  test("a long file is read up to the cap and marked", async () => {
    expect(await readWorkspaceFile(root, "big.txt", 10)).toEqual({ ok: true, text: "x".repeat(10), truncated: true });
  });

  test("a name with a control character is shown as a picture in the reason", async () => {
    const read = await readWorkspaceFile(root, "evil\x1b]0;t\x07.txt");
    expect(read.ok).toBe(false);
    if (!read.ok) expect(read.reason).not.toContain("\x1b");
  });
});
