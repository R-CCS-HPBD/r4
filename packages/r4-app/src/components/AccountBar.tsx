/** Account and project context. Project selection is a browser-only context
 * change; the server still validates X-Project-ID on every resource call. */

import type { ReactElement } from "react";

import { expiryLabel, membershipNotice, projectSwitch, userLabel } from "../lib/auth";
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
}

function Expiry({ label }: { label: string }): ReactElement | null {
  if (label === "") return null;
  const className = label === "expired" ? "r4-app-expiry r4-expired" : "r4-app-expiry";
  return <span className={className}>{label}</span>;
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

function Project({ session, onProject }: { session: AuthSession; onProject: (project: string) => void }): ReactElement {
  const sw = projectSwitch(session);
  const notice = membershipNotice(session);
  return (
    <>
      {sw.enabled ? (
        <select
          className="r4-app-project"
          data-enabled="true"
          aria-label="Project"
          title={notice?.title}
          value={session.project}
          onChange={(event) => onProject(event.target.value)}
        >
          <ProjectOptions session={session} />
        </select>
      ) : (
        <span
          className="r4-app-project"
          data-enabled="false"
          title={sw.reason}
          aria-disabled="true"
        >
          {session.project || "no project"}
        </span>
      )}
      {notice === null ? null : <span className="r4-app-membership" title={notice.title}>{notice.label}</span>}
    </>
  );
}

export function AccountBar(props: AccountBarProps): ReactElement {
  const { session, now, drawerOpen, onMenu, onLogout, onProject } = props;
  const label = expiryLabel(session, now);
  return (
    <header className="r4-app-bar">
      <button
        type="button"
        className="r4-app-menu"
        aria-label="Workspace"
        aria-expanded={drawerOpen ? "true" : "false"}
        onClick={onMenu}
      >
        ☰
      </button>
      <span className="r4-app-brand">R4 Workspace</span>
      <Project session={session} onProject={onProject} />
      <span className="r4-app-spacer"></span>
      <span className="r4-app-user">{userLabel(session)}</span>
      <Expiry label={label} />
      <Logout local={session.local} onLogout={onLogout} />
    </header>
  );
}
