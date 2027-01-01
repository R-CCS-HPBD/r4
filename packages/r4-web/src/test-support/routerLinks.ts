/**
 * Test support: a `react-router-dom` whose `Link` is a plain anchor.
 *
 * The view tests call components as functions with their own hook harness;
 * the real `Link` keeps state of its own and needs a router around it. Pass
 * the test's element factory (`jsx` or `createElement`). The `href` here is
 * the route as written; MediaLinks.test.tsx checks the real `Link` under the
 * deployed base path.
 */

type ElementFactory = (type: string, props: Record<string, unknown>) => unknown;

interface LinkProps {
  to: string;
  [name: string]: unknown;
}

export function plainRouterLinks(element: ElementFactory) {
  return {
    Link: ({ to, ...rest }: LinkProps) => element("a", { href: to, ...rest }),
  };
}
