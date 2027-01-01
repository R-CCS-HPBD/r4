/** lib/follow.ts: when a Thread keeps its end in view
 * (UX review 2026-12-30, web-next-rubric-23). */

import { describe, expect, test } from "vitest";

import { FOLLOW_SLACK_PX, atEnd, tailKey } from "../../src/lib/follow";
import type { ThreadParts } from "../../src/types";
import type { Ask, Row } from "../../src/ui";

const row = (text: string, id?: string): Row => ({ region: "thread", ...(id ? { id } : {}), spans: [{ text }] });

function parts(fields: Partial<ThreadParts> = {}): ThreadParts {
  return { loading: false, phase: "ready", thread: [row("› hi"), row("answer", "b1")], live: [], running: false, limited: false, crumbs: [], ...fields };
}

describe("follow", () => {
  test("atEnd: within about a row of the end", () => {
    expect(atEnd({ scrollTop: 364, scrollHeight: 1140, clientHeight: 776 })).toBe(true);
    expect(atEnd({ scrollTop: 364 - FOLLOW_SLACK_PX, scrollHeight: 1140, clientHeight: 776 })).toBe(true);
    expect(atEnd({ scrollTop: 364 - FOLLOW_SLACK_PX - 1, scrollHeight: 1140, clientHeight: 776 })).toBe(false);
    expect(atEnd({ scrollTop: 0, scrollHeight: 1140, clientHeight: 776 })).toBe(false);
    expect(atEnd({ scrollTop: 0, scrollHeight: 500, clientHeight: 776 })).toBe(true);
    expect(atEnd({ scrollTop: 0, scrollHeight: 100, clientHeight: 50 }, 50)).toBe(true);
  });

  test("tailKey changes with the end of the Thread", () => {
    const base = tailKey(parts());
    expect(tailKey(parts())).toBe(base);
    expect(tailKey(parts({ thread: [row("› hi"), row("answer", "b1"), row("footer")] }))).not.toBe(base);
    expect(tailKey(parts({ thread: [row("› hi"), row("answer, longer", "b1")] }))).not.toBe(base);
    expect(tailKey(parts({ live: [{ region: "live", spans: [{ text: "working · 3s" }] }] }))).not.toBe(base);
    expect(tailKey(parts({ ask: { id: "a1" } as Ask }))).not.toBe(base);
    expect(tailKey(parts({ loading: true, phase: "loading", thread: [] }))).not.toBe(tailKey(parts({ thread: [] })));
  });

  test("tailKey does not change when a block further up opens", () => {
    const opened = [row("› hi"), row("  detail of the first row"), row("answer", "b1")];
    expect(tailKey(parts({ thread: opened }))).toBe(tailKey(parts()));
  });
});
