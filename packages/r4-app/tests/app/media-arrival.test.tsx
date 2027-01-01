/**
 * The Media review page in the DOM (UX review 2026-12-30, web-next-rubric-33
 * and -rubric-34): arriving from a finished run loads its outputs without
 * retyping the id; a review link names the classic console under its
 * deployed base and is not offered where there is none; an output's raw
 * metadata is closed until asked for.
 */

import { act } from "react";
import { afterEach, describe, expect, test } from "vitest";

import type { AppEnv } from "../../src/env";
import { MediaPage } from "../../src/media/MediaPage";
import type { ApiFetch, AuthSession } from "../../src/types";
import { all, cleanup, mount, one } from "../helpers";

afterEach(cleanup);

const RUN = "wf-fixture00001";

const MANIFEST = {
  execution_id: RUN,
  execution_status: "succeeded",
  outputs_source: "run_record",
  outputs: [
    {
      step: "render",
      bucket: "scientist.default.fixture-output",
      key: `runs/${RUN}/render/final.mov`,
      size: 1234,
      playback_candidates: [
        { bucket: "scientist.default.fixture-output", key: `runs/${RUN}/render/final.mp4`, kind: "video/mp4" },
      ],
    },
  ],
};

function session(): AuthSession {
  return { user: "ada", email: "", admin: false, project: "default", memberships: ["default"], membershipMode: "live", expiresAt: null, local: false };
}

function env(base: string): AppEnv {
  const fail = () => Promise.reject(new Error("unused"));
  return {
    fetch: fail,
    commandFetch: fail,
    eventSource: () => { throw new Error("events unused"); },
    base,
    pathname: () => `${base}media`,
    push: () => undefined,
    onPopState: () => () => undefined,
    now: () => 0,
    setTitle: () => undefined,
    assign: () => undefined,
    open: () => false,
  };
}

function outputsFetch(urls: string[]): ApiFetch {
  return (url) => {
    urls.push(url);
    return Promise.resolve({ ok: true, status: 200, text: () => Promise.resolve(JSON.stringify(MANIFEST)) });
  };
}

async function settle(): Promise<void> {
  await act(async () => {
    for (let index = 0; index < 8; index += 1) await Promise.resolve();
  });
}

describe("Media review page", () => {
  test("arriving with a run id fills the field and loads that run's outputs", async () => {
    const urls: string[] = [];
    const { container } = mount(<MediaPage env={env("/app/next/")} session={session()} executionId={RUN} fetch={outputsFetch(urls)} />);
    await settle();
    expect(urls).toEqual([`/gw/workflows/executions/${RUN}/outputs`]);
    expect((one(container, "#r4-media-execution-id") as HTMLInputElement).value).toBe(RUN);
    expect(one(container, '[aria-label="Execution outputs"]').textContent).toContain(`runs/${RUN}/render/final.mov`);
  });

  test("without a run id nothing is loaded until asked", async () => {
    const urls: string[] = [];
    const { container } = mount(<MediaPage env={env("/app/next/")} session={session()} fetch={outputsFetch(urls)} />);
    await settle();
    expect(urls).toEqual([]);
    expect((one(container, "#r4-media-execution-id") as HTMLInputElement).value).toBe("");
  });

  test("beside the classic console the review link is under its base, says it leaves the app, and opens a new tab", async () => {
    const { container } = mount(<MediaPage env={env("/app/next/")} session={session()} executionId={RUN} fetch={outputsFetch([])} />);
    await settle();
    const link = one(container, ".r4-media-candidates a") as HTMLAnchorElement;
    expect(link.getAttribute("href")).toBe(
      `/app/media/review?bucket=scientist.default.fixture-output&key=${encodeURIComponent(`runs/${RUN}/render/final.mp4`)}&execution_id=${RUN}`,
    );
    expect(link.textContent).toBe("Review playback candidate in the classic console (opens a new tab)");
    expect(link.target).toBe("_blank");
    expect(link.rel).toContain("noopener");
    expect(all(container, 'a[href^="/media/"]')).toHaveLength(0);
  });

  test("with no classic console beside the app no review link is offered", async () => {
    const { container } = mount(<MediaPage env={env("/app/")} session={session()} executionId={RUN} fetch={outputsFetch([])} />);
    await settle();
    expect(one(container, '[aria-label="Execution outputs"]').textContent).toContain("final.mp4");
    expect(all(container, "a")).toHaveLength(0);
    expect(container.textContent).not.toContain("Review unavailable");
  });

  test("a run that does not exist is said in words with a next step; the status is secondary", async () => {
    const missing: ApiFetch = () => Promise.resolve({ ok: false, status: 404, text: () => Promise.resolve("{}") });
    const { container } = mount(<MediaPage env={env("/app/next/")} session={session()} executionId="wf-nosuchrun" fetch={missing} />);
    await settle();
    const region = one(container, '[aria-label="Execution outputs"]');
    expect(one(region, '[role="alert"]').textContent).toBe(
      "No run with this ID was found in project default. Check the ID, or open the run from Workflows.",
    );
    const detail = one(region, ".r4-media-failure details") as HTMLDetailsElement;
    expect(detail.open).toBe(false);
    expect(one(detail, "summary").textContent).toBe("Technical details");
    expect(detail.textContent).toContain("Workflow outputs request failed: 404");
  });

  test("another failure says what to press to try again", async () => {
    const down: ApiFetch = () => Promise.resolve({ ok: false, status: 503, text: () => Promise.resolve("{}") });
    const { container } = mount(<MediaPage env={env("/app/next/")} session={session()} executionId={RUN} fetch={down} />);
    await settle();
    const region = one(container, '[aria-label="Execution outputs"]');
    expect(one(region, '[role="alert"]').textContent).toBe("The outputs of this run could not be loaded. Press “Load outputs” to try again.");
    expect(one(region, ".r4-media-failure details").textContent).toContain("503");
  });

  test("an output's raw metadata is closed until asked for", async () => {
    const { container } = mount(<MediaPage env={env("/app/next/")} session={session()} executionId={RUN} fetch={outputsFetch([])} />);
    await settle();
    const details = all(container, ".r4-media-outputs details") as HTMLDetailsElement[];
    expect(details).toHaveLength(1);
    expect(one(details[0]!, "summary").textContent).toBe("Server-provided output metadata");
    expect(details[0]!.open).toBe(false);
  });
});
