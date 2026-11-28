/**
 * The bar at the top of the app: the drawer button, the project (read-only
 * in the MVP; the switcher is lane UX-W6), who is signed in, the expiry and
 * Sign out. Task ux-w2-02 (with lib/auth.ts).
 *
 * DOM, exactly (class names are the test's selectors):
 *
 *   <header class="r4-app-bar">
 *     <button type="button" class="r4-app-menu" aria-label="Sessions"
 *             aria-expanded={drawerOpen ? "true" : "false"} onClick={onMenu}>☰</button>
 *     <span class="r4-app-brand">R4</span>
 *     <span class="r4-app-project" data-enabled={sw.enabled ? "true" : "false"}
 *           title={sw.reason}                       only when sw.reason is set
 *           aria-disabled="true"                    only when sw.enabled is false
 *     >{session.project || "no project"}</span>
 *     <span class="r4-app-spacer"></span>
 *     <span class="r4-app-user">{userLabel(session)}</span>
 *     <span class="r4-app-expiry[ r4-expired]">{label}</span>
 *                                                   only when label is not "";
 *                                                   ` r4-expired` when label is "expired"
 *     <button type="button" class="r4-app-logout" onClick={onLogout}>Sign out</button>
 *                                                   not rendered when session.local
 *   </header>
 *
 * `sw` is `projectSwitch(session)`, `label` is `expiryLabel(session, now)`.
 */

import type { ReactElement } from "react";

import { expiryLabel, projectSwitch, userLabel } from "../lib/auth";
import type { AuthSession } from "../types";

export interface AccountBarProps {
  session: AuthSession;
  /** The clock (epoch ms) for the expiry label. */
  now: number;
  /** The session drawer is open (narrow screens). */
  drawerOpen: boolean;
  onMenu: () => void;
  onLogout: () => void;
}

interface ExpiryProps {
  label: string;
}

function Expiry({ label }: ExpiryProps): ReactElement | null {
  if (label === "") return null;
  const className = label === "expired" ? "r4-app-expiry r4-expired" : "r4-app-expiry";
  return <span className={className}>{label}</span>;
}

interface LogoutProps {
  local: boolean;
  onLogout: () => void;
}

function Logout({ local, onLogout }: LogoutProps): ReactElement | null {
  if (local) return null;
  return (
    <button type="button" className="r4-app-logout" onClick={onLogout}>
      Sign out
    </button>
  );
}

export function AccountBar(props: AccountBarProps): ReactElement {
  const { session, now, drawerOpen, onMenu, onLogout } = props;
  const sw = projectSwitch(session);
  const label = expiryLabel(session, now);
  return (
    <header className="r4-app-bar">
      <button
        type="button"
        className="r4-app-menu"
        aria-label="Sessions"
        aria-expanded={drawerOpen ? "true" : "false"}
        onClick={onMenu}
      >
        ☰
      </button>
      <span className="r4-app-brand">R4</span>
      <span
        className="r4-app-project"
        data-enabled={sw.enabled ? "true" : "false"}
        title={sw.reason}
        aria-disabled={sw.enabled ? undefined : "true"}
      >
        {session.project || "no project"}
      </span>
      <span className="r4-app-spacer"></span>
      <span className="r4-app-user">{userLabel(session)}</span>
      <Expiry label={label} />
      <Logout local={session.local} onLogout={onLogout} />
    </header>
  );
}
