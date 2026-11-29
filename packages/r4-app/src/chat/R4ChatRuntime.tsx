import { AssistantRuntimeProvider, useExternalStoreRuntime } from "@assistant-ui/react";
import React, { useMemo, type ReactNode } from "react";

import { createR4ExternalStoreOptions, type R4ExternalStoreOptions } from "./projection";

export interface R4ChatRuntimeProps extends Readonly<Omit<R4ExternalStoreOptions, "convertMessage" | "canResume" | "unstable_enableToolInvocations">> {
  children: ReactNode;
}

/** Keep the R4 store authoritative while assistant-ui owns only presentation. */
export function R4ChatRuntime({ children, messages, onNew, onCancel, onRefetchThread }: R4ChatRuntimeProps): React.ReactElement {
  const options = useMemo(
    () => createR4ExternalStoreOptions({ messages, onNew, ...(onCancel === undefined ? {} : { onCancel }), ...(onRefetchThread === undefined ? {} : { onRefetchThread }) }),
    [messages, onNew, onCancel, onRefetchThread],
  );
  const runtime = useExternalStoreRuntime(options);
  return <AssistantRuntimeProvider runtime={runtime}>{children}</AssistantRuntimeProvider>;
}
