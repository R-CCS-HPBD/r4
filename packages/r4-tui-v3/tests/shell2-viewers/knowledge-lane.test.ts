/**
 * Lane knowledge's parts of the viewers (next-shell parity, 2026-12-24):
 * the side-by-side diff (audit D4), a working-tree diff read with git
 * (D1), the session's workspace as the root of a file read (audit section
 * D-3) and the editor (D5). Each fails on the code before: the diff was
 * unified at every width, no target read git, a file was read from
 * `process.cwd()`, and nothing opened an editor.
 */

import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRoot, createSignal } from "solid-js";
import { spansWidth } from "../../../r4-console-core/src/render/index";
import { sessionView } from "../../../r4-console-core/src/view/index";
import { type SideRuntime, createSideController } from "../../src/shell2/tasks/controller";
import { type ViewerHost, createViewerController } from "../../src/shell2/viewers/controller";
import { NO_EDITOR, confinedPath, editWorkspaceFile } from "../../src/shell2/viewers/edit-file";
import { gitChanges, readGitDiff, revertGitPath } from "../../src/shell2/viewers/git-source";
import { SIDE_BY_SIDE_MIN, diffLines, sideBySideLines } from "../../src/shell2/viewers/render-diff";
import { loadPlan } from "../../src/shell2/viewers/targets";
import { rootOfWorktrees, sessionRoot } from "../../src/shell2/viewers/workspace-root";
import { NOW, runsState } from "../shell2-tasks/fixtures";

const DIFF = ["--- a/fit.py", "+++ b/fit.py", "@@ -1,3 +1,4 @@", " import numpy", "-x = 1", "+x = 2", "+y = 3", " print(x)"].join("\n");
const lineText = (line: { spans: readonly { text: string }[] }): string => line.spans.map((one) => one.text).join("");

describe("the side-by-side diff", () => {
  test("below 110 columns of its own the diff is unified; from 110 it has two halves", () => {
    const unified = diffLines(DIFF, SIDE_BY_SIDE_MIN - 1).map(lineText);
    expect(unified).toContain("1   - x = 1".replace("1   ", "2   "));
    expect(unified.some((line) => line.includes("- x = 1") && line.includes("+ x = 2"))).toBe(false);
    const wide = diffLines(DIFF, SIDE_BY_SIDE_MIN).map(lineText);
    expect(wide.some((line) => line.includes("- x = 1") && line.includes("+ x = 2"))).toBe(true);
  });

  test("old on the left with its numbers, new on the right with its own; an added line has no left side", () => {
    const lines = sideBySideLines(DIFF, 120);
    const text = lines.map(lineText);
    expect(text.slice(0, 3)).toEqual(["--- a/fit.py", "+++ b/fit.py", "@@ -1,3 +1,4 @@"]);
    expect(lines[2]?.spans[0]?.style).toBe("heading");
    const half = 59;
    // Context is on both sides, each under its own line number.
    expect(text[3]?.slice(0, half).trimEnd()).toBe("1   import numpy");
    expect(text[3]?.slice(half + 2).trimEnd()).toBe("1   import numpy");
    // A removed line beside the added line that replaced it.
    expect(text[4]?.slice(0, half).trimEnd()).toBe("2 - x = 1");
    expect(text[4]?.slice(half + 2).trimEnd()).toBe("2 + x = 2");
    // The second added line has nothing on the left.
    expect(text[5]?.slice(0, half).trim()).toBe("");
    expect(text[5]?.slice(half + 2).trimEnd()).toBe("3 + y = 3");
    expect(text[6]?.slice(0, half).trimEnd()).toBe("3   print(x)");
    expect(text[6]?.slice(half + 2).trimEnd()).toBe("4   print(x)");
    // Colour is never the only sign: the styles, with the - and + kept.
    expect(lines[4]?.spans.map((one) => one.style)).toEqual(["dim", "failed", undefined, "dim", "done"]);
  });

  test("a long line wraps inside its half and no row is wider than the viewer", () => {
    const long = ["@@ -1 +1 @@", `-${"a".repeat(150)}`, `+${"b".repeat(40)}`].join("\n");
    const text = sideBySideLines(long, 110).map(lineText);
    expect(text.length).toBeGreaterThan(3);
    for (const line of sideBySideLines(long, 110)) expect(spansWidth(line.spans)).toBeLessThanOrEqual(110);
    expect(text.join("").split("a").length - 1).toBe(150);
    // The wrapped rows of the left half have blanks on the right.
    expect(text[2]?.slice(56).trim()).toBe("");
  });
});

describe("a working-tree diff", () => {
  test("a diff target with source git reads git; without it, the session's changes", () => {
    expect(loadPlan({ kind: "diff", sid: "s1", title: "a.py", path: "a.py", source: "git" })).toEqual({ kind: "git", path: "a.py" });
    expect(loadPlan({ kind: "diff", sid: "s1", title: "a.py", path: "a.py" })).toMatchObject({ kind: "rpc", method: "get_session_changes" });
  });

  function repo(): string {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "fx-git-")));
    const git = (...args: string[]) => spawnSync("git", ["-c", "user.name=fx", "-c", "user.email=fx@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd: dir });
    git("init", "-q");
    writeFileSync(join(dir, "a.txt"), "one\n");
    git("add", "a.txt");
    git("commit", "-q", "-m", "fx");
    return dir;
  }

  test("the list, the diff of a modified file, a new file's content as added lines, and revert", async () => {
    const dir = repo();
    try {
      writeFileSync(join(dir, "a.txt"), "two\n");
      writeFileSync(join(dir, "new.txt"), "fresh\n");
      expect(gitChanges(dir)).toEqual([{ path: "a.txt", status: "M" }, { path: "new.txt", status: "A" }]);
      const diff = await readGitDiff(dir, "a.txt");
      expect(diff).toContain("-one");
      expect(diff).toContain("+two");
      // The classic pane said "(untracked -> diff shows on first stage)".
      expect(await readGitDiff(dir, "new.txt")).toContain("+fresh");
      expect(await readGitDiff(dir, "unchanged.txt")).toBe("");
      expect(revertGitPath(dir, "a.txt")).toEqual({ ok: true });
      expect(gitChanges(dir)).toEqual([{ path: "new.txt", status: "A" }]);
      expect(revertGitPath(dir, "new.txt").ok).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a directory that is no git work tree has no change list", () => {
    const dir = mkdtempSync(join(tmpdir(), "fx-plain-"));
    try {
      expect(gitChanges(dir)).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

function mount(extra: Partial<ViewerHost>) {
  return createRoot((dispose) => {
    const [version] = createSignal(0);
    const runtime: SideRuntime & { sessionId: string } = {
      sessionId: "s1",
      view: () => sessionView(runsState(), "s1")!,
      viewState: () => runsState(),
      request: () => new Promise(() => undefined),
      answerApproval: () => undefined,
      answerQuestion: () => undefined,
      inspectAgent: () => false,
    };
    const base = { runtime, toast: () => undefined, width: () => 120, height: () => 30, version, spinnerFrame: () => 0 };
    const viewers = createViewerController({ ...base, ...extra });
    const sides = viewers.wrap(createSideController({ ...base, copy: () => undefined, now: () => NOW, openView: viewers.openTask }));
    return { viewers, sides, dispose };
  });
}

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 5));

/** Waits for the viewer's read (a file read is real I/O: no fixed sleep). */
async function loaded(app: ReturnType<typeof mount>): Promise<void> {
  for (let tries = 0; tries < 200 && app.viewers.state()?.load.phase === "loading"; tries += 1) await settle();
}

describe("the viewer reads from the session's workspace", () => {
  test("a git diff is read in the root the host names (a worktree), not the console's cwd", async () => {
    const asked: Array<[string, string]> = [];
    const app = mount({ workspaceRoot: async () => "/fx/worktree", readGit: async (root, path) => (asked.push([root, path]), DIFF) });
    app.viewers.open({ kind: "diff", sid: "s1", title: "fit.py", path: "fit.py", source: "git" });
    await settle();
    await loaded(app);
    expect(asked).toEqual([["/fx/worktree", "fit.py"]]);
    expect(app.viewers.state()?.load).toMatchObject({ phase: "ready", content: { kind: "diff", path: "fit.py" } });
    expect(app.sides.frame().panel.map(lineText).join("\n")).toContain("+ x = 2");
    app.dispose();
  });

  test("a file artifact is read under the session's root", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "fx-root-")));
    try {
      mkdirSync(join(root, "out"));
      writeFileSync(join(root, "out", "note.txt"), "from the worktree\n");
      const app = mount({ workspaceRoot: async () => root });
      app.viewers.open({ kind: "file", sid: "s1", title: "note.txt", path: "out/note.txt" });
      await settle();
      await loaded(app);
      expect(app.sides.frame().panel.map(lineText).join("\n")).toContain("from the worktree");
      app.dispose();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("worktree.list names the root: the current worktree, else the workspace root, else the launch workspace", async () => {
    const reply = { current: "wt-1", workspace_root: "/fx/repo", worktrees: [{ id: "wt-0", path: "/fx/wt0" }, { id: "wt-1", path: "/fx/wt1" }] };
    expect(rootOfWorktrees(reply, "/launch")).toBe("/fx/wt1");
    expect(rootOfWorktrees({ ...reply, current: "" }, "/launch")).toBe("/fx/repo");
    expect(rootOfWorktrees({ ...reply, current: "gone" }, "/launch")).toBe("/fx/repo");
    expect(rootOfWorktrees({}, "/launch")).toBe("/launch");
    expect(rootOfWorktrees(null, "/launch")).toBe("/launch");
    const methods: string[] = [];
    expect(await sessionRoot({ request: async (method) => (methods.push(method), reply), launch: () => "/launch" })).toEqual({ root: "/fx/wt1" });
    expect(methods).toEqual(["worktree.list"]);
    expect(await sessionRoot({ request: async () => Promise.reject(new Error("unknown method")), launch: () => "/launch" })).toEqual({ root: "/launch" });
  });
});

describe("open in the editor", () => {
  const terminal = () => {
    const calls: string[] = [];
    return { calls, suspend: () => void calls.push("suspend"), resume: () => void calls.push("resume") };
  };

  test("the editor gets the file inside the workspace, between suspend and resume", () => {
    const term = terminal();
    const ran: Array<[string, string]> = [];
    const notice = editWorkspaceFile("/fx/repo", "src/fit.py", term, { env: { EDITOR: "fx-edit" }, run: (editor, file) => (ran.push([editor, file]), term.calls.push("run"), { status: 0 }) });
    expect(ran).toEqual([["fx-edit", "/fx/repo/src/fit.py"]]);
    expect(term.calls).toEqual(["suspend", "run", "resume"]);
    expect(notice).toBe("$EDITOR closed: src/fit.py");
  });

  test("$VISUAL wins; no editor set, a path outside the workspace and a failed start are said, and the screen comes back", () => {
    const term = terminal();
    expect(editWorkspaceFile("/fx/repo", "a.py", term, { env: {}, run: () => ({ status: 0 }) })).toBe(NO_EDITOR);
    expect(editWorkspaceFile("/fx/repo", "../../etc/passwd", term, { env: { EDITOR: "fx-edit" }, run: () => ({ status: 0 }) })).toBe("../../etc/passwd is outside the workspace: not opened");
    expect(term.calls).toEqual([]);
    expect(editWorkspaceFile("/fx/repo", "a.py", term, { env: { VISUAL: "fx-visual", EDITOR: "fx-edit" }, run: (editor) => ({ status: editor === "fx-visual" ? 0 : 1 }) })).toBe("$VISUAL closed: a.py");
    expect(editWorkspaceFile("/fx/repo", "a.py", term, { env: { EDITOR: "fx-edit" }, run: () => ({ status: null, error: "ENOENT" }) })).toBe("fx-edit did not start: ENOENT");
    expect(editWorkspaceFile("/fx/repo", "a.py", term, { env: { EDITOR: "fx-edit" }, run: () => ({ status: 2 }) })).toBe("fx-edit exited with status 2: a.py");
    expect(term.calls.filter((call) => call === "suspend").length).toBe(term.calls.filter((call) => call === "resume").length);
    expect(confinedPath("/fx/repo", "..foo/a.py")).toBe("/fx/repo/..foo/a.py");
    expect(confinedPath("/fx/repo", "/etc/passwd")).toBeNull();
    expect(confinedPath("/fx/repo", ".")).toBeNull();
  });
});
