// @ts-expect-error -- the production tsconfig does not include Bun's test types.
import { expect, mock, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";

// A build made with VITE_R4_WEB_DEMO=1. The default build: App.test.tsx.
mock.module("./demo-mode", () => ({ DEMO_MODE: true }));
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
const DEMO_PAGES = [["", "Overview"], ["/report", "Report"], ["/artifacts", "Artifacts"], ["/timeline", "Timeline"]];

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

test("a demo build labels every page of example figures, in the page and in the navigation", () => {
  for (const [path, name] of DEMO_PAGES) {
    const html = page(path);
    expect(html).toContain(`<div role="note" class="r4-notice r4-notice-demo">${DEMO_NOTICE}</div>`);
    expect(html).toContain(`>${name}</h1>`);
    expect(html).toMatch(new RegExp(`<a[^>]*href="/app${path}"[^>]*>${name} · demo</a>`));
  }
  expect(navLabels(page("/")).slice(0, 4)).toEqual([
    "Overview · demo", "Report · demo", "Artifacts · demo", "Timeline · demo",
  ]);
  // Pages that read the server carry no demo label, in a demo build either.
  expect(page("/media")).not.toContain(DEMO_NOTICE);
});


test("the live pages are offered as in any build, and an unknown address leads to the first page", () => {
  const html = page("/sessions");
  expect(html).toContain("Live sessions route");
  expect(html.match(/<a[^>]*href="\/app\/sessions"[^>]*>Sessions<\/a>/g)).toHaveLength(1);
  expect(mainOf(page("/no/such/page"))).toMatch(/<a[^>]*href="\/app"[^>]*>Go to Overview · demo<\/a>/);
});
