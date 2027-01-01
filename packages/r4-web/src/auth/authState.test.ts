// @ts-expect-error -- the production tsconfig does not include Bun's test types.
import { expect, test } from "bun:test";
import { afterLoad, afterSessionCheck, afterSignOut, INITIAL_AUTH, SIGN_OUT_FAILED, type AuthState } from "./authState";
import type { Session } from "./session";

const ALICE = { id: "alice", name: "alice@example.org", email: "alice@example.org", admin: false };
const SIGNED_IN: AuthState = { status: "authenticated", user: ALICE, ended: false, signOutError: null };
const NO_SESSION: Session = { status: "unauthenticated", user: null };
const NO_ANSWER: Session = { status: "unconfirmed", user: null };

test("the first answer is shown as it is, and a visitor's session has not ended", () => {
  expect(afterLoad(INITIAL_AUTH, { status: "authenticated", user: ALICE })).toEqual(SIGNED_IN);
  expect(afterLoad(INITIAL_AUTH, NO_SESSION)).toMatchObject({ status: "unauthenticated", ended: false });
  expect(afterLoad(INITIAL_AUTH, NO_ANSWER)).toMatchObject({ status: "unconfirmed", user: null });
});

test("a 401 ends the login only when the edge says there is no session", () => {
  expect(afterSessionCheck(SIGNED_IN, NO_SESSION)).toEqual({
    status: "unauthenticated", user: null, ended: true, signOutError: null,
  });
  // A project that refuses the caller: the edge still knows the person.
  expect(afterSessionCheck(SIGNED_IN, { status: "authenticated", user: ALICE })).toEqual(SIGNED_IN);
  expect(afterSessionCheck(SIGNED_IN, NO_ANSWER)).toBe(SIGNED_IN);
});

test("an ended session stays ended while the person is signed out", () => {
  const ended = afterSessionCheck(SIGNED_IN, NO_SESSION);
  expect(afterSessionCheck(ended, NO_SESSION).ended).toBe(true);
  expect(afterLoad(ended, { status: "authenticated", user: ALICE })).toEqual(SIGNED_IN);
});

test("an ended session stays ended while the edge does not answer, so the page is kept until the person is back", () => {
  const ended = afterSessionCheck(SIGNED_IN, NO_SESSION);
  const noAnswer = afterLoad(ended, NO_ANSWER);
  expect(noAnswer).toMatchObject({ status: "unconfirmed", ended: true });
  expect(afterLoad(noAnswer, NO_SESSION)).toMatchObject({ status: "unauthenticated", ended: true });
  expect(afterLoad(noAnswer, { status: "authenticated", user: ALICE })).toEqual(SIGNED_IN);
});

test("a sign-out that failed says what is known: the server did not confirm it", () => {
  // The edge may have answered (a 500 is an answer): do not claim it did not.
  expect(SIGN_OUT_FAILED).toBe("Sign-out failed: the server did not confirm it. You may still be signed in.");
});

test("a sign-out the edge did not confirm keeps the person signed in and says so", () => {
  expect(afterSignOut(SIGNED_IN, NO_ANSWER)).toEqual({ ...SIGNED_IN, signOutError: SIGN_OUT_FAILED });
});

test("a confirmed sign-out is a sign-out, not an ended session", () => {
  const failed = afterSignOut(SIGNED_IN, NO_ANSWER);
  expect(afterSignOut(failed, NO_SESSION)).toEqual({
    status: "unauthenticated", user: null, ended: false, signOutError: null,
  });
});
