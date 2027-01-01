// @ts-expect-error -- the production tsconfig does not include Bun's test types.
import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { nextInDialog } from "./ConfirmDialog";
import { LoadError, keepFocusNearby } from "./LoadError";
import { Status, Time, statusWord } from "./Status";

describe("one word per stage", () => {
  const cases: Array<[string, string[]]> = [
    ["queued", ["queued", "submitted", "pending", "planned", "created"]],
    ["starting", ["provisioning", "starting", "staging"]],
    ["running", ["running", "ongoing", "RUNNING", " running "]],
    ["finished", ["completed", "succeeded", "finished", "all_complete"]],
    ["ready", ["ready", "available"]],
    ["degraded", ["degraded"]],
    ["failed", ["failed", "error"]],
    ["stopped", ["cancelled", "canceled", "stopped", "expired", "terminated"]],
  ];

  for (const [word, values] of cases) {
    test(`${values.join(", ")} read "${word}"`, () => {
      for (const value of values) expect(statusWord(value)).toBe(word);
    });
  }

  test("a registered thing that is active is not called running", () => {
    expect(statusWord("active")).toBe("active");
    const markup = renderToStaticMarkup(<Status value="active" />);
    expect(markup).toContain("active</span>");
    expect(markup).not.toContain("running");
    expect(markup).not.toContain("title=");
  });

  test("a value this console does not know is shown as received; nothing stays nothing", () => {
    expect(statusWord("lost")).toBe("lost");
    expect(statusWord("")).toBe("");
    expect(statusWord(null)).toBe("");
  });
});

describe("Status", () => {
  test("the stage is told by a mark and a word, not by colour alone", () => {
    const markup = renderToStaticMarkup(<Status value="completed" />);
    expect(markup).toBe(
      '<span class="r4-status r4-status-finished" title="The server calls this &quot;completed&quot;">'
      + '<span aria-hidden="true" class="r4-status-mark">✓</span>finished</span>',
    );
    const marks = ["queued", "starting", "running", "finished", "ready", "degraded", "failed", "stopped"]
      .map((value) => renderToStaticMarkup(<Status value={value} />).match(/r4-status-mark">(.)</)?.[1]);
    expect(new Set(marks).size).toBe(8);
  });

  test("a word that is already the page's word has no tooltip; an unknown value keeps its text", () => {
    expect(renderToStaticMarkup(<Status value="running" />)).not.toContain("title=");
    expect(renderToStaticMarkup(<Status value="lost" />)).toContain('class="r4-status r4-status-other"');
    expect(renderToStaticMarkup(<Status value="lost" />)).toContain("lost</span>");
    expect(renderToStaticMarkup(<Status value={null} />)).toBe('<span class="r4-muted">—</span>');
  });
});

describe("Time", () => {
  test("shows the local date with its zone, and the same moment in UTC as tooltip", () => {
    expect(renderToStaticMarkup(<Time value={1798595513} timeZone="Asia/Tokyo" />)).toBe(
      '<time dateTime="2026-12-30T01:51:53.000Z" title="2026-12-30T01:51:53.000Z (UTC)">'
      + "2026-12-30 10:51 GMT+9</time>",
    );
    expect(renderToStaticMarkup(<Time value={null} />)).toBe("<span>—</span>");
    expect(renderToStaticMarkup(<Time value="soon" />)).toBe("<span>soon</span>");
  });
});

describe("LoadError", () => {
  test("one sentence as an alert, Retry, and the raw answer folded", () => {
    const markup = renderToStaticMarkup(
      <LoadError failure={{ sentence: "The jobs could not be loaded.", detail: "upstream unavailable" }} onRetry={() => {}} />,
    );
    expect(markup).toBe(
      '<div role="alert" class="r4-load-error"><p>The jobs could not be loaded.</p>'
      + '<button type="button" class="r4-action">Retry</button>'
      + '<details class="r4-details"><summary>Details</summary>'
      + '<p class="r4-load-error-detail">upstream unavailable</p></details></div>',
    );
  });

  test("no detail, no fold; no way to ask again, no button", () => {
    const markup = renderToStaticMarkup(<LoadError failure={{ sentence: "It failed.", detail: "" }} />);
    expect(markup).toBe('<div role="alert" class="r4-load-error"><p>It failed.</p></div>');
  });
});

describe("LoadError while asking again", () => {
  const failure = { sentence: "The jobs could not be loaded.", detail: "" };

  test("the box stays and its button stays focusable: marked busy, not disabled", () => {
    const markup = renderToStaticMarkup(<LoadError failure={failure} onRetry={() => {}} retrying />);
    expect(markup).toBe(
      '<div role="alert" class="r4-load-error"><p>The jobs could not be loaded.</p>'
      + '<button type="button" class="r4-action" aria-disabled="true">Retrying…</button></div>',
    );
    expect(markup).not.toContain("disabled=\"\"");
  });

  test("a second press while asking does not ask twice", () => {
    let asked = 0;
    const box = LoadError({ failure, onRetry: () => { asked += 1; }, retrying: true });
    const button = (box.props.children as Array<{ props: { onClick?: () => void } } | null>)[1];
    expect(button?.props.onClick).toBeUndefined();
    expect(asked).toBe(0);
  });

  /** A box inside a part of the page; `focused` says whether focus is in the box. */
  function page(focused: boolean, part: Record<string, unknown> | null) {
    const calls: string[] = [];
    const target = part && {
      ...part,
      hasAttribute: (name: string) => name in part,
      setAttribute: (name: string, value: string) => calls.push(`${name}=${value}`),
      focus: () => calls.push("focus"),
    };
    const box = { contains: () => focused, closest: () => target } as unknown as HTMLElement;
    return { box, calls };
  }

  function leave(box: HTMLElement) {
    const scope = globalThis as { document?: unknown };
    const before = scope.document;
    scope.document = { activeElement: {} };
    try {
      keepFocusNearby(box)?.();
    } finally {
      scope.document = before;
    }
  }

  test("when the answer replaces the box, focus inside it goes to the part of the page it was in", () => {
    const held = page(true, {});
    leave(held.box);
    expect(held.calls).toEqual(["tabindex=-1", "focus"]);

    const focusable = page(true, { tabindex: "0" });
    leave(focusable.box);
    expect(focusable.calls).toEqual(["focus"]);
  });

  test("focus that is elsewhere is left alone", () => {
    const elsewhere = page(false, {});
    leave(elsewhere.box);
    expect(elsewhere.calls).toEqual([]);
    const nowhere = page(true, null);
    leave(nowhere.box);
    expect(nowhere.calls).toEqual([]);
    expect(keepFocusNearby(null)).toBeUndefined();
  });
});

describe("ConfirmDialog focus", () => {
  test("Tab goes round inside the dialog, both ways", () => {
    const [cancel, confirm] = [{ id: "cancel" }, { id: "confirm" }] as unknown as HTMLElement[];
    const controls = [cancel, confirm];
    expect(nextInDialog(controls, cancel, false)).toBe(confirm);
    expect(nextInDialog(controls, confirm, false)).toBe(cancel);
    expect(nextInDialog(controls, cancel, true)).toBe(confirm);
    expect(nextInDialog(controls, null, false)).toBe(cancel);
    expect(nextInDialog([], cancel, false)).toBeNull();
  });
});
