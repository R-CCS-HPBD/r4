/** components/Sidebar.tsx (task ux-w2-04). Rows are built by hand here so
 * the component's test does not depend on lib/sidebar.ts. */

import { afterEach, describe, expect, test, vi } from "vitest";

import { Sidebar, type SidebarProps } from "../../src/components/Sidebar";
import type { SessionGroup, SessionRow } from "../../src/ui";
import { all, cleanup, click, mount, one, press, typeInto } from "../helpers";

afterEach(cleanup);

function row(sid: string, fields: Partial<SessionRow> = {}): SessionRow {
  return {
    sid,
    title: `title ${sid}`,
    project: "demo",
    group: "recent",
    running: 0,
    needsYou: 0,
    counts: "",
    lastAt: 0,
    current: false,
    ...fields,
  };
}

const GROUPS: SessionGroup[] = [
  { id: "needs", title: "Needs you", rows: [row("a", { group: "needs", needsYou: 1, counts: "1 needs you", question: "Run it?" })] },
  { id: "working", title: "Working", rows: [row("b", { group: "working", running: 2, counts: "2 running", current: true })] },
  { id: "recent", title: "Recent", rows: [row("c")] },
];

function sidebar(props: Partial<SidebarProps> = {}) {
  const handlers = { onFilter: vi.fn(), onOpen: vi.fn(), onArchive: vi.fn(), onNavigate: vi.fn(), onNew: vi.fn(), onClose: vi.fn() };
  const mounted = mount(<Sidebar groups={GROUPS} filter="" route={{ page: "home" }} open={false} {...handlers} {...props} />);
  return { ...mounted, ...handlers };
}

describe("Sidebar", () => {
  test("the aside, its head and the groups in order", () => {
    const { container } = sidebar();
    const aside = one(container, "aside.r4-app-sidebar");
    expect(aside.getAttribute("aria-label")).toBe("Workspace");
    expect(aside.dataset.open).toBe("false");
    expect(one(aside, ".r4-app-new").textContent).toBe("New conversation");
    expect(one(aside, ".r4-app-new").getAttribute("type")).toBe("button");
    const filter = one(aside, "input.r4-app-filter") as HTMLInputElement;
    expect(filter.type).toBe("search");
    expect(filter.getAttribute("aria-label")).toBe("Filter conversations");
    expect(filter.placeholder).toBe("Filter");
    const groups = all(aside, "section.r4-session-group");
    expect(groups.map((g) => g.dataset.group)).toEqual(["needs", "working", "recent"]);
    expect(groups.map((g) => one(g, "h3").textContent)).toEqual(["Needs you", "Working", "Recent"]);
  });

  test("service entries navigate to real models and workflows routes", () => {
    const { container, onNavigate } = sidebar();
    expect(one(container, "nav.r4-app-services").getAttribute("aria-label")).toBe("R4 services");
    expect(one(container, 'button[data-service="chat"]').getAttribute("aria-current")).toBe("page");
    click(one(container, 'button[data-service="models"]'));
    expect(onNavigate).toHaveBeenLastCalledWith({ page: "models" });
    click(one(container, 'button[data-service="workflows"]'));
    expect(onNavigate).toHaveBeenLastCalledWith({ page: "workflows" });
  });

  // UX review 2026-12-30, web-next-rubric-34: a page that exists is in the navigation.
  test("Media review is a service entry, current on its page and on one run's outputs", () => {
    const { container, onNavigate } = sidebar();
    const media = one(container, 'button[data-service="media"]');
    expect(media.textContent).toBe("Media review");
    expect(media.hasAttribute("aria-current")).toBe(false);
    click(media);
    expect(onNavigate).toHaveBeenLastCalledWith({ page: "media" });
    const onRun = sidebar({ route: { page: "media", executionId: "wf-1" } });
    expect(one(onRun.container, 'button[data-service="media"]').getAttribute("aria-current")).toBe("page");
  });

  test("a workflow execution marks the Workflow service current", () => {
    const { container } = sidebar({ route: { page: "workflow", executionId: "wf-1" } });
    expect(one(container, 'button[data-service="workflows"]').getAttribute("aria-current")).toBe("page");
    expect(one(container, 'button[data-service="chat"]').hasAttribute("aria-current")).toBe(false);
  });

  test("a row: title, counts and question; the current one is marked", () => {
    const { container } = sidebar();
    const a = one(container, 'button[data-sid="a"]');
    expect(a.className).toBe("r4-session");
    expect(a.getAttribute("type")).toBe("button");
    expect(one(a, ".r4-session-title").textContent).toBe("title a");
    expect(one(a, ".r4-session-counts").textContent).toBe("1 needs you");
    expect(one(a, ".r4-session-question").textContent).toBe("Run it?");
    expect(a.hasAttribute("aria-current")).toBe(false);
    const b = one(container, 'button[data-sid="b"]');
    expect(b.className).toBe("r4-session r4-current");
    expect(b.getAttribute("aria-current")).toBe("page");
    expect(all(b, ".r4-session-question")).toHaveLength(0);
    const c = one(container, 'button[data-sid="c"]');
    expect(all(c, ".r4-session-counts")).toHaveLength(0);
  });

  test("a click opens that session", () => {
    const { container, onOpen } = sidebar();
    click(one(container, 'button[data-sid="c"]'));
    expect(onOpen).toHaveBeenCalledWith("c");
  });

  test("Archive asks first, with the whole title; nothing is sent by the first click (web-next-rubric-15)", () => {
    const long = "A very long title of a conversation about fitting all stations of the network";
    const groups: SessionGroup[] = [{ id: "recent", title: "Recent", rows: [row("a", { title: long }), row("c")] }];
    const { container, onOpen, onArchive } = sidebar({ groups });
    const action = one(container, 'button[data-archive-sid="a"]');
    expect(action.getAttribute("aria-label")).toBe(`Archive ${long}`);
    click(action);
    expect(onArchive).not.toHaveBeenCalled();
    expect(onOpen).not.toHaveBeenCalled();
    const ask = one(container, '[data-ask-archive="a"]');
    expect(ask.getAttribute("role")).toBe("group");
    expect(ask.getAttribute("aria-label")).toBe(`Archive “${long}”?`);
    expect(one(ask, "p").textContent).toBe(
      `Archive “${long}”? It moves to Archived at the end of this list. It cannot be restored from this app.`,
    );
    expect(all(ask, "button").map((button) => button.textContent)).toEqual(["Archive", "Cancel"]);
    // Cancel has the focus: a second Enter where Archive was archives nothing.
    expect(document.activeElement).toBe(one(ask, ".r4-session-ask-cancel"));
    expect(all(container, "[data-ask-archive]")).toHaveLength(1);
    click(one(ask, ".r4-session-ask-confirm"));
    expect(onArchive).toHaveBeenCalledTimes(1);
    expect(onArchive).toHaveBeenCalledWith("a");
    expect(all(container, "[data-ask-archive]")).toHaveLength(0);
  });

  test("Cancel and Escape take the question away, send nothing and give the focus back to the row's Archive", () => {
    const { container, onArchive, onClose } = sidebar({ open: true });
    const action = one(container, 'button[data-archive-sid="a"]');
    click(action);
    click(one(container, '[data-ask-archive="a"] .r4-session-ask-cancel'));
    expect(all(container, "[data-ask-archive]")).toHaveLength(0);
    expect(document.activeElement).toBe(action);
    click(action);
    press(one(container, '[data-ask-archive="a"] .r4-session-ask-cancel'), "Escape");
    expect(all(container, "[data-ask-archive]")).toHaveLength(0);
    expect(document.activeElement).toBe(action);
    // That Escape was the question's: the drawer stays open.
    expect(onClose).not.toHaveBeenCalled();
    expect(onArchive).not.toHaveBeenCalled();
  });

  test("while the server is asked Archive says so, keeps the focus and asks nothing again", () => {
    const pending = sidebar({ archivePending: (sid) => sid === "a" });
    const busy = one(pending.container, 'button[data-archive-sid="a"]') as HTMLButtonElement;
    expect(busy.disabled).toBe(false);
    expect(busy.getAttribute("aria-disabled")).toBe("true");
    expect(busy.textContent).toBe("Archiving…");
    expect(busy.getAttribute("aria-busy")).toBe("true");
    click(busy);
    expect(all(pending.container, "[data-ask-archive]")).toHaveLength(0);
    expect(pending.onArchive).not.toHaveBeenCalled();
  });

  test("what was archived is said until dismissed", () => {
    const onDismissNotice = vi.fn();
    const { container } = sidebar({ notice: "Archived “title a”.", onDismissNotice });
    const notice = one(container, ".r4-app-sidebar-notice");
    expect(one(notice, '[role="status"]').textContent).toBe("Archived “title a”.");
    click(one(notice, "button"));
    expect(onDismissNotice).toHaveBeenCalledTimes(1);
    expect(all(sidebar().container, ".r4-app-sidebar-notice")).toHaveLength(0);
  });

  test("archived conversations: under their own heading, closed until asked for, open only", () => {
    const { container, onOpen } = sidebar({ archived: [row("z", { title: "Old fit" })] });
    const group = one(container, 'section[data-group="archived"]');
    const toggle = one(group, "h3 button");
    expect(toggle.textContent).toBe("Archived (1)");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(all(group, "[data-sid]")).toHaveLength(0);
    click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(all(group, "[data-archive-sid]")).toHaveLength(0);
    click(one(group, 'button[data-sid="z"]'));
    expect(onOpen).toHaveBeenCalledWith("z");
    // A filter that matches an archived conversation shows it.
    const filtered = sidebar({ groups: [], filter: "fit", archived: [row("z", { title: "Old fit" })] });
    expect(one(filtered.container, 'section[data-group="archived"] button[data-sid="z"]')).toBeDefined();
    expect(all(filtered.container, ".r4-app-empty")).toHaveLength(0);
    // The group cannot be closed while a filter is typed: its heading is
    // then no button (a toggle that does nothing).
    expect(all(filtered.container, 'section[data-group="archived"] h3 button')).toHaveLength(0);
    expect(one(filtered.container, 'section[data-group="archived"] h3').textContent).toBe("Archived (1)");
    expect(all(sidebar().container, 'section[data-group="archived"]')).toHaveLength(0);
  });

  test("a list that was not loaded says so with Retry, and never that there are no conversations (web-next-rubric-16)", () => {
    const onRetry = vi.fn();
    const { container } = sidebar({ groups: [], list: { kind: "failed", detail: "upstream unavailable", retrying: false }, onRetry });
    const failed = one(container, ".r4-app-list-failed");
    expect(failed.getAttribute("role")).toBe("alert");
    expect(one(failed, "p").textContent).toBe("The list of conversations could not be loaded.");
    expect(one(failed, "details").textContent).toBe("Detailsupstream unavailable");
    expect(all(container, ".r4-app-empty")).toHaveLength(0);
    expect(container.textContent).not.toContain("No conversations yet");
    const retry = one(failed, "button.r4-app-list-retry");
    expect(retry.textContent).toBe("Retry");
    click(retry);
    expect(onRetry).toHaveBeenCalledTimes(1);
    // While it is read again the button says so and does not ask twice.
    const again = sidebar({ groups: [], list: { kind: "failed", detail: "upstream unavailable", retrying: true }, onRetry });
    const busy = one(again.container, "button.r4-app-list-retry");
    expect(busy.textContent).toBe("Loading…");
    expect(busy.getAttribute("aria-busy")).toBe("true");
    click(busy);
    expect(onRetry).toHaveBeenCalledTimes(1);
    // Rows read earlier stay under the sentence.
    const kept = sidebar({ list: { kind: "failed", detail: "HTTP 500", retrying: false } });
    expect(all(kept.container, ".r4-app-list-failed")).toHaveLength(1);
    expect(all(kept.container, "button[data-sid]")).toHaveLength(3);
  });

  test("a list not loaded because the sign-in ended offers Sign in, not Retry", () => {
    const onRetry = vi.fn();
    const onSignIn = vi.fn();
    const { container } = sidebar({ groups: [], list: { kind: "signed-out" }, onRetry, onSignIn });
    const box = one(container, ".r4-app-list-failed");
    expect(box.getAttribute("role")).toBe("alert");
    expect(one(box, "p").textContent).toBe("Sign in again to see your conversations.");
    expect(all(container, ".r4-app-list-retry")).toHaveLength(0);
    expect(container.textContent).not.toContain("No conversations yet");
    click(one(box, "button.r4-app-list-signin"));
    expect(onSignIn).toHaveBeenCalledTimes(1);
    expect(onRetry).not.toHaveBeenCalled();
  });

  test("loading, empty and no match are three different lines", () => {
    const loading = sidebar({ groups: [], list: { kind: "loading" } });
    expect(one(loading.container, ".r4-app-empty").textContent).toBe("Loading conversations…");
    expect(one(loading.container, ".r4-app-empty").getAttribute("role")).toBe("status");
    expect(one(sidebar({ groups: [], list: { kind: "ready" } }).container, ".r4-app-empty").textContent).toBe("No conversations yet");
    expect(one(sidebar({ groups: [], list: { kind: "ready" }, filter: "x" }).container, ".r4-app-empty").textContent).toBe("No match");
    // Rows the app follows show while the list is still being read.
    expect(all(sidebar({ list: { kind: "loading" } }).container, ".r4-app-empty")).toHaveLength(0);
  });

  test("a long title and question carry their whole text as the title attribute", () => {
    const { container } = sidebar();
    const a = one(container, 'button[data-sid="a"]');
    expect(one(a, ".r4-session-title").getAttribute("title")).toBe("title a");
    expect(one(a, ".r4-session-question").getAttribute("title")).toBe("Run it?");
  });

  test("New chat", () => {
    const { container, onNew } = sidebar();
    click(one(container, ".r4-app-new"));
    expect(onNew).toHaveBeenCalledTimes(1);
  });

  test("typing in the filter reports the text", () => {
    const { container, onFilter } = sidebar({ filter: "ab" });
    const input = one(container, ".r4-app-filter") as HTMLInputElement;
    expect(input.value).toBe("ab");
    typeInto(input, "abc");
    expect(onFilter).toHaveBeenLastCalledWith("abc");
  });

  test("no groups: an empty note that depends on the filter", () => {
    expect(one(sidebar({ groups: [] }).container, ".r4-app-empty").textContent).toBe("No conversations yet");
    expect(one(sidebar({ groups: [], filter: " x " }).container, ".r4-app-empty").textContent).toBe("No match");
    expect(all(sidebar().container, ".r4-app-empty")).toHaveLength(0);
  });

  test("an error shows as a status line", () => {
    const { container } = sidebar({ error: "HTTP 502" });
    const line = one(container, ".r4-app-sidebar-error");
    expect(line.textContent).toBe("HTTP 502");
    expect(line.getAttribute("role")).toBe("status");
    expect(all(sidebar().container, ".r4-app-sidebar-error")).toHaveLength(0);
  });

  test("the drawer: data-open, and Escape closes it", () => {
    const { container, onClose } = sidebar({ open: true });
    const aside = one(container, "aside.r4-app-sidebar");
    expect(aside.dataset.open).toBe("true");
    expect(press(one(aside, ".r4-app-filter"), "a")).toBe(false);
    expect(onClose).not.toHaveBeenCalled();
    expect(press(one(aside, ".r4-app-filter"), "Escape")).toBe(true);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test("Escape does nothing while the drawer is closed", () => {
    const { container, onClose } = sidebar({ open: false });
    expect(press(one(container, "aside.r4-app-sidebar"), "Escape")).toBe(false);
    expect(onClose).not.toHaveBeenCalled();
  });
});
