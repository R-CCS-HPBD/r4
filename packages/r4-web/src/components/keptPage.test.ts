// @ts-expect-error -- the production tsconfig does not include Bun's test types.
import { expect, test } from "bun:test";
import { pageStep, type Before } from "./keptPage";

const ENDED: Before = { status: "unauthenticated", person: "alice", ended: true };
const NO_ANSWER: Before = { status: "unconfirmed", person: "alice", ended: false };

test("a page typed on comes back as it was after an ended session, and the person is told", () => {
  expect(pageStep(ENDED, "alice", true)).toBe("kept");
});

test("a page with nothing typed starts again, so its refused requests are asked again", () => {
  expect(pageStep(ENDED, "alice", false)).toBe("redraw");
  expect(pageStep(NO_ANSWER, "alice", false)).toBe("redraw");
  expect(pageStep({ status: "loading", person: undefined, ended: false }, "alice", false)).toBe("redraw");
});

test("a kept page is never shown to another person", () => {
  expect(pageStep(ENDED, "bob", true)).toBe("redraw");
  expect(pageStep({ ...ENDED, status: "authenticated", ended: false }, "bob", true)).toBe("redraw");
});

test("a page that stayed in view stays, without a line about coming back", () => {
  // Retry found the server again: the page was never hidden.
  expect(pageStep(NO_ANSWER, "alice", true)).toBe("same");
  expect(pageStep({ status: "authenticated", person: "alice", ended: false }, "alice", false)).toBe("same");
});
