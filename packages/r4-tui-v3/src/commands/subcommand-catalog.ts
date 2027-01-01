/**
 * Shared subcommand metadata for the console and other native surfaces.
 *
 * This module is deliberately dependency-free: the VS Code tour uses the
 * same rows without importing the Bun/UI-heavy slash dispatcher.
 */

export const PROJECT_REGISTER_HELP =
  "Register a project on the server (loops, jobs, knowledge need it): /project register <id> [--name …]";

export interface ProjectSubcommand {
  name: string;
  help: string;
  takesArgs: boolean;
  unavailable?: boolean;
  phase: "c1" | "c2";
}

/** Bun-only project subcommands — do NOT add these to Python SUBCOMMANDS["project"]. */
export const PROJECT_SUBCOMMANDS: ProjectSubcommand[] = [
  { name: "list", help: "List projects", takesArgs: false, phase: "c1" },
  { name: "current", help: "Show current project", takesArgs: false, phase: "c1" },
  { name: "create", help: "Create and select a project: /project create <id> [--name …]", takesArgs: true, phase: "c1" },
  { name: "register", help: PROJECT_REGISTER_HELP, takesArgs: true, phase: "c1" },
  { name: "switch", help: "Switch active project: /project switch <id>", takesArgs: true, phase: "c1" },
  { name: "delete", help: "Delete a project: /project delete <id>", takesArgs: true, phase: "c1" },
  { name: "import", help: "Import sources: /project import <id> <paths…>", takesArgs: true, phase: "c2" },
  { name: "init", help: "Initialize knowledge graph: /project init <id>", takesArgs: true, phase: "c2" },
  { name: "verify", help: "Verify knowledge: /project verify <id> <question>", takesArgs: true, phase: "c2" },
  { name: "readiness", help: "Readiness report: /project readiness <id>", takesArgs: true, phase: "c2" },
  { name: "plan", help: "Generate research plan: /project plan <id> <goal>", takesArgs: true, phase: "c2" },
  {
    name: "run",
    help: "Start the UMRS research loop: /project run <id> [--approve] [--max-iterations N]",
    takesArgs: true,
    phase: "c2",
  },
  { name: "cancel", help: "Cancel a lifecycle job: /project cancel <job-id>", takesArgs: true, phase: "c2" },
  {
    name: "status",
    help: "Project status summary (current project + ingested files / plan)",
    takesArgs: true,
    phase: "c2",
  },
  {
    name: "findings",
    help: "Verification findings: /project findings <id>",
    takesArgs: true,
    phase: "c2",
  },
  {
    name: "ingest",
    help: "Ingest into named graph: /project ingest <id> --graph <name> [--url U…] [--file F…]",
    takesArgs: true,
    phase: "c2",
  },
  {
    name: "session",
    help: "Create research session: /project session <id> <goal> [--title T]",
    takesArgs: true,
    phase: "c2",
  },
];

export interface EndpointSubcommand {
  name: string;
  help: string;
  takesArgs: boolean;
}

/** Companion /endpoint subcommands — slash-bar autocomplete only. */
export const ENDPOINT_SUBCOMMANDS: EndpointSubcommand[] = [
  { name: "list", help: "List active (ready/degraded) endpoints", takesArgs: false },
  { name: "up", help: "Provision an endpoint", takesArgs: true },
  { name: "down", help: "Tear down an endpoint", takesArgs: true },
  { name: "status", help: "Show endpoint status", takesArgs: true },
  { name: "help", help: "Show endpoint help", takesArgs: false },
];
