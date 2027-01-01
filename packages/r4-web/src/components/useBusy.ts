import { useRef, useState } from "react";

/**
 * One run at a time of a button's request to the server. While it runs the
 * button is marked `aria-disabled`, not `disabled`: a disabled button loses
 * keyboard focus, and the person would have to tab back to it for each try.
 */
export function useBusy(action: () => Promise<void>) {
  const running = useRef(false);
  const [busy, setBusy] = useState(false);
  const [runs, setRuns] = useState(0);
  const run = async () => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    try {
      await action();
    } finally {
      running.current = false;
      setBusy(false);
      setRuns((count) => count + 1);
    }
  };
  return { busy, runs, run };
}
