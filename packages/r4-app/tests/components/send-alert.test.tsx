/** components/SendAlert.tsx: the notice of a command that did not go
 * through (UX review 2026-12-30: web-next-rubric-01, -02, -18). */

import { afterEach, describe, expect, test, vi } from "vitest";

import { SendAlert } from "../../src/components/SendAlert";
import type { SendNotice } from "../../src/lib/outcome";
import { all, cleanup, click, mount, one } from "../helpers";

afterEach(cleanup);

function notice(fields: Partial<SendNotice> = {}): SendNotice {
  return {
    id: 1,
    place: "conversation",
    sid: "s1",
    sentence: "Your message was not sent: the server answered an error. Retry in a moment.",
    detail: "HTTP 500: boom",
    next: "retry",
    command: { kind: "turn.send", sid: "s1", text: "status again please" },
    text: "status again please",
    restored: true,
    ...fields,
  };
}

function alertOf(value: SendNotice | undefined, putBack = true) {
  const handlers = { onRetry: vi.fn(), onSignIn: vi.fn(), onDismiss: vi.fn(), onPutBack: vi.fn() };
  const mounted = mount(
    <SendAlert
      notice={value}
      onRetry={handlers.onRetry}
      onSignIn={handlers.onSignIn}
      onDismiss={handlers.onDismiss}
      onPutBack={putBack ? handlers.onPutBack : undefined}
    />,
  );
  return { ...mounted, ...handlers };
}

function labels(container: HTMLElement): (string | null)[] {
  return all(container, ".r4-app-alert-actions button").map((button) => button.textContent);
}

describe("SendAlert", () => {
  test("nothing without a notice", () => {
    expect(all(alertOf(undefined).container, ".r4-app-alert")).toHaveLength(0);
  });

  test("one sentence as an alert, Retry and Dismiss, the server's words as a closed detail", () => {
    const { container, onRetry, onDismiss } = alertOf(notice());
    const alert = one(container, ".r4-app-alert");
    expect(alert.getAttribute("role")).toBe("alert");
    expect(one(alert, ".r4-app-alert-text").textContent).toBe(
      "Your message was not sent: the server answered an error. Retry in a moment.",
    );
    expect(labels(container)).toEqual(["Retry", "Dismiss"]);
    const detail = one(alert, "details.r4-app-alert-detail") as HTMLDetailsElement;
    expect(detail.open).toBe(false);
    expect(detail.textContent).toBe("DetailsHTTP 500: boom");
    expect(all(alert, ".r4-app-alert-unsent")).toHaveLength(0);
    click(one(alert, ".r4-app-alert-retry"));
    expect(onRetry).toHaveBeenCalledWith(notice());
    click(one(alert, ".r4-app-alert-dismiss"));
    expect(onDismiss).toHaveBeenCalledWith(notice());
  });

  test("a sign-in that ended offers Sign in, not Retry", () => {
    const { container, onSignIn } = alertOf(notice({ next: "signin" }));
    expect(labels(container)).toEqual(["Sign in", "Dismiss"]);
    click(one(container, ".r4-app-alert-signin"));
    expect(onSignIn).toHaveBeenCalledTimes(1);
  });

  test("no next step: only Dismiss", () => {
    expect(labels(alertOf(notice({ next: "none", text: undefined })).container)).toEqual(["Dismiss"]);
  });

  test("an unsent message that is not back in the composer is shown, can be put back, and cannot be dismissed away", () => {
    const held = notice({ restored: false });
    const { container, onPutBack } = alertOf(held);
    expect(one(container, ".r4-app-alert-unsent").textContent).toBe("Not sent: status again please");
    expect(labels(container)).toEqual(["Retry", "Put back in the message box"]);
    click(one(container, ".r4-app-alert-putback"));
    expect(onPutBack).toHaveBeenCalledWith(held);
  });
});
