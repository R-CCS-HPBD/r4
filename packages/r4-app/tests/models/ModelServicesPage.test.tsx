import { act } from "react";
import { afterEach, describe, expect, test } from "vitest";

import type { AppEnv } from "../../src/env";
import { ModelServicesPage } from "../../src/models/ModelServicesPage";
import type { ModelServicesFetch, ModelServicesFetchInit } from "../../src/models/transport";
import { MODEL_SERVICE_ROUTES } from "../../src/models/transport";
import type { AuthSession } from "../../src/types";
import type { ResponseLike } from "../../src/ui";
import { all, cleanup, click, mount, one, typeInto } from "../helpers";

afterEach(cleanup);

function session(project = "project-a", user = "ada"): AuthSession {
  return { user, email: "", admin: false, project, memberships: [project], membershipMode: "live", expiresAt: null, local: false };
}

function env(): AppEnv {
  const fail = () => Promise.reject(new Error("test fetch was not injected"));
  return {
    fetch: fail,
    commandFetch: fail,
    eventSource: () => { throw new Error("events unused"); },
    base: "/app/next/",
    pathname: () => "/app/next/",
    push: () => { throw new Error("navigation unused"); },
    onPopState: () => () => undefined,
    now: () => 0,
    setTitle: () => undefined,
    assign: () => undefined,
    open: () => false,
  };
}

function reply(body: unknown, status = 200): Promise<ResponseLike> {
  return Promise.resolve({ ok: status >= 200 && status < 300, status, text: () => Promise.resolve(JSON.stringify(body)) });
}

function registryRow(modelType: string, name: string) {
  return {
    model_id: `id-${name}`,
    name,
    scope: "project",
    model_type: modelType,
    status: "available",
    storage_ref: "/srv/private/credentials",
    serving_profile: { served_model_name: `${name}-served`, api_base: "http://model.internal/v1" },
    capabilities: modelType === "vlm" ? { supports_vision: true } : {},
  };
}

const ownerBodies = {
  connectInfo: { default_models: { chat: "svc-chat", decision: "svc-decision", asr: "svc-asr" }, role_models: { chat: ["chat-served"] } },
  registry: { models: [registryRow("embedding", "embed-catalog"), registryRow("future-engine", "unknown-model")], total: 2 },
  servedModels: { data: [{ id: "embed-catalog-served", catalog_model: "embed-catalog", api_key: "served-secret" }, { id: "svc-vision2" }] },
};

function ownerFetch(calls: { url: string; init: ModelServicesFetchInit }[]): ModelServicesFetch {
  return (url, init) => {
    calls.push({ url, init });
    if (url === MODEL_SERVICE_ROUTES.connectInfo) return reply(ownerBodies.connectInfo);
    if (url === MODEL_SERVICE_ROUTES.registry) return reply(ownerBodies.registry);
    if (url === MODEL_SERVICE_ROUTES.servedModels) return reply(ownerBodies.servedModels);
    return reply({ data: [{ embedding: [0.1, 0.2, 0.3, 0.4] }] });
  };
}

/** What a sighted reader sees without opening anything: a closed
 * <details> keeps only its summary. */
function visibleText(root: Element): string {
  const copy = root.cloneNode(true) as Element;
  for (const details of Array.from(copy.querySelectorAll("details:not([open])"))) {
    for (const child of Array.from(details.children)) {
      if (child.tagName !== "SUMMARY") child.remove();
    }
  }
  return copy.textContent ?? "";
}

/** The inventory's own words: statuses, reasons, contracts, evidence and
 * problem codes, and the old page's disclaimers. */
const WIRE_WORDS = /adapters_required|unsupported_in_browser|unavailable|registry_entry|served_listed|role_advertised|invalid_registry_row|not_conversational|not_served|umrs_|r4_venue|openai_embeddings|\bnull\b|not evidenced|inventory mapping|Owner (discovery|responses)|ACP|bounded/i;

async function settle(): Promise<void> {
  await act(async () => {
    for (let index = 0; index < 5; index += 1) await Promise.resolve();
  });
}

describe("ModelServicesPage", () => {
  test("renders real family counts and independent operation labels without fabricating ACP or served aliases", async () => {
    const calls: { url: string; init: ModelServicesFetchInit }[] = [];
    const mounted = mount(<ModelServicesPage env={env()} session={session()} fetch={ownerFetch(calls)} />);
    await settle();
    const text = mounted.container.textContent ?? "";
    expect(text).toContain("A model that is listed has not been tested and may still be down.");
    expect(text).toContain("svc-vision2");
    expect(text).toContain("unknown-model");
    const visionButton = all(mounted.container, ".r4-ms-row-select").find((button) => button.textContent?.includes("svc-vision2"));
    click(visionButton!);
    expect(one(mounted.container, ".r4-ms-detail").textContent).toContain("umrs_vision_async");
    expect(visibleText(one(mounted.container, ".r4-ms-detail"))).toContain("Image analysis with this model runs as a background job");
    const asrButton = all(mounted.container, ".r4-ms-row-select").find((button) => button.textContent?.includes("svc-asr"));
    click(asrButton!);
    expect(one(mounted.container, ".r4-ms-detail").textContent).toContain("no_public_transcription_route");
    expect(all(mounted.container, '[data-status="unavailable"]').length).toBeGreaterThan(0);
    expect(all(mounted.container, '[data-status="adapters_required"]').length).toBeGreaterThan(0);
    expect(all(mounted.container, '[data-status="unsupported_in_browser"]').length).toBeGreaterThan(0);
    expect(all(mounted.container, '[data-status="available"]').length).toBeGreaterThan(0);
    expect(calls.filter((call) => call.url.includes("models/list"))).toEqual([]);
    expect(text).not.toContain("model.internal");
    expect(text).not.toContain("served-secret");
    expect(text).not.toContain("/srv/private");

    const unknownButton = all(mounted.container, ".r4-ms-row-select").find((button) => button.textContent?.includes("unknown-model"));
    expect(unknownButton).toBeDefined();
    click(unknownButton!);
    expect(visibleText(one(mounted.container, ".r4-ms-detail"))).toContain("R4 does not know this kind of model, so it only shows its details.");
    expect(all(mounted.container, ".r4-ms-diagnostic")).toHaveLength(0);
    const tableRegion = one(mounted.container, '[role="region"][aria-label="Models and what each can be used for"]');
    expect(tableRegion.getAttribute("tabindex")).toBe("0");
    expect(one(mounted.container, "h1").textContent).toBe("Model Services");
  });

  // UX review 2026-12-30, web-next-rubric-32 (decision D9).
  test("says in plain words whether each model can be used, why, and which model the agent uses", async () => {
    const mounted = mount(<ModelServicesPage env={env()} session={session()} fetch={ownerFetch([])} />);
    await settle();
    const page = one(mounted.container, ".r4-model-services");
    expect(visibleText(page)).not.toMatch(WIRE_WORDS);
    // The agent's model, and that this page does not change it, at the top.
    const agent = one(page, ".r4-ms-heading .r4-ms-agent").textContent ?? "";
    expect(agent).toContain("Which model the agent uses is not known on this page");
    expect(agent).toContain("The model cannot be changed from this page.");
    // Statuses are words; the code stays on data-status only.
    const headers = all(page, ".r4-ms-table thead th").map((cell) => cell.textContent);
    expect(headers).toEqual(["Model", "Where it is listed", "Use from this page", "As the agent's model", "Manage"]);
    const labels = new Set(all(page, ".r4-ms-table .r4-ms-operation").map((pill) => pill.textContent));
    for (const label of ["Can be tested here", "Used through R4", "Not in the browser", "Can be used", "Cannot be used", "Not on this page"]) {
      expect(labels).toContain(label);
    }
    expect(visibleText(one(page, ".r4-ms-table"))).toContain("in the model list, listed by the model server");
    // The embedding model: stated features as "Not stated", a reason as a sentence, a plain button.
    const embed = all(page, ".r4-ms-row-select").find((button) => button.textContent?.includes("embed-catalog"));
    click(embed!);
    const detail = one(page, ".r4-ms-detail");
    const shown = visibleText(detail);
    expect(shown).toContain("Tool useNot stated");
    expect(shown).toContain("Not a chat model, so the agent cannot hold a conversation with it.");
    expect(shown).toContain("Adding models and changing who may use them is not done on this page.");
    expect(one(detail, ".r4-ms-diagnostic button[type='submit']").textContent).toBe("Test embedding");
    // The codes are still there for a report, closed.
    const technical = one(detail, "details.r4-ms-technical") as HTMLDetailsElement;
    expect(technical.open).toBe(false);
    expect(technical.textContent).toContain("unsupported_in_browser · contract none · reason not_conversational");
    // An incomplete entry: what is wrong and what to do, and the notices in words.
    const unknown = all(page, ".r4-ms-row-select").find((button) => button.textContent?.includes("unknown-model"));
    click(unknown!);
    expect(one(page, ".r4-ms-detail h2").textContent).toBe("unknown-model");
    const sources = one(page, "details.r4-ms-sources") as HTMLDetailsElement;
    expect(sources.open).toBe(false);
    expect(one(sources, "summary").textContent).toBe("Technical details: where these lists come from");
  });

  test("entries that could not be read are counted and explained in words", async () => {
    const broken: ModelServicesFetch = (url) => {
      if (url === MODEL_SERVICE_ROUTES.connectInfo) return reply({ default_models: { chat: "svc-chat" } });
      if (url === MODEL_SERVICE_ROUTES.registry) return reply({ models: [{ name: "chat-large" }, registryRow("llm", "chat-small")], total: 2 });
      return reply({ data: [] });
    };
    const mounted = mount(<ModelServicesPage env={env()} session={session()} fetch={broken} />);
    await settle();
    const problems = one(mounted.container, "details.r4-ms-problems");
    expect(one(problems, "summary").textContent).toBe("1 entry could not be read completely");
    expect(all(problems, "li").map((item) => item.textContent)).toEqual(["Model list, entry 1: the entry is incomplete"]);
    const row = all(mounted.container, ".r4-ms-row-select").find((button) => button.textContent?.includes("chat-large"));
    click(row!);
    const shown = visibleText(one(mounted.container, ".r4-ms-detail"));
    expect(shown).toContain("This entry in the model list is incomplete. Refresh to read it again; if it stays, tell the project's administrator.");
    expect(shown).not.toMatch(WIRE_WORDS);
  });

  test("runs only the explicitly selected typed embedding diagnostic and renders dimensions, not vectors", async () => {
    const calls: { url: string; init: ModelServicesFetchInit }[] = [];
    const mounted = mount(<ModelServicesPage env={env()} session={session()} fetch={ownerFetch(calls)} />);
    await settle();
    const form = one(mounted.container, "form.r4-ms-diagnostic");
    const textarea = one(form, "textarea") as HTMLTextAreaElement;
    typeInto(textarea, "Bounded scientific text");
    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await settle();
    const embedding = calls.find((call) => call.url === MODEL_SERVICE_ROUTES.embeddings);
    expect(embedding?.init.method).toBe("POST");
    expect(embedding?.init.body).toBe('{"model":"embed-catalog-served","input":"Bounded scientific text"}');
    expect(embedding?.init.headers["X-Project-ID"]).toBe("project-a");
    expect(embedding?.init.credentials).toBe("same-origin");
    expect(textarea.value).toBe("Bounded scientific text");
    expect(one(mounted.container, '[data-testid="embedding-receipt"]').textContent).toContain("The model answered: 1 vector, 4 dimensions");
    expect(mounted.container.textContent).not.toContain("0.1,0.2");
    expect(calls.some((call) => call.url.includes("chat/completions") || call.url.includes("rag/retrieve"))).toBe(false);
  });

  test("shows a safe malformed-vector error without sensitive response values", async () => {
    const calls: { url: string; init: ModelServicesFetchInit }[] = [];
    const base = ownerFetch(calls);
    const malformed: ModelServicesFetch = (url, init) => url === MODEL_SERVICE_ROUTES.embeddings
      ? reply({ data: [{ embedding: [0.1, "secret-coordinate"] }] })
      : base(url, init);
    const mounted = mount(<ModelServicesPage env={env()} session={session()} fetch={malformed} />);
    await settle();
    await act(async () => {
      one(mounted.container, "form.r4-ms-diagnostic").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await settle();
    expect(one(mounted.container, '[role="alert"]').textContent).toBe("The model's answer was not a usable embedding. Press “Test embedding” to try again.");
    expect(mounted.container.textContent).not.toContain("secret-coordinate");
    expect(all(mounted.container, '[data-testid="embedding-receipt"]')).toHaveLength(0);
  });

  test("keeps a failed source and its sanitized error separate from other owner evidence", async () => {
    const failing: ModelServicesFetch = (url) => {
      if (url === MODEL_SERVICE_ROUTES.connectInfo) return Promise.reject(new Error("https://ada:secret@private.internal"));
      if (url === MODEL_SERVICE_ROUTES.registry) return reply({ detail: "registry-secret at db.internal" }, 503);
      return reply({ data: [{ id: "opaque-served-only", credential: "served-secret" }] });
    };
    const mounted = mount(<ModelServicesPage env={env()} session={session()} fetch={failing} />);
    await settle();
    const text = mounted.container.textContent ?? "";
    // In words, above the table: what was not read and what to do (D4, D6).
    expect(one(mounted.container, '.r4-ms-read-failures[role="alert"]').textContent).toBe(
      "Not everything could be read (the role list and model list), so this page may be incomplete. Press Refresh to try again.",
    );
    // The transport's codes stay available, closed.
    const sources = one(mounted.container, "details.r4-ms-sources") as HTMLDetailsElement;
    expect(sources.open).toBe(false);
    expect(sources.textContent).toContain("network_error");
    expect(sources.textContent).toContain("HTTP 503");
    expect(text).toContain("opaque-served-only");
    expect(visibleText(mounted.container)).toContain("R4 does not know this kind of model, so it only shows its details.");
    for (const marker of ["private.internal", "db.internal", "registry-secret", "served-secret", "ada:secret"]) expect(text).not.toContain(marker);
  });

  test("when no list could be read the page says so: no zero counts, no empty table, no 'no models'", async () => {
    const refused: ModelServicesFetch = () => reply({ detail: "down" }, 503);
    const mounted = mount(<ModelServicesPage env={env()} session={session()} fetch={refused} />);
    await settle();
    const alerts = all(mounted.container, '[role="alert"]');
    expect(alerts.map((alert) => alert.textContent)).toEqual(["The model lists could not be read. Press Refresh to try again."]);
    // Failed is not empty (D4): nothing that reads as a project without models.
    expect(all(mounted.container, ".r4-ms-family-counts")).toHaveLength(0);
    expect(all(mounted.container, ".r4-ms-table")).toHaveLength(0);
    expect(all(mounted.container, ".r4-ms-agent")).toHaveLength(0);
    const text = visibleText(mounted.container);
    expect(text).not.toContain("No models were found");
    expect(text).not.toContain("may be incomplete");
    // The codes stay available, closed, for whoever reports it.
    const sources = one(mounted.container, "details.r4-ms-sources") as HTMLDetailsElement;
    expect(sources.open).toBe(false);
    expect(sources.textContent).toContain("HTTP 503");
    expect(all(mounted.container, "button.r4-ms-refresh")).toHaveLength(1);
  });

  test("lists that were read and hold no model are an empty project, not a failure", async () => {
    const empty: ModelServicesFetch = (url) => {
      if (url === MODEL_SERVICE_ROUTES.connectInfo) return reply({ default_models: {}, role_models: {} });
      if (url === MODEL_SERVICE_ROUTES.registry) return reply({ models: [], total: 0 });
      return reply({ data: [] });
    };
    const mounted = mount(<ModelServicesPage env={env()} session={session()} fetch={empty} />);
    await settle();
    expect(all(mounted.container, '[role="alert"]')).toHaveLength(0);
    expect(one(mounted.container, ".r4-ms-empty").textContent).toBe("No models were found in the lists that could be read.");
  });

  test("the table's sentence is outside the scrolling box and describes the table", async () => {
    const mounted = mount(<ModelServicesPage env={env()} session={session()} fetch={ownerFetch([])} />);
    await settle();
    const note = one(mounted.container, "#r4-ms-matrix-note");
    expect(note.textContent).toBe("What each model can be used for. Choose a model to see why. A model listed here has not been tested.");
    expect(note.closest(".r4-ms-table-scroll")).toBeNull();
    expect(all(mounted.container, ".r4-ms-table caption")).toHaveLength(0);
    expect(one(mounted.container, ".r4-ms-table").getAttribute("aria-describedby")).toBe("r4-ms-matrix-note");
  });

  describe("a chosen model's details are brought into view where they are under the table", () => {
    function place(container: Element, tableBottom: number, detailTop: number): string[] {
      const scrolled: string[] = [];
      const rect = (top: number, bottom: number) => () => ({ top, bottom, left: 0, right: 0, width: 0, height: bottom - top, x: 0, y: top, toJSON: () => ({}) });
      one(container, ".r4-ms-panel:not(.r4-ms-detail)").getBoundingClientRect = rect(0, tableBottom);
      // The details panel is mounted anew for each model: placed on the prototype for this test.
      const proto = Element.prototype as unknown as { scrollIntoView?: (options?: ScrollIntoViewOptions) => void };
      proto.scrollIntoView = function scrollIntoView(this: Element, options?: ScrollIntoViewOptions) {
        scrolled.push(`${one(this, "h2").textContent}:${options?.block}`);
      };
      const original = Element.prototype.getBoundingClientRect;
      Element.prototype.getBoundingClientRect = function getRect(this: Element) {
        return this.classList.contains("r4-ms-detail") ? rect(detailTop, detailTop + 400)() : original.call(this);
      };
      restore = () => {
        delete proto.scrollIntoView;
        Element.prototype.getBoundingClientRect = original;
      };
      return scrolled;
    }
    let restore = (): void => undefined;
    afterEach(() => restore());

    function choose(container: Element, name: string): void {
      click(all(container, ".r4-ms-row-select").find((button) => button.textContent?.includes(name))!);
    }

    test("one column: the details scroll into view after a model is chosen, and not before", async () => {
      const mounted = mount(<ModelServicesPage env={env()} session={session()} fetch={ownerFetch([])} />);
      await settle();
      const scrolled = place(mounted.container, 900, 1121);
      await settle();
      expect(scrolled).toEqual([]);
      choose(mounted.container, "embed-catalog");
      await settle();
      expect(scrolled).toEqual(["embed-catalog:nearest"]);
    });

    test("two columns: the details are beside the table and nothing scrolls", async () => {
      const mounted = mount(<ModelServicesPage env={env()} session={session()} fetch={ownerFetch([])} />);
      await settle();
      const scrolled = place(mounted.container, 900, 0);
      choose(mounted.container, "embed-catalog");
      await settle();
      expect(scrolled).toEqual([]);
    });
  });

  test("project switch aborts old owner reads and an old completion cannot write the new identity", async () => {
    const calls: { url: string; init: ModelServicesFetchInit }[] = [];
    let releaseOld: ((response: ResponseLike) => void) | undefined;
    const oldSignals: AbortSignal[] = [];
    const switchingFetch: ModelServicesFetch = (url, init) => {
      calls.push({ url, init });
      if (init.headers["X-Project-ID"] === "project-a") {
        oldSignals.push(init.signal!);
        return new Promise<ResponseLike>((resolve) => {
          releaseOld = resolve;
        });
      }
      if (url === MODEL_SERVICE_ROUTES.connectInfo) return reply({ default_models: { chat: "svc-chat" } });
      if (url === MODEL_SERVICE_ROUTES.registry) return reply({ models: [registryRow("llm", "project-b-chat")], total: 1 });
      if (url === MODEL_SERVICE_ROUTES.servedModels) return reply({ data: [{ id: "b-served", catalog_model: "project-b-chat" }] });
      return reply({ data: [{ embedding: [1] }] });
    };
    const page = (project: string) => <ModelServicesPage env={env()} session={session(project)} fetch={switchingFetch} />;
    const mounted = mount(page("project-a"));
    await settle();
    expect(calls).toHaveLength(3);
    mounted.rerender(page("project-b"));
    await settle();
    expect(oldSignals).toHaveLength(3);
    expect(oldSignals.every((signal) => signal.aborted)).toBe(true);
    expect(mounted.container.textContent).toContain("project-b-chat");
    expect(mounted.container.textContent).toContain("of project project-b");
    await act(async () => {
      releaseOld?.({ ok: true, status: 200, text: () => Promise.resolve(JSON.stringify({ models: [{ name: "old-project-secret-model" }] })) });
      await Promise.resolve();
    });
    await settle();
    expect(mounted.container.textContent).not.toContain("old-project-secret-model");
    expect(calls.filter((call) => call.init.headers["X-Project-ID"] === "project-b")).toHaveLength(3);
  });

  test("user switch also invalidates an older diagnostic identity and aborts it", async () => {
    const signals: AbortSignal[] = [];
    const baseCalls: { url: string; init: ModelServicesFetchInit }[] = [];
    const base = ownerFetch(baseCalls);
    const fetcher: ModelServicesFetch = (url, init) => {
      if (url === MODEL_SERVICE_ROUTES.embeddings) {
        signals.push(init.signal!);
        return new Promise<ResponseLike>(() => undefined);
      }
      return base(url, init);
    };
    const page = (user: string) => <ModelServicesPage env={env()} session={session("project-a", user)} fetch={fetcher} />;
    const mounted = mount(page("ada"));
    await settle();
    await act(async () => {
      one(mounted.container, "form.r4-ms-diagnostic").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(signals).toHaveLength(1);
    mounted.rerender(page("grace"));
    await settle();
    expect(signals[0]?.aborted).toBe(true);
    expect(mounted.container.textContent).not.toContain("The model answered");
  });

  test("mobile-width DOM keeps named controls, accessible table scrolling and no project fetch when unscoped", async () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });
    const calls: { url: string; init: ModelServicesFetchInit }[] = [];
    const unscoped = mount(<ModelServicesPage env={env()} session={session("")} fetch={ownerFetch(calls)} />);
    expect(unscoped.container.textContent).toContain("Select a project");
    expect(calls).toHaveLength(0);
    unscoped.rerender(<ModelServicesPage env={env()} session={session()} fetch={ownerFetch(calls)} />);
    await settle();
    expect(one(unscoped.container, ".r4-ms-refresh").textContent).toBe("Refresh");
    expect(all(unscoped.container, "button[type='button']").every((button) => (button.textContent ?? "").trim().length > 0)).toBe(true);
    expect(one(unscoped.container, ".r4-ms-table-scroll").getAttribute("role")).toBe("region");
  });
});
