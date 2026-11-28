/** Plain mode of the console (`r4 console --plain`, lane UX-S7). */

export * from "./types";
export { plainTurns } from "./transcript";
export { initialPrinter, printStep } from "./printer";
export { FREE_ANSWER_HINT, askLines } from "./ask";
export { COMMAND_SHAPE, NOT_IN_PLAIN, NO_ASK, parsePlainLine } from "./input";
export { PLAIN_WIDTH, PlainSession, type PlainBoot, type PlainRuntime, runPlain } from "./run";
