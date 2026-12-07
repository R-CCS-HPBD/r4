/** `/log`: the event log as a document (task ux-s6a-08, src/shell2/pages/log.ts). */

import { describe, expect, it } from "bun:test";
import { clockOf, isFailure, logLine, logLines, parseEventLog } from "../../src/shell2/pages/log";
import type { LogEvent } from "../../src/shell2/pages/types";


function event(over: Partial<LogEvent> = {}): LogEvent {
  return { id: 1, at: "2026-11-27T12:00:03.120Z", type: "", message: "", tool: "", toolStatus: "", durationMs: null, ...over };
}

const lineText = (line: readonly { text: string }[]): string => line.map((one) => one.text).join("");

describe("parseEventLog", () => {
  it("one event per entry, in order, typed fields", () => {
    const reply = {
      session_id: "s1",
      events: [
        { id: 7, session_id: "s1", event_type: "tool_call", timestamp: "2026-11-27T12:00:03Z", message: "", data: {}, tool_name: "read_file", tool_status: "ok", tool_duration_ms: 940 },
        { id: "x", event_type: "notice", timestamp: 5, message: "resumed\nfrom checkpoint 3", tool_name: null, tool_duration_ms: "1" },
        { id: 9, event_type: "", message: "", tool_name: "" },
        "not an event",
        null,
      ],
    };
    expect(parseEventLog(reply)).toEqual([
      { id: 7, at: "2026-11-27T12:00:03Z", type: "tool_call", message: "", tool: "read_file", toolStatus: "ok", durationMs: 940 },
      { id: 1, at: "", type: "notice", message: "resumed from checkpoint 3", tool: "", toolStatus: "", durationMs: null },
    ]);
  });

  it("wrong shapes give no events", () => {
    for (const reply of [undefined, null, "x", [], {}, { events: "x" }, { events: {} }]) expect(parseEventLog(reply)).toEqual([]);
  });

  it("control characters are made visible", () => {
    const [one] = parseEventLog({ events: [{ event_type: "x", message: "a\x1b]52;c;Zm9v\x07b" }] });
    expect(one?.message).not.toContain("\x1b");
  });
});

describe("clockOf", () => {
  it("the time on the clock asked for (UTC by default), never the wire's digits", () => {
    expect(clockOf("2026-11-27T12:00:03.120Z")).toBe("12:00:03");
    // Lane ux (2026-12-04): the stamp is parsed, so its own zone is honoured.
    expect(clockOf("2026-11-27T23:59:59+09:00")).toBe("14:59:59");
    expect(clockOf("2026-11-27T23:59:59+09:00", 540)).toBe("23:59:59");
    expect(clockOf("2026-11-27T12:00:03.120Z", 540)).toBe("21:00:03");
    // A stamp with no zone is UTC: the server writes UTC.
    expect(clockOf("2026-11-27T12:00:03", 540)).toBe("21:00:03");
    expect(clockOf("")).toBe("--:--:--");
    expect(clockOf("yesterday")).toBe("--:--:--");
  });
});

describe("isFailure", () => {
  it("a failed tool status or an error type", () => {
    expect(isFailure(event({ toolStatus: "Error" }))).toBe(true);
    expect(isFailure(event({ toolStatus: "timeout" }))).toBe(true);
    expect(isFailure(event({ type: "turn_error" }))).toBe(true);
    expect(isFailure(event({ type: "Tool_Failed" }))).toBe(true);
    expect(isFailure(event({ type: "tool_call", toolStatus: "ok" }))).toBe(false);
    expect(isFailure(event())).toBe(false);
  });
});

describe("logLine", () => {
  it("a plain event: time, type, message", () => {
    expect(logLine(event({ type: "notice", message: "resumed" }))).toEqual([
      { text: " 12:00:03", style: "dim" },
      { text: "  " },
      { text: "notice", style: "bold" },
      { text: "  " },
      { text: "resumed" },
    ]);
  });

  it("a tool event: tool, status, seconds, then the message after SEP", () => {
    expect(logLine(event({ type: "tool_call", tool: "read_file", toolStatus: "ok", durationMs: 940, message: "40 lines" }))).toEqual([
      { text: " 12:00:03", style: "dim" },
      { text: "  " },
      { text: "tool_call", style: "bold" },
      { text: "  " },
      { text: "read_file" },
      { text: " ok", style: "dim" },
      { text: " 0.9s", style: "dim" },
      { text: " · " },
      { text: "40 lines" },
    ]);
  });

  it("a failure is styled failed", () => {
    const line = logLine(event({ type: "tool_call", tool: "python_exec", toolStatus: "error" }));
    expect(line[2]).toEqual({ text: "tool_call", style: "failed" });
    expect(line[5]).toEqual({ text: " error", style: "failed" });
    expect(line).toHaveLength(6);
  });

  it("no type: no type span and no pad; no time: dashes", () => {
    expect(logLine(event({ at: "", tool: "x" }))).toEqual([{ text: " --:--:--", style: "dim" }, { text: "  " }, { text: "x" }]);
  });

  it("a zero duration is shown", () => {
    expect(lineText(logLine(event({ tool: "t", durationMs: 0 })))).toBe(" 12:00:03  t 0.0s");
  });
});

describe("logLines", () => {
  const events = [
    event({ id: 1, type: "notice", message: "resumed" }),
    event({ id: 2, type: "tool_call", tool: "read_file", toolStatus: "ok" }),
    event({ id: 3, type: "tool_call", tool: "python_exec", toolStatus: "error", message: "Timeout after 120s" }),
  ];

  it("every event with no filter", () => {
    expect(logLines(events, "").map(lineText)).toEqual([" 12:00:03  notice  resumed", " 12:00:03  tool_call  read_file ok", " 12:00:03  tool_call  python_exec error · Timeout after 120s"]);
  });

  it("every word of the filter, case-insensitive", () => {
    expect(logLines(events, "TOOL error").map(lineText)).toEqual([" 12:00:03  tool_call  python_exec error · Timeout after 120s"]);
    expect(logLines(events, "  read  ").length).toBe(1);
    expect(logLines(events, "timeout").length).toBe(1);
  });

  it("nothing shown: the one state row (glyph plus word), dim", () => {
    expect(logLines([], "") as unknown).toEqual([[{ text: " " }, { text: "· ", style: "dim" }, { text: "no events yet", style: "dim" }]]);
    expect(logLines([], "   ").map(lineText)).toEqual([" · no events yet"]);
    expect(logLines(events, " zzz ").map(lineText)).toEqual([' · no event matches "zzz"']);
  });
});
