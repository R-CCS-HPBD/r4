/**
 * The notice of a command that did not go through (lib/outcome.ts; UX
 * review 2026-12-30, web-next-rubric-01, -02, -18): one sentence, the
 * control for the next step, and the server's own words as a secondary
 * detail. Shown above the composer and in the Activity panel.
 *
 *   <div class="r4-app-alert" role="alert" data-next={notice.next}>
 *     <p class="r4-app-alert-text">{notice.sentence}</p>
 *     <p class="r4-app-alert-unsent">Not sent: {notice.text}</p>      only while the unsent message is not
 *                                                                     back in the composer
 *     <div class="r4-app-alert-actions">
 *       <button class="r4-app-alert-retry">Retry</button>             next is "retry"
 *       <button class="r4-app-alert-signin">Sign in</button>          next is "signin"
 *       <button class="r4-app-alert-putback">Put back in the message box</button>
 *                                                                     while the unsent message is not back
 *       <button class="r4-app-alert-dismiss">Dismiss</button>         not while the notice alone holds the
 *                                                                     unsent message (nothing typed is lost)
 *     </div>
 *     <details class="r4-app-alert-detail"><summary>Details</summary>{notice.detail}</details>
 *   </div>
 */

import type { ReactElement } from "react";

import type { SendNotice } from "../lib/outcome";

export interface SendAlertProps {
  notice: SendNotice | undefined;
  onRetry: (notice: SendNotice) => void;
  onSignIn: () => void;
  onDismiss: (notice: SendNotice) => void;
  /** Absent where there is no composer (the Activity panel). */
  onPutBack?: (notice: SendNotice) => void;
}

function NextStep(props: { notice: SendNotice; onRetry: (notice: SendNotice) => void; onSignIn: () => void }): ReactElement | null {
  const { notice } = props;
  if (notice.next === "retry") {
    return (
      <button type="button" className="r4-app-alert-retry" onClick={() => props.onRetry(notice)}>
        Retry
      </button>
    );
  }
  if (notice.next !== "signin") return null;
  return (
    <button type="button" className="r4-app-alert-signin" onClick={props.onSignIn}>
      Sign in
    </button>
  );
}

function Unsent({ text }: { text: string | undefined }): ReactElement | null {
  if (text === undefined) return null;
  return <p className="r4-app-alert-unsent">Not sent: {text}</p>;
}

export function SendAlert(props: SendAlertProps): ReactElement | null {
  const { notice, onPutBack } = props;
  if (notice === undefined) return null;
  const held = notice.text !== undefined && notice.restored !== true ? notice.text : undefined;
  return (
    <div className="r4-app-alert" role="alert" data-next={notice.next}>
      <p className="r4-app-alert-text">{notice.sentence}</p>
      <Unsent text={held} />
      <div className="r4-app-alert-actions">
        <NextStep notice={notice} onRetry={props.onRetry} onSignIn={props.onSignIn} />
        {held !== undefined && onPutBack !== undefined ? (
          <button type="button" className="r4-app-alert-putback" onClick={() => onPutBack(notice)}>
            Put back in the message box
          </button>
        ) : null}
        {held === undefined ? (
          <button type="button" className="r4-app-alert-dismiss" onClick={() => props.onDismiss(notice)}>
            Dismiss
          </button>
        ) : null}
      </div>
      <details className="r4-app-alert-detail">
        <summary>Details</summary>
        {notice.detail}
      </details>
    </div>
  );
}
