/**
 * Test support: a `components/Shell` that is only the page's frame (title
 * and main area), without the project field.
 *
 * The view tests call components as functions with their own hook harness
 * and their own gateway; the real Shell asks for the person's projects and
 * keeps state of its own. Shell.test.tsx and e2e/project.pw.ts check the real
 * one. Pass the test's element factory (`jsx` or `createElement`).
 */

type ElementFactory = (type: string, props: Record<string, unknown>) => unknown;

interface ShellProps {
  title: string;
  children?: unknown;
}

export function plainShell(element: ElementFactory) {
  return {
    Shell: ({ title, children }: ShellProps) => element("div", {
      className: "r4-shell",
      children: [
        element("h1", { key: "title", children: title }),
        element("main", { key: "main", children }),
      ],
    }),
  };
}
