import type { AppendMessage, ThreadMessageLike } from "@assistant-ui/react";

import type { SessionView, Turn } from "../ui";

export type ThreadPart = Exclude<ThreadMessageLike["content"], string>[number];

export interface R4ExternalStoreOptions {
  messages: readonly ThreadMessageLike[];
  onNew: (message: AppendMessage) => Promise<void>;
  onCancel?: () => Promise<void>;
  onRefetchThread?: () => Promise<void>;
  canResume: false;
  unstable_enableToolInvocations: false;
  convertMessage: (message: ThreadMessageLike, index: number) => ThreadMessageLike;
}

type R4Block = Turn["blocks"][number];

const TOOL_PENDING = new Set(["running", "waiting"]);
const TOOL_ERROR = new Set(["failed", "blocked", "stopped"]);

function toolResult(block: R4Block): string | undefined {
  return TOOL_PENDING.has(block.state) ? undefined : (block.body ?? block.summary);
}

function toolPart(block: R4Block): ThreadPart {
  return {
    type: "tool-call",
    toolCallId: block.id,
    toolName: block.tool?.name ?? "tool",
    argsText: block.tool?.primaryArg ?? block.summary,
    result: toolResult(block),
    isError: TOOL_ERROR.has(block.state),
  };
}

const PART_BUILDERS: Readonly<Record<string, (block: R4Block) => ThreadPart>> = {
  thinking: (block) => ({ type: "reasoning", id: block.id, text: block.body ?? block.summary }),
  text: (block) => ({ type: "text", id: block.id, text: block.body ?? block.summary }),
  tool: toolPart,
};

function blockToPart(block: R4Block): ThreadPart {
  const build = PART_BUILDERS[block.kind] ?? ((row: R4Block) => ({ type: "data-r4-block", id: row.id, data: row }));
  return build(block);
}

function statusOf(turn: Turn): ThreadMessageLike["status"] {
  if (turn.status === "running") return { type: "running" };
  if (turn.status === "stopped") return { type: "incomplete", reason: "cancelled" };
  if (turn.status === "failed") return { type: "incomplete", reason: "error" };
  return { type: "complete", reason: "stop" };
}

function assistantMessage(turn: Turn): ThreadMessageLike {
  return {
    id: `${turn.sessionId}:${turn.id}:assistant`,
    role: "assistant",
    content: turn.blocks.map(blockToPart),
    status: statusOf(turn),
    createdAt: new Date(turn.startedAt),
    metadata: {
      custom: {
        r4SessionId: turn.sessionId,
        r4TurnId: turn.id,
        ...(turn.taskId === undefined ? {} : { r4TaskId: turn.taskId }),
      },
    },
  };
}

function userMessage(turn: Turn): ThreadMessageLike {
  return {
    id: `${turn.sessionId}:${turn.id}:user`,
    role: "user",
    content: turn.user,
    createdAt: new Date(turn.startedAt),
    metadata: {
      custom: {
        r4SessionId: turn.sessionId,
        r4TurnId: turn.id,
        ...(turn.attachments === undefined ? {} : { r4Attachments: turn.attachments }),
      },
    },
  };
}

/** Project the journal's user + work pair without making React the authority. */
export function turnToThreadMessages(turn: Turn): ThreadMessageLike[] {
  return turn.user.length === 0 ? [assistantMessage(turn)] : [userMessage(turn), assistantMessage(turn)];
}

function orderedMessages(view: SessionView, taskId?: string): ThreadMessageLike[] {
  return [...new Set(view.turns.order)]
    .map((id) => view.turns.byId[id])
    .filter((turn): turn is Turn => turn !== undefined && turn.sessionId === view.session.id && turn.taskId === taskId)
    .sort((left, right) => left.seq - right.seq)
    .flatMap(turnToThreadMessages);
}

/** Parent thread only: a child Task keeps its own thread, not a flat transcript. */
export function sessionToThreadMessages(view: SessionView): ThreadMessageLike[] {
  return orderedMessages(view);
}

/** One selected Task's turns in journal sequence, using the same block grammar. */
export function taskToThreadMessages(view: SessionView, taskId: string): ThreadMessageLike[] {
  return orderedMessages(view, taskId);
}

/**
 * ExternalStore gets only R4-approved capabilities. In particular, no
 * setMessages/onEdit/onReload/onAddToolResult/history persistence is invented.
 */
export function createR4ExternalStoreOptions(input: {
  messages: readonly ThreadMessageLike[];
  onNew: (message: AppendMessage) => Promise<void>;
  onCancel?: () => Promise<void>;
  onRefetchThread?: () => Promise<void>;
}): R4ExternalStoreOptions {
  return {
    messages: input.messages,
    onNew: input.onNew,
    ...(input.onCancel === undefined ? {} : { onCancel: input.onCancel }),
    ...(input.onRefetchThread === undefined ? {} : { onRefetchThread: input.onRefetchThread }),
    canResume: false,
    unstable_enableToolInvocations: false,
    convertMessage: (message) => message,
  };
}
