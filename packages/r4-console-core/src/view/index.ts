/** @r4/console-core/view: the console view contract (nouns, ops, reducer, selectors). */

export * from "./types";
export {
  type SessionView,
  type Table,
  type ViewState,
  emptyViewState,
  placeholderSession,
  tableGet,
  tableHas,
  tableList,
} from "./state";
export { applyOp, applyOps, expectSnapshot } from "./reducer";
export * from "./selectors";
