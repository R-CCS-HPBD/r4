/** `/log`: the event log as a document (task ux-s6a-08, src/shell2/pages/log.ts). */

import { describe, expect, it } from "bun:test";
import {
  LOG_LIMIT,
  LOG_LIMIT_MAX,
  clockOf,
  filterEvents,
  isFailure,
  logFilterKey,
  logLine,
  logLines,
  noticeLines,
  noticeSeverity,
  olderLimit,
  olderRow,
  parseEventLog,
} from "../../src/shell2/pages/log";
import type { LogEvent } from "../../src/shell2/pages/types";


function event(over: Partial<LogEvent> = {}): LogEvent {
  return { id: 1, at: "2026-11-27T12:00:03.120Z", type: "", message: "", tool: "", toolStatus: "", durationMs: null, ...over };
}

const T = Date.UTC(2026, 10, 27, 12, 0, 0);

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
    // 2026-12-24 (IC-29): the agent, the task and the progress are kept; "" / null when the event names none.
    expect(parseEventLog(reply)).toEqual([
      { id: 7, at: "2026-11-27T12:00:03Z", type: "tool_call", message: "", tool: "read_file", toolStatus: "ok", durationMs: 940, agent: "", task: "", progress: null },
      { id: 1, at: "", type: "notice", message: "resumed from checkpoint 3", tool: "", toolStatus: "", durationMs: null, agent: "", task: "", progress: null },
    ]);
    const [owned] = parseEventLog({ events: [{ event_type: "task_progress", message: "fit", agent_id: "fx-agent-a", task_id: "fx-task-7", progress_pct: 40 }] });
    expect(owned).toMatchObject({ agent: "fx-agent-a", task: "fx-task-7", progress: 40 });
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

describe("the next-shell parity wave (2026-12-24; IC-29, IC-30, C-8, slash A31)", () => {
  const events = [
    event({ id: 1, type: "session_start", message: "session started" }),
    event({ id: 2, type: "tool_call", tool: "file_read", toolStatus: "ok", durationMs: 1200, agent: "fx-agent-a" }),
    event({ id: 3, type: "tool_error", tool: "shell_run", toolStatus: "error", message: "no such file", agent: "fx-agent-b", task: "fx-task-7" }),
    event({ id: 4, type: "task_progress", message: "fitting", agent: "fx-agent-a", task: "fx-task-7", progress: 40.4 }),
  ];

  it("a line names the agent, the task and the progress when the event has them: the page dropped all three", () => {
    expect(lineText(logLine(events[3]!))).toBe(" 12:00:03  task_progress  fitting · agent fx-agent-a · task fx-task-7 · 40%");
    expect(lineText(logLine(events[1]!))).toBe(" 12:00:03  tool_call  file_read ok 1.2s · agent fx-agent-a");
    expect(lineText(logLine(events[0]!))).toBe(" 12:00:03  session_start  session started");
  });

  it("the filter: words, `failed`, `tool:` and `tool:<name>`; every word must match", () => {
    const ids = (filter: string): number[] => filterEvents(events, filter).map((one) => one.id);
    expect(ids("")).toEqual([1, 2, 3, 4]);
    expect(ids("failed")).toEqual([3]);
    expect(ids("tool:")).toEqual([2, 3]);
    expect(ids("tool:shell")).toEqual([3]);
    expect(ids("fx-agent-a")).toEqual([2, 4]);
    expect(ids("fx-task-7 failed")).toEqual([3]);
    expect(ids("  FITTING ")).toEqual([4]);
    expect(lineText(logLines(events, "nothing-here")[0]!)).toContain('no event matches "nothing-here"');
  });

  it("the prompt row takes typed text; Backspace, Ctrl+U and Esc edit a filter; with none they are the page's", () => {
    expect(logFilterKey("", "f")).toBe("f");
    expect(logFilterKey("tool", ":")).toBe("tool:");
    expect(logFilterKey("a", "space")).toBe("a ");
    expect(logFilterKey("", "space")).toBeNull();
    expect(logFilterKey("ab", "backspace")).toBe("a");
    expect(logFilterKey("ab", "ctrl+u")).toBe("");
    expect(logFilterKey("ab", "escape")).toBe("");
    for (const chord of ["escape", "backspace", "down", "pageup", "f5", "home"]) expect(logFilterKey("", chord)).toBeNull();
    expect(logFilterKey("ab", "down")).toBeNull();
  });

  it("older events: a full answer may have more, so the next read asks for more, up to the cap", () => {
    expect(olderLimit(LOG_LIMIT, LOG_LIMIT)).toBe(LOG_LIMIT * 2);
    expect(olderLimit(LOG_LIMIT - 1, LOG_LIMIT)).toBeNull();
    expect(olderLimit(LOG_LIMIT_MAX, LOG_LIMIT_MAX)).toBeNull();
    expect(olderRow(3, LOG_LIMIT)).toEqual([]);
    expect(lineText(olderRow(LOG_LIMIT, LOG_LIMIT)[0]!)).toBe(`   the newest ${LOG_LIMIT} events · home at the top loads older ones`);
  });

  it("a notice is drawn in the colour of its severity; one that names none is an error when its words say so", () => {
    const notices = [
      { at: T, text: "saved", severity: "info" },
      { at: T, text: "lease ends soon", severity: "warning" },
      { at: T, text: "endpoint failed: fx-ep-1", severity: "error" },
      { at: T, text: "compute: connection refused" },
      { at: T, text: "odd", severity: 7 },
    ];
    expect(notices.map(noticeSeverity)).toEqual(["info", "warning", "error", noticeSeverity({ at: T, text: "compute: connection refused" }), "info"]);
    const rows = noticeLines(notices).slice(2);
    expect(rows.map((row) => row.at(-1)?.style)).toEqual([undefined, "blocked", "failed", rows[3]?.at(-1)?.style, undefined]);
    // The filter narrows the notices too; `failed` keeps the errors.
    expect(noticeLines(notices, 0, "lease").slice(2).map((row) => row.at(-1)?.text)).toEqual(["lease ends soon"]);
    expect(noticeLines(notices, 0, "failed").slice(2).map((row) => row.at(-1)?.text)).toContain("endpoint failed: fx-ep-1");
    expect(noticeLines(notices, 0, "tool:")).toEqual([]);
  });
});
