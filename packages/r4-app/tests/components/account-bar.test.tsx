/** components/AccountBar.tsx (task ux-w2-02). */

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

function bar(fields: Partial<AuthSession> = {}, drawerOpen = false) {
  const onMenu = vi.fn();
  const onLogout = vi.fn();
  const mounted = mount(<AccountBar session={session(fields)} now={NOW} drawerOpen={drawerOpen} onMenu={onMenu} onLogout={onLogout} />);
  return { ...mounted, onMenu, onLogout };
}

describe("AccountBar", () => {
  test("the parts, in order", () => {
    const { container } = bar();
    const header = one(container, "header.r4-app-bar");
    const classes = Array.from(header.children).map((el) => el.className);
    expect(classes).toEqual([
      "r4-app-menu",
      "r4-app-brand",
      "r4-app-project",
      "r4-app-spacer",
      "r4-app-user",
      "r4-app-expiry",
      "r4-app-logout",
    ]);
    expect(one(header, ".r4-app-brand").textContent).toBe("R4");
    expect(one(header, ".r4-app-user").textContent).toBe("ada@example.org");
    expect(one(header, ".r4-app-expiry").textContent).toBe("expires in 30 min");
    expect(one(header, ".r4-app-logout").textContent).toBe("Sign out");
  });

  test("the menu button names the drawer and its state", () => {
    const closed = bar();
    const menu = one(closed.container, ".r4-app-menu");
    expect(menu.getAttribute("type")).toBe("button");
    expect(menu.getAttribute("aria-label")).toBe("Sessions");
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

  test("live mode with two projects: the chip is enabled, no reason", () => {
    const { container } = bar({ membershipMode: "live", memberships: ["p-alpha", "p-beta"] });
    const chip = one(container, ".r4-app-project");
    expect(chip.dataset.enabled).toBe("true");
    expect(chip.hasAttribute("title")).toBe(false);
    expect(chip.hasAttribute("aria-disabled")).toBe(false);
  });

  test("no project reads `no project`", () => {
    const { container } = bar({ project: "" });
    expect(one(container, ".r4-app-project").textContent).toBe("no project");
  });

  test("the user id when there is no email", () => {
    const { container } = bar({ email: "" });
    expect(one(container, ".r4-app-user").textContent).toBe("u-17");
  });

  test("an expired session is marked", () => {
    const { container } = bar({ expiresAt: NOW - 1 });
    const expiry = one(container, ".r4-app-expiry");
    expect(expiry.textContent).toBe("expired");
    expect(expiry.className).toBe("r4-app-expiry r4-expired");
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
