/**
 * Finding a workflow on the Workflows page (UX review 2026-12-30):
 * web-next-persona-01 (the workflows the user may run are listed and
 * selectable), web-next-rubric-29 (a failed Find says, under the field and in
 * plain words, what to type) and web-next-rubric-27 (researcher's words).
 */

import { afterEach, describe, expect, it } from "vitest";

import { all, cleanup, click, one, typeInto } from "../helpers";
import {
  bucketListCall,
  describeCall,
  FakeTransport,
  NAME,
  VERSION,
  workflowListBody,
} from "./fixtures";
import { controlWords, JARGON, mountPage, selectValue, settle, visibleText } from "./page-helpers";

afterEach(cleanup);

const FIELD = "#r4-workflow-ref";

function field(root: ParentNode): HTMLInputElement {
  return one(root, FIELD) as HTMLInputElement;
}

async function find(root: ParentNode, text: string): Promise<void> {
  typeInto(field(root), text);
  click(one(root, ".r4-workflow-describe-button"));
  await settle();
}

describe("Workflows page: the workflows the user may run", () => {
  it("lists them with version and description, and choosing one fills the field and looks it up", async () => {
    const transport = new FakeTransport([describeCall(), bucketListCall()]);
    const { container } = await mountPage(transport);

    expect(transport.listCalls).toHaveLength(1);
    const rows = all(container, ".r4-workflow-picker-row");
    expect(rows).toHaveLength(1);
    expect(rows[0]?.textContent).toContain(NAME);
    expect(rows[0]?.textContent).toContain(`version ${VERSION}`);
    expect(rows[0]?.textContent).toContain("Synthetic uploaded-step fixture");
    expect(transport.calls).toHaveLength(0);

    click(one(container, ".r4-workflow-picker-choose"));
    await settle();

    expect(field(container).value).toBe(`${NAME}@${VERSION}`);
    expect(transport.calls.map((call) => `${call.method} ${call.path}`)).toEqual([`GET /gw/workflows/${NAME}`, "GET /gw/buckets"]);
    expect(transport.calls[0]?.query).toEqual({ version: VERSION });
    expect(one(container, ".r4-workflow-definition-receipt").textContent).toContain(`Workflow ${NAME}, version ${VERSION}`);
    expect(one(container, ".r4-workflow-picker-row").getAttribute("data-chosen")).toBe("true");
    expect(one(container, ".r4-workflow-picker-choose").getAttribute("aria-pressed")).toBe("true");
    expect(one(container, ".r4-workflow-picker-choose").textContent).toBe("Chosen");
    // The pressed button was disabled during the lookup: the focus goes on to the next step, not to the page body.
    expect(document.activeElement).toBe(one(container, "#r4-workflow-inputs-title"));
    expect(transport.remaining).toBe(0);
  });

  it("lets another registered version be chosen before the lookup", async () => {
    const list = workflowListBody([{ name: NAME, version: "2.0.0", versions: ["2.0.0", VERSION], description: "" }]);
    const transport = new FakeTransport([describeCall(), bucketListCall()], [{ payload: list }]);
    const { container } = await mountPage(transport);
    const select = one(container, `select[aria-label="Version of ${NAME}"]`) as HTMLSelectElement;
    expect(select.value).toBe("2.0.0");
    selectValue(container, `select[aria-label="Version of ${NAME}"]`, VERSION);
    click(one(container, ".r4-workflow-picker-choose"));
    await settle();

    expect(field(container).value).toBe(`${NAME}@${VERSION}`);
    expect(transport.calls[0]?.query).toEqual({ version: VERSION });
  });

  it("says the list could not be loaded, offers Retry and keeps the typed field usable", async () => {
    const transport = new FakeTransport(
      [describeCall(), bucketListCall()],
      [{ status: 404, rawBody: "<html>404 Not Found</html>" }, { payload: workflowListBody() }],
    );
    const { container } = await mountPage(transport);

    const picker = one(container, ".r4-workflow-picker");
    expect(picker.getAttribute("data-list")).toBe("failed");
    expect(visibleText(picker)).toContain("The list of workflows could not be loaded.");
    expect(visibleText(picker)).not.toContain("No workflow is available");
    expect(all(container, ".r4-workflow-picker-row")).toHaveLength(0);
    expect(field(container).disabled).toBe(false);

    click(one(container, ".r4-workflow-picker-retry"));
    await settle();
    expect(transport.listCalls).toHaveLength(2);
    expect(one(container, ".r4-workflow-picker").getAttribute("data-list")).toBe("loaded");
    expect(all(container, ".r4-workflow-picker-row")).toHaveLength(1);

    await find(container, `${NAME}@${VERSION}`);
    expect(one(container, ".r4-workflow-definition-receipt").textContent).toContain(NAME);
  });

  it("tells an empty list apart from a failed one", async () => {
    const transport = new FakeTransport([], [{ payload: workflowListBody([]) }]);
    const { container } = await mountPage(transport);
    const picker = one(container, ".r4-workflow-picker");
    expect(picker.getAttribute("data-list")).toBe("loaded");
    expect(picker.textContent).toContain("No workflow is available to you in this project yet.");
    expect(all(container, ".r4-workflow-picker-retry")).toHaveLength(0);
  });

  it("filters a long list by name or description", async () => {
    const names = ["alpha", "beta", "gamma", "delta", "epsilon", "zeta"];
    const list = workflowListBody(names.map((name) => ({ name, version: "1.0.0", description: name === "beta" ? "travel-time fit" : "" })));
    const { container } = await mountPage(new FakeTransport([], [{ payload: list }]));
    expect(all(container, ".r4-workflow-picker-row")).toHaveLength(6);
    typeInto(one(container, "#r4-workflow-picker-filter") as HTMLInputElement, "travel");
    expect(all(container, ".r4-workflow-picker-row").map((row) => one(row, "strong").textContent)).toEqual(["beta"]);
    typeInto(one(container, "#r4-workflow-picker-filter") as HTMLInputElement, "nothing-like-this");
    expect(all(container, ".r4-workflow-picker-row")).toHaveLength(0);
    expect(one(container, ".r4-workflow-picker").textContent).toContain("No workflow in the list matches");
  });
});

describe("Workflows page: a failed Find is explained under the field", () => {
  it("names the unknown workflow in plain words and keeps code and service text secondary", async () => {
    const transport = new FakeTransport([
      {
        method: "GET",
        path: "/gw/workflows/no_such_workflow",
        status: 404,
        code: "not_found",
        rawBody: JSON.stringify({ detail: "Workflow 'no_such_workflow' not found" }),
      },
      bucketListCall(),
    ]);
    const { container } = await mountPage(transport);
    await find(container, "no_such_workflow@1.0.0");

    const alert = one(container, ".r4-workflow-describe [role='alert']");
    expect(visibleText(alert)).toContain("No workflow named no_such_workflow with that version was found.");
    expect(visibleText(alert)).toContain("Pick one from the list");
    expect(visibleText(alert)).not.toContain("not_found");
    expect(visibleText(alert)).not.toContain("HTTP");
    expect(visibleText(alert)).not.toContain("x-platform-error-code");
    // The raw detail is still there for whoever opens it.
    expect(one(alert, "details").textContent).toContain("Code: not_found");
    expect(one(alert, "details").textContent).toContain("HTTP 404");
    expect(one(alert, "details").textContent).toContain("Workflow 'no_such_workflow' not found");

    // By the field: after it in the form, tied to it, and the typed text and the focus stay.
    const input = field(container);
    expect(input.compareDocumentPosition(alert) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(one(container, "h1").compareDocumentPosition(alert) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(input.getAttribute("aria-describedby")?.split(" ")).toContain(alert.id);
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(input.value).toBe("no_such_workflow@1.0.0");
    expect(document.activeElement).toBe(input);
  });

  it("says what to type when the version is missing, without asking to select from nothing", async () => {
    const transport = new FakeTransport([bucketListCall()]);
    const { container } = await mountPage(transport);
    await find(container, "fit");

    const alert = one(container, ".r4-workflow-describe [role='alert']");
    expect(visibleText(alert)).toContain("Type the workflow as name@version, for example fit@1.0.0.");
    expect(visibleText(alert)).not.toContain("immutable");
    expect(visibleText(alert)).not.toContain("Select an immutable workflow reference");
    expect(field(container).value).toBe("fit");
  });

  it("says the service did not answer for a proxy's 502 page and how to try again here", async () => {
    const transport = new FakeTransport([
      { method: "GET", path: `/gw/workflows/${NAME}`, status: 502, rawBody: "<html><body><h1>502 Bad Gateway</h1></body></html>" },
      bucketListCall(),
    ]);
    const { container } = await mountPage(transport);
    await find(container, `${NAME}@${VERSION}`);

    const alert = one(container, ".r4-workflow-describe [role='alert']");
    expect(visibleText(alert)).toContain("The workflow service did not answer.");
    expect(visibleText(alert)).toContain("press Find workflow again");
    expect(visibleText(alert)).not.toContain("<html>");
    expect(one(alert, "details").textContent).toContain("502 Bad Gateway");
    expect((one(container, ".r4-workflow-describe-button") as HTMLButtonElement).disabled).toBe(false);
  });

  it("clears the message as soon as the field is edited", async () => {
    const transport = new FakeTransport([bucketListCall()]);
    const { container } = await mountPage(transport);
    await find(container, "fit");
    typeInto(field(container), "fit@1.0.0");
    expect(all(container, ".r4-workflow-describe [role='alert']")).toHaveLength(0);
    expect(field(container).getAttribute("aria-invalid")).toBe("false");
  });
});

describe("Workflows page: researcher's words", () => {
  it("names its controls without wire words on the first screen", async () => {
    const { container } = await mountPage(new FakeTransport());
    const words = controlWords(container);
    expect(words).toContain("Find workflow");
    expect(words).toContain("Open run");
    expect(words.filter((word) => JARGON.test(word))).toEqual([]);
    expect(visibleText(container)).not.toMatch(/No event stream|reconnect claim/);
  });
});
