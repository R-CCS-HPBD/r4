/**
 * The side questions of a session (`/btw <question>`; 2026-12-25, audit
 * chat G33, slash A12 and A34): asked of `session.side_question`, answered
 * beside the conversation, never a turn. The newest five of each session
 * are kept while the console runs, as the classic overlay does; nothing is
 * stored. The page is a viewer (`render-btw.ts`).
 *
 * The question is on its page at once, as `answering…`: the page opens on
 * the user's own Enter, so an answer that comes a minute later takes the
 * keys from nobody.
 */

/** How many questions a session keeps. */
export const BTW_KEEP = 5;
export const BTW_TIMEOUT_MS = 120_000;
/** `/btw` with no bridge (offline): the side question cannot be asked. */
export const BTW_OFFLINE = "/btw is not available offline";
/** Bare `/btw` before any question. */
export const BTW_NONE = "no side question in this session yet: /btw <question>";
/** The answer came while its page was closed. */
export const BTW_ANSWERED = "the side question is answered: /btw shows it";
export const BTW_CLEARED = "side questions cleared";

export interface SideQuestion {
  id: number;
  question: string;
  state: "answering" | "answered" | "failed";
  /** The answer, or why there is none; "" while it is on its way. */
  text: string;
}

export interface SideQuestionPort {
  /** The bridge's request; undefined while there is no bridge. */
  request?(method: string, params: Record<string, unknown>, timeoutMs: number): Promise<unknown>;
  sessionId(): string;
  /** Show the page, on the newest question. */
  show(): void;
  /** An entry changed; true when the page is on screen. */
  changed(): boolean;
  toast(text: string): void;
}

export interface SideQuestions {
  /** `/btw <question>`; an empty question shows the page again. */
  ask(question: string): Promise<void>;
  /** This session's questions, newest first. */
  list(): readonly SideQuestion[];
  clear(): void;
}

function answerOf(reply: unknown): string {
  const answer = typeof reply === "object" && reply !== null ? (reply as { answer?: unknown }).answer : undefined;
  return (typeof answer === "string" ? answer.trim() : "") || "(no answer)";
}

export function createSideQuestions(port: SideQuestionPort): SideQuestions {
  const bySession = new Map<string, readonly SideQuestion[]>();
  let nextId = 1;
  const list = (): readonly SideQuestion[] => bySession.get(port.sessionId()) ?? [];

  const settle = (sid: string, id: number, patch: Pick<SideQuestion, "state" | "text">): void => {
    const rows = bySession.get(sid) ?? [];
    // Cleared, or pushed out by five newer ones, while it was asked.
    if (!rows.some((row) => row.id === id)) return;
    bySession.set(sid, rows.map((row) => (row.id === id ? { ...row, ...patch } : row)));
    if (sid === port.sessionId() && !port.changed()) port.toast(BTW_ANSWERED);
  };

  const reopen = (): void => {
    if (list().length === 0) port.toast(BTW_NONE);
    else port.show();
  };

  const ask = async (text: string): Promise<void> => {
    const question = text.trim();
    if (question === "") return reopen();
    if (!port.request) return port.toast(BTW_OFFLINE);
    const sid = port.sessionId();
    const id = nextId++;
    bySession.set(sid, [{ id, question, state: "answering" as const, text: "" }, ...list()].slice(0, BTW_KEEP));
    port.show();
    try {
      settle(sid, id, { state: "answered", text: answerOf(await port.request("session.side_question", { question }, BTW_TIMEOUT_MS)) });
    } catch (error) {
      settle(sid, id, { state: "failed", text: error instanceof Error ? error.message : String(error) });
    }
  };

  const clear = (): void => {
    bySession.delete(port.sessionId());
    port.toast(BTW_CLEARED);
  };
  return { ask, list, clear };
}
