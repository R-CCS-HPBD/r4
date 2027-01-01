// @ts-expect-error -- the production tsconfig does not include Bun's test types.
import { expect, mock, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";

// The build a deployment serves. The demo build: App.demo.test.tsx (the
// switch is read once, when the modules load).
mock.module("./demo-mode", () => ({ DEMO_MODE: false }));
mock.module("./auth/AuthProvider", () => ({
  useAuth: () => ({
    status: "authenticated",
    user: { name: "Test user" },
    ended: false,
    signOutError: null,
    logout: () => undefined,
    refresh: () => undefined,
  }),
}));
mock.module("./views/Sessions", () => ({
  Sessions: () => <main>Live sessions route</main>,
}));

const { App } = await import("./App");

const DEMO_NOTICE = "Demo data: the figures on this page are examples, not your project.";
const NOT_BUILT = [["/report", "Report"], ["/artifacts", "Artifacts"], ["/timeline", "Timeline"]];
/** Words of the build and its plans: never in what a researcher reads. */
const INTERNAL_WORDS = /FR-2|README|VITE_R4_WEB_DEMO|hard-coded|till-live|honesty contract/;

function page(path: string): string {
  // The page header reads the selected project; no browser storage here.
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: { getItem: () => null },
  });
  return renderToStaticMarkup(
    <MemoryRouter basename="/app" initialEntries={[`/app${path}`]}>
      <App />
    </MemoryRouter>,
  );
}

function mainOf(html: string): string {
  return html.split(/<main[^>]*>/)[1]?.split("</main>")[0] ?? "";
}

function navLabels(html: string): string[] {
  const nav = html.split("<nav")[1].split("</nav>")[0];
  return [...nav.matchAll(/<a[^>]*>([^<]*)<\/a>/g)].map((match) => match[1]);
}

test("registers the live sessions route and navigation", () => {
  const html = page("/sessions");
  expect(html).toContain("Live sessions route");
  expect(html.match(/<a[^>]*href="\/app\/sessions"[^>]*>Sessions<\/a>/g)).toHaveLength(1);
});

test("the navigation names the page where a workflow is run", () => {
  const html = page("/media");
  expect(html.match(/<a[^>]*href="\/app\/media"[^>]*>Workflows<\/a>/g)).toHaveLength(1);
  expect(html).not.toMatch(/<a[^>]*>Media<\/a>/);
  expect(html).toContain(">Workflows and outputs</h1>");
  expect(html).toContain(">Run a workflow</h2>");
});

test("the first page is Home: a link and a sentence for each page that works", () => {
  const html = page("/");
  const main = mainOf(html);
  expect(html).toContain(">Home</h1>");
  expect(main).toContain("Start here");
  const offered = navLabels(html);
  expect(offered).toEqual([
    "Home", "Workflows", "Jobs", "Sessions", "Graph", "This computer", "Publications", "Models", "Endpoints", "Assets",
  ]);
  for (const label of offered.slice(1)) {
    expect(main).toMatch(new RegExp(`<a[^>]*href="/app/[a-z-]+"[^>]*>${label}</a><span[^>]*>[A-Z][^<]+\\.</span>`));
  }
  expect(html).toMatch(/<a[^>]*aria-current="page"[^>]*>Home<\/a>/);
  expect(html).not.toMatch(INTERNAL_WORDS);
  expect(html).not.toContain("demo");
});

test("a page that has nothing to show yet says so in plain words and leads to Home", () => {
  for (const [path, name] of NOT_BUILT) {
    const html = page(path);
    expect(html).toContain(`>${name}</h1>`);
    expect(mainOf(html)).toContain(`${name} is not available yet.`);
    expect(mainOf(html)).toMatch(/<a[^>]*href="\/app"[^>]*>Go to Home<\/a>/);
    expect(html).not.toMatch(INTERNAL_WORDS);
    expect(html).not.toContain(DEMO_NOTICE);
  }
});

test("signing in again in a new tab lands on a page that sends the person back to the tab they left", () => {
  const html = page("/signed-in");
  expect(html).toContain("<h1");
  expect(mainOf(html)).toContain("You are signed in. Go back to the tab you were working in");
  expect(mainOf(html)).toContain("what you typed there are kept");
  expect(mainOf(html)).toMatch(/<a[^>]*href="\/app"[^>]*>Go to Home<\/a>/);
});

test("an unknown address says there is no such page and offers the way back", () => {
  const html = page("/no/such/page");
  expect(html).toContain(">Page not found</h1>");
  expect(mainOf(html)).toContain("There is no page at <code>/app/no/such/page</code>.");
  expect(mainOf(html)).toMatch(/<a[^>]*href="\/app"[^>]*>Go to Home<\/a>/);
  expect(html).not.toContain('aria-current="page"');
});
