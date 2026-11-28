/**
 * The Artifact viewers of shell2 (lane UX-S6b): file, diff, DAG, log,
 * terminal and citation, in the Tasks side region. See `types.ts` for the
 * module map and `README.md` for the keys.
 */

export { type ViewerController, type ViewerHost, type ViewerRuntime, createViewerController } from "./controller";
export type { ViewerKind, ViewerState, ViewerTarget } from "./types";
