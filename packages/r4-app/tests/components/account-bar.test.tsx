/** components/AccountBar.tsx (task ux-w2-02). */

import { act } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";

import { AccountBar } from "../../src/components/AccountBar";
import { REASON_LOCAL, REASON_TOKEN } from "../../src/lib/auth";
import type { AuthSession } from "../../src/types";
import { all, cleanup, click, mount, one } from "../helpers";

afterEach(cleanup);

const NOW = Date.UTC(2026, 10, 27, 12, 0, 0);

function session(fields: Partial<AuthSession> = {}): AuthSession {
  return {
    user: "u-17",
    email: "ada@example.org",
    admin: false,
    project: "p-alpha",
    memberships: ["p-alpha"],
    membershipMode: "token",
    expiresAt: NOW + 30 * 60_000,
    local: false,
    ...fields,
  };
}

function bar(fields: Partial<AuthSession> = {}, drawerOpen = false, signInEnded?: boolean, keepsPage?: boolean) {
  const onSignIn = vi.fn();
  const onMenu = vi.fn();
  const onLogout = vi.fn();
  const onProject = vi.fn();
  const mounted = mount(
    <AccountBar
      session={session(fields)}
      now={NOW}
      drawerOpen={drawerOpen}
      onMenu={onMenu}
      onLogout={onLogout}
      onProject={onProject}
      signInEnded={signInEnded}
      keepsPage={keepsPage}
      onSignIn={onSignIn}
    />,
  );
  return { ...mounted, onMenu, onLogout, onProject, onSignIn };
}

describe("AccountBar", () => {
  test("the parts, in order", () => {
    const { container } = bar();
    const header = one(container, "header.r4-app-bar");
    const classes = Array.from(header.children).map((el) => el.className);
    expect(classes).toEqual([
      "r4-app-menu",
      "r4-app-brand",
      "r4-app-project-label",
      "r4-app-project",
      "r4-app-spacer",
      "r4-app-user",
      "r4-app-expiry",
      "r4-app-logout",
    ]);
    expect(one(header, ".r4-app-brand").textContent).toBe("R4 Workspace");
    expect(one(header, ".r4-app-user").textContent).toBe("ada@example.org");
    // The time left says what ends (web-next-persona-15).
    expect(one(header, ".r4-app-expiry").textContent).toBe("Signed in · 30 min left");
    expect(one(header, ".r4-app-logout").textContent).toBe("Sign out");
    expect(header.dataset.compact).toBe("false");
    // One row unless the sign-in ended (app.css wraps only then).
    expect(header.dataset.ended).toBe("false");
    expect(all(header, "details")).toHaveLength(0);
  });

  test("the menu button names the drawer and its state", () => {
    const closed = bar();
    const menu = one(closed.container, ".r4-app-menu");
    expect(menu.getAttribute("type")).toBe("button");
    // A word, not only a glyph (web-next-persona-15): the glyph is not read.
    expect(menu.hasAttribute("aria-label")).toBe(false);
    expect(menu.textContent).toBe("☰ Menu");
    expect(one(menu, '[aria-hidden="true"]').textContent).toBe("☰ ");
    expect(menu.getAttribute("aria-expanded")).toBe("false");
    click(menu);
    expect(closed.onMenu).toHaveBeenCalledTimes(1);
    const open = bar({}, true);
    expect(one(open.container, ".r4-app-menu").getAttribute("aria-expanded")).toBe("true");
  });

  test("token mode: the project chip is disabled with the reason", () => {
    const { container } = bar();
    const chip = one(container, ".r4-app-project");
    expect(chip.textContent).toBe("p-alpha");
    expect(chip.dataset.enabled).toBe("false");
    expect(chip.getAttribute("title")).toBe(REASON_TOKEN);
    expect(chip.getAttribute("aria-disabled")).toBe("true");
  });

  test("live mode with two projects: an enabled selector with honest mode wording", () => {
    const { container } = bar({ membershipMode: "live", memberships: ["p-alpha", "p-beta"] });
    const chip = one(container, "select.r4-app-project");
    expect(chip.dataset.enabled).toBe("true");
    expect(chip.getAttribute("title")).toContain("not a cross-user isolation guarantee");
    expect(chip.hasAttribute("aria-disabled")).toBe(false);
    expect(one(container, ".r4-app-membership").textContent).toBe("Projects: your memberships and your sign-in");
    expect(one(container, ".r4-app-membership").getAttribute("title")).toContain("revoked token's own project can remain");
  });

  test("project selection reports only a listed membership", () => {
    const { container, onProject } = bar({ membershipMode: "enforce", memberships: ["p-alpha", "p-beta"] });
    const select = one(container, "select.r4-app-project") as HTMLSelectElement;
    expect(Array.from(select.options).map((option) => option.value)).toEqual(["p-alpha", "p-beta"]);
    act(() => {
      select.value = "p-beta";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(onProject).toHaveBeenCalledWith("p-beta");
    // Plain words; the rule itself stays as the explanation (web-next-persona-15).
    expect(one(container, ".r4-app-membership").textContent).toBe("Access is checked for each project");
    expect(one(container, ".r4-app-membership").getAttribute("title")).toContain("Enforce mode checks server-owned membership");
    // The selector has a visible label that is also its name.
    const label = one(container, "label.r4-app-project-label") as HTMLLabelElement;
    expect(label.textContent).toBe("Project");
    expect(label.htmlFor).toBe(select.id);
    expect(select.hasAttribute("aria-label")).toBe(false);
  });

  test("a fixed project has the visible label too", () => {
    const { container } = bar();
    expect(one(container, "span.r4-app-project-label").textContent).toBe("Project");
  });

  describe("compact (the narrow layout, web-next-persona-27)", () => {
    function compactBar(fields: Partial<AuthSession> = {}, signInEnded?: boolean) {
      const onLogout = vi.fn();
      const mounted = mount(
        <AccountBar
          session={session({ membershipMode: "enforce", memberships: ["p-alpha", "p-beta"], ...fields })}
          now={NOW}
          drawerOpen={false}
          onMenu={vi.fn()}
          onLogout={onLogout}
          onProject={vi.fn()}
          signInEnded={signInEnded}
          onSignIn={vi.fn()}
          compact
        />,
      );
      return { ...mounted, onLogout };
    }

    test("the row holds the menu button, the brand, the project and the account; the rest is in the account's menu", () => {
      const { container, onLogout } = compactBar();
      const header = one(container, "header.r4-app-bar");
      expect(header.dataset.compact).toBe("true");
      expect(Array.from(header.children).map((el) => el.className)).toEqual([
        "r4-app-menu",
        "r4-app-brand",
        "r4-app-project-label",
        "r4-app-project",
        "r4-app-spacer",
        "r4-app-account",
      ]);
      const account = one(header, "details.r4-app-account") as HTMLDetailsElement;
      expect(account.open).toBe(false);
      const summary = one(account, "summary");
      expect(summary.getAttribute("aria-label")).toBe("Account: ada@example.org");
      expect(summary.textContent).toBe("ada@example.org");
      const menu = one(account, ".r4-app-account-menu");
      expect(Array.from(menu.children).map((el) => el.textContent)).toEqual([
        "ada@example.org",
        "Access is checked for each project",
        "Signed in · 30 min left",
        "Sign out",
      ]);
      click(one(menu, "button.r4-app-logout"));
      expect(onLogout).toHaveBeenCalledTimes(1);
    });

    test("Escape closes the open menu and gives the focus back to the name; leaving it closes it", () => {
      const { container } = compactBar();
      const account = one(container, "details.r4-app-account") as HTMLDetailsElement;
      const summary = one(account, "summary");
      const logout = one(account, "button.r4-app-logout");
      act(() => {
        account.open = true;
        logout.focus();
      });
      act(() => {
        logout.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
      });
      expect(account.open).toBe(false);
      expect(document.activeElement).toBe(summary);
      act(() => {
        account.open = true;
        summary.focus();
      });
      act(() => one(container, ".r4-app-menu").focus());
      expect(account.open).toBe(false);
    });

    test("a press on the menu's text keeps the focus in the menu, so it stays open; Sign out is still pressed", () => {
      const { container, onLogout } = compactBar();
      const account = one(container, "details.r4-app-account") as HTMLDetailsElement;
      const menu = one(account, ".r4-app-account-menu");
      // Not in the Tab order, but able to hold the focus a press gives it.
      expect(menu.getAttribute("tabindex")).toBe("-1");
      act(() => {
        account.open = true;
        one(account, "summary").focus();
      });
      act(() => menu.focus());
      expect(document.activeElement).toBe(menu);
      expect(account.open).toBe(true);
      click(one(menu, "button.r4-app-logout"));
      expect(onLogout).toHaveBeenCalledTimes(1);
    });

    test("the end of the sign-in and Sign in are in the row, never in the menu", () => {
      const { container } = compactBar({}, true);
      const account = one(container, "details.r4-app-account");
      expect(all(account, ".r4-app-expiry")).toHaveLength(0);
      const header = one(container, "header.r4-app-bar");
      expect(header.dataset.ended).toBe("true");
      const outside = Array.from(header.children).map((el) => el.className);
      expect(outside).toContain("r4-app-expiry r4-expired");
      expect(outside).toContain("r4-app-signin");
      expect(outside).toContain("r4-app-auth-ended");
    });
  });

  test("no project reads `no project`", () => {
    const { container } = bar({ project: "" });
    expect(one(container, ".r4-app-project").textContent).toBe("no project");
  });

  test("the user id when there is no email", () => {
    const { container } = bar({ email: "" });
    expect(one(container, ".r4-app-user").textContent).toBe("u-17");
  });

  test("an expired session says that nothing can be sent and offers Sign in (web-next-rubric-03)", () => {
    const { container, onSignIn } = bar({ expiresAt: NOW - 1 });
    const expiry = one(container, ".r4-app-expiry");
    expect(expiry.textContent).toBe("sign-in ended");
    expect(expiry.className).toBe("r4-app-expiry r4-expired");
    const notice = one(container, ".r4-app-auth-ended");
    expect(notice.getAttribute("role")).toBe("alert");
    expect(notice.textContent).toBe(
      "Your sign-in ended. Nothing can be sent until you sign in again. Signing in reloads this page.",
    );
    const signIn = one(container, "header.r4-app-bar button.r4-app-signin");
    expect(signIn.textContent).toBe("Sign in");
    click(signIn);
    expect(onSignIn).toHaveBeenCalledTimes(1);
  });

  test("while something typed is unsent the bar says that Sign in keeps this page (web-next-rubric-02)", () => {
    const { container } = bar({}, false, true, true);
    expect(one(container, ".r4-app-auth-ended").textContent).toBe(
      "Your sign-in ended. Nothing can be sent until you sign in again. Sign in opens in a new tab: what you typed stays here, send it again afterwards.",
    );
  });

  test("a passed expiry is not the end once the mount says the server accepts commands again", () => {
    const { container } = bar({ expiresAt: NOW - 1 }, false, false);
    expect(all(container, ".r4-app-expiry")).toHaveLength(0);
    expect(all(container, ".r4-app-auth-ended")).toHaveLength(0);
    expect(all(container, "button.r4-app-signin")).toHaveLength(0);
  });

  test("a sign-in the server ended (401) is shown the same way, whatever the expiry says (web-next-rubric-02)", () => {
    const { container } = bar({ expiresAt: NOW + 7 * 3_600_000 }, false, true);
    expect(one(container, ".r4-app-expiry").textContent).toBe("sign-in ended");
    expect(all(container, ".r4-app-auth-ended")).toHaveLength(1);
    expect(all(container, "button.r4-app-signin")).toHaveLength(1);
  });

  test("a live sign-in has neither the notice nor Sign in", () => {
    const { container } = bar();
    expect(one(container, ".r4-app-expiry").textContent).toBe("Signed in · 30 min left");
    expect(all(container, ".r4-app-auth-ended")).toHaveLength(0);
    expect(all(container, "button.r4-app-signin")).toHaveLength(0);
  });

  test("no expiry label when the expiry is unknown", () => {
    const { container } = bar({ expiresAt: null });
    expect(all(container, ".r4-app-expiry")).toHaveLength(0);
  });

  test("Sign out calls onLogout", () => {
    const { container, onLogout } = bar();
    const button = one(container, ".r4-app-logout");
    expect(button.getAttribute("type")).toBe("button");
    click(button);
    expect(onLogout).toHaveBeenCalledTimes(1);
  });

  test("a local session has no Sign out and says why the chip is fixed", () => {
    const { container } = bar({ local: true, membershipMode: "local", project: "", expiresAt: null, email: "", user: "local" });
    expect(all(container, ".r4-app-logout")).toHaveLength(0);
    expect(one(container, ".r4-app-project").getAttribute("title")).toBe(REASON_LOCAL);
    expect(one(container, ".r4-app-user").textContent).toBe("local");
  });
});

describe("the skip link (UX review 2026-12-30, web-next-rubric-36)", () => {
  function withSkip(onSkip?: () => void, skipLabel?: string) {
    return mount(
      <AccountBar
        session={session({ memberships: ["p-alpha", "p-beta"], membershipMode: "live" })}
        now={NOW}
        drawerOpen={false}
        onMenu={vi.fn()}
        onLogout={vi.fn()}
        onProject={vi.fn()}
        onSkip={onSkip}
        skipLabel={skipLabel}
      />,
    );
  }

  test("it is the first control of the bar, a link that moves the focus and not the address", () => {
    const onSkip = vi.fn();
    const { container } = withSkip(onSkip, "Skip to conversation");
    const first = one(container, "a[href], button, select, input");
    expect(first.className).toBe("r4-app-skip");
    expect(first.tagName).toBe("A");
    expect(first.textContent).toBe("Skip to conversation");
    const event = new MouseEvent("click", { bubbles: true, cancelable: true });
    act(() => void first.dispatchEvent(event));
    expect(event.defaultPrevented).toBe(true);
    expect(onSkip).toHaveBeenCalledTimes(1);
  });

  test("no handler: no link; no label: Skip to content", () => {
    expect(all(withSkip().container, ".r4-app-skip")).toHaveLength(0);
    expect(one(withSkip(vi.fn()).container, ".r4-app-skip").textContent).toBe("Skip to content");
  });
});
