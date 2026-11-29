import { afterEach, describe, expect, it } from "vitest";

import { R4WorkspaceProof } from "../../src/chat/R4WorkspaceProof";
import { all, cleanup, click, mount, one, typeInto } from "../helpers";

afterEach(cleanup);

describe("RW-1 assistant-ui proof", () => {
  it("renders the rich fixture and opens the child Task thread only on request", async () => {
    const view = mount(<R4WorkspaceProof />);
    await Promise.resolve();

    expect(view.container.textContent).toContain("Residual fit · station comparison");
    expect(view.container.textContent).toContain("Which velocity model?");
    expect(view.container.textContent).not.toContain("Child task thread ·");
    expect(one(view.container, ".rw1-message-user").textContent).toBe("fx rich");
    expect(view.container.querySelector("table")).not.toBeNull();
    expect(view.container.querySelector("table thead")?.textContent).toContain("rms (s)");
    expect(view.container.querySelector("table tbody")?.textContent).toContain("ST01");

    click(one(view.container, '.rw1-block[data-kind="task"]'));
    await Promise.resolve();
    expect(view.container.textContent).toContain("Child task thread · fxagent00001");
    expect(view.container.textContent).toContain("residuals look gaussian");
  });

  it("intercepts a composer command without adding a second local turn ledger", async () => {
    const view = mount(<R4WorkspaceProof />);
    await Promise.resolve();
    const input = one(view.container, 'textarea[aria-label="Message the contract fixture"]') as HTMLTextAreaElement;
    const before = all(view.container, ".rw1-message-user").length;

    typeInto(input, "Show the residual report");
    click(one(view.container, ".rw1-primary"));
    await Promise.resolve();

    expect(view.container.textContent).toContain("turn.queue · intercepted only; nothing executed");
    expect(all(view.container, ".rw1-message-user")).toHaveLength(before);
    expect(input.value).toBe("");
  });

  it("captures an Ask response as an owner-route intention, not a tool result", async () => {
    const view = mount(<R4WorkspaceProof />);
    await Promise.resolve();
    const option = Array.from(view.container.querySelectorAll("button")).find((button) => button.textContent === "1-D ak135");
    expect(option).toBeDefined();

    click(option!);
    await Promise.resolve();
    expect(view.container.textContent).toContain("question.answer · 1-D ak135 · intercepted only");
    expect(view.container.textContent).toContain("Which velocity model?");
  });

  it("exposes model contracts and workflow limits without claiming execution", async () => {
    const view = mount(<R4WorkspaceProof />);
    await Promise.resolve();
    const choose = (name: string) => Array.from(view.container.querySelectorAll("button")).find((button) => button.textContent?.startsWith(name));

    click(choose("Model Services")!);
    await Promise.resolve();
    expect(view.container.textContent).toContain("no public /v1/audio/transcriptions");
    expect(view.container.textContent).toContain("never fall back to chat");

    click(choose("Workflows")!);
    await Promise.resolve();
    expect(view.container.textContent).toContain("not a valid signed plan or execution receipt");
    expect(one(view.container, ".rw1-plan > button").hasAttribute("disabled")).toBe(true);
  });
});
