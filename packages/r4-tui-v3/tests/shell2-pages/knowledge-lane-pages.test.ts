/**
 * Lane knowledge's pages as the shell holds them (next-shell parity,
 * 2026-12-24): the journeys of `/changes` and `/codeview` (audits D1, D2,
 * D5), `/catalog` (C1, C2, C3), `/knowledge` (K1, K4, K5) and the
 * Library's skill and MCP rows (L1 to L4), through the real
 * `PagesController` over a bridge that answers from a table.
 *
 * Each fails on the code before: the pages did not exist (`/codeview` was
 * a toast, `/catalog` and `/knowledge` opened a Library with no such row),
 * Enter on a skill was a toast and no row could be switched.
 */

import { describe, expect, test } from "bun:test";
import { rowText } from "../../../r4-console-core/src/render/index";
import { KEY } from "../../src/shell2/keys-vocab";
import { type PagesHost, PagesController } from "../../src/shell2/pages/controller";
import { SessionRuntime } from "../../src/shell2/state/runtime";
import { initialNav } from "../../src/shell2/state/nav";
import { composeScreen } from "../../src/shell2/state/screen";
import { FakeBridge, initResult, settle } from "../shell2/helpers";

const T = Date.UTC(2026, 11, 24, 12, 0, 0);

type Answer = unknown | ((params: Record<string, unknown>) => unknown);

interface Rig {
  pages: PagesController;
  toasts: string[];
  asked: Array<[string, Record<string, unknown>]>;
  answers: Record<string, Answer>;
  frame(width?: number): string[];
  footer(width?: number): string;
  press(...chords: string[]): Promise<void>;
}

/** The pages over a bridge that answers each method from `answers` (a
 * method with no answer is refused as an old bridge refuses it). */
async function rig(answers: Record<string, Answer>, extra: Partial<PagesHost> = {}): Promise<Rig> {
  const bridge = new FakeBridge();
  bridge.initResult = initResult();
  const runtime = new SessionRuntime({ bridge, now: () => T });
  const toasts: string[] = [];
  const asked: Array<[string, Record<string, unknown>]> = [];
  const request = async (method: string, params: Record<string, unknown> = {}): Promise<unknown> => {
    asked.push([method, params]);
    if (!Object.hasOwn(answers, method)) throw new Error(`unknown method: ${method}`);
    const answer = answers[method];
    return typeof answer === "function" ? (answer as (p: Record<string, unknown>) => unknown)(params) : answer;
  };
  const pages = new PagesController({
    host: { request, view: () => runtime.view(), bridge: () => runtime.status, exceptions: () => runtime.exceptions(), ...extra },
    now: () => T,
    onChange: () => undefined,
    toast: (text) => toasts.push(text),
  });
  await runtime.start();
  await settle();
  const screen = (width: number) => pages.page(composeScreen({ view: runtime.view(), width, height: 24, now: T, spinnerFrame: 0, nav: initialNav(), queued: [], exceptions: [] }), width, "");
  return {
    pages,
    toasts,
    asked,
    answers,
    frame: (width = 100) => {
      const s = screen(width);
      return [...s.header, ...s.thread, ...s.live, ...s.dock, ...s.composer, ...s.footer].map(rowText);
    },
    footer: (width = 100) => rowText(screen(width).footer[0] ?? { region: "footer", spans: [] }),
    press: async (...chords) => {
      for (const chord of chords) pages.key(chord);
      await settle();
      await settle();
    },
  };
}

async function open(r: Rig, line: string): Promise<void> {
  expect(r.pages.command(line)).toBe(true);
  await settle();
  await settle();
}

const methods = (r: Rig): string[] => r.asked.map(([method]) => method);

const SESSION_CHANGES = { changes: [{ path: "src/fit.py", inserted: 12, deleted: 3, edits: 2, before_existed: true }] };

describe("the Changes page", () => {
  const tree = async () => ({ root: "/fx/wt", changes: [{ path: "README.md", status: "M" }, { path: "new.py", status: "A" }] });

  test("/changes and /codeview list the session's edits and the working tree in one page", async () => {
    for (const line of ["/changes", "/codeview"]) {
      const r = await rig({ get_session_changes: SESSION_CHANGES }, { gitChanges: tree });
      await open(r, line);
      const text = r.frame().join("\n");
      expect(text).toContain("› Changes");
      expect(text).toContain("SESSION EDITS (1)");
      expect(text).toContain("src/fit.py");
      expect(text).toContain("+12 -3 · 2 edits");
      expect(text).toContain("WORKING TREE (2)");
      expect(text).toContain("modified");
      expect(r.footer()).toContain(`${KEY.open} · ${KEY.actions}`);
    }
  });

  test("Enter opens the row's diff in the viewer and the pages give way", async () => {
    const opened: Array<[string, string]> = [];
    const r = await rig({ get_session_changes: SESSION_CHANGES }, { gitChanges: tree, openDiff: (path, source) => void opened.push([path, source]) });
    await open(r, "/changes");
    await r.press("enter");
    expect(opened).toEqual([["src/fit.py", "session"]]);
    expect(r.pages.isOpen()).toBe(false);
    await open(r, "/changes");
    await r.press("down", "enter");
    expect(opened.at(-1)).toEqual(["README.md", "git"]);
  });

  test("revert is asked first: `.` lists it, Esc leaves the file alone, Enter reverts and says so", async () => {
    const r = await rig({ get_session_changes: SESSION_CHANGES, revert_session_change: { path: "src/fit.py", reverted: true, bytes: 10 } }, { gitChanges: tree });
    await open(r, "/changes");
    await r.press(".");
    expect(r.frame().join("\n")).toMatch(/revert +to before the session +enter confirms/u);
    expect(r.frame().join("\n")).toContain("› Changes › Actions src/fit.py");
    await r.press("escape");
    expect(methods(r)).not.toContain("revert_session_change");
    await r.press(".", "enter");
    expect(r.asked.find(([method]) => method === "revert_session_change")?.[1]).toEqual({ path: "src/fit.py" });
    expect(r.toasts.at(-1)).toBe("reverted src/fit.py to before the session");
    // The list is read again after the revert.
    expect(methods(r).filter((method) => method === "get_session_changes")).toHaveLength(2);
  });

  test("a working-tree revert goes through git, and a refusal is said, never a success", async () => {
    const reverted: string[] = [];
    const host: Partial<PagesHost> = { gitChanges: tree, gitRevert: async (root, path) => (reverted.push(`${root}/${path}`), { ok: false, error: "fx: pathspec did not match" }) };
    const r = await rig({ get_session_changes: { changes: [] } }, host);
    await open(r, "/changes");
    await r.press(".", "enter");
    expect(reverted).toEqual(["/fx/wt/README.md"]);
    expect(r.toasts.at(-1)).toBe("README.md not reverted: fx: pathspec did not match");
  });

  test("the editor action is offered only when the console can start one, and its notice is the toast", async () => {
    const without = await rig({ get_session_changes: SESSION_CHANGES }, { gitChanges: tree });
    await open(without, "/changes");
    await without.press(".");
    expect(without.frame().join("\n")).not.toContain("$EDITOR");
    const edited: string[] = [];
    const r = await rig({ get_session_changes: SESSION_CHANGES }, { gitChanges: tree, editFile: async (root, path) => (edited.push(`${root}/${path}`), `$EDITOR closed: ${path}`) });
    await open(r, "/changes");
    await r.press(".", "down", "enter");
    expect(edited).toEqual(["/fx/wt/src/fit.py"]);
    expect(r.toasts.at(-1)).toBe("$EDITOR closed: src/fit.py");
  });

  test("the session's read failed but git answered: the rows are shown and the page says what is missing", async () => {
    const r = await rig({}, { gitChanges: tree });
    await open(r, "/changes");
    const text = r.frame(120).join("\n");
    expect(text).toContain("README.md");
    expect(text).toContain("1 of 2 sources did not answer");
  });

  test("nothing changed: the page says so", async () => {
    const r = await rig({ get_session_changes: { changes: [] } }, { gitChanges: async () => ({ root: "/fx/wt", changes: [] }) });
    await open(r, "/changes");
    expect(r.frame(120).join("\n")).toContain("no changes: the session edited no file and the working tree is clean");
  });
});

describe("the science catalog page", () => {
  const ALL = { project_id: "fx-project", query: "", results: [{ s3_key: "fx-project/reads/sample.txt", state: "ready", summary: "a sample", detected_modality: "text" }] };
  const FOUND = { project_id: "fx-project", query: "water", results: [{ s3_key: "fx-project/md/water.xyz", state: "ready", summary: "a water box" }] };
  const search: Answer = (params: Record<string, unknown>) => (params.q === "water" ? FOUND : ALL);

  test("/catalog lists the project's assets through catalog_search", async () => {
    const r = await rig({ catalog_search: search });
    await open(r, "/catalog");
    expect(r.asked[0]).toEqual(["catalog_search", { q: "", limit: 100 }]);
    const text = r.frame().join("\n");
    expect(text).toContain("› Catalog");
    expect(text).toContain("SCIENCE CATALOG (1)");
    expect(text).toContain("reads/sample.txt");
    expect(text).toContain("text · ready");
  });

  test("/catalog <words> searches the server, and the header says for what", async () => {
    const r = await rig({ catalog_search: search });
    await open(r, "/catalog water");
    expect(r.asked[0]).toEqual(["catalog_search", { q: "water", limit: 100 }]);
    expect(r.frame().join("\n")).toContain('› Catalog "water"');
    expect(r.frame().join("\n")).toContain("md/water.xyz");
  });

  test("typed words that match no row here: Enter asks the server; Esc goes back to the whole list", async () => {
    const r = await rig({ catalog_search: search });
    await open(r, "/catalog");
    await r.press("w", "a", "t", "e", "r");
    expect(r.footer()).toContain(`${KEY.search} · esc clear`);
    await r.press("enter");
    expect(r.asked.at(-1)).toEqual(["catalog_search", { q: "water", limit: 100 }]);
    expect(r.frame().join("\n")).toContain("md/water.xyz");
    expect(r.footer()).toContain(`${KEY.open} · ${KEY.allRows}`);
    await r.press("escape");
    expect(r.pages.isOpen()).toBe(true);
    expect(r.asked.at(-1)).toEqual(["catalog_search", { q: "", limit: 100 }]);
    expect(r.frame().join("\n")).toContain("reads/sample.txt");
    // With the whole list on screen Esc closes the page, as on every page.
    await r.press("escape");
    expect(r.pages.isOpen()).toBe(false);
  });

  test("Enter opens the asset's detail with a preview; a bridge without catalog_read still shows the row", async () => {
    const r = await rig({ catalog_search: search, catalog_read: { text: "O 0 0 0", total_size: 7, length: 7 } });
    await open(r, "/catalog");
    await r.press("enter");
    const text = r.frame().join("\n");
    expect(text).toContain("› Catalog › sample.txt");
    expect(text).toContain("fx-project/reads/sample.txt");
    expect(text).toContain("Preview");
    expect(text).toContain("O 0 0 0");
    const old = await rig({ catalog_search: search });
    await open(old, "/catalog");
    await old.press("enter");
    expect(old.frame().join("\n")).toContain("a sample");
    expect(old.frame().join("\n")).not.toContain("Preview");
    await old.press("escape");
    expect(old.frame().join("\n")).toContain("SCIENCE CATALOG (1)");
  });
});

describe("the Knowledge page", () => {
  const ANSWERS: Record<string, Answer> = {
    "knowledge.artifacts": { artifacts: [{ artifact_id: "fx-a1", kind: "paper", embedding_status: "current", created_at: "2026-12-01T10:00:00Z", contributions: [{ user_id: "fx-user", title: "Water models" }] }] },
    "knowledge.graphs": { graphs: [{ graph_id: "fx-g1", name: "fx spine", kind: "project", status: "active" }] },
    "knowledge.graph_proposals": (params: Record<string, unknown>) => ({ graph_id: params.graph_id, proposals: [{ proposal_id: "fx-p1", graph_id: params.graph_id, kind: "add_nodes", status: "pending", summary: "add 3 nodes", actor: "agent" }] }),
    "knowledge.graph_decide": (params: Record<string, unknown>) => ({ proposal_id: params.proposal_id, status: params.approved === true ? "approved" : "rejected" }),
    knowledge_graph_content: { graph_id: "fx-g1", name: "fx spine", nodes: [{ id: "n1", name: "water", type: "concept" }], edges: [], truncated: false },
  };

  test("/knowledge lists the proposals first, then the project's artifacts and its graphs", async () => {
    const r = await rig(ANSWERS);
    await open(r, "/knowledge");
    expect(r.asked).toContainEqual(["knowledge.graph_proposals", { graph_id: "fx-g1" }]);
    const text = r.frame().join("\n");
    expect(text).toContain("› Knowledge");
    expect(text.indexOf("AGENT PROPOSALS (1)")).toBeGreaterThan(0);
    expect(text.indexOf("AGENT PROPOSALS (1)")).toBeLessThan(text.indexOf("PROJECT KNOWLEDGE (1)"));
    expect(text).toContain("Water models");
    expect(text).toContain("KNOWLEDGE GRAPHS (1)");
  });

  // 2026-12-25: `open in Knowledge` on a citation opened a page with a toast
  // that told the user to look for the artifact.
  test("a route with an artifact id opens that artifact; one that is not listed is said", async () => {
    const r = await rig(ANSWERS);
    r.pages.openRoute("knowledge", "fx-a1");
    await settle();
    await settle();
    expect(r.frame()[0]).toContain("› Knowledge › Knowledge");
    expect(r.frame().join("\n")).toContain("Water models");
    await r.press("escape");
    // Once: reading the page again does not open it a second time.
    await r.press("f5");
    expect(r.frame().join("\n")).toContain("PROJECT KNOWLEDGE (1)");
    r.pages.openRoute("knowledge", "fx-gone");
    await settle();
    await settle();
    expect(r.toasts.at(-1)).toBe("that artifact is not among the ones listed here");
    expect(r.frame().join("\n")).toContain("PROJECT KNOWLEDGE (1)");
  });

  test("approve is asked first; Enter on the confirm row sends the decision as given and the list is read again", async () => {
    const r = await rig(ANSWERS);
    await open(r, "/knowledge");
    await r.press(".");
    expect(r.frame().join("\n")).toMatch(/approve +add 3 nodes +enter confirms/u);
    await r.press("escape");
    expect(methods(r)).not.toContain("knowledge.graph_decide");
    await r.press(".", "enter");
    expect(r.asked.find(([method]) => method === "knowledge.graph_decide")?.[1]).toEqual({ proposal_id: "fx-p1", approved: true });
    expect(r.toasts.at(-1)).toBe("proposal approved");
    expect(methods(r).filter((method) => method === "knowledge.artifacts")).toHaveLength(2);
  });

  test("`.` on the proposal's own page decides it, and the page gives way to the list (2026-12-25)", async () => {
    const r = await rig(ANSWERS);
    await open(r, "/knowledge");
    await r.press("enter");
    expect(r.frame()[0]).toContain("› Proposal");
    expect(r.footer()).toContain(KEY.actions);
    await r.press(".");
    expect(r.frame().join("\n")).toMatch(/approve +add 3 nodes +enter confirms/u);
    await r.press("enter");
    expect(r.asked.find(([method]) => method === "knowledge.graph_decide")?.[1]).toEqual({ proposal_id: "fx-p1", approved: true });
    expect(r.pages.top()?.page).toBe("knowledge");
  });

  test("reject is the second action, and a refusal of the server is said", async () => {
    const r = await rig({ ...ANSWERS, "knowledge.graph_decide": () => Promise.reject(new Error("403 forbidden")) });
    await open(r, "/knowledge");
    await r.press(".", "down", "enter");
    expect(r.asked.find(([method]) => method === "knowledge.graph_decide")?.[1]).toEqual({ proposal_id: "fx-p1", approved: false });
    expect(r.toasts.at(-1)).toBe("proposal not rejected: 403 forbidden");
  });

  test("Enter on a graph opens its nodes and edges", async () => {
    const r = await rig(ANSWERS);
    await open(r, "/knowledge");
    await r.press("down", "down", "enter");
    expect(r.asked.at(-1)).toEqual(["knowledge_graph_content", { graph_id: "fx-g1", node_limit: 200, edge_limit: 400 }]);
    const text = r.frame().join("\n");
    expect(text).toContain("› Knowledge › Graph");
    expect(text).toContain("water · concept");
  });

  test("a bridge without the knowledge verbs: the page says the read failed and why, never an empty list", async () => {
    const r = await rig({});
    await open(r, "/knowledge");
    const text = r.frame(120).join("\n");
    expect(text).toContain("failed");
    expect(text).toContain("unknown method: knowledge.artifacts");
    expect(text).not.toContain("no project knowledge yet");
  });
});

describe("the Library's skills and MCP servers", () => {
  const LIBRARY: Record<string, Answer> = {
    "workflow.list": { workflows: [] },
    list_skills: { skills: [{ name: "code", description: "run code", source: "builtin", active: true, tools: ["python_exec"] }] },
    list_mcp_servers: { servers: [{ name: "files", source: "user-config", status: "connected", enabled: true, description: "local files" }] },
    list_mcp_tools: { tools: [{ name: "read_file", description: "read a file", server: "files" }] },
    get_knowledge: { patterns: [], lessons: [] },
    activate_skill: {},
    set_mcp_server_enabled: { applied: true, servers: [] },
  };

  test("Enter on a skill opens its page (it was a toast under a footer that said `enter open`)", async () => {
    const r = await rig(LIBRARY);
    await open(r, "/library");
    await r.press("enter");
    expect(r.toasts).toEqual([]);
    const text = r.frame().join("\n");
    expect(text).toContain("› Library › Skill code");
    expect(text).toContain("active in this session");
    expect(text).toContain("python_exec");
  });

  // 2026-12-25 (integration with lane pages' row pages): the missing row was
  // raised while the page was drawn, not while it was read.
  test("a skill the server no longer lists: the page says so, the drawing never throws", async () => {
    const r = await rig({ ...LIBRARY });
    await open(r, "/library");
    r.answers.list_skills = { skills: [] };
    await r.press("enter");
    expect(() => r.frame()).not.toThrow();
    expect(r.frame().join("\n")).toContain("no longer listed");
  });

  test("a page of text is not asked again by the page poll; F5 reads it", async () => {
    const r = await rig(LIBRARY);
    await open(r, "/library");
    await r.press("enter");
    const reads = (): number => methods(r).filter((method) => method === "list_skills").length;
    const before = reads();
    r.pages.tick();
    await settle();
    expect(reads()).toBe(before);
    await r.press("f5");
    expect(reads()).toBe(before + 1);
  });

  test("`.` on a skill deactivates it for the session and says so; the Library is read again", async () => {
    const r = await rig(LIBRARY);
    await open(r, "/library");
    expect(r.footer()).toContain(KEY.actions);
    await r.press(".", "enter");
    expect(r.asked.find(([method]) => method === "activate_skill")?.[1]).toEqual({ name: "code", active: false });
    expect(r.toasts.at(-1)).toBe("skill deactivated: code");
    expect(methods(r).filter((method) => method === "list_skills")).toHaveLength(2);
  });

  test("`.` works on the skill's own page and after a filter; the page shows the new state (2026-12-25)", async () => {
    const r = await rig(LIBRARY);
    await open(r, "/library");
    await r.press("c", "o", "d", "e", "enter", ".", "enter");
    expect(r.asked.find(([method]) => method === "activate_skill")?.[1]).toEqual({ name: "code", active: false });
    expect(r.pages.top()?.page).toBe("detail");
    expect(methods(r).filter((method) => method === "list_skills")).toHaveLength(4);
    await r.press("escape");
    expect(r.footer()).toContain(`${KEY.open} · ${KEY.actions} · ${KEY.clear}`);
    await r.press(".");
    expect(r.frame()[0]).toContain("› Actions code");
  });

  test("Enter on an MCP server opens its page with its tools; `.` disables it after the confirm row", async () => {
    const r = await rig(LIBRARY);
    await open(r, "/library");
    await r.press("down", "enter");
    const text = r.frame().join("\n");
    expect(text).toContain("› Library › MCP files");
    expect(text).toContain("read_file · read a file");
    await r.press("escape", ".");
    expect(r.frame().join("\n")).toMatch(/disable files +the agent loses it +enter confirms/u);
    await r.press("enter");
    expect(r.asked.find(([method]) => method === "set_mcp_server_enabled")?.[1]).toEqual({ name: "files", enabled: false });
    expect(r.toasts.at(-1)).toBe("files disabled");
  });
});
