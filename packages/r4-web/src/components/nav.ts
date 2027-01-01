/**
 * The pages of the console: what the sidebar offers and what Home lists.
 * One list, so a page is named the same wherever it is linked.
 */

export interface NavItem {
  path: string;
  label: string;
  /** One sentence for Home; the first page has none. */
  about?: string;
}

/** Pages that read the server: always offered. */
const LIVE_PAGES: NavItem[] = [
  // "Workflows": where a run is started and its outputs are opened (route /media).
  { path: "/media", label: "Workflows", about: "Run a workflow and open the files it produced." },
  { path: "/jobs", label: "Jobs", about: "See the jobs of your project and the state of each." },
  { path: "/sessions", label: "Sessions", about: "Read or archive the assistant sessions kept on the server." },
  { path: "/graph", label: "Graph", about: "Browse the knowledge graph of your project." },
  { path: "/local-input", label: "This computer", about: "Check which local files are already uploaded and push the rest." },
  { path: "/publications", label: "Publications", about: "Open the stored publication drafts of your research rounds." },
  { path: "/models", label: "Models", about: "See which models you can use." },
  { path: "/endpoints", label: "Endpoints", about: "See the model endpoints and whether each is running." },
  { path: "/assets", label: "Assets", about: "See the registered assets of your project." },
];

/** Pages that show example figures only: offered in a demo build, marked. */
const DEMO_PAGES: NavItem[] = [
  { path: "/", label: "Overview · demo" },
  { path: "/report", label: "Report · demo" },
  { path: "/artifacts", label: "Artifacts · demo" },
  { path: "/timeline", label: "Timeline · demo" },
];

export const HOME: NavItem = { path: "/", label: "Home" };

/** The pages Home links to, each with its sentence. */
export const START_PAGES = LIVE_PAGES;

export function navItems(demo: boolean): NavItem[] {
  return demo ? [...DEMO_PAGES, ...LIVE_PAGES] : [HOME, ...LIVE_PAGES];
}

/** The first page of this build: Home, or the demo's Overview. */
export function firstPage(demo: boolean): NavItem {
  return navItems(demo)[0];
}

/** Whether `item` is the page at `pathname`, or the page it belongs to
 * (`/media/review` is part of Workflows). */
export function isCurrent(item: NavItem, pathname: string): boolean {
  if (item.path === "/") return pathname === "/";
  return pathname === item.path || pathname.startsWith(`${item.path}/`);
}
