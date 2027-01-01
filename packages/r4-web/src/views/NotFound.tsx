/** Pages the console cannot show: an unknown address, or one not built yet. */

import { Link, useHref, useLocation } from "react-router-dom";
import { Shell } from "../components/Shell";
import { DEMO_MODE } from "../demo-mode";
import { firstPage } from "../components/nav";

function BackLink() {
  const first = firstPage(DEMO_MODE);
  return (
    <p>
      <Link to={first.path} className="r4-action">
        Go to {first.label}
      </Link>
    </p>
  );
}

export function NotFound() {
  const { pathname } = useLocation();
  // The address as the browser shows it: the console lives under /app/.
  const address = useHref({ pathname });
  return (
    <Shell title="Page not found">
      <div className="r4-message">
        <p>
          There is no page at <code>{address}</code>.
        </p>
        <BackLink />
      </div>
    </Shell>
  );
}

/**
 * Where "Sign in" of an ended session comes back to, in its new tab: the page
 * the person was working on is kept in the tab they left.
 */
export function SignedIn() {
  return (
    <Shell title="Signed in">
      <div className="r4-message">
        <p>
          You are signed in. Go back to the tab you were working in: its page and what you typed there are kept. You
          can close this tab.
        </p>
        <BackLink />
      </div>
    </Shell>
  );
}

/** A page that exists by name and has nothing to show in this console yet. */
export function NotAvailable({ page }: { page: string }) {
  return (
    <Shell title={page}>
      <div className="r4-message">
        <p>{page} is not available yet.</p>
        <BackLink />
      </div>
    </Shell>
  );
}
