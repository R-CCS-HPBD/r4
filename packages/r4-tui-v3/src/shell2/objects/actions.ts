/** Owner refs in, existing viewer targets / verb commands / target ids out. Never dispatch. */
import { safeText } from "../../../../r4-console-core/src/render/index";
import { taskVerbIds, taskVerbs } from "../../../../r4-console-core/src/tasks/index";
import { BLOCK_KINDS, type Block } from "../../../../r4-console-core/src/view/index";
import { verbCommand } from "../menu/actions";
import { turnVerbs } from "../menu/model";
import type { VerbCommand } from "../menu/types";
import { canEnter } from "../tasks/thread-nav";
import { isLocalBlock } from "../thread/local-rows";
import { citationHandles } from "../viewers/citation-steps";
import { artifactTarget, taskTarget } from "../viewers/targets";
import type { ViewerTarget } from "../viewers/types";
import { NO_OBJECT, discloseObject, objectAt } from "./model";
import {
  type ObjectAction,
  type ObjectActivation,
  type ObjectMenuItem,
  type ObjectSelection,
  TURN_VERB_IDS,
  type ThreadObject,
  type TurnVerbId,
} from "./types";

const CONTROL = /[\u0000-\u001f\u007f-\u009f]/u;

function unavailable(verb: string, reason: string): ObjectAction {
  return { kind: "unavailable", verb: safeText(verb), reason: safeText(reason) };
}

function cleanId(value: string): boolean {
  return value !== "" && !CONTROL.test(value);
}

function rawCopy(object: ThreadObject): ObjectAction {
  // A row only this shell draws has no id anything else knows (2026-12-30).
  if (isLocalBlock(object.block?.id)) return unavailable("copy_id", "this row has no id to copy");
  const text = object.kind === "turn" ? object.turn.id : (object.block?.id ?? object.id);
  if (!cleanId(text)) return unavailable("copy_id", "that id contains control characters and cannot be copied");
  // 2026-12-25: `copied t2` did not say what t2 is.
  const what = object.kind === "turn" ? "turn" : "row";
  return { kind: "run_verb", command: { kind: "copy", text, done: `copied the id of this ${what}: ${text}` } };
}

/** Controls other than newline and tab: never put on the clipboard. */
const COPY_CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/gu;

function blockText(block: Block | undefined): string {
  return block?.body ?? block?.summary ?? "";
}

/** The text a `copy text` takes (plan M3, lane L4 2026-12-04): a turn is
 * its user line and its answer (the text blocks); a block is its body, else
 * the line it shows folded. Controls are dropped; "" when there is none. */
export function objectText(object: ThreadObject): string {
  const text =
    object.kind === "turn"
      ? [object.turn.user, ...object.turn.blocks.filter((block) => block.kind === "text").map(blockText)].filter((part) => part !== "").join("\n\n")
      : blockText(object.block);
  return text.replace(COPY_CONTROL, "").trim();
}

function copyTextAction(object: ThreadObject): ObjectAction {
  const text = objectText(object);
  if (text === "") return unavailable("copy_text", "this object has no text to copy");
  return { kind: "run_verb", command: { kind: "copy", text, done: `copied ${[...text].length} chars` } };
}

function commandSafe(command: VerbCommand): boolean {
  if (command.kind === "refused") return true;
  if (command.kind === "rpc") return cleanId(command.method) && Object.values(command.params).every(cleanId);
  if (command.kind === "adapter") return cleanId(command.id);
  if (command.kind === "copy") return cleanId(command.text);
  return cleanId(command.taskId);
}

function existingCommand(verb: string, command: VerbCommand): ObjectAction {
  if (command.kind === "refused") return unavailable(verb, command.reason);
  if (!commandSafe(command)) return unavailable(verb, "that action has a control character in its target id");
  return { kind: "run_verb", command };
}

function targetSafe(target: ViewerTarget): boolean {
  return Object.values(target).every((value) => typeof value !== "string" || cleanId(value));
}

function openTask(object: ThreadObject, verb: string): ObjectAction {
  const task = object.task;
  if (!task) return unavailable(verb, "the Task named by this row is not in the session");
  if (!canEnter(task)) return unavailable(verb, `a ${task.kind} has no thread to open`);
  if (!cleanId(task.sessionId) || !cleanId(task.id)) return unavailable(verb, "the Task target has an invalid id");
  return { kind: "open_task", sid: task.sessionId, taskId: task.id };
}

function taskAction(object: ThreadObject, verb: string): ObjectAction {
  if (verb === "open" || verb === "open_thread") return openTask(object, verb);
  const task = object.task;
  if (!task) return unavailable(verb, "the Task named by this row is not in the session");
  if (!(taskVerbIds(task) as readonly string[]).includes(verb)) return unavailable(verb, `${verb} is not available for this task`);
  if (verb === "dag" || verb === "logs") return taskViewOrThread(object, verb);
  return existingCommand(verb, verbCommand(task, verb));
}

function taskViewOrThread(object: ThreadObject, verb: "dag" | "logs"): ObjectAction {
  const task = object.task;
  if (!task) return unavailable(verb, "the Task named by this row is not in the session");
  const target = taskTarget(task, verb);
  if (target && targetSafe(target)) return { kind: "open_viewer", target };
  if (target) return unavailable(verb, "the viewer target has an invalid id");
  if (verb === "logs") return openTask(object, verb);
  return existingCommand(verb, verbCommand(task, verb));
}

/** An edit row's viewer target with the diff the write tool reported
 * (parity row G01, 2026-12-24): the viewer shows it when the session's
 * changes do not hold the file. */
function withReportedDiff(target: ViewerTarget & { kind: "diff" }, block: Block | undefined): ViewerTarget {
  const body = block?.kind === "artifact" ? (block.body ?? "") : "";
  return body.trim() === "" ? target : { ...target, reported: body };
}

/** A citation's viewer target with what its row carried (knowledge rows
 * Ci1 and Ci3, 2026-12-24): the handles `citation.open` falls back on, and
 * the preview text. Controls never reach a target. */
function withCitationNotes(target: ViewerTarget, block: Block | undefined): ViewerTarget {
  if (target.kind === "diff") return withReportedDiff(target, block);
  if (target.kind !== "citation") return target;
  // The turn too (2026-12-25): the viewer steps through its citations.
  return { ...target, ...citationHandles(block), ...(block === undefined ? {} : { turnId: block.turnId }) };
}

/** The id of the knowledge artifact a citation row names: the part of its
 * Artifact id after `cite:`, unless that is only the citation's own label
 * (a passage the wire gave no artifact for). */
function citedArtifactId(object: ThreadObject): string {
  const artifact = object.artifact;
  if (artifact?.kind !== "citation" || !artifact.id.startsWith("cite:")) return "";
  const id = artifact.id.slice("cite:".length);
  return id === artifact.ref ? "" : id;
}

function libraryAction(object: ThreadObject, verb: string): ObjectAction {
  const target = citedArtifactId(object);
  if (!cleanId(target)) return unavailable(verb, "this citation names no knowledge artifact");
  return { kind: "open_page", page: "knowledge", target, title: safeText(object.artifact?.title ?? target) };
}

function artifactAction(object: ThreadObject, verb: string): ObjectAction {
  if (!object.artifact) return unavailable(verb, "the Artifact named by this row is not in the session");
  if (verb === "library") return libraryAction(object, verb);
  const target = artifactTarget(object.artifact);
  if ("refused" in target) return unavailable(verb, target.refused);
  if (!targetSafe(target)) return unavailable(verb, "the viewer target has an invalid id");
  return { kind: "open_viewer", target: withCitationNotes(target, object.block) };
}

function askAction(object: ThreadObject, verb: string): ObjectAction {
  const ask = object.ask;
  if (!ask) return unavailable(verb, "the Ask named by this row is not in the session");
  if (ask.state !== "open") return unavailable(verb, `this Ask is already ${ask.state}`);
  if (!cleanId(ask.sessionId) || !cleanId(ask.id)) return unavailable(verb, "the Ask target has an invalid id");
  return { kind: "focus_ask", sid: ask.sessionId, askId: ask.id };
}

function isTurnVerb(verb: string): verb is TurnVerbId {
  return (TURN_VERB_IDS as readonly string[]).includes(verb);
}

function turnAction(object: ThreadObject, requested: string): ObjectAction {
  const verb = requested === "open" ? "details" : requested;
  const supported = turnVerbs(object.turn).some((item) => item.id === verb);
  if (!supported || !isTurnVerb(verb)) return unavailable(requested, `${requested} is not available for this turn`);
  if (!cleanId(object.turn.sessionId) || !cleanId(object.turn.id)) return unavailable(requested, "the turn target has an invalid id");
  return { kind: "turn_verb", sid: object.turn.sessionId, turnId: object.turn.id, verb };
}

function rawCopyRequested(object: ThreadObject, verb: string): boolean {
  return verb === "copy_id" && (object.kind !== "task" || !object.task);
}

/** The verbs an object's owner answers, whatever its kind. */
const OWNER_VERBS: ReadonlySet<string> = new Set(["copy_id", "open", "library"]);

function openAction(object: ThreadObject, verb: string): ObjectAction {
  if (verb === "library" && object.kind !== "artifact") return unavailable(verb, "only a citation opens in Knowledge");
  if (object.kind === "artifact") return artifactAction(object, verb);
  if (object.kind === "ask") return askAction(object, verb);
  if (object.kind === "turn") return turnAction(object, verb);
  if (object.kind === "task") return taskAction(object, verb);
  return unavailable(verb, `no ${verb} action for this ${object.kind} object`);
}

/** Resolve without dispatch. Unsupported/unknown verbs are explicit, never fake commands. */
export function resolveObjectAction(selection: ObjectSelection, verb: string, id?: string): ObjectAction {
  const object = objectAt(selection, id);
  if (!object) return unavailable(verb, NO_OBJECT);
  if (verb === "copy_text") return copyTextAction(object);
  if (rawCopyRequested(object, verb)) return rawCopy(object);
  if (OWNER_VERBS.has(verb) || object.kind === "task") return openAction(object, verb);
  if (object.kind === "turn") return turnAction(object, verb);
  return unavailable(verb, `no ${verb} action for this ${object.kind} object`);
}

function menuItem(selection: ObjectSelection, object: ThreadObject, id: string, label: string): ObjectMenuItem {
  const action = resolveObjectAction(selection, id, object.id);
  if (action.kind !== "unavailable") return { id, label, available: true };
  return { id, label, available: false, reason: action.reason };
}

function duplicateThreadLog(object: ThreadObject, verb: string): boolean {
  return verb === "logs" && !!object.task && canEnter(object.task) && taskTarget(object.task, "logs") === undefined;
}

function taskMenu(selection: ObjectSelection, object: ThreadObject): ObjectMenuItem[] {
  const items = [menuItem(selection, object, "open_thread", "open Thread")];
  if (!object.task) return [...items, menuItem(selection, object, "copy_id", "copy block id")];
  const verbs = taskVerbs(object.task).filter((verb) => !duplicateThreadLog(object, verb.id));
  return [...items, ...verbs.map((verb) => menuItem(selection, object, verb.id, verb.label))];
}

/** `copy text` for a turn or a block that has text, before `copy id` so it
 * takes the letter `c`; none for an object without text. */
function textCopy(selection: ObjectSelection, object: ThreadObject): ObjectMenuItem[] {
  const texted = (object.kind === "turn" || object.kind === "block") && objectText(object) !== "";
  return texted ? [menuItem(selection, object, "copy_text", "copy text")] : [];
}

/** `open in Knowledge` on a citation that names an artifact (keys C14). */
function libraryItem(selection: ObjectSelection, object: ThreadObject): ObjectMenuItem[] {
  return citedArtifactId(object) === "" ? [] : [menuItem(selection, object, "library", "open in Knowledge")];
}

function baseMenu(selection: ObjectSelection, object: ThreadObject): ObjectMenuItem[] {
  const copyId = isLocalBlock(object.block?.id) ? [] : [menuItem(selection, object, "copy_id", "copy id")];
  const copy = [...textCopy(selection, object), ...copyId];
  if (object.kind === "artifact") return [menuItem(selection, object, "open", "open viewer"), ...libraryItem(selection, object), ...copy];
  if (object.kind === "ask") return [menuItem(selection, object, "open", "open Ask"), ...copy];
  if (object.kind === "turn") {
    return [...turnVerbs(object.turn).map((verb) => menuItem(selection, object, verb.id, verb.label)), ...copy];
  }
  if (object.kind === "block" && object.block && !(BLOCK_KINDS as readonly string[]).includes(object.block.kind)) {
    return [menuItem(selection, object, "open", "open"), ...copy];
  }
  return copy;
}

/** Actual-owner menu. Future kinds offer no made-up lifecycle actions. */
function firstLineOf(text: string | undefined): string {
  return (text ?? "").split("\n", 1)[0]?.trim() ?? "";
}

/** The words a block is known by on its row. */
function blockTitle(object: ThreadObject): string {
  const block = object.block;
  const named = [object.artifact?.title, object.task?.title, object.ask?.prompt, block?.tool && `${block.tool.name} ${block.tool.primaryArg ?? ""}`, block?.summary];
  return named.map(firstLineOf).find((text) => text !== "") ?? block?.kind ?? object.kind;
}

/**
 * The title of an object's verb menu: the words of its row, never its id
 * (2026-12-24: the menu was titled `footer:t1`, `t1:cite8`). A turn's menu
 * is titled by its prompt; `""` for an id that names no object.
 */
export function objectTitle(selection: ObjectSelection, id?: string): string {
  const object = objectAt(selection, id);
  if (!object) return "";
  if (object.block) return blockTitle(object);
  const prompt = firstLineOf(object.turn.user);
  return prompt === "" ? "turn" : `turn: ${prompt}`;
}

export function objectMenu(selection: ObjectSelection, id?: string): readonly ObjectMenuItem[] {
  const object = objectAt(selection, id);
  if (!object) return [];
  return object.kind === "task" ? taskMenu(selection, object) : baseMenu(selection, object);
}

/** Enter: native Task/Artifact/Ask owners first; other semantic rows use core disclosure. */
export function activateObject(selection: ObjectSelection, id?: string): ObjectActivation {
  const object = objectAt(selection, id);
  if (!object) return { selection, action: unavailable("open", NO_OBJECT) };
  if (object.kind === "task") return { selection, action: resolveObjectAction(selection, "open_thread", object.id) };
  if (object.kind === "artifact" || object.kind === "ask") {
    return { selection, action: resolveObjectAction(selection, "open", object.id) };
  }
  return discloseObject(selection, object.id);
}
