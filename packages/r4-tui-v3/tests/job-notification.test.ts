/**
 * ADR-105 D-5: idle job completion is a bounded notice on its owning tab,
 * never an automatic agent turn.
 */

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { routeBridgeLine } from "../src/bridge/wire";
import { jobNotificationText } from "../src/lib/job-notification-text";
import { actions, resetWorkspace, workspace } from "../src/stores";
import { routeTabEvent } from "../src/tabs/registry";
import { TAB_WATCHED_CHANNELS, wireChatTabsOnce } from "../src/tabs/wiring";

const sent: Array<{ content: string; relay?: boolean }> = [];
const realSend = actions.sendChatMessage;
const notices = () => workspace.chatMessages.filter((message) => message.role === "system").map((message) => message.content);

beforeEach(() => {
  resetWorkspace();
  actions.setDemoMode(true);
  wireChatTabsOnce();
  sent.length = 0;
  actions.sendChatMessage = (content: string, opts?: { relay?: boolean }) => {
    sent.push({ content, relay: opts?.relay });
  };
});

afterEach(() => {
  actions.sendChatMessage = realSend;
});

describe("job_notification channel", () => {
  it("routes a typed notification and is watched by chat tabs", () => {
    const payload = { session_id: "sess-a", job_id: "job-123", status: "succeeded" };
    expect(routeBridgeLine({ job_notification: payload })).toEqual({
      kind: "notification",
      channel: "job_notification",
      payload,
    });
    expect(TAB_WATCHED_CHANNELS).toContain("job_notification");
  });

  it("posts one concise notice on the owning background tab and never submits a turn", () => {
    const owner = workspace.activeChatTabId;
    actions.setSessionId("sess-owner");
    actions.tabCreate({ sessionId: "sess-other", title: "other" });
    const payload = {
      session_id: "sess-owner",
      job_id: "job-123",
      status: "succeeded",
      result_body: "PRIVATE-RESULT-BODY",
      wake_prompt: "START-AN-UNWANTED-TURN",
    };

    routeTabEvent(owner, "job_notification", payload);

    expect(workspace.activeChatTabId).not.toBe(owner);
    expect(notices()).toEqual([]);
    actions.tabActivate(owner);
    expect(notices()).toEqual(["✓ job job-123: succeeded"]);
    expect(notices().join(" ")).not.toContain("PRIVATE-RESULT-BODY");
    expect(sent).toEqual([]);
  });

  it("ignores malformed, incomplete, and non-terminal payloads without throwing", () => {
    const tab = workspace.activeChatTabId;
    const malformed: unknown[] = [
      null,
      "job-123",
      {},
      { job_id: "job-123" },
      { status: "succeeded" },
      { job_id: 123, status: "succeeded" },
      { job_id: "job-123", status: "running" },
      { job_id: "job-123", status: "toString" },
      { job_id: "job-123", status: "__proto__" },
      { job_id: "job-123", status: "SUCCEEDED" },
      { job_id: " ", execution_id: " ", status: "failed" },
    ];

    for (const payload of malformed) {
      expect(() => routeTabEvent(tab, "job_notification", payload)).not.toThrow();
    }
    expect(notices()).toEqual([]);
    expect(sent).toEqual([]);
  });
});

describe("jobNotificationText", () => {
  it("formats terminal statuses and accepts the bridge's execution-id fallback", () => {
    expect(jobNotificationText({ job_id: "job-123", status: "succeeded" })).toBe("✓ job job-123: succeeded");
    expect(jobNotificationText({ job_id: "job-123", status: "completed" })).toBe("✓ job job-123: completed");
    expect(jobNotificationText({ job_id: "job-123", status: "failed" })).toBe("⚠ job job-123: failed");
    expect(jobNotificationText({ execution_id: "wf-1", status: "cancelled" })).toBe("⚠ job wf-1: cancelled");
    expect(jobNotificationText({ execution_id: "wf-2", status: "lost" })).toBe("⚠ job wf-2: lost");
  });

  it("bounds the identifier and ignores result fields", () => {
    const text = jobNotificationText({
      job_id: "j".repeat(1_000),
      status: "failed",
      result_body: "PRIVATE-RESULT-BODY",
    });
    expect(text).not.toBeNull();
    expect(text!.length).toBeLessThanOrEqual(160);
    expect(text).toContain("…");
    expect(text).toEndWith(": failed");
    expect(text).not.toContain("PRIVATE-RESULT-BODY");
  });
});
