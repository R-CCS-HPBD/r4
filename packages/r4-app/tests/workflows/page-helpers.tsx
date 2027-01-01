/** What the page tests of the Workflows page share: a session, an env and a mount. */

import { act } from "react";

import type { AppEnv } from "../../src/env";
import type { AuthSession } from "../../src/types";
import { WorkflowWorkbenchPage } from "../../src/workflows/WorkflowWorkbenchPage";
import type { WorkflowTransport } from "../../src/workflows/types";
import { mount, one } from "../helpers";
import { PRINCIPAL, PROJECT } from "./fixtures";

export function pageSession(): AuthSession {
  return {
    user: PRINCIPAL,
    email: "scientist@example.invalid",
    admin: false,
    project: PROJECT,
    memberships: [PROJECT],
    membershipMode: "local",
    expiresAt: null,
    local: true,
  };
}

export function pageEnv(): AppEnv {
  return {
    fetch: () => Promise.reject(new Error("The workbench must use its WorkflowTransport")),
    commandFetch: () => Promise.reject(new Error("Unexpected production fetch in typed-transport test")),
    eventSource: () => {
      throw new Error("Workflow SSE is not supported");
    },
    base: "/app/next/",
    pathname: () => "/app/next/workflows",
    push: () => undefined,
    onPopState: () => () => undefined,
    now: () => 0,
    setTitle: () => undefined,
    assign: () => undefined,
    open: () => false,
  };
}

export async function settle(): Promise<void> {
  await act(async () => {
    for (let index = 0; index < 14; index += 1) await Promise.resolve();
  });
}

export async function mountPage(transport: WorkflowTransport, executionId?: string) {
  const mounted = mount(
    <WorkflowWorkbenchPage env={pageEnv()} session={pageSession()} executionId={executionId} transport={transport} />,
  );
  await settle();
  return mounted;
}

export function selectValue(root: ParentNode, selector: string, value: string): void {
  const element = one(root, selector) as HTMLSelectElement;
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set;
  act(() => {
    setter?.call(element, value);
    element.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

/** Wire words that must not name a control; "Signed in as" is the account, not a signed plan. */
export const JARGON = /\b(durable|execution|bucket|immutable|owner|dto|caller|commit|signed(?! in)|principal|workbench)\b/i;

/** The text a sighted user reads without opening anything: closed <details> keep only their summary. */
export function visibleText(root: Element): string {
  const copy = root.cloneNode(true) as Element;
  for (const details of Array.from(copy.querySelectorAll("details:not([open])"))) {
    for (const child of Array.from(details.children)) {
      if (child.tagName !== "SUMMARY") child.remove();
    }
  }
  return copy.textContent ?? "";
}

/** The words of headings, labels and controls, outside closed <details>. */
export function controlWords(root: Element): string[] {
  const selector = "h1, h2, h3, label, legend, button, dt, th, caption, summary";
  return Array.from(root.querySelectorAll(selector))
    .filter((element) => element.closest("details:not([open])") === null || element.tagName === "SUMMARY")
    .map((element) => (element.textContent ?? "").trim());
}
