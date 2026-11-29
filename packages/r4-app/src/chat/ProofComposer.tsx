import { ComposerPrimitive } from "@assistant-ui/react";
import type { ReactElement } from "react";

export function ProofComposer({ lastCommand }: Readonly<{ lastCommand: string }>): ReactElement {
  return (
    <div className="rw1-composer-wrap">
      <div className="rw1-composer-meta">
        <button type="button">fixture-model <span aria-hidden>⌄</span></button>
        <span>chat</span>
        <span>web access: off</span>
      </div>
      <ComposerPrimitive.Root className="rw1-composer">
        <ComposerPrimitive.Input aria-label="Message the contract fixture" placeholder="Ask R4 about this research…" rows={2} />
        <div className="rw1-composer-actions">
          <span>No backend call in this proof</span>
          <ComposerPrimitive.Send className="rw1-primary">Send</ComposerPrimitive.Send>
        </div>
      </ComposerPrimitive.Root>
      <output className="rw1-command-log" role="status">{lastCommand}</output>
    </div>
  );
}
