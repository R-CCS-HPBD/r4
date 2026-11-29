import { useCallback, useEffect, useRef, useState } from "react";

export type WorkflowMutationOutcome<T> =
  | { current: false }
  | { current: true; ok: true; value: T }
  | { current: true; ok: false; error: unknown };

/** UI-flight sequencing only: it never retries or repeats an owner mutation. */
export function useWorkflowMutation() {
  const ticket = useRef(0);
  const [pending, setPending] = useState<string | null>(null);
  useEffect(
    () => () => {
      ticket.current += 1;
    },
    [],
  );

  const run = useCallback(async <T,>(name: string, operation: () => Promise<T>): Promise<WorkflowMutationOutcome<T>> => {
    const ownTicket = ++ticket.current;
    setPending(name);
    try {
      const value = await operation();
      return ownTicket === ticket.current ? { current: true, ok: true, value } : { current: false };
    } catch (error) {
      return ownTicket === ticket.current ? { current: true, ok: false, error } : { current: false };
    } finally {
      if (ownTicket === ticket.current) setPending(null);
    }
  }, []);

  return { pending, run };
}
