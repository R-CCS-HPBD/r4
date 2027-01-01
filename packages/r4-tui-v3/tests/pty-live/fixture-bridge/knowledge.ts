/**
 * The reads and the actions of lane knowledge's pages (next-shell parity,
 * 2026-12-24): Changes, the science catalog, Knowledge, and the Library's
 * skill and MCP actions, answered from canned rows. Added with the pages'
 * switch (`R4_PTY_FIXTURE_PAGES=1`), so journeys recorded without it keep
 * their bridge. Every name is an `fx-` name: no host, no user, no project
 * of a real deployment.
 */

type Json = Record<string, unknown>;

const DIFF = ["--- a/src/fit.py", "+++ b/src/fit.py", "@@ -1,3 +1,4 @@", " import numpy", "-slope = 1", "+slope = 2", "+offset = 3", " print(slope)", ""].join("\n");

const state = { reverted: false, skillActive: true, mcpEnabled: true, decided: new Set<string>() };

function sessionChanges(): Json {
  return { changes: [{ path: "src/fit.py", before: "", after: "", before_existed: true, before_truncated: false, before_lossy: false, inserted: 2, deleted: 1, edits: 1, diff_text: DIFF, ...(state.reverted ? { reverted: true } : {}) }] };
}

const ASSETS: Json[] = [
  { s3_key: "fx-project/reads/sample.txt", state: "ready", summary: "plain text sample of the reads", detected_modality: "text", tags: ["fx", "raw"], links: { document_id: "fx-doc-1", chunk_count: 3, vector_rows: 3, embedding_model: "fx-embed", embedding_dim: 8 } },
  { s3_key: "fx-project/md/water.xyz", state: "ready", summary: "a water box of 216 molecules", detected_modality: "structure", tags: ["md"] },
  { s3_key: "fx-project/fig/residuals.png", state: "pending", deterministic_summary: "an image, 640 by 480", detected_modality: "image" },
];

function catalogSearch(params: Json): Json {
  const query = String(params.q ?? "").trim().toLowerCase();
  const results = query === "" ? ASSETS : ASSETS.filter((row) => JSON.stringify(row).toLowerCase().includes(query)).map((row) => ({ ...row, relevance_score: 0.75 }));
  return { project_id: "fx-project", query, results, total: results.length };
}

function proposals(params: Json): Json {
  const graph_id = String(params.graph_id ?? "");
  const all = [{ proposal_id: "fx-prop-1", graph_id, kind: "add_nodes", status: "pending", created_at: "2026-12-20T09:00:00Z", actor: { kind: "agent" }, summary: "add 3 nodes on solvation free energy", payload: { nodes: [{ name: "solvation free energy", type: "concept" }], edges: [] } }];
  return { graph_id, proposals: all.filter((one) => !state.decided.has(one.proposal_id)) };
}

/** The handlers of lane knowledge's pages; {} when the pages' switch is off. */
export function knowledgeHandlers(on: boolean): Record<string, (params: Json) => unknown> {
  if (!on) return {};
  return {
    get_session_changes: sessionChanges,
    revert_session_change: (params) => {
      state.reverted = true;
      return { path: String(params.path ?? ""), reverted: true, bytes: 42 };
    },
    catalog_search: catalogSearch,
    catalog_read: (params) => ({ s3_key: String(params.s3_key ?? ""), offset: 0, length: 24, total_size: 24, truncated: false, text: "fx line one\nfx line two\n", read_source: "raw" }),
    "knowledge.artifacts": () => ({
      artifacts: [
        { artifact_id: "fx-art-1", kind: "paper", embedding_status: "current", created_at: "2026-12-01T10:00:00Z", contributions: [{ user_id: "fx-user", title: "Water models compared", graph_id: "fx-graph-1", origin_actor: "agent_authored_user_kept" }] },
        { artifact_id: "fx-art-2", kind: "note", embedding_status: "pending", created_at: "2026-12-18T08:00:00Z", contributions: [{ user_id: "fx-user", title: "Run notes of week 51", graph_id: "fx-graph-1" }] },
      ],
      total: 2,
      page: 1,
      page_size: 100,
    }),
    "knowledge.graphs": () => ({ graphs: [{ graph_id: "fx-graph-1", name: "fx project spine", description: "the project's canonical graph", owner_id: "fx-user", project_id: "fx-project", kind: "project", status: "active", created_at: "2026-11-01T00:00:00Z" }] }),
    "knowledge.graph_proposals": proposals,
    "knowledge.graph_decide": (params) => {
      state.decided.add(String(params.proposal_id ?? ""));
      return { proposal_id: String(params.proposal_id ?? ""), status: params.approved === true ? "approved" : "rejected" };
    },
    knowledge_graph_content: (params) => ({
      graph_id: String(params.graph_id ?? ""),
      name: "fx project spine",
      kind: "project",
      project_id: "fx-project",
      owner_id: "fx-user",
      nodes: [
        { id: "n1", node_id: "n1", name: "water", label: "water", type: "concept" },
        { id: "n2", node_id: "n2", name: "TIP3P", label: "TIP3P", type: "model" },
      ],
      edges: [{ from: "n2", to: "n1", label: "models", type: "relation" }],
      truncated: false,
    }),
    list_skills: () => ({ skills: [{ name: "code", description: "run and edit code", active: state.skillActive, source: "builtin", tools: ["python_exec", "shell_exec"] }] }),
    activate_skill: (params) => {
      state.skillActive = params.active === true;
      return {};
    },
    list_mcp_servers: () => ({ servers: [{ name: "docs-search", source: "user-config", enabled: state.mcpEnabled, status: "connected", agent_visible: state.mcpEnabled, type: "stdio", description: "search the docs", hint: "" }] }),
    list_mcp_tools: () => ({ tools: [{ name: "search_docs", description: "full-text search of the docs", server: "docs-search", input_schema: {} }] }),
    set_mcp_server_enabled: (params) => {
      state.mcpEnabled = params.enabled === true;
      return { servers: [], applied: true, ...(state.mcpEnabled ? { exposure: { proxy: { state: "running" }, registration: { state: "registered" } } } : {}) };
    },
  };
}
