/**
 * What the console says about the login in the page area: signed out, session
 * ended, or the server could not be asked.
 */

import { useEffect, useRef } from "react";
import { useHref } from "react-router-dom";
import { loginHref } from "../auth/session";
import { useBusy } from "./useBusy";

/** Where signing in again, in a new tab, comes back to (views/NotFound SignedIn). */
export const SIGNED_IN_PATH = "/signed-in";

/** Ask again when the person comes back to this tab, from the tab they signed in. */
function useAskOnReturn(active: boolean, ask: () => void) {
  useEffect(() => {
    if (!active) return;
    const onReturn = () => {
      if (document.visibilityState === "visible") ask();
    };
    window.addEventListener("focus", onReturn);
    document.addEventListener("visibilitychange", onReturn);
    return () => {
      window.removeEventListener("focus", onReturn);
      document.removeEventListener("visibilitychange", onReturn);
    };
  }, [active, ask]);
}

/**
 * Shown instead of the page. A visitor sees nothing of a project. A person
 * whose session ended keeps the page, hidden under this (Layout), so signing
 * in happens in a new tab and nothing typed here is lost.
 */
export function SignedOut({ ended, here, onReturn }: { ended: boolean; here: string; onReturn: () => void }) {
  const heading = useRef<HTMLHeadingElement | null>(null);
  const signedIn = useHref(SIGNED_IN_PATH);
  // The page the person was on is gone from view: say why where they read.
  useEffect(() => heading.current?.focus(), [ended]);
  useAskOnReturn(ended, onReturn);
  return (
    <main className="r4-signedout">
      <h1 ref={heading} tabIndex={-1}>{ended ? "Your session has ended" : "You are signed out"}</h1>
      {ended ? (
        <p>
          Sign in again, then come back to this tab: this page and what you typed are kept. Signing in opens in a new
          tab. The other pages open again once you are signed in.
        </p>
      ) : (
        <p>Signing in shows the jobs, workflows and sessions of your projects.</p>
      )}
      <a className="r4-primary" href={loginHref(ended ? signedIn : here)} target={ended ? "_blank" : undefined}>
        Sign in
      </a>
    </main>
  );
}

/** Shown above the page while the edge does not say who is signed in. */
export function Unreachable({ onRetry }: { onRetry: () => Promise<void> }) {
  // Still shown after an answer: the server did not answer that time either.
  const { busy, runs, run } = useBusy(onRetry);
  return (
    <div role="alert" className="r4-notice">
      <span>Cannot reach the server, so your sign-in state is unknown.</span>
      {runs > 0 && !busy && <span key={runs}>Asked again: still no answer.</span>}
      <button type="button" className="r4-action" aria-disabled={busy || undefined} onClick={() => void run()}>
        {busy ? "Checking…" : "Retry"}
      </button>
    </div>
  );
}

/**
 * Above a page that was kept under "Your session has ended", once the person
 * is signed in again. The page still shows what its refused request said, so
 * this says what to do about it. Focus comes here: the heading that had it is
 * gone, and the line is read out.
 */
export function SignedInAgain() {
  const line = useRef<HTMLParagraphElement | null>(null);
  useEffect(() => line.current?.focus(), []);
  return (
    <p ref={line} role="status" tabIndex={-1} className="r4-notice r4-notice-back">
      You are signed in again. What you typed is kept. A request this page made while you were signed out was refused
      and was not sent again: press its button again.
    </p>
  );
}

/** In a demo build, above each page whose figures are examples. */
export function DemoNotice() {
  return (
    <div role="note" className="r4-notice r4-notice-demo">
      Demo data: the figures on this page are examples, not your project.
    </div>
  );
}
