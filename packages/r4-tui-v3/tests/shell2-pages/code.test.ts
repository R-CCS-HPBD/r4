/** The definition page's code, verbs and marks (2026-12-25, audits WJ-12,
 * WJ-16, WJ-17): src/shell2/pages/code.ts, definition.ts, controller.ts. */

import { describe, expect, it } from "bun:test";
import { rowText, spansText, spansWidth } from "../../../r4-console-core/src/render/index";
import { WORKFLOW_EXPORT_TIMEOUT_MS } from "../../src/lib/workflow-export";
import type { WorkflowDefinitionDetail } from "../../src/lib/workflow-def-types";
import { codeFileLines, codeFileOf, codeItems } from "../../src/shell2/pages/code";
import { PagesController } from "../../src/shell2/pages/controller";
import { workflowItems } from "../../src/shell2/pages/library";
import { initialNav } from "../../src/shell2/state/nav";
import { SessionRuntime } from "../../src/shell2/state/runtime";
import { composeScreen } from "../../src/shell2/state/screen";
import { FakeBridge, initResult, settle } from "../shell2/helpers";

const T = Date.UTC(2026, 11, 25, 12, 0, 0);
const FIT = { path: "steps/fit.py", bytes: 40, lines: 2, content: "import numpy\n\tprint('fit')\n", truncated: false };
const BIG = { path: "steps/big.py", bytes: 81_920, lines: 3, content: "a = 1\nb = 2\nc = 3", truncated: true };
const PACKAGE = {
  workflow_name: "fit",
  version: "1.2.0",
  versions: ["1.2.0", "1.1.0"],
  user_id: "alice",
  scope: "user",
  steps: [{ name: "pick" }],
  files: [FIT, BIG],
  files_truncated: true,
};
const CATALOG = { workflows: [{ workflow_name: "fit", owner: "alice", shared: true, scope: "user", version: "1.2.0", versions: ["1.2.0", "1.1.0"] }] };
const detailOf = (over: Record<string, unknown> = {}): WorkflowDefinitionDetail => ({ ...PACKAGE, ...over }) as unknown as WorkflowDefinitionDetail;

async function rig() {
  const bridge = new FakeBridge();
  bridge.initResult = initResult();
  const runtime = new SessionRuntime({ bridge, now: () => T });
  const toasts: string[] = [];
  const timeouts = new Map<string, number | undefined>();
  const pages = new PagesController({
    host: {
      request: (m, p, t) => {
        timeouts.set(m, t);
        return runtime.request(m, p, t);
      },
      view: () => runtime.view(),
      bridge: () => runtime.status,
      exceptions: () => runtime.exceptions(),
    },
    now: () => T,
    onChange: () => undefined,
    toast: (text) => toasts.push(text),
  });
  await runtime.start();
  await settle();
  const answer = async (method: string, value: unknown): Promise<void> => {
    bridge.requests.findLast((made) => made.method === method)?.resolve(value);
    await settle();
    await settle();
  };
  const frame = (width = 80, height = 40): string => {
    const base = composeScreen({ view: runtime.view(), width, height, now: T, spinnerFrame: 0, nav: initialNav(), queued: [], exceptions: [] });
    const screen = pages.page(base, width, "");
    return [...screen.header, ...screen.thread, ...screen.live, ...screen.dock, ...screen.composer, ...screen.footer].map(rowText).join("\n");
  };
  const act = (title: string): void => {
    pages.key(".");
    const at = pages.itemsOf("actions").findIndex((one) => one.title === title);
    expect(at).toBeGreaterThanOrEqual(0);
    for (let n = 0; n < at; n += 1) pages.key("down");
    pages.key("enter");
  };
  return { bridge, pages, toasts, timeouts, answer, frame, act };
}

async function opened(reply: unknown = PACKAGE) {
  const r = await rig();
  r.pages.openRoute("library", "fit@1.2.0");
  await r.answer("workflow.package", reply);
  return r;
}

describe("the code rows and pages", () => {
  it("one row per file with its size; a cut file and a cut list are said", () => {
    const rows = codeItems(detailOf());
    expect(rows.map((one) => [one.title, one.right])).toEqual([["steps/fit.py", "2 lines · 40 B"], ["steps/big.py", "first 3 lines · 80.0K"], ["more files", ""]]);
    expect(rows[2]).toMatchObject({ enterable: false, extra: true });
    expect(rows[2]?.detail).toContain("not sent by the server");
    expect(codeItems(detailOf({ files_truncated: false }))).toHaveLength(2);
    expect(codeItems(detailOf({ files: "x", files_truncated: false }))).toEqual([]);
    expect(codeFileOf(detailOf(), "code:1")?.path).toBe("steps/big.py");
    expect(codeFileOf(detailOf(), "code:more")).toBeNull();
  });

  it("a file has line numbers, every character, and no control character", () => {
    const long = "x".repeat(200);
    const lines = codeFileLines({ ...FIT, content: `${long}\n\x1b]0;title\x07end\n` }, 60);
    expect(lines.every((line) => spansWidth(line) <= 60)).toBe(true);
    const all = lines.map(spansText).join("\n");
    expect(all.match(/x/gu)).toHaveLength(200);
    expect(all).toContain("2 end");
    expect(all).not.toContain("\x1b");
    expect(all).not.toContain("title");
  });

  it("a cut file says so above and below its text; an empty one says so", () => {
    const cut = codeFileLines(BIG, 100).map(spansText);
    expect(cut[1]).toContain("first 3 lines · of a file of 80.0K");
    expect(cut[2]).toContain("only its start");
    expect(cut.at(-1)).toContain("cut here by the server");
    expect(codeFileLines({ ...FIT, content: "" }, 80).map(spansText).join("\n")).toContain("the file is empty");
  });
});

describe("the definition page's verbs", () => {
  // 2026-12-30: the page named its files and no key reached them but `.`
  // then `code`: the names looked like rows and could not be chosen.
  it("c lists the files of the definition, Enter reads one; without files c does nothing", async () => {
    const r = await opened();
    r.pages.key("c");
    expect(r.pages.top()).toMatchObject({ kind: "picker", page: "code" });
    expect(r.pages.itemsOf("code").map((one) => one.title)).toEqual(["steps/fit.py", "steps/big.py", "more files"]);
    r.pages.key("enter");
    expect(r.frame()).toContain("1 import numpy");
    r.pages.key("escape");
    r.pages.key("escape");
    expect(r.pages.top()).toMatchObject({ kind: "doc", page: "definition" });

    const bare = await opened({ ...PACKAGE, files: [], files_truncated: false });
    bare.pages.key("c");
    expect(bare.pages.top()).toMatchObject({ kind: "doc", page: "definition" });
    expect(bare.frame()).not.toContain("c lists these files");
  });

  it(". lists the keys and what has none; code opens a file; Esc goes back one page at a time", async () => {
    const r = await opened();
    expect(r.frame()).toContain("c lists these files: enter on one reads it");
    expect(r.frame()).toContain("r  opens the run form");
    expect(r.frame()).not.toContain("in the composer");
    expect(r.frame().split("\n").at(-1)).toContain("r run · . actions · esc close");
    expect(r.pages.typesHere(".")).toBe(true);
    r.pages.key(".");
    expect(r.pages.itemsOf("actions").map((one) => [one.title, one.right])).toEqual([["run", "key r"], ["code", "key c"], ["next version", "key v"], ["previous version", "key V"], ["export", ""]]);
    r.pages.key("escape");
    r.act("code");
    expect(r.frame()).toContain("steps/fit.py");
    r.pages.key("enter");
    expect(r.frame()).toContain("1 import numpy");
    expect(r.frame()).toContain("print('fit')");
    r.pages.key("escape");
    expect(r.pages.top()).toMatchObject({ page: "code" });
    r.pages.key("escape");
    expect(r.pages.top()).toMatchObject({ page: "definition" });
  });

  it("a definition without files or versions offers neither", async () => {
    const r = await opened({ workflow_name: "fit", version: "1.2.0", steps: [] });
    expect(r.frame()).not.toContain(". then code");
    r.pages.key(".");
    expect(r.pages.itemsOf("actions").map((one) => one.title)).toEqual(["run", "export"]);
  });

  it("f5 on the files reads the package again", async () => {
    const r = await opened();
    r.act("code");
    r.pages.key("f5");
    await r.answer("workflow.package", { ...PACKAGE, files: [FIT], files_truncated: false });
    expect(r.pages.itemsOf("code").map((one) => one.title)).toEqual(["steps/fit.py"]);
  });

  it("export asks for the version on screen with the long timeout; the toast and the page say where it is", async () => {
    const r = await opened();
    r.act("export");
    expect(r.toasts.at(-1)).toBe("exporting workflow fit…");
    expect(r.bridge.requests.at(-1)).toMatchObject({ method: "workflow.export", params: { workflow_name: "fit", version: "1.2.0" } });
    expect(r.timeouts.get("workflow.export")).toBe(WORKFLOW_EXPORT_TIMEOUT_MS);
    const path = `/data/${"deep/".repeat(20)}fit_1.2.0.zip`;
    await r.answer("workflow.export", { ok: true, workflow_name: "fit", path, files: 3, excluded: 1 });
    expect(r.toasts.at(-1)).toContain(`${path} (3 files, 1 excluded)`);
    expect(r.frame().replace(/\s+/gu, "")).toContain(path);
  });

  it("a refused export and a reply without a path are failures", async () => {
    const r = await opened();
    r.act("export");
    r.bridge.requests.at(-1)?.reject(new Error("403 forbidden"));
    await settle();
    expect(r.toasts.at(-1)).toBe("export of fit failed: 403 forbidden");
    r.act("export");
    await r.answer("workflow.export", { ok: true });
    expect(r.toasts.at(-1)).toContain("export of fit failed");
  });

  it("v twice: the late reply of the version in between is not shown", async () => {
    const r = await opened({ ...PACKAGE, versions: ["1.2.0", "1.1.0", "1.0.0"] });
    r.pages.key("v");
    const between = r.bridge.requests.at(-1);
    expect(between?.params).toMatchObject({ version: "1.1.0" });
    r.pages.openRoute("library", "fit@1.0.0");
    await r.answer("workflow.package", { ...PACKAGE, version: "1.0.0", description: "the oldest" });
    between?.resolve({ ...PACKAGE, version: "1.1.0", description: "in between" });
    await settle();
    expect(r.frame()).toContain("the oldest");
    expect(r.frame()).not.toContain("in between");
  });
});

describe("whose workflow it is", () => {
  it("a Library row has the version count, the sharing mark and the owner", () => {
    const [shared] = workflowItems({ workflows: [{ ...CATALOG.workflows[0], description: "a line" }] });
    expect(shared).toMatchObject({ detail: "v1.2.0 (+1) · a line", right: "shared · alice" });
    const [own] = workflowItems({ workflows: [{ workflow_name: "mine", owner: "me", scope: "user", version: "1.0.0", versions: ["1.0.0"] }] });
    expect(own).toMatchObject({ detail: "v1.0.0", right: "user" });
  });

  it("the definition page says shared once the catalog is known, also when no list was open", async () => {
    const r = await opened();
    expect(r.frame()).toContain("v1.2.0 · user · owner alice");
    await r.answer("workflow.list", CATALOG);
    expect(r.frame()).toContain("v1.2.0 · shared · owner alice");
  });

  it("a long row of the page wraps, nothing is cut", async () => {
    const r = await opened({ ...PACKAGE, description: `${"word ".repeat(30)}lastword` });
    expect(r.frame(60)).toContain("lastword");
  });
});
