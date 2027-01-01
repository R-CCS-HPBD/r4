/**
 * The row and line builders of lane knowledge's pages (next-shell parity,
 * 2026-12-24): Changes (audits D1, D2), the science catalog (C1, C3),
 * Knowledge (K1, K4, K5, K8) and the Library's skill and MCP rows (L1 to
 * L4). Every module here is new: on the code before, `/codeview` was a
 * toast, `/catalog` and `/knowledge` had no row of their own, and Enter on
 * a skill was a one-line toast.
 */

import { codeLines } from "../../src/shell2/pages/read";
import { describe, expect, test } from "bun:test";
import { assetLines, assetOf, assetRowOf, catalogItems, previewLines } from "../../src/shell2/pages/catalog";
import { changeActionItems, changeActionOf, changeOf, sessionChangeItems, sessionRevertText, treeChangeItems } from "../../src/shell2/pages/changes";
import {
  artifactItems,
  artifactLines,
  decidedText,
  graphIds,
  graphItems,
  graphLines,
  knowledgeRefOf,
  memoryLines,
  proposalActionItems,
  proposalActionOf,
  proposalItems,
  proposalLines,
} from "../../src/shell2/pages/knowledge";
import { mcpLines, mcpOf, mcpToggledText, skillLines, skillOf, toggleActionItems, toggleActionOf } from "../../src/shell2/pages/skill";
import type { DocLine, PickerItem } from "../../src/shell2/pages/types";

const words = (lines: readonly DocLine[] | null): string[] => (lines ?? []).map((line) => line.map((one) => one.text).join(""));

describe("Changes rows", () => {
  const SESSION = {
    changes: [
      { path: "src/fit.py", inserted: 12, deleted: 3, edits: 2, before_existed: true },
      { path: "notes/new.md", inserted: 4, deleted: 0, edits: 1, before_existed: false },
      { path: "src/old.py", inserted: 0, deleted: 9, edits: 1, before_existed: true, reverted: true },
      { inserted: 1 },
    ],
  };

  test("a session edit: its counts, what it was, and the actions it has", () => {
    expect(sessionChangeItems(SESSION)).toEqual([
      { id: "session:src/fit.py", group: "session", title: "src/fit.py", detail: "+12 -3 · 2 edits", right: "edited", actions: ["revert", "edit"] },
      { id: "session:notes/new.md", group: "session", title: "notes/new.md", detail: "+4 -0 · 1 edit", right: "new file", actions: ["revert", "edit"] },
      // A reverted change has nothing left to revert.
      { id: "session:src/old.py", group: "session", title: "src/old.py", detail: "+0 -9 · 1 edit", right: "reverted", actions: ["edit"] },
    ]);
    expect(sessionChangeItems(undefined)).toEqual([]);
    expect(sessionChangeItems({ changes: "x" })).toEqual([]);
  });

  test("a working-tree change: the status in words; an added file cannot go back to HEAD, a deleted one cannot be edited", () => {
    const items = treeChangeItems([
      { path: "a.py", status: "M" },
      { path: "new.py", status: "A" },
      { path: "gone.py", status: "D" },
      { path: "", status: "M" },
    ]);
    expect(items.map((item) => [item.id, item.right, item.actions])).toEqual([
      ["git:M:a.py", "modified", ["revert", "edit"]],
      ["git:A:new.py", "added", ["edit"]],
      ["git:D:gone.py", "deleted", ["revert"]],
    ]);
    expect(treeChangeItems(null)).toEqual([]);
  });

  test("a row id names its change; a path may hold a colon", () => {
    expect(changeOf("session:src/fit.py")).toEqual({ source: "session", path: "src/fit.py", status: "" });
    expect(changeOf("git:M:dir/a:b.py")).toEqual({ source: "git", path: "dir/a:b.py", status: "M" });
    expect(changeOf("session:")).toBeNull();
    expect(changeOf("workflows:fit")).toBeNull();
  });

  test("revert is asked first: its action row says what confirming does", () => {
    const [session] = sessionChangeItems(SESSION) as [PickerItem];
    expect(changeActionItems(session)).toEqual([
      { id: "do:revert:session:src/fit.py", group: "actions", title: "revert", detail: "to before the session", right: "enter confirms" },
      { id: "do:edit:session:src/fit.py", group: "actions", title: "edit", detail: "", right: "$EDITOR" },
    ]);
    const [tree] = treeChangeItems([{ path: "a.py", status: "M" }]) as [PickerItem];
    expect(changeActionItems(tree)[0]).toMatchObject({ detail: "to HEAD, edits lost", right: "enter confirms" });
    expect(changeActionOf("do:revert:git:M:a.py")).toEqual({ verb: "revert", change: { source: "git", path: "a.py", status: "M" } });
    expect(changeActionOf("do:edit:session:src/fit.py")?.verb).toBe("edit");
    expect(changeActionOf("actions:jobs:stop:1")).toBeNull();
    expect(changeActionItems({ id: "workflows:fit", group: "workflows", title: "fit", detail: "", right: "" })).toEqual([]);
  });

  test("the toast of a session revert says what happened to the file", () => {
    expect(sessionRevertText("a.py", { reverted: true })).toBe("reverted a.py to before the session");
    expect(sessionRevertText("a.py", { reverted: true, deleted: true })).toBe("reverted a.py: the file the session made is removed");
    expect(sessionRevertText("a.py", { reverted: false })).toBe("a.py was not reverted");
    expect(sessionRevertText("a.py", null)).toBe("a.py was not reverted");
  });
});

describe("science catalog rows", () => {
  const REPLY = {
    project_id: "fx-project",
    query: "",
    results: [
      { s3_key: "fx-project/reads/sample.txt", state: "ready", summary: "a sample", detected_modality: "text", tags: ["fx", "raw"], relevance_score: 0.5, links: { document_id: "fx-doc", chunk_count: 3, vector_rows: 3, embedding_model: "fx-embed", embedding_dim: 8 } },
      { s3_key: "fx-project/fig/plot.png", state: "pending", deterministic_summary: "an image", detected_modality: "image" },
      { s3_key: "fx-project/reads/sample.txt", state: "ready" },
      { state: "ready" },
    ],
  };

  test("one row per asset: the key without the project prefix, the summary, modality and state", () => {
    expect(catalogItems(REPLY)).toEqual([
      { id: "assets:fx-project/reads/sample.txt", group: "assets", title: "reads/sample.txt", detail: "a sample", right: "text · ready", state: "done" },
      { id: "assets:fx-project/fig/plot.png", group: "assets", title: "fig/plot.png", detail: "an image", right: "image · pending", state: "waiting" },
    ]);
    expect(catalogItems({ results: null })).toEqual([]);
  });

  test("the detail page: the row's fields, its links, the summary; a field not sent is not drawn", () => {
    const row = assetRowOf(REPLY, assetOf("assets:fx-project/reads/sample.txt") ?? "");
    const lines = words(assetLines(row ?? {}, 80));
    expect(lines[0]).toBe("fx-project/reads/sample.txt");
    expect(lines).toContain("state         ready");
    expect(lines).toContain("tags          fx, raw");
    expect(lines).toContain("document      fx-doc");
    expect(lines).toContain("vectors       3 · fx-embed · dim 8");
    expect(lines.at(-1)).toBe("a sample");
    expect(lines.some((line) => line.startsWith("linked via"))).toBe(false);
    expect(assetRowOf(REPLY, "fx-project/none")).toBeNull();
    expect(assetOf("assets:")).toBeNull();
  });

  test("the preview of catalog_read: where the bytes are, then the text; no reply gives nothing", () => {
    expect(words(previewLines({ text: "line one\nline two", total_size: 400, length: 17, truncated: true, read_source: "raw" }, 60))).toEqual(["", "Preview", "17 of 400 bytes · truncated · source raw", "line one", "line two"]);
    expect(previewLines(undefined, 60)).toEqual([]);
    expect(previewLines({ error: "x" }, 60)).toEqual([]);
  });
});

describe("Knowledge rows", () => {
  const ARTIFACTS = {
    artifacts: [
      { artifact_id: "fx-a1", kind: "paper", embedding_status: "current", created_at: "2026-12-01T10:00:00Z", contributions: [{ user_id: "fx-user", title: "Water models", graph_id: "fx-g1", origin_actor: "agent_authored_user_kept" }] },
      { artifact_id: "fx-a2", kind: "note", embedding_status: "failed", contributions: [], metadata: { filename: "notes.md" } },
    ],
  };
  const GRAPHS = { graphs: [{ graph_id: "fx-g1", name: "fx spine", description: "the project graph", kind: "project", status: "active" }, { name: "no id" }] };
  const PROPOSALS = [{ graph_id: "fx-g1", proposals: [{ proposal_id: "fx-p1", graph_id: "fx-g1", kind: "add_nodes", status: "pending", created_at: "2026-12-20T09:00:00Z", actor: { kind: "agent" }, summary: "add 3 nodes on solvation", payload: { nodes: [{ name: "solvation" }] } }] }];

  test("project knowledge: the title a contributor gave, who added it and how, kind, state, day", () => {
    const items = artifactItems(ARTIFACTS);
    expect(items[0]).toEqual({ id: "artifacts:fx-a1", group: "artifacts", title: "Water models", detail: "fx-user (kept) · paper", right: "ready · 2026-12-01", state: "done", actions: ["ask"] });
    expect(items[1]).toMatchObject({ id: "artifacts:fx-a2", state: "failed" });
    expect(artifactItems({})).toEqual([]);
    const lines = words(artifactLines(ARTIFACTS, "fx-a1", 80));
    expect(lines).toContain("added by      fx-user (kept)");
    expect(lines).toContain("graphs        fx-g1");
    expect(artifactLines(ARTIFACTS, "fx-gone", 80)).toBeNull();
  });

  test("graphs: one row per registered graph, and the ids the proposals are asked for", () => {
    expect(graphItems(GRAPHS)).toEqual([{ id: "graphs:fx-g1", group: "graphs", title: "fx spine", detail: "the project graph", right: "project · active" }]);
    expect(graphIds(GRAPHS)).toEqual(["fx-g1"]);
  });

  test("a pending proposal needs the user: approve and reject, each asked first", () => {
    const [row] = proposalItems(PROPOSALS) as [PickerItem];
    expect(row).toEqual({ id: "proposals:fx-p1", group: "proposals", title: "add 3 nodes on solvation", detail: "add_nodes · graph fx-g1 · by agent", right: "2026-12-20", state: "needsYou", actions: ["approve", "reject"] });
    expect(proposalActionItems(row)).toEqual([
      { id: "do:approve:proposals:fx-p1", group: "actions", title: "approve", detail: "add 3 nodes on solvation", right: "enter confirms" },
      { id: "do:reject:proposals:fx-p1", group: "actions", title: "reject", detail: "add 3 nodes on solvation", right: "enter confirms" },
    ]);
    expect(proposalActionOf("do:approve:proposals:fx-p1")).toEqual({ proposalId: "fx-p1", approved: true });
    expect(proposalActionOf("do:reject:proposals:fx-p1")).toEqual({ proposalId: "fx-p1", approved: false });
    expect(proposalActionOf("do:revert:session:a.py")).toBeNull();
    expect(proposalActionItems({ id: "artifacts:fx-a1", group: "artifacts", title: "x", detail: "", right: "" })).toEqual([]);
  });

  test("a proposal in the server's own shape: its operations, what is missing and its sources, nothing left out", () => {
    const row = {
      proposal_id: "fx-p2",
      reason: "link the solvation runs",
      status: "pending",
      proposed_operations: ["add an edge", { op: "knowledge_ingest", path: "runs/fit.json", weight: 0.5, tags: ["a", "b"] }],
      missing_information: ["the solvent"],
      source_artifacts: [{ artifact_id: "fx-a1" }],
      nodes: [{ id: "n1", name: "water", type: "solvent", density: 0.99 }, { id: "n2", name: "ion" }],
      edges: [{ from: "n1", to: "n2", label: "solvates" }],
    };
    const lines = words(proposalLines([{ proposals: [row] }], "fx-p2", 80));
    for (const line of ["link the solvation runs", "water · solvent · density: 0.99", "water -> ion (solvates)", "What it would do (2)", "add an edge", "op: knowledge_ingest · path: runs/fit.json · weight: 0.5 · tags: a, b", "the solvent", "artifact id: fx-a1"]) expect(lines).toContain(line);
  });

  test("a proposal's page shows what it would add before the user decides", () => {
    const lines = words(proposalLines(PROPOSALS, "fx-p1", 80));
    expect(lines[0]).toBe("add 3 nodes on solvation");
    expect(lines).toContain("proposed by   agent");
    // 2026-12-25: in words, not the server's JSON.
    expect(lines.slice(lines.indexOf("Nodes it would add (1)"))).toEqual(["Nodes it would add (1)", "solvation", "", "press . to approve or reject it"]);
    expect(lines.join("\n")).not.toContain("{");
    expect(proposalLines(PROPOSALS, "fx-none", 80)).toBeNull();
  });

  test("the decision's toast; a status the server names differently is shown", () => {
    expect(decidedText(true, { status: "approved" })).toBe("proposal approved");
    expect(decidedText(false, {})).toBe("proposal rejected");
    expect(decidedText(true, { status: "applied" })).toBe("proposal approved (applied)");
  });

  test("a row id names what it is", () => {
    expect(knowledgeRefOf("proposals:fx-p1")).toEqual({ kind: "proposal", id: "fx-p1" });
    expect(knowledgeRefOf("artifacts:fx-a1")).toEqual({ kind: "artifact", id: "fx-a1" });
    expect(knowledgeRefOf("graphs:fx-g1")).toEqual({ kind: "graph", id: "fx-g1" });
    expect(knowledgeRefOf("graphs:")).toBeNull();
    expect(knowledgeRefOf("constructor:x")).toBeNull();
  });

  test("a graph's page: counts, node types, nodes, and edges by their ends' names", () => {
    const lines = words(
      graphLines(
        { graph_id: "fx-g1", name: "fx spine", kind: "project", owner_id: "fx-user", truncated: true, nodes: [{ id: "n1", name: "water", type: "concept" }, { id: "n2", name: "TIP3P", type: "model" }], edges: [{ from: "n2", to: "n1", label: "models" }] },
        80,
      ),
    );
    expect(lines).toContain("shown         2 nodes · 1 edge · truncated: the graph has more");
    expect(lines).toContain("node types    1 concept, 1 model");
    expect(lines).toContain("water · concept");
    expect(lines).toContain("TIP3P -> water  (models)");
  });

  test("the agent's own pattern or lesson: the description, evidence and context the Library row drops", () => {
    const reply = { patterns: [{ id: "p1", title: "check units", pattern_type: "practice", description: "always check units", evidence: ["run 3", "run 5"], confidence: 0.8 }], lessons: [{ id: "l1", lesson: "pin the seed", category: "repro", context: "a rerun differed" }] };
    const pattern = words(memoryLines(reply, "knowledge:pattern:p1", 80));
    expect(pattern).toContain("kind          pattern · practice");
    expect(pattern).toContain("confidence    0.80");
    expect(pattern).toContain("run 3; run 5");
    expect(words(memoryLines(reply, "knowledge:lesson:l1", 80))).toContain("a rerun differed");
    expect(memoryLines(reply, "knowledge:lesson:none", 80)).toBeNull();
    expect(memoryLines(reply, "skills:code", 80)).toBeNull();
  });
});

describe("skills and MCP servers", () => {
  const SKILLS = { skills: [{ name: "code", description: "run code", source: "builtin", active: true, tools: ["python_exec", "shell_exec"] }] };
  const SERVERS = { servers: [{ name: "files", source: "user-config", status: "connected", enabled: true, agent_visible: true, type: "stdio", url: "", description: "local files", hint: "restart r4" }, { name: "files", source: "registry", status: "error" }] };

  test("a skill's page lists its tools and says how to switch it", () => {
    const lines = words(skillLines(SKILLS, "code", 80));
    expect(lines).toContain("state         active in this session");
    expect(lines).toContain("Tools (2)");
    expect(lines).toContain("python_exec");
    expect(lines.at(-1)).toBe("press . to deactivate it");
    expect(skillLines(SKILLS, "gone", 80)).toBeNull();
  });

  test("an MCP server's page shows the fields the row drops; a registry row says it cannot be switched here", () => {
    const tools = { tools: [{ name: "read_file", description: "read a file", server: "files" }, { name: "other", server: "web" }] };
    const lines = words(mcpLines(SERVERS, tools, { source: "user-config", name: "files" }, 80));
    expect(lines).toContain("agent sees    yes");
    expect(lines).toContain("hint          restart r4");
    expect(lines).toContain("Tools (1)");
    expect(lines).toContain("read_file · read a file");
    expect(lines.at(-1)).toBe("press . to disable it");
    expect(words(mcpLines(SERVERS, undefined, { source: "registry", name: "files" }, 80)).at(-1)).toBe("a registry server: r4 mcp unregister removes it");
    expect(mcpLines(SERVERS, undefined, { source: "registry", name: "gone" }, 80)).toBeNull();
  });

  test("the row ids, and the one action of a row: what Enter did in the classic overlays", () => {
    expect(skillOf("skills:code")).toBe("code");
    expect(mcpOf("mcp:user-config/files")).toEqual({ source: "user-config", name: "files" });
    expect(mcpOf("mcp:files")).toBeNull();
    const active: PickerItem = { id: "skills:code", group: "skills", title: "code", detail: "", right: "", state: "done", actions: ["toggle"] };
    expect(toggleActionItems(active)).toEqual([{ id: "do:off:skills:code", group: "actions", title: "deactivate code", detail: "", right: "this session" }]);
    expect(toggleActionItems({ ...active, state: "waiting" })[0]?.id).toBe("do:on:skills:code");
    const server: PickerItem = { id: "mcp:user-config/files", group: "mcp", title: "files", detail: "", right: "", state: "done", actions: ["toggle"] };
    expect(toggleActionItems(server)).toEqual([{ id: "do:off:mcp:user-config/files", group: "actions", title: "disable files", detail: "the agent loses it", right: "enter confirms" }]);
    expect(toggleActionItems({ ...server, state: "stopped" })[0]?.title).toBe("enable files");
    // A registry row has no action.
    expect(toggleActionItems({ ...server, id: "mcp:registry/files", actions: undefined })).toEqual([]);
    expect(toggleActionOf("do:off:skills:code")).toEqual({ kind: "skill", name: "code", on: false });
    expect(toggleActionOf("do:on:mcp:user-config/files")).toEqual({ kind: "mcp", name: "files", on: true });
    expect(toggleActionOf("do:approve:proposals:x")).toBeNull();
  });

  test("the MCP toast names what was applied and how the server was exposed, never a bare ok", () => {
    expect(mcpToggledText("files", true, { applied: true, exposure: { proxy: { state: "running" }, registration: { state: "blocked", reason: "registry down" } } })).toBe("files enabled · proxy running · registration blocked (registry down)");
    expect(mcpToggledText("files", false, { applied: true })).toBe("files disabled");
    expect(mcpToggledText("files", true, { applied: false, reason: "no user-config entry named 'files'" })).toBe("files not changed: no user-config entry named 'files'");
  });
});

describe("a block of file text", () => {
  const flat = (block: string, width: number): string[] => codeLines(block, width).map((line) => line.map((one) => one.text).join(""));

  test("each line keeps its indentation, also on the rows it wraps to", () => {
    expect(flat('{\n  "nodes": [\n    {"name": "water"}\n  ]\n}', 60)).toEqual(["{", '  "nodes": [', '    {"name": "water"}', "  ]", "}"]);
    const wrapped = flat(`    ${"word ".repeat(12).trim()}`, 30);
    expect(wrapped.length).toBeGreaterThan(1);
    for (const row of wrapped) expect(row.startsWith("    w")).toBe(true);
  });

  test("an escape sequence of the file never reaches the terminal; a tab is two blanks", () => {
    expect(flat("\u001b[31mred\u001b[0m\u0007\n\tnext\r", 40)).toEqual(["[31mred[0m", "  next"]);
  });
});
