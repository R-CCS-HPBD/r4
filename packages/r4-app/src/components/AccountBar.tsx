/** Account and project context. Project selection is a browser-only context
 * change; the server still validates X-Project-ID on every resource call.
 *
 * Once the sign-in ended (`signInEnded`: the expiry passed, or the server
 * answered 401; UX review 2026-12-30, web-next-rubric-02 and -03) the bar
 * says so instead of a time left, with the Sign in control:
 *
 *   <span class="r4-app-expiry r4-expired">sign-in ended</span>
 *   <button type="button" class="r4-app-signin" onClick={onSignIn}>Sign in</button>
 *   <p class="r4-app-auth-ended" role="alert">{signInEndedNotice(keepsPage)}</p>   a line of its own under the bar's row
 *
 * `signInEnded`, when given, decides alone: a passed expiry is not the end
 * once the server accepted a command after it (the user signed in again in
 * another tab); the stale "expired" label is then not shown either.
 *
 * What the bar says is in the user's words (UX review 2026-12-30,
 * web-next-persona-15): the project has the visible label "Project", the
 * time left says what ends ("Signed in · 7 h left"), and the button of the
 * drawer reads "Menu".
 *
 * `compact` (the narrow layout, web-next-persona-27): the bar is one row.
 * The user's name, the access phrase, the time left and Sign out are in
 * one menu under the name (a `<details>`: Enter or a tap opens it, Escape
 * or leaving it closes it), so none of them is cut or out of reach:
 *
 *   <details class="r4-app-account">
 *     <summary class="r4-app-account-name" aria-label="Account: {user}">…</summary>
 *     <div class="r4-app-account-menu" tabindex="-1">user, access phrase, time left, Sign out</div>
 *   </details>
 *
 * The menu can hold the focus (never by Tab), so a press on its text keeps
 * the focus inside and the menu open: the full name can be selected and
 * copied, and a browser that does not focus a button on a press still
 * delivers the press on Sign out.
 *
 * The wide bar is one row as well (`data-ended="false"`, app.css): the
 * user's name is cut with an ellipsis before anything wraps, and the
 * access phrase is left out where the row is short. Only the end of the
 * sign-in adds a line, for its notice.
 *
 * The end of the sign-in and its Sign in control are never in the menu.
 *
 * The bar's first control is the skip link (when `onSkip` is given):
 *
 *   <a class="r4-app-skip" href="#r4-app-main" onClick={onSkip}>{skipLabel}</a>
 */

import { type FocusEvent, type KeyboardEvent, type ReactElement, type ReactNode, useId, useRef } from "react";

import { expiryLabel, membershipNotice, projectSwitch, userLabel } from "../lib/auth";
import { signInEndedNotice } from "../lib/outcome";
import type { AuthSession } from "../types";

export interface AccountBarProps {
  session: AuthSession;
  /** The clock (epoch ms) for the expiry label. */
  now: number;
  /** The Workspace drawer is open (narrow screens). */
  drawerOpen: boolean;
  onMenu: () => void;
  onLogout: () => void;
  onProject: (project: string) => void;
  /** The sign-in ended: nothing can be sent until the user signs in again.
   * Absent: decided by the expiry alone. */
  signInEnded?: boolean;
  /** Sign in opens in a new tab and this page stays (something typed is
   * unsent). */
  keepsPage?: boolean;
  /** Go to the sign-in page. Absent: no Sign in control. */
  onSignIn?: () => void;
  /** The narrow layout: one row, the account's facts in a menu. */
  compact?: boolean;
  /** The skip link's words (`Skip to conversation`). */
  skipLabel?: string;
  /** Move the focus to the content. Absent: no skip link. */
  onSkip?: () => void;
}

/** The first control of the page: one key from the top to the content
 * (web-next-rubric-36). Drawn only while it has the focus (app.css). */
function SkipLink({ label, onSkip }: { label?: string; onSkip?: () => void }): ReactElement | null {
  if (onSkip === undefined) return null;
  return (
    <a
      className="r4-app-skip"
      href="#r4-app-main"
      onClick={(event) => {
        event.preventDefault();
        onSkip();
      }}
    >
      {label ?? "Skip to content"}
    </a>
  );
}

function Expiry({ label, ended }: { label: string; ended: boolean }): ReactElement | null {
  if (ended) return <span className="r4-app-expiry r4-expired">sign-in ended</span>;
  if (label === "" || label === "expired") return null;
  return <span className="r4-app-expiry">{label}</span>;
}

function SignIn({ ended, onSignIn }: { ended: boolean; onSignIn?: () => void }): ReactElement | null {
  if (!ended || onSignIn === undefined) return null;
  return (
    <button type="button" className="r4-app-signin" onClick={onSignIn}>
      Sign in
    </button>
  );
}

function EndedNotice({ ended, keepsPage }: { ended: boolean; keepsPage: boolean }): ReactElement | null {
  if (!ended) return null;
  return (
    <p className="r4-app-auth-ended" role="alert">
      {signInEndedNotice(keepsPage)}
    </p>
  );
}

function Logout({ local, onLogout }: { local: boolean; onLogout: () => void }): ReactElement | null {
  if (local) return null;
  return (
    <button type="button" className="r4-app-logout" onClick={onLogout}>
      Sign out
    </button>
  );
}

function ProjectOptions({ session }: { session: AuthSession }): ReactElement {
  const currentListed = session.memberships.includes(session.project);
  return (
    <>
      {!currentListed ? <option value={session.project} disabled>{session.project || "no project"}</option> : null}
      {session.memberships.map((project) => <option key={project} value={project}>{project}</option>)}
    </>
  );
}

function Membership({ session }: { session: AuthSession }): ReactElement | null {
  const notice = membershipNotice(session);
  if (notice === null) return null;
  return <span className="r4-app-membership" title={notice.title}>{notice.label}</span>;
}

function Project({ session, onProject }: { session: AuthSession; onProject: (project: string) => void }): ReactElement {
  const sw = projectSwitch(session);
  const id = useId();
  if (!sw.enabled) {
    return (
      <>
        <span className="r4-app-project-label">Project</span>
        <span className="r4-app-project" data-enabled="false" title={sw.reason} aria-disabled="true">
          {session.project || "no project"}
        </span>
      </>
    );
  }
  return (
    <>
      <label className="r4-app-project-label" htmlFor={id}>Project</label>
      <select
        id={id}
        className="r4-app-project"
        data-enabled="true"
        title={membershipNotice(session)?.title}
        value={session.project}
        onChange={(event) => onProject(event.target.value)}
      >
        <ProjectOptions session={session} />
      </select>
    </>
  );
}

/** The account's facts under the user's name (the narrow layout). */
function AccountMenu({ name, children }: { name: string; children: ReactNode }): ReactElement {
  const details = useRef<HTMLDetailsElement>(null);
  const close = (): void => {
    if (details.current !== null) details.current.open = false;
  };
  function onKeyDown(event: KeyboardEvent<HTMLDetailsElement>): void {
    if (event.key !== "Escape" || details.current?.open !== true) return;
    event.preventDefault();
    event.stopPropagation();
    close();
    details.current.querySelector("summary")?.focus();
  }
  function onBlur(event: FocusEvent<HTMLDetailsElement>): void {
    if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
    close();
  }
  return (
    <details className="r4-app-account" ref={details} onKeyDown={onKeyDown} onBlur={onBlur}>
      <summary className="r4-app-account-name" aria-label={`Account: ${name}`}>
        <span className="r4-app-account-text">{name}</span>
      </summary>
      <div className="r4-app-account-menu" tabIndex={-1}>{children}</div>
    </details>
  );
}

interface AccountProps {
  session: AuthSession;
  compact: boolean;
  /** The time left; "" when the bar says the sign-in ended instead. */
  label: string;
  onLogout: () => void;
}

/** The user, the time left and Sign out: in the row, or (compact) in the
 * menu under the user's name together with the access phrase. */
function Account({ session, compact, label, onLogout }: AccountProps): ReactElement {
  const name = userLabel(session);
  const user = <span className="r4-app-user">{name}</span>;
  const expiry = <Expiry label={label} ended={false} />;
  const logout = <Logout local={session.local} onLogout={onLogout} />;
  if (!compact) {
    return (
      <>
        {user}
        {expiry}
        {logout}
      </>
    );
  }
  return (
    <AccountMenu name={name}>
      {user}
      <Membership session={session} />
      {expiry}
      {logout}
    </AccountMenu>
  );
}

export function AccountBar(props: AccountBarProps): ReactElement {
  const { session, now, drawerOpen, onMenu, onLogout, onProject } = props;
  const label = expiryLabel(session, now);
  const ended = props.signInEnded ?? label === "expired";
  const compact = props.compact === true;
  return (
    <header className="r4-app-bar" data-compact={String(compact)} data-ended={String(ended)}>
      <SkipLink label={props.skipLabel} onSkip={props.onSkip} />
      <button type="button" className="r4-app-menu" aria-expanded={drawerOpen ? "true" : "false"} onClick={onMenu}>
        <span aria-hidden="true">☰ </span>Menu
      </button>
      <span className="r4-app-brand">R4<span className="r4-app-brand-rest"> Workspace</span></span>
      <Project session={session} onProject={onProject} />
      {compact ? null : <Membership session={session} />}
      <span className="r4-app-spacer"></span>
      <Account session={session} compact={compact} label={ended ? "" : label} onLogout={onLogout} />
      <Expiry label="" ended={ended} />
      <SignIn ended={ended} onSignIn={props.onSignIn} />
      <EndedNotice ended={ended} keepsPage={props.keepsPage === true} />
    </header>
  );
}
