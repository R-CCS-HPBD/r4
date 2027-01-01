/**
 * Plain words for a failed backend call (UX review 2026-12-30, decision D6):
 * one sentence saying what failed, one next step this console has, and the
 * raw detail kept, but second.
 *
 * The bridge's own text ("unknown method: get_job") used to be printed as
 * the whole message (tui-classic-rubric-18).
 */

export interface PlainError {
  /** What failed, in one sentence. */
  sentence: string;
  /** The one thing to do next ("" when nothing better than retrying is known). */
  next: string;
  /** The raw error text, for a report or a second look. */
  detail: string;
}

interface ErrorKind {
  test: RegExp;
  sentence: (what: string) => string;
  next: string;
}

const KINDS: ErrorKind[] = [
  {
    test: /unknown method|method not found|not implemented/i,
    sentence: (what) => `${what} is not available on this R4 backend.`,
    next: "It may be older than this console: update R4 and start the console again.",
  },
  {
    test: /\b40[13]\b|unauthori[sz]ed|forbidden|token (has )?expired|not signed in/i,
    sentence: (what) => `${what} was refused: your sign-in was not accepted.`,
    next: "Sign in again with /connect.",
  },
  {
    test: /timed? ?out|timeout/i,
    sentence: (what) => `${what} took too long and was given up.`,
    next: "Try again; /health shows what is slow.",
  },
  {
    test: /bridge (exited|closed|is not running|not started)|EPIPE|ECONNRESET/i,
    sentence: (what) => `${what} failed: the R4 backend stopped.`,
    next: "Start the console again.",
  },
];

export function errorDetail(err: unknown): string {
  return (err instanceof Error ? err.message : String(err)).trim();
}

/** `what` names the thing that failed as the user knows it ("/project list",
 * "The job's details"); it starts the sentence. */
export function plainError(err: unknown, what: string): PlainError {
  const detail = errorDetail(err);
  const kind = KINDS.find((k) => k.test.test(detail));
  if (!kind) return { sentence: `${what} failed.`, next: "", detail };
  return { sentence: kind.sentence(what), next: kind.next, detail };
}

/** True when the raw text is one of the known kinds (so the plain sentence
 * adds something the raw text does not say). */
export function isKnownErrorKind(err: unknown): boolean {
  const detail = errorDetail(err);
  return KINDS.some((k) => k.test.test(detail));
}

/** Transcript form: the sentence and next step, the raw detail on its own
 * second line. A server-sent recovery hint replaces the built-in next step. */
export function plainErrorText(err: unknown, what: string, hint = ""): string {
  const plain = plainError(err, what);
  const server = hint.trim();
  const head = server ? `${plain.sentence}\n  → ${server}` : plain.next ? `${plain.sentence} ${plain.next}` : plain.sentence;
  return plain.detail ? `${head}\n  details: ${plain.detail}` : head;
}

/** Error-card form: the sentence is the headline, the next step its own
 * recovery line, the raw text the detail. */
export function plainErrorCard(
  err: unknown,
  what: string,
): { what: string; action: "dropped"; detail: string; alt?: string } {
  const plain = plainError(err, what);
  return { what: plain.sentence, action: "dropped", detail: plain.detail, ...(plain.next ? { alt: plain.next } : {}) };
}

/** Row form (an overlay's list): the sentence, the next step and the raw
 * detail as separate short rows. */
export function plainErrorRows(err: unknown, what: string): string[] {
  const plain = plainError(err, what);
  return [plain.sentence, plain.next, plain.detail ? `details: ${plain.detail}` : ""].filter(Boolean);
}

/** One-row form (list items, joined problems): no line break. */
export function plainErrorLine(err: unknown, what: string): string {
  const plain = plainError(err, what);
  const head = plain.next ? `${plain.sentence} ${plain.next}` : plain.sentence;
  return plain.detail ? `${head} (${plain.detail})` : head;
}
