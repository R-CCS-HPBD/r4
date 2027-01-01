/** lib/outcome.ts: what the app says when a command did not go through
 * (UX review 2026-12-30: web-next-rubric-01, -02, -18). */

import { describe, expect, test } from "vitest";

import {
  NO_NOTICES,
  type Notices,
  beforeRetry,
  createFailure,
  failureNotice,
  holdsUnsent,
  markRestored,
  noticesAfter,
  noticesFor,
  putBack,
  restorable,
  signInEnded,
  signInEndedNotice,
  taskStopUnsupported,
  without,
} from "../../src/lib/outcome";
import { type Command, type CommandResult, composerInput, emptyComposer } from "../../src/ui";

const SEND: Command = { kind: "turn.send", sid: "s1", text: "status again please" };
const STOP_TASK: Command = { kind: "task.verb", sid: "s1", taskId: "job1", verb: "stop" };

function failed(status: number | undefined, error: string): CommandResult {
  return status === undefined ? { ok: false, error } : { ok: false, status, error };
}

describe("outcome", () => {
  test("a message the server answered an error for: kept, with Retry", () => {
    expect(failureNotice(SEND, failed(500, "boom"), 1)).toEqual({
      id: 1,
      place: "conversation",
      sid: "s1",
      sentence: "Your message was not sent: the server answered an error. Retry in a moment.",
      detail: "HTTP 500: boom",
      next: "retry",
      command: SEND,
      text: "status again please",
    });
    expect(failureNotice(SEND, failed(502, "HTTP 502"), 2)?.detail).toBe("HTTP 502");
  });

  test("a network error has no status: retry after checking the connection", () => {
    const notice = failureNotice(SEND, failed(undefined, "Failed to fetch"), 1);
    expect(notice?.sentence).toBe("Your message was not sent: the server could not be reached. Check your connection, then retry.");
    expect(notice?.detail).toBe("Failed to fetch");
    expect(notice?.next).toBe("retry");
  });

  test.each(["Not authenticated", "Unauthorized", "HTTP 401"])("401 is decided on the status, whatever the body says (%s)", (error) => {
    const result = failed(401, error);
    expect(signInEnded(result)).toBe(true);
    const notice = failureNotice(SEND, result, 1);
    expect(notice?.next).toBe("signin");
    expect(notice?.sentence).toBe(
      "Your message was not sent: your sign-in ended. Sign in again to continue. Sign in opens in a new tab: your message stays here, send it again afterwards.",
    );
    expect(notice?.text).toBe("status again please");
  });

  test("signInEnded is false for other answers", () => {
    expect(signInEnded({ ok: true })).toBe(false);
    expect(signInEnded(failed(403, "Not authenticated"))).toBe(false);
    expect(signInEnded(failed(undefined, "Unauthorized"))).toBe(false);
  });

  test("404: the server does not know the conversation; no Retry is offered", () => {
    const notice = failureNotice(SEND, failed(404, "HTTP 404"), 1);
    expect(notice?.sentence).toBe("Your message was not sent: the server does not know this conversation.");
    expect(notice?.next).toBe("none");
    expect(notice?.text).toBe("status again please");
  });

  test("a refused request (4xx) can be retried", () => {
    const notice = failureNotice({ kind: "turn.stop", sid: "s1" }, failed(409, "busy"), 1);
    expect(notice?.sentence).toBe("The answer was not stopped: the server refused it.");
    expect(notice?.next).toBe("retry");
    expect(notice?.text).toBeUndefined();
  });

  test("pause and resume failures name their own venue transition and keep Retry", () => {
    const pause = failureNotice({ kind: "venue.pause", sid: "s1" }, failed(409, "not running"), 1);
    const resume = failureNotice({ kind: "venue.resume", sid: "s1" }, failed(500, "boom"), 2);
    expect(pause?.sentence).toBe("The session was not paused: the server refused it.");
    expect(resume?.sentence).toBe("The session was not resumed: the server answered an error. Retry in a moment.");
    expect(pause?.next).toBe("retry");
    expect(resume?.next).toBe("retry");
    expect(pause?.text).toBeUndefined();
    expect(resume?.text).toBeUndefined();
  });

  test("a Task stop the server does not serve (501) says so and names what works", () => {
    const result = failed(501, "task.verb is not served");
    const notice = failureNotice(STOP_TASK, result, 1);
    expect(notice?.sentence).toBe(
      "This task was not stopped: the server does not support stopping a single task. Stop the whole answer from the conversation.",
    );
    expect(notice?.next).toBe("none");
    expect(taskStopUnsupported(STOP_TASK, result)).toBe(true);
    expect(taskStopUnsupported(STOP_TASK, failed(500, "x"))).toBe(false);
    expect(taskStopUnsupported({ ...STOP_TASK, verb: "pause" }, result)).toBe(false);
    expect(failureNotice({ ...STOP_TASK, verb: "pause" }, result, 1)?.sentence).toBe(
      "This task was not changed: the server does not support this yet.",
    );
  });

  test("an answer to a question that was not sent", () => {
    const answer: Command = { kind: "ask.answer", sid: "s1", askId: "a1", askKind: "approval", optionId: "once" };
    expect(failureNotice(answer, failed(500, "HTTP 500"), 1)?.sentence).toBe(
      "Your answer was not sent: the server answered an error. Retry in a moment.",
    );
  });

  test("no notice for a command that went through, or one reported elsewhere", () => {
    expect(failureNotice(SEND, { ok: true }, 1)).toBeUndefined();
    expect(failureNotice({ kind: "session.create" }, failed(500, "x"), 1)).toBeUndefined();
    expect(failureNotice({ kind: "session.archive", sid: "s1" }, failed(500, "x"), 1)).toBeUndefined();
    expect(failureNotice({ kind: "session.resync", sid: "s1" }, failed(undefined, "x"), 1)).toBeUndefined();
  });

  test("noticesAfter: a failure is added to its pane; a success of the same kind clears it", () => {
    const none: Notices = NO_NOTICES;
    const one = noticesAfter(none, "conversation", SEND, failed(500, "x"), 1);
    expect(one.map((notice) => [notice.id, notice.place])).toEqual([[1, "conversation"]]);
    expect(noticesAfter(none, "conversation", SEND, { ok: true }, 2)).toBe(none);
    const restored = markRestored(one, 1);
    expect(restored[0]?.restored).toBe(true);
    expect(markRestored(restored, 1)).toBe(restored);
    expect(markRestored(one, 9)).toBe(one);
    // Another kind of command going through leaves the notice.
    expect(noticesAfter(restored, "conversation", { kind: "turn.stop", sid: "s1" }, { ok: true }, 3)).toBe(restored);
    // So does the same kind in another session, or from the other pane.
    expect(noticesAfter(restored, "conversation", { ...SEND, sid: "s2" }, { ok: true }, 3)).toBe(restored);
    expect(noticesAfter(restored, "panel", SEND, { ok: true }, 3)).toBe(restored);
    expect(noticesAfter(restored, "conversation", SEND, { ok: true }, 4)).toEqual([]);
    // A panel command does not touch the conversation's notice.
    const both = noticesAfter(restored, "panel", STOP_TASK, failed(501, "x"), 5);
    expect(both[0]).toBe(restored[0]);
    expect(noticesFor(both, "panel", "s1").map((notice) => notice.id)).toEqual([5]);
    expect(without(both, 5)).toEqual(restored);
    expect(without(restored, 5)).toBe(restored);
    // A command without a session has no pane to report in.
    expect(noticesAfter(restored, "conversation", { kind: "session.create" }, failed(500, "x"), 6)).toBe(restored);
  });

  test("noticesAfter: a later failure replaces a notice whose message is back in the composer", () => {
    const restored = markRestored(noticesAfter(NO_NOTICES, "conversation", SEND, failed(500, "x"), 1), 1);
    const after = noticesAfter(restored, "conversation", { kind: "turn.stop", sid: "s1" }, failed(500, "x"), 2);
    expect(after.map((notice) => notice.id)).toEqual([2]);
  });

  test("noticesAfter: a notice that alone holds an unsent message is never replaced nor cleared, and hides no later failure", () => {
    const held = noticesAfter(NO_NOTICES, "conversation", SEND, failed(500, "x"), 1);
    expect(holdsUnsent(held)).toBe(true);
    expect(holdsUnsent(markRestored(held, 1))).toBe(false);
    // Another command of the conversation fails: both show.
    const stop = noticesAfter(held, "conversation", { kind: "turn.stop", sid: "s1" }, failed(500, "x"), 2);
    expect(stop.map((notice) => [notice.id, notice.command.kind])).toEqual([[1, "turn.send"], [2, "turn.stop"]]);
    // ... and a third replaces the second, not the held one.
    const answer: Command = { kind: "ask.answer", sid: "s1", askId: "a1", askKind: "approval", optionId: "once" };
    expect(noticesAfter(stop, "conversation", answer, failed(500, "x"), 3).map((notice) => notice.id)).toEqual([1, 3]);
    expect(noticesAfter(held, "conversation", { ...SEND, text: "other" }, { ok: true }, 3)).toBe(held);
    // A second message that fails while the first is still held: both are kept.
    const two = noticesAfter(held, "conversation", { ...SEND, text: "other" }, failed(500, "x"), 4);
    expect(two.map((notice) => notice.text)).toEqual(["status again please", "other"]);
  });

  test("noticesAfter: a failed send in another session does not take the unsent message of the first", () => {
    const first = noticesAfter(NO_NOTICES, "conversation", SEND, failed(500, "x"), 1);
    const second = noticesAfter(first, "conversation", { ...SEND, sid: "s2", text: "elsewhere" }, failed(500, "x"), 2);
    expect(noticesFor(second, "conversation", "s1").map((notice) => notice.text)).toEqual(["status again please"]);
    expect(noticesFor(second, "conversation", "s2").map((notice) => notice.text)).toEqual(["elsewhere"]);
    // Nor does a restored notice of one session go when another session fails.
    const restored = markRestored(first, 1);
    expect(noticesAfter(restored, "conversation", { kind: "turn.stop", sid: "s2" }, failed(500, "x"), 3)).toHaveLength(2);
  });

  test("noticesFor: only for the pane and the session on screen", () => {
    const notices = noticesAfter(NO_NOTICES, "conversation", SEND, failed(500, "x"), 1);
    expect(noticesFor(notices, "conversation", "s1").map((notice) => notice.id)).toEqual([1]);
    expect(noticesFor(notices, "conversation", "s2")).toEqual([]);
    expect(noticesFor(notices, "panel", "s1")).toEqual([]);
    expect(noticesFor(notices, "conversation", undefined)).toEqual([]);
  });

  test("restorable: the oldest new notice that still holds its message, once", () => {
    const one = noticesAfter(NO_NOTICES, "conversation", SEND, failed(500, "x"), 1);
    const two = noticesAfter(one, "conversation", { ...SEND, text: "other" }, failed(500, "x"), 2);
    expect(restorable(two, 0)).toEqual({ notice: two[0], latest: 2 });
    expect(restorable(two, 1)).toEqual({ notice: two[1], latest: 2 });
    expect(restorable(two, 2)).toEqual({ latest: 2 });
    expect(restorable(markRestored(two, 1), 0).notice?.id).toBe(2);
    expect(restorable([], 7)).toEqual({ latest: 7 });
  });

  test("createFailure: New chat that did not go through, in one sentence, with the button named as the retry", () => {
    expect(createFailure(failed(500, "boom"), "")).toEqual({
      sentence: "A new conversation could not be started: the server answered an error. Try New conversation again in a moment.",
      detail: "HTTP 500: boom",
      next: "retry",
    });
    expect(createFailure(failed(undefined, "Failed to fetch"), "")).toEqual({
      sentence: "A new conversation could not be started: the server could not be reached. Check your connection, then try New conversation again.",
      detail: "Failed to fetch",
      next: "retry",
    });
    expect(createFailure(failed(401, "Unauthorized"), "")).toMatchObject({
      sentence: "A new conversation could not be started: your sign-in ended. Sign in again to continue.",
      next: "signin",
    });
    expect(createFailure(failed(403, "no"), "").sentence).toBe("A new conversation could not be started: the server refused it.");
    expect(createFailure({ ok: true }, "the server sent no session id")).toEqual({
      sentence: "A new conversation could not be started: the server's answer could not be used. Try New conversation again.",
      detail: "the server sent no session id",
      next: "retry",
    });
  });

  test("signInEndedNotice: says what Sign in does to this page", () => {
    expect(signInEndedNotice(false)).toBe("Your sign-in ended. Nothing can be sent until you sign in again. Signing in reloads this page.");
    expect(signInEndedNotice(true)).toBe(
      "Your sign-in ended. Nothing can be sent until you sign in again. Sign in opens in a new tab: what you typed stays here, send it again afterwards.",
    );
  });

  test("putBack: into an empty composer, or before what was typed since", () => {
    expect(putBack(emptyComposer(), "lost words").text).toBe("lost words");
    expect(putBack(composerInput(emptyComposer(), "  "), "lost words").text).toBe("lost words");
    expect(putBack(composerInput(emptyComposer(), "newer"), "lost words").text).toBe("lost words\nnewer");
  });

  test("beforeRetry: the message that goes out again leaves the composer only when it is all the composer holds", () => {
    const notice = failureNotice(SEND, failed(500, "x"), 1);
    if (notice === undefined) throw new Error("no notice");
    expect(beforeRetry(composerInput(emptyComposer(), "status again please"), notice).text).toBe("");
    const edited = composerInput(emptyComposer(), "status again please, and more");
    expect(beforeRetry(edited, notice)).toBe(edited);
    const stop = failureNotice({ kind: "turn.stop", sid: "s1" }, failed(500, "x"), 2);
    if (stop === undefined) throw new Error("no notice");
    expect(beforeRetry(edited, stop)).toBe(edited);
  });
});
