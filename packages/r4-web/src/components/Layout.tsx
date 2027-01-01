import { useCallback, useEffect, useRef, useState, type FocusEvent, type FormEvent, type MouseEvent, type ReactNode, type RefObject } from "react";
import { Link, useHref, useLocation } from "react-router-dom";
import { useAuth } from "../auth";
import { DEMO_MODE } from "../demo-mode";
import { isCurrent, navItems } from "./nav";
import { forgetProjects } from "../companion/projects";
import { pageStep } from "./keptPage";
import { SignedInAgain, SignedOut, Unreachable } from "./SessionNotice";
import { useBusy } from "./useBusy";

const SIDEBAR_ID = "r4-sidebar";
const CONTENT_ID = "r4-content";

function focusContent() {
  document.getElementById(CONTENT_ID)?.focus();
}

/** The first stop of every page: past the pages, to the page itself. */
function SkipLink() {
  const skip = (event: MouseEvent<HTMLAnchorElement>) => {
    event.preventDefault();
    focusContent();
  };
  return <a className="r4-skip" href={`#${CONTENT_ID}`} onClick={skip}>Skip to content</a>;
}

/** A page chosen from the pages takes the focus: the next Tab is its first
 * control, not the rest of the pages. A page that opens another (a link in a
 * row) keeps its own focus handling. */
function useFocusOnChosenPage(pathname: string) {
  const shown = useRef(pathname);
  useEffect(() => {
    if (shown.current === pathname) return;
    shown.current = pathname;
    if (document.activeElement?.closest(`#${SIDEBAR_ID}`)) focusContent();
  }, [pathname]);
}

type Auth = ReturnType<typeof useAuth>;

function signOutLabel(leaving: boolean, failed: boolean): string {
  if (leaving) return "Signing out…";
  return failed ? "Try again" : "Sign out";
}

/** Who is signed in, and the way out. Signing in is offered in the page area. */
function SidebarFooter({ auth }: { auth: Auth }) {
  const { status, user, logout, signOutError } = auth;
  // `runs` keys the message: a new element for each try, so a second failure
  // is announced again.
  const { busy: leaving, runs: tries, run: signOut } = useBusy(logout);
  if (status === "unauthenticated") {
    return <div className="r4-sidebar-footer r4-user">Signed out</div>;
  }
  return (
    <div className="r4-sidebar-footer">
      <div className="r4-user">
        {user && <span className="r4-user-dot" aria-hidden="true" />}
        <span className="r4-user-name">{user ? user.name : "Sign-in state unknown"}</span>
      </div>
      {signOutError && (
        <p key={tries} role="alert" className="r4-field-error r4-signout-error">
          {signOutError}
        </p>
      )}
      <button type="button" className="r4-signout" aria-disabled={leaving || undefined} onClick={() => void signOut()}>
        {signOutLabel(leaving, signOutError !== null)}
      </button>
    </div>
  );
}

function Sidebar({ auth, open, onNavigate }: { auth: Auth; open: boolean; onNavigate: () => void }) {
  const { pathname } = useLocation();
  // The open drawer lies over the page: focus that leaves it closes it, so
  // no focused control is hidden under it.
  const closeWhenLeft = (event: FocusEvent<HTMLElement>) => {
    const next = event.relatedTarget;
    if (next instanceof Node && !event.currentTarget.contains(next)) onNavigate();
  };
  // An ended session keeps the page with what was typed on it: another page
  // would take its place, so the pages wait until the person is signed in.
  const held = auth.ended;
  const choose = (event: MouseEvent<HTMLAnchorElement>) => {
    if (held) event.preventDefault();
    else onNavigate();
  };
  return (
    <nav id={SIDEBAR_ID} className="r4-sidebar" data-open={open} aria-label="Pages" onBlur={closeWhenLeft}>
      <div className="r4-brand">
        <span className="r4-brand-icon" aria-hidden="true">◆</span>
        <span className="r4-brand-text">R4</span>
      </div>
      <ul className="r4-nav-list">
        {navItems(DEMO_MODE).map((item) => (
          <li key={item.path}>
            <Link
              to={item.path}
              className="r4-nav-item"
              aria-current={isCurrent(item, pathname) ? "page" : undefined}
              aria-disabled={held || undefined}
              onClick={choose}
            >
              {item.label}
            </Link>
          </li>
        ))}
      </ul>
      <SidebarFooter auth={auth} />
    </nav>
  );
}

/** Narrow screens only (index.css): the button that opens the pages. */
function TopBar({ open, onToggle, button }: { open: boolean; onToggle: () => void; button: RefObject<HTMLButtonElement | null> }) {
  return (
    <div className="r4-topbar">
      <button
        ref={button}
        type="button"
        className="r4-menu-button"
        aria-expanded={open}
        aria-controls={SIDEBAR_ID}
        onClick={onToggle}
      >
        <span aria-hidden="true">☰ </span>Menu
      </button>
      <span className="r4-brand-text">R4</span>
    </div>
  );
}

/** The pages as a drawer on a narrow screen: Escape closes it and focus
 * returns to the Menu button; opening moves focus to the first page. */
function useDrawer() {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!open) return;
    document.querySelector<HTMLElement>(`#${SIDEBAR_ID} a`)?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(false);
      button.current?.focus();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);

  const close = useCallback(() => setOpen(false), []);
  return { open, button, toggle: () => setOpen((was) => !was), close };
}

/**
 * When the page is drawn again from nothing (keptPage.ts). Once the person is
 * known again, the page's refused requests are asked again, unless something
 * was typed on it: then the page stays as it is, with the text, and `back`
 * says so above it until the person goes on (types, presses, changes page).
 */
function usePage(auth: Auth, pathname: string) {
  const [drawn, setDrawn] = useState(0);
  const [back, setBack] = useState(false);
  const typed = useRef(false);
  const before = useRef({ status: auth.status, person: auth.user?.id, ended: auth.ended });
  const { status, ended } = auth;
  const person = auth.user?.id;

  useEffect(() => {
    typed.current = false;
    setBack(false);
  }, [pathname, drawn]);
  useEffect(() => {
    const was = before.current;
    const known = status === "authenticated";
    before.current = { status, person: known ? person : was.person, ended };
    if (!known) return;
    const step = pageStep(was, person, typed.current);
    // Another person may have signed in: the redrawn page asks whose projects.
    if (step === "redraw") {
      forgetProjects();
      setDrawn((times) => times + 1);
    }
    setBack(step === "kept");
  }, [status, person, ended]);

  const noteTyping = (event: FormEvent<HTMLElement>) => {
    if ((event.target as HTMLElement).id !== "project-selector") typed.current = true;
    setBack(false);
  };
  return { drawn, back, noteTyping, goOn: () => setBack(false) };
}

export function Layout({ children }: { children: ReactNode }) {
  const auth = useAuth();
  const location = useLocation();
  const here = useHref({ pathname: location.pathname, search: location.search });
  const drawer = useDrawer();
  const page = usePage(auth, location.pathname);
  useFocusOnChosenPage(location.pathname);
  const signedOut = auth.status === "unauthenticated";
  const { close } = drawer;
  // Signed out from inside the drawer: it must not lie over what says so.
  useEffect(() => {
    if (signedOut) close();
  }, [signedOut, close]);

  return (
    <div className="r4-layout">
      <SkipLink />
      <TopBar open={drawer.open} onToggle={drawer.toggle} button={drawer.button} />
      <div className="r4-backdrop" data-open={drawer.open} onClick={drawer.close} />
      <Sidebar auth={auth} open={drawer.open} onNavigate={drawer.close} />
      <div id={CONTENT_ID} className="r4-content" tabIndex={-1}>
        {auth.status === "unconfirmed" && <Unreachable onRetry={auth.refresh} />}
        {signedOut && <SignedOut ended={auth.ended} here={here} onReturn={auth.recheck} />}
        {page.back && <SignedInAgain />}
        {/* An ended session keeps the page, out of sight, with what was typed on
            it, until the edge says the person is signed in again. */}
        {(!signedOut || auth.ended) && (
          <div key={page.drawn} hidden={signedOut || auth.ended} onInput={page.noteTyping} onClick={page.goOn}>
            {children}
          </div>
        )}
      </div>
    </div>
  );
}
