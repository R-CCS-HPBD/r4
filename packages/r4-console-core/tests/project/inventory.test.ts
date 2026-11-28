/**
 * Every bridge line type maps to ops or is dropped on purpose.
 *
 * The inventory (src/project/lines.ts) is held against the bridge's own
 * lists, read from the code that defines them, and against every line of
 * the four recordings. A line type added to the bridge fails here until it
 * has a row: whenever this suite runs. In CI that is the "Console core"
 * job, which a change under `r4/` alone does not start (README, "Tests").
 */

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { BRIDGE_LINES, TURN_METHODS, createProjection, dispositionOf, handledKeys, isMapped, lineKind, project } from "../../src/project";
import { RECORDING_NAMES, REPO, recording } from "./helpers";

function source(...path: string[]): string {
  return readFileSync(join(REPO, ...path), "utf8");
}

function matches(text: string, pattern: RegExp): string[] {
  return Array.from(text.matchAll(pattern), (match) => match[1] as string);
}

/** The values of `class CompanionEventType(Enum)`. */
function companionEventTypes(): string[] {
  const agent = source("r4", "src", "r4", "companion", "agent.py");
  const body = agent.slice(agent.indexOf("class CompanionEventType(Enum):"), agent.indexOf("class CompanionEvent:"));
  return matches(body, /^\s+[A-Z_]+ = "([a-z_]+)"$/gm);
}

/** The `EVENT` of every control-schema dataclass. */
function controlEnvelopeTypes(): string[] {
  return matches(source("r4", "src", "r4", "companion", "control_schema.py"), /EVENT: ClassVar\[str\] = "([a-z_]+)"/g);
}

/** The top-level keys the console routes as one-way lines (wire.ts);
 * `event` is the legacy event line, a family of its own here. */
function wireChannels(): string[] {
  const wire = source("packages", "r4-tui-v3", "src", "bridge", "wire.ts");
  const tables = wire.slice(wire.indexOf("const OBJECT_CHANNELS"), wire.indexOf("export function routeBridgeLine"));
  return matches(tables, /\["([a-z_]+)", "[a-z_]+"\]/g).filter((key) => key !== "event");
}

function unlisted(family: string, types: string[]): string[] {
  return types.filter((type) => dispositionOf(family, type) === undefined);
}

describe("bridge line inventory", () => {
  test("every companion event type has a row", () => {
    const types = companionEventTypes();
    expect(types.length).toBeGreaterThanOrEqual(15);
    expect(types).toContain("tool_blocked");
    expect(unlisted("event", types)).toEqual([]);
    expect(dispositionOf("event", "turn_opened")).toBeDefined();
  });

  test("every control envelope has a row", () => {
    const types = controlEnvelopeTypes();
    expect(types.length).toBeGreaterThanOrEqual(12);
    expect(types).toContain("cost");
    expect(unlisted("envelope", types)).toEqual([]);
  });

  test("every one-way channel has a row", () => {
    const channels = wireChannels();
    expect(channels.length).toBeGreaterThanOrEqual(9);
    expect(channels).toContain("team_event");
    expect(unlisted("channel", channels)).toEqual([]);
  });

  test("the turn methods are the console's", () => {
    const wire = source("packages", "r4-tui-v3", "src", "bridge", "wire.ts");
    const set = wire.slice(wire.indexOf("export const TURN_METHODS"), wire.indexOf("export class BridgeRequestError"));
    expect(matches(set, /^\s+"([a-z_.]+)",$/gm).sort()).toEqual([...TURN_METHODS].sort());
  });

  test("a row that maps to ops has a handler, a dropped row has none", () => {
    const mapped = Object.keys(BRIDGE_LINES).filter((key) => "ops" in (BRIDGE_LINES[key] as object));
    expect(handledKeys()).toEqual(mapped.sort());
  });

  test("a dropped row says why", () => {
    const reasons = Object.values(BRIDGE_LINES).flatMap((row) => ("dropped" in row ? [row.dropped] : []));
    expect(reasons.length).toBeGreaterThan(10);
    for (const reason of reasons) expect(reason.length).toBeGreaterThan(20);
  });

  test("no row of an unknown family", () => {
    const families = new Set(Object.keys(BRIDGE_LINES).map((key) => key.split(":")[0]));
    expect([...families].sort()).toEqual(["answer", "channel", "envelope", "event", "reply", "request"]);
  });
});

describe("the recordings against the inventory", () => {
  test.each([...RECORDING_NAMES])("%s: every line is of a listed type", (name) => {
    const projection = createProjection();
    for (const entry of recording(name)) project(projection, entry);
    expect(projection.unknown).toEqual({});
  });

  test("the recordings hold every family, and both mapped and dropped lines", () => {
    const seen = new Set<string>();
    for (const name of RECORDING_NAMES) {
      for (const entry of recording(name)) {
        const kind = lineKind(entry);
        seen.add(`${kind.family}:${kind.type}`);
      }
    }
    expect([...seen].filter((key) => key.startsWith("unknown"))).toEqual([]);
    for (const key of ["event:tool_blocked", "envelope:cost", "channel:team_event", "request:inspect_subagent", "answer:approval_response", "reply:"]) {
      expect(seen.has(key)).toBe(true);
    }
    expect(isMapped("envelope", "tool_call_end")).toBe(false);
    expect(isMapped("channel", "team_event")).toBe(false);
    expect(isMapped("event", "agent_spawn")).toBe(true);
  });

  test("a line of an unlisted type emits nothing and is counted", () => {
    const projection = createProjection();
    const at = 1;
    expect(project(projection, { at, dir: "out", line: { event: { type: "hologram", message: "", data: {} } } })).toEqual([]);
    expect(project(projection, { at, dir: "out", line: { type: "hologram_spin", payload: {} } })).toEqual([]);
    expect(project(projection, { at, dir: "out", line: { hologram: { on: true } } })).toEqual([]);
    expect(project(projection, { at, dir: "in", line: { hologram_response: {} } })).toEqual([]);
    expect(projection.unknown).toEqual({
      "event:hologram": 1,
      "envelope:hologram_spin": 1,
      "unknown:hologram": 1,
      "unknown:hologram_response": 1,
    });
  });
});
