/** Lane UX-S4, task s4-02: the user's folds on top of the core's. */

import { describe, expect, test } from "bun:test";

import { sectionRows } from "../../../r4-console-core/src/tasks/index";
import { applyFolds, effectiveFolded } from "../../src/shell2/tasks/folds";
import { OLD_RUN, TEAM, ids, rowsOf, runsState, scenario, sectionsOf, treeRow } from "./fixtures";

const TEAM_KEY = `task:s1:${TEAM}`;
const OLD_KEY = `task:s1:${OLD_RUN}`;

describe("effectiveFolded", () => {
  test("without an override the core's fold stands", () => {
    expect(effectiveFolded({}, treeRow(rowsOf(runsState()), OLD_RUN))).toBe(true);
    expect(effectiveFolded({}, treeRow(rowsOf(scenario()), TEAM))).toBe(false);
  });

  test("an override wins, both ways", () => {
    expect(effectiveFolded({ [OLD_KEY]: false }, treeRow(rowsOf(runsState()), OLD_RUN))).toBe(false);
    expect(effectiveFolded({ [TEAM_KEY]: true }, treeRow(rowsOf(scenario()), TEAM))).toBe(true);
  });

  test("a row without children is never folded", () => {
    const rows = rowsOf(scenario());
    expect(effectiveFolded({ "task:s1:role:writer": true }, treeRow(rows, "role:writer"))).toBe(false);
  });

  test("a row under Needs you is never folded", () => {
    const rows = rowsOf(scenario());
    expect(effectiveFolded({ "ask:s1:a1": true }, rows[0]!)).toBe(false);
  });

  test("a key from the wire that is a property of every object is no override", () => {
    const state = scenario();
    expect(effectiveFolded({}, treeRow(rowsOf(state), TEAM))).toBe(false);
    expect(effectiveFolded(Object.create({ [TEAM_KEY]: true }) as Record<string, boolean>, treeRow(rowsOf(state), TEAM))).toBe(false);
  });
});

describe("applyFolds", () => {
  test("no override: the same rows, the same needs and counts", () => {
    const sections = sectionsOf(scenario());
    const out = applyFolds(sections, {});
    expect(out.needs).toBe(sections.needs);
    expect(out.counts).toBe(sections.counts);
    expect(out.running).toHaveLength(sections.running.length);
    out.running.forEach((ref, index) => expect(ref).toBe(sections.running[index]!));
    out.done.forEach((ref, index) => expect(ref).toBe(sections.done[index]!));
  });

  test("folding a live parent hides the rows below it in its list", () => {
    const out = applyFolds(sectionsOf(scenario()), { [TEAM_KEY]: true });
    expect(ids(out.running)).toEqual([TEAM, "loop:tune-lr", "workflow:video-ai"]);
    expect(out.running[0]!.node.folded).toBe(true);
    expect(out.running[0]!.node.size).toBe(5);
  });

  test("a child the core listed under Done stays there", () => {
    const out = applyFolds(sectionsOf(scenario()), { [TEAM_KEY]: true });
    expect(ids(out.done)).toEqual(["plan:s1", "role:literature"]);
    expect(ids(out.needs)).toEqual(["a1"]);
    expect(out.counts).toEqual({ needs: 1, running: 3, done: 2 });
  });

  test("folding a child hides only what is below it", () => {
    const out = applyFolds(sectionsOf(scenario()), { "task:s1:role:experiment": true });
    expect(ids(out.running)).toEqual([TEAM, "role:experiment", "role:writer", "loop:tune-lr", "workflow:video-ai"]);
    expect(out.running[1]!.node.folded).toBe(true);
    expect(out.running[0]!.node.folded).toBe(false);
  });

  test("opening a run the core folded lists its children after it", () => {
    const sections = sectionsOf(runsState());
    expect(ids(sections.done)).toEqual([OLD_RUN]);
    const out = applyFolds(sections, { [OLD_KEY]: false });
    expect(ids(out.done)).toEqual([OLD_RUN, "step:old:fetch", "step:old:train", "step:old:report"]);
    expect(out.done[0]!.node.folded).toBe(false);
    expect(out.done.map((ref) => ref.depth)).toEqual([0, 1, 1, 1]);
    expect(out.done.slice(1).map((ref) => ref.origin)).toEqual(["", "", ""]);
    expect(out.done.every((ref) => ref.section === "done" && ref.sid === "s1")).toBe(true);
    expect(ids(out.running)).toEqual(ids(sections.running));
  });

  test("a child that is folded itself stays shut until it is opened too", () => {
    const sections = sectionsOf(runsState());
    const once = applyFolds(sections, { [OLD_KEY]: false });
    expect(once.done[2]!.node.folded).toBe(true);
    const twice = applyFolds(sections, { [OLD_KEY]: false, "task:s1:step:old:train": false });
    expect(ids(twice.done)).toEqual([OLD_RUN, "step:old:fetch", "step:old:train", "job:77", "step:old:report"]);
    expect(twice.done[2]!.node.folded).toBe(false);
    expect(twice.done[3]!.depth).toBe(2);
  });

  test("an override that says what the node already is changes nothing", () => {
    const sections = sectionsOf(runsState());
    const out = applyFolds(sections, { [OLD_KEY]: true, "task:s1:workflow:new": false });
    expect(out.done[0]).toBe(sections.done[0]!);
    out.running.forEach((ref, index) => expect(ref).toBe(sections.running[index]!));
  });

  test("an override on a leaf or on no row changes nothing", () => {
    const sections = sectionsOf(scenario());
    const out = applyFolds(sections, { "task:s1:role:writer": true, "task:s9:nothing": true, "ask:s1:a1": true });
    expect(ids(sectionRows(out))).toEqual(ids(sectionRows(sections)));
  });

  test("a fold in one session leaves another session's rows alone", () => {
    const out = applyFolds(sectionsOf(scenario()), { [`task:s2:${TEAM}`]: true });
    expect(ids(out.running)).toEqual(ids(sectionsOf(scenario()).running));
  });

  test("the input is not changed", () => {
    const sections = sectionsOf(scenario());
    const before = ids(sectionRows(sections));
    const team = sections.running[0]!;
    applyFolds(sections, { [TEAM_KEY]: true });
    expect(ids(sectionRows(sections))).toEqual(before);
    expect(team.node.folded).toBe(false);
    expect(sections.running[0]).toBe(team);
  });
});
