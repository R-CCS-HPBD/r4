// @ts-expect-error -- the production tsconfig does not include Bun's test types.
import { expect, mock, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";

let auth: Record<string, unknown>;
mock.module("../auth/AuthProvider", () => ({ useAuth: () => auth }));
const { Layout } = await import("./Layout");

const BACK = encodeURIComponent("/app/media/review?bucket=b&key=runs%2Fc.mp4");

function render(state: Record<string, unknown>): string {
  auth = {
    logout: () => undefined,
    refresh: () => undefined,
    recheck: () => undefined,
    ended: false,
    signOutError: null,
    isAuthenticated: state.status === "authenticated",
    ...state,
  };
  return renderToStaticMarkup(
    <MemoryRouter basename="/app" initialEntries={["/app/media/review?bucket=b&key=runs%2Fc.mp4"]}>
      <Layout>page content</Layout>
    </MemoryRouter>,
  );
}

/** [the sidebar after its nav list, the page area] */
function parts(state: Record<string, unknown>): [string, string] {
  const html = render(state);
  const [footer, content] = html.split("</ul>")[1].split('<div id="r4-content" class="r4-content" tabindex="-1">');
  return [footer, content];
}

test("a signed-out visitor is told so, with Sign in as the one action and no page content", () => {
  const [footer, content] = parts({ status: "unauthenticated", user: null });
  expect(content).toContain("<h1");
  expect(content).toContain("You are signed out");
  expect(content).toContain("jobs, workflows and sessions of your projects");
  expect(content).toContain(`href="/auth/web-login?redirect_to=${BACK}"`);
  expect(content.match(/Sign in<\/a>/g)).toHaveLength(1);
  expect(content).not.toContain("page content");
  expect(content).not.toContain("_blank");
  expect(footer).toContain("Signed out");
  expect(footer).not.toContain("Sign out");
  expect(footer).not.toContain("r4-user-dot");
  expect(footer).not.toContain("web-login");
});

test("a session the server ended says so, and keeps the page out of sight while the person signs in in a new tab", () => {
  const [, content] = parts({ status: "unauthenticated", user: null, ended: true });
  expect(content).toContain("Your session has ended");
  expect(content).toContain("Sign in again, then come back to this tab: this page and what you typed are kept.");
  // What was typed on the page lives in the page: it stays, hidden.
  expect(content).toContain('<div hidden="">page content</div>');
  const back = encodeURIComponent("/app/signed-in");
  expect(content).toMatch(new RegExp(`<a[^>]*href="/auth/web-login\\?redirect_to=${back}"[^>]*target="_blank"[^>]*>Sign in</a>`));
  expect(content.match(/Sign in<\/a>/g)).toHaveLength(1);
});

test("an ended session's page stays out of sight while the server does not answer", () => {
  const [, content] = parts({ status: "unconfirmed", user: null, ended: true });
  expect(content).toContain("Cannot reach the server");
  expect(content).toContain('<div hidden="">page content</div>');
});

test("the pages wait while an ended session keeps the page, and the panel says so", () => {
  const html = render({ status: "unauthenticated", user: null, ended: true });
  const links = html.match(/<a[^>]*class="r4-nav-item"[^>]*>/g) ?? [];
  expect(links.length).toBeGreaterThan(1);
  for (const link of links) expect(link).toContain('aria-disabled="true"');
  expect(html).toContain("The other pages open again once you are signed in.");
  // Signed out by choice, or signed in: the pages are links as ever.
  expect(render({ status: "unauthenticated", user: null })).not.toContain("aria-disabled");
  expect(render({ status: "authenticated", user: { name: "alice@example.org" } })).not.toContain("aria-disabled");
});

test("a signed-in person sees the name, Sign out and the page", () => {
  const [footer, content] = parts({ status: "authenticated", user: { name: "alice@example.org" } });
  expect(footer).toContain("alice@example.org");
  expect(footer).toContain(">Sign out</button>");
  expect(footer).not.toContain('role="alert"');
  expect(content).toBe("<div>page content</div></div></div>");
});

test("an unconfirmed session is not shown as signed out: the server cannot be reached, Retry", () => {
  const [footer, content] = parts({ status: "unconfirmed", user: null });
  expect(footer).toContain("Sign-in state unknown");
  expect(footer).toContain(">Sign out</button>");
  expect(content).toMatch(/<div role="alert"[^>]*><span>Cannot reach the server, so your sign-in state is unknown\.<\/span>/);
  expect(content).toMatch(/<button[^>]*>Retry<\/button>/);
  expect(content).toContain("page content");
  expect(content).not.toContain("web-login");
});

test("a sign-out that failed says so next to the control and keeps the person signed in", () => {
  const error = "Sign-out failed: the server did not confirm it. You may still be signed in.";
  const [footer, content] = parts({ status: "authenticated", user: { name: "alice@example.org" }, signOutError: error });
  expect(footer).toMatch(new RegExp(`<p role="alert"[^>]*>${error}</p>`));
  expect(footer).toContain(">Try again</button>");
  expect(footer).toContain("alice@example.org");
  expect(content).toContain("page content");
});

test("the page you are on is marked in the pages, a page's sub-page included", () => {
  const html = render({ status: "authenticated", user: { name: "alice@example.org" } });
  const current = html.match(/<a[^>]*aria-current="page"[^>]*>[^<]*<\/a>/g) ?? [];
  expect(current).toHaveLength(1);
  expect(current[0]).toContain(">Workflows</a>");
});

test("the pages can be opened from a Menu button that names what it controls", () => {
  const html = render({ status: "authenticated", user: { name: "alice@example.org" } });
  expect(html).toMatch(/<button[^>]*aria-expanded="false"[^>]*aria-controls="r4-sidebar"[^>]*>.*Menu<\/button>/);
  expect(html).toMatch(/<nav id="r4-sidebar"[^>]*data-open="false"/);
});

test("the first thing in the frame is a link past the pages, to the page area", () => {
  const html = render({ status: "authenticated", user: { name: "alice@example.org" } });
  expect(html).toStartWith('<div class="r4-layout"><a class="r4-skip" href="#r4-content">Skip to content</a>');
  expect(html).toContain('<div id="r4-content" class="r4-content" tabindex="-1">');
});
