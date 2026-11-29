import {
  type DataMessagePartProps,
  type ReasoningMessagePartComponent,
  type TextMessagePartComponent,
  type ToolCallMessagePartComponent,
} from "@assistant-ui/react";
import { MarkdownTextPrimitive } from "@assistant-ui/react-markdown";
import remarkGfm from "remark-gfm";
import type { ReactElement } from "react";

import type { Block } from "../ui";

const MARKDOWN_PLUGINS = [remarkGfm];

export const ProofMarkdown: TextMessagePartComponent = () => <MarkdownTextPrimitive remarkPlugins={MARKDOWN_PLUGINS} />;

export const ProofReasoning: ReasoningMessagePartComponent = ({ text }) => (
  <details className="rw1-reasoning">
    <summary>Reasoning <span>inspect the recorded thought</span></summary>
    <p>{text}</p>
  </details>
);

export const ProofTool: ToolCallMessagePartComponent = ({ toolName, argsText, result, isError }) => {
  const failed = isError === true;
  return (
    <details className="rw1-tool" data-state={failed ? "failed" : result === undefined ? "running" : "done"} open={failed}>
      <summary>
        <span className="rw1-state-mark" aria-hidden>{failed ? "×" : result === undefined ? "●" : "✓"}</span>
        <span className="rw1-tool-name">{toolName}</span>
        <code>{argsText}</code>
        <span className="rw1-tool-state">{failed ? "needs attention" : result === undefined ? "running" : "done"}</span>
      </summary>
      {result === undefined ? <p>Waiting for the authoritative tool result.</p> : <pre>{String(result)}</pre>}
    </details>
  );
};

interface ProofBlockProps extends Pick<DataMessagePartProps<Block>, "data"> {
  onInspect: (block: Block) => void;
}

function blockTone(block: Block): string {
  if (block.state === "failed" || block.state === "blocked") return "failed";
  if (block.state === "waiting" || block.kind === "ask") return "waiting";
  if (block.state === "running") return "running";
  return "done";
}

export function ProofBlock({ data: block, onInspect }: ProofBlockProps): ReactElement {
  const tone = blockTone(block);
  return (
    <button type="button" className="rw1-block" data-kind={block.kind} data-state={tone} onClick={() => onInspect(block)}>
      <span className="rw1-block-rail" aria-hidden />
      <span className="rw1-block-content">
        <span className="rw1-block-kind">{block.kind}</span>
        <span className="rw1-block-summary">{block.summary || block.body || "Unrecognized future block"}</span>
        {block.ref?.taskId ? <span className="rw1-block-ref">Open task ↗</span> : null}
        {block.ref?.artifactId ? <span className="rw1-block-ref">Open artifact ↗</span> : null}
      </span>
    </button>
  );
}
