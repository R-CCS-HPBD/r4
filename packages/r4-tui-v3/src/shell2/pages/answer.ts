/**
 * A question to the project's knowledge (2026-12-25, knowledge K2). Typed on
 * the Knowledge page, it is answered with its evidence and confidence. The
 * server answers from everything ingested (`knowledge.verify`); when it
 * cannot, or finds no evidence, `project_verify` asks the copy of the files
 * on this computer, an async job whose completion event carries the same
 * fields. The page says which of the two answered.
 *
 * `answerLines` is pure; `askProject` runs the two reads through its port.
 */

import { type StateKey, plural } from "../../../../r4-console-core/src/render/index";
import { failureText } from "../sessions/feed";
import type { ProjectJob } from "./jobs-watch";
import { type Rec, fieldsLines, headingLine, isRec, join, num, proseLines, rec, rowsUnder, text } from "./read";
import type { DocLine } from "./types";

/** The server reads and reasons over the evidence: longer than a page's read. */
export const VERIFY_TIMEOUT_MS = 120_000;
export const ASKING = "asking the project's knowledge: this can take a minute";
export const NO_EVIDENCE = "no evidence was found: do not rely on this answer";

export interface Answer {
  question: string;
  reply: Rec;
  from: "server" | "computer";
  /** Why the server did not answer; "" when it did, null when it was not
   * asked (a typed `/project verify`). */
  serverError: string | null;
}

export interface AskPort {
  ask(method: string, params: Record<string, unknown>, timeoutMs?: number): Promise<unknown>;
  wait(jobId: string): Promise<ProjectJob>;
}

/** Typed words that ask: no row matches them, or they end in `?`. */
export function isQuestion(words: string, shown: number): boolean {
  const said = words.trim();
  return said !== "" && (shown === 0 || said.endsWith("?"));
}

function evidenceOf(reply: unknown): Rec[] {
  return rowsUnder(reply, "evidence");
}

async function askComputer(port: AskPort, project: string, question: string): Promise<Rec> {
  const id = text(rec(await port.ask("project_verify", { project_id: project, question })).jobId);
  if (id === "") throw new Error("the check did not start");
  const job = await port.wait(id);
  if (job.phase !== "done" || !isRec(job.result)) throw new Error(job.error || `the check was ${job.phase}`);
  return job.result;
}

/** The answer, from the server or from this computer. It rejects when
 * neither answered, with both reasons. */
export async function askProject(port: AskPort, project: string, question: string): Promise<Answer> {
  const server = await port.ask("knowledge.verify", { project_id: project, question }, VERIFY_TIMEOUT_MS).then(
    (reply) => ({ reply: rec(reply), error: "" }),
    (err: unknown) => ({ reply: null, error: failureText(err) }),
  );
  const own: Answer | null = server.reply === null ? null : { question, reply: server.reply, from: "server", serverError: "" };
  if (own !== null && evidenceOf(own.reply).length > 0) return own;
  try {
    const local = await askComputer(port, project, question);
    // Neither found evidence: the server's word stands, it read more.
    if (own !== null && evidenceOf(local).length === 0) return own;
    return { question, reply: local, from: "computer", serverError: server.error };
  } catch (err) {
    if (own !== null) return own;
    throw new Error(`the server: ${server.error}; this computer: ${failureText(err)}`);
  }
}

function confidenceLine(reply: Rec): string {
  const n = num(reply.confidence);
  return n === null ? "" : `${Math.round(n * 100)}%`;
}

function sourceLine(answer: Answer): string {
  if (answer.from === "server") return "the server's copy of the project";
  if (answer.serverError === null) return "the files on this computer";
  return join(["the files on this computer", answer.serverError === "" ? "the server found no evidence" : `the server did not answer: ${answer.serverError}`]);
}

function evidenceLines(entry: Rec, index: number, width: number): DocLine[] {
  const name = text(entry.source_name) || text(entry.source) || text(entry.source_id) || "unnamed source";
  return [...proseLines(`${index + 1}. ${name}`, width, "bold"), ...proseLines(text(entry.text) || text(entry.content), width)];
}

function missing(reply: Rec): string {
  return Array.isArray(reply.missing_info) ? reply.missing_info.map((one) => text(one)).filter((one) => one !== "").join("; ") : "";
}

/** The page while the question is out. */
export function askingLines(question: string, width: number): DocLine[] {
  return [headingLine("Question"), ...proseLines(text(question), width), [], ...proseLines(ASKING, width, "dim")];
}

export function answerLines(answer: Answer, width: number): DocLine[] {
  const { reply } = answer;
  const evidence = evidenceOf(reply);
  const warn: StateKey = "waiting";
  return [
    headingLine("Question"),
    ...proseLines(text(answer.question), width),
    [],
    headingLine(reply.answered === false ? "Not answered" : "Answer"),
    ...proseLines(text(reply.answer) || "the reply had no answer text", width),
    [],
    ...fieldsLines([["confidence", confidenceLine(reply)], ["evidence", plural(evidence.length, "passage", "passages")], ["answered from", sourceLine(answer)], ["missing", missing(reply)]], width),
    ...(evidence.length === 0 ? proseLines(NO_EVIDENCE, width, warn) : [[], headingLine("Evidence"), ...evidence.flatMap((one, index) => evidenceLines(one, index, width))]),
  ];
}
