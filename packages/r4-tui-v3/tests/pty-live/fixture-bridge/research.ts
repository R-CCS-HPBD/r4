/**
 * The research state of one project (2026-12-25, lane research), only with
 * `R4_PTY_FIXTURE_RESEARCH=1`: a saved plan in the scratch config home, the
 * server's readiness, the catalog's inventory and consistency, an answer to
 * a question, and the `project_*` jobs, whose ends are `project_job_event`
 * lines as the real bridge sends them. Every name is an `fx-` name.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { emit } from "./wire-out";

type Json = Record<string, unknown>;

export const RESEARCH = process.env.R4_PTY_FIXTURE_RESEARCH === "1";
export const RESEARCH_PROJECT = "fx-project";

const PLAN = {
  plan_id: "fx-plan-1",
  title: "Water models",
  research_goal: "find the water model that gives the smallest error of the solvation free energy of small ions",
  description: "Compare a fixed-charge and a polarizable model on the same ions.",
  status: "draft",
  created_at: "2026-12-20T09:00:00Z",
  success_probability: 0.6,
  source_knowledge_ids: ["fx-k1", "fx-k2"],
  hypotheses: [
    { hypothesis_id: "h1", statement: "A polarizable water model lowers the error of the solvation free energy of small ions by more than half against the fixed-charge baseline", rationale: "the baseline misses the field near the ion", confidence: 0.6 },
    { hypothesis_id: "h2", statement: "The gain is lost above 350 K", rationale: "one source reports it", confidence: 0.5 },
  ],
  objectives: [{ objective_id: "o1", title: "Error table", description: "Measure the error of both models on eight ions", objective_type: "primary", success_criteria: "one table with error bars" }],
  experiments: [{ experiment_id: "e1", hypothesis_id: "h1", title: "Free energy runs with both models", experiment_type: "simulation", expected_runtime_hours: 6, required_resources: { gpus: 2 }, validation_method: "cross_validation" }],
};

function writePlan(): void {
  const dir = join(process.env.R4_CONFIG_HOME ?? "", "projects-data", RESEARCH_PROJECT);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "research_plan.json"), JSON.stringify(PLAN));
}

let seq = 0;

/** A lifecycle job: started now, done a moment later with `result`. */
function job(operation: string, result: Json): () => Json {
  return () => {
    seq += 1;
    const jobId = `fx-job-${seq}`;
    const line = (phase: string, more: Json = {}): void => emit({ project_job_event: { jobId, operation, phase, message: `${operation} ${phase}`, ...more } });
    setTimeout(() => line("started"), 20);
    setTimeout(() => line("done", { result }), 1200);
    return { jobId, operation, status: "started" };
  };
}

const REPORT = {
  project_id: RESEARCH_PROJECT, readiness_level: "partially_ready", confidence_level: "medium", critical_issues: 0, recommendation: "add a test set before the first run",
  next_steps: ["import the test set"],
  issues: [{ severity: "warning", category: "data", description: "no test set was found", recommendation: "import one with /project import" }],
};

const ANSWER = {
  answered: true, answer: "The polarizable model has the smaller error on all eight ions.", confidence: 0.82, missing_info: [],
  evidence: [{ source_id: "fx-k1", source_name: "water-models.pdf", content: "The polarizable model reduced the mean error from 4.1 to 1.7 kcal/mol." }],
};

export function researchHandlers(on: boolean): Record<string, (params: Json) => unknown> {
  if (!on) return {};
  writePlan();
  return {
    "knowledge.readiness": () => ({
      project_id: RESEARCH_PROJECT, readiness_level: "not_ready", can_run: false, blockers: ["no verification report yet; run r4 project verify"], user_approved: false,
      readiness_checks: [{ check: "artifacts", passed: true, details: "2 ingested" }, { check: "verification", passed: false, details: "no report" }],
    }),
    "knowledge.verify": (params) => ({ question: String(params.question ?? ""), ...ANSWER }),
    catalog_stats: () => ({ project_id: RESEARCH_PROJECT, object_count: 3, states: { ready: 2, pending: 1 }, modalities: { text: 1, structure: 1, image: 1 }, canonical_documents: 1, chunk_nodes: 3, vector_rows: 3 }),
    catalog_consistency: () => ({
      project_id: RESEARCH_PROJECT, catalogue_available: true, counts: { COMPLETE: 1, EMBEDDING_PENDING: 1, PARTIAL: 1, ORPHANED: 0 }, orphaned_vector_rows: 0, orphaned_chunk_nodes: 0, assets_sampled: 3,
      assets: [{ document_id: "fx-doc-1", state: "COMPLETE", reasons: [] }, { document_id: "fx-doc-2", state: "EMBEDDING_PENDING", reasons: ["vectors not written yet"] }, { document_id: "fx-doc-3", state: "PARTIAL", reasons: ["chunks without a catalog entry"] }],
    }),
    scientific_catalogs: () => ({ catalogs: [{ catalog_id: "fx-cat-1", name: "fx ion data", version: "1.1.0", licence: "CC-BY-4.0", change_note: "two ions added", member_graph_ids: ["fx-graph-1"], skill_ids: ["fx-fit"], mcp_server_ids: [], embedding_model_ids: ["fx-embed"] }] }),
    project_readiness: job("readiness", REPORT),
    project_run: job("run", { loop_id: "fx-loop-1", status: "started" }),
    project_verify: job("verify", { question: "fx", ...ANSWER }),
  };
}
