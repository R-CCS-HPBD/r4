// @ts-expect-error -- the production tsconfig does not include Bun's test types.
import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";

Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: { getItem: () => null, setItem: () => undefined },
});

const { BackToRun } = await import("./MediaReview");

function back(executionId: string | null): string {
  return renderToStaticMarkup(
    <MemoryRouter basename="/app" initialEntries={["/app/media/review"]}>
      <BackToRun executionId={executionId} />
    </MemoryRouter>,
  );
}

test("a reviewed file links back to its run, under the console's base path", () => {
  expect(back("wf-history 1")).toContain('<a class="r4-link" href="/app/media?execution=wf-history%201"');
  expect(back("wf-history 1")).toContain("Back to run wf-history 1");
});

test("a file opened without a run links back to the page of runs", () => {
  expect(back(null)).toContain('<a class="r4-link" href="/app/media"');
  expect(back(null)).toContain("Back to Workflows");
});
