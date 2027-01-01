/** lib/auth.ts (task ux-w2-02): the /auth/session answer of both servers. */

import { describe, expect, test } from "vitest";

import {
  REASON_LOCAL,
  REASON_NONE,
  REASON_ONE,
  REASON_TOKEN,
  expiryLabel,
  membershipNotice,
  parseAuthSession,
  projectHeaders,
  projectSwitch,
  sessionIdentity,
  sessionWithProject,
  userLabel,
} from "../../src/lib/auth";
import type { AuthSession } from "../../src/types";

/** The gateway sidecar's shape (gateway/sidecar/main.py `_session_view`). */
const HOSTED = {
  user_id: "u-17",
  email: "ada@example.org",
  is_admin: false,
  project_id: "p-alpha",
  project_memberships: ["p-alpha", "p-beta"],
  membership_mode: "live",
  expires_at: 1_900_000_000,
};

/** `r4 web`'s shape (r4/src/r4/web_local/api.py `_auth_session`). */
const LOCAL = {
  user: "local",
  admin: false,
  project: "",
  memberships: [],
  membership_mode: "local",
  expires_at: null,
  local: true,
};

function session(fields: Partial<AuthSession> = {}): AuthSession {
  return {
    user: "u-1",
    email: "",
    admin: false,
    project: "p",
    memberships: ["p"],
    membershipMode: "token",
    expiresAt: null,
    local: false,
    ...fields,
  };
}

describe("auth", () => {
  test("the gateway's answer", () => {
    expect(parseAuthSession(HOSTED)).toEqual({
      user: "u-17",
      email: "ada@example.org",
      admin: false,
      project: "p-alpha",
      memberships: ["p-alpha", "p-beta"],
      membershipMode: "live",
      expiresAt: 1_900_000_000_000,
      local: false,
    });
  });

  test("r4 web's answer", () => {
    expect(parseAuthSession(LOCAL)).toEqual({
      user: "local",
      email: "",
      admin: false,
      project: "",
      memberships: [],
      membershipMode: "local",
      expiresAt: null,
      local: true,
    });
  });

  test("admin from either field", () => {
    expect(parseAuthSession({ ...HOSTED, is_admin: true })?.admin).toBe(true);
    expect(parseAuthSession({ ...LOCAL, admin: true })?.admin).toBe(true);
    expect(parseAuthSession({ ...HOSTED, is_admin: "yes" })?.admin).toBe(false);
  });

  test("not a session", () => {
    for (const json of [null, undefined, "x", 3, [], {}, { user_id: "" }, { user: "" }, { user_id: 5 }, { email: "a@b" }]) {
      expect(parseAuthSession(json)).toBeNull();
    }
  });

  test("user_id wins over user; an empty user_id falls back to user", () => {
    expect(parseAuthSession({ user_id: "a", user: "b" })?.user).toBe("a");
    expect(parseAuthSession({ user_id: "", user: "b" })?.user).toBe("b");
  });

  test("defaults for missing or wrong fields", () => {
    expect(parseAuthSession({ user_id: "u", email: 3, project_id: 4, membership_mode: "other", expires_at: "soon" })).toEqual({
      user: "u",
      email: "",
      admin: false,
      project: "",
      memberships: [],
      membershipMode: "token",
      expiresAt: null,
      local: false,
    });
  });

  test("memberships keep only strings, in order", () => {
    expect(parseAuthSession({ user_id: "u", project_memberships: ["a", 2, null, "b"] })?.memberships).toEqual(["a", "b"]);
    expect(parseAuthSession({ user: "u", memberships: ["x"] })?.memberships).toEqual(["x"]);
  });

  test("expires_at must be a finite number", () => {
    expect(parseAuthSession({ user_id: "u", expires_at: true })?.expiresAt).toBeNull();
    expect(parseAuthSession({ user_id: "u", expires_at: Number.NaN })?.expiresAt).toBeNull();
    expect(parseAuthSession({ user_id: "u", expires_at: Number.POSITIVE_INFINITY })?.expiresAt).toBeNull();
    expect(parseAuthSession({ user_id: "u", expires_at: 10 })?.expiresAt).toBe(10_000);
  });

  test("the token is never copied, whatever the answer carries", () => {
    const parsed = parseAuthSession({ ...HOSTED, token: "secret", roles: ["admin"], raw: { a: 1 } });
    expect(Object.keys(parsed ?? {}).sort()).toEqual(
      ["admin", "email", "expiresAt", "local", "memberships", "membershipMode", "project", "user"].sort(),
    );
    expect(JSON.stringify(parsed)).not.toContain("secret");
  });

  const NOW = Date.UTC(2026, 10, 27, 12, 0, 0);
  test.each([
    [null, ""],
    [NOW, "expired"],
    [NOW - 1, "expired"],
    [NOW + 1, "Signed in · 1 min left"],
    [NOW + 59 * 60_000, "Signed in · 59 min left"],
    [NOW + 59 * 60_000 + 1, "Signed in · 60 min left"],
    [NOW + 60 * 60_000, "Signed in · 1 h left"],
    [NOW + 47 * 3_600_000 + 59 * 60_000, "Signed in · 47 h left"],
    [NOW + 48 * 3_600_000, "Signed in until 2026-11-29"],
    [Date.UTC(2027, 0, 5, 23, 30), "Signed in until 2027-01-05"],
  ])("expiryLabel(%j)", (expiresAt, label) => {
    expect(expiryLabel({ expiresAt }, NOW)).toBe(label);
  });

  test("projectSwitch", () => {
    expect(projectSwitch(session({ local: true, membershipMode: "local" }))).toEqual({ enabled: false, reason: REASON_LOCAL });
    expect(projectSwitch(session({ local: true, membershipMode: "live", memberships: ["a", "b"] }))).toEqual({
      enabled: false,
      reason: REASON_LOCAL,
    });
    expect(projectSwitch(session({ membershipMode: "token", memberships: ["a", "b"] }))).toEqual({
      enabled: false,
      reason: REASON_TOKEN,
    });
    expect(projectSwitch(session({ membershipMode: "local" }))).toEqual({ enabled: false, reason: REASON_TOKEN });
    expect(projectSwitch(session({ membershipMode: "live", memberships: ["a"] }))).toEqual({ enabled: false, reason: REASON_ONE });
    expect(projectSwitch(session({ membershipMode: "enforce", memberships: [] }))).toEqual({ enabled: false, reason: REASON_NONE });
    expect(projectSwitch(session({ membershipMode: "live", memberships: ["a", "b"] }))).toEqual({ enabled: true });
    expect(projectSwitch(session({ membershipMode: "enforce", memberships: ["a", "b"] }))).toEqual({ enabled: true });
  });

  test("project selection admits only memberships in live/enforce mode", () => {
    const current = session({
      user: "owner",
      admin: true,
      project: "p-alpha",
      memberships: ["p-alpha", "p-beta"],
      membershipMode: "live",
    });
    const selected = sessionWithProject(current, "p-beta");
    expect(selected).toEqual({ ...current, project: "p-beta" });
    expect(selected.user).toBe("owner");
    expect(selected.admin).toBe(true);
    for (const mode of ["live", "enforce"] as const) {
      const owned = session({ membershipMode: mode, project: "p", memberships: ["p", "other"] });
      expect(sessionWithProject(owned, "not-a-membership")).toBe(owned);
      expect(sessionWithProject(owned, "other")).toEqual({ ...owned, project: "other" });
      expect(sessionWithProject(owned, "p")).toBe(owned);
    }
    expect(sessionWithProject(current, "p-beta")).not.toBe(current);
    expect(sessionWithProject(session({ membershipMode: "token" }), "p-alpha")).toEqual(session({ membershipMode: "token" }));
    expect(sessionWithProject(session({ local: true, membershipMode: "live", memberships: ["p", "other"] }), "other")).toEqual(
      session({ local: true, membershipMode: "live", memberships: ["p", "other"] }),
    );
  });

  test("identity is exactly user NUL project", () => {
    expect(sessionIdentity({ user: "u", project: "p" })).toBe("u\u0000p");
    expect(sessionIdentity({ user: "u2", project: "p" })).not.toBe(sessionIdentity({ user: "u", project: "p" }));
  });

  test("live is not presented as a cross-user guarantee; enforce names server checks", () => {
    expect(membershipNotice({ membershipMode: "token" })).toBeNull();
    expect(membershipNotice({ membershipMode: "local" })).toBeNull();
    expect(membershipNotice({ membershipMode: "live" })?.title).toContain("not a cross-user isolation guarantee");
    expect(membershipNotice({ membershipMode: "live" })?.title).toContain("token's own project");
    expect(membershipNotice({ membershipMode: "enforce" })?.title).toContain("server-owned membership");
    expect(membershipNotice({ membershipMode: "enforce" })?.title).not.toContain("not a cross-user isolation guarantee");
  });

  test("projectHeaders", () => {
    expect(projectHeaders({ project: "p-alpha" })).toEqual({ "X-Project-ID": "p-alpha" });
    expect(projectHeaders({ project: "" })).toEqual({});
  });

  test("userLabel", () => {
    expect(userLabel({ email: "ada@example.org", user: "u" })).toBe("ada@example.org");
    expect(userLabel({ email: "", user: "u" })).toBe("u");
  });
});
