import {
  MessagePrimitive,
  ThreadPrimitive,
  useAuiState,
} from "@assistant-ui/react";
import React, { useCallback, useMemo, useState, type ReactElement } from "react";

import { rw1RichStateFixture as rawRichState } from "../ui";
import type { Ask, Block, SessionView } from "../ui";
import { R4ChatRuntime } from "./R4ChatRuntime";
import { ProofComposer } from "./ProofComposer";
import { sessionToThreadMessages, taskToThreadMessages } from "./projection";
import { ProofBlock, ProofMarkdown, ProofReasoning, ProofTool } from "./proof-parts";
import "./workspace-proof.css";

// This is the canonical fixture validated by the core replay tests, not runtime input.
// JSON imports widen closed unions to string, so keep the type assertion at this one edge.
const proofView = structuredClone(rawRichState as SessionView);
proofView.session.state = "needs_you";
proofView.session.title = "Residual fit · station comparison";
const question = proofView.asks.byId["question:1"];
if (question) {
  question.state = "open";
  delete question.answer;
}
const questionBlock = proofView.turns.byId.t1?.blocks.find((block) => block.id === "t1:ask5");
if (questionBlock) questionBlock.state = "waiting";

const MODEL_FIXTURES = [
  { role: "svc-chat / svc-fast", type: "llm / vlm", route: "R4 venue chat; raw OpenAI playground is separate", status: "available contract" },
  { role: "svc-decision", type: "decision", route: "Decision / score diagnostics, not general chat", status: "typed UI required" },
  { role: "svc-vision / svc-vision2", type: "BentoML vision", route: "submit → status → get / cancel, authorized object refs", status: "async task adapter" },
  { role: "svc-ocr", type: "ocr", route: "Registered OCR workflow and structured output", status: "workflow adapter" },
  { role: "svc-embed", type: "embedding", route: "/gw/llm/v1/embeddings and RAG diagnostics", status: "OpenAI embeddings" },
  { role: "svc-rerank", type: "reranker", route: "Owner-side ranking adapter; never fall back to chat", status: "route adapter required" },
  { role: "ASR roster role", type: "not a ModelType", route: "Owner transcription route; no public /v1/audio/transcriptions", status: "route review required" },
];

const WORKFLOW_STEPS = [
  { name: "load picks", state: "done", detail: "40 rows · 0.3s" },
  { name: "fit stations", state: "done", detail: "24 stations · 12.4s" },
  { name: "review residuals", state: "running", detail: "awaiting an authoritative result" },
  { name: "publish report", state: "waiting", detail: "declared artifact, not yet produced" },
];

type Page = "chat" | "models" | "workflow";

function Transcript({ compact = false, onInspect }: { compact?: boolean; onInspect: (block: Block) => void }): ReactElement {
  return (
    <ThreadPrimitive.Root className={compact ? "rw1-thread rw1-thread-compact" : "rw1-thread"}>
      <ThreadPrimitive.Viewport className="rw1-thread-viewport">
        <ThreadPrimitive.Messages>
          {() => <ProofMessage onInspect={onInspect} />}
        </ThreadPrimitive.Messages>
      </ThreadPrimitive.Viewport>
    </ThreadPrimitive.Root>
  );
}

function ProofMessage({ onInspect }: Readonly<{ onInspect: (block: Block) => void }>): ReactElement {
  const role = useAuiState((state) => state.message.role);
  const components = useMemo(() => ({
    Text: ProofMarkdown,
    Reasoning: ProofReasoning,
    tools: { Fallback: ProofTool },
    data: {
      by_name: {
        "r4-block": (props: { data: Block }) => <ProofBlock data={props.data} onInspect={onInspect} />,
      },
    },
  }), [onInspect]);
  return (
    <MessagePrimitive.Root className={role === "user" ? "rw1-message rw1-message-user" : "rw1-message"}>
      <MessagePrimitive.Parts components={components} />
    </MessagePrimitive.Root>
  );
}

function AskInspector({ ask, onCommand }: { ask: Ask; onCommand: (value: string) => void }): ReactElement {
  return (
    <section className="rw1-inspector-section" aria-labelledby="rw1-ask-heading">
      <p className="rw1-section-label" id="rw1-ask-heading">Needs your decision</p>
      <h3>{ask.prompt}</h3>
      {ask.preview ? <pre>{ask.preview}</pre> : null}
      <div className="rw1-option-list">
        {ask.options.map((option) => (
          <button key={option.id} type="button" onClick={() => onCommand(`question.answer · ${option.id} · intercepted only`)}>
            {option.label}
          </button>
        ))}
      </div>
      <p className="rw1-muted">Clicking records the intended command only; this fixture is never mutated.</p>
    </section>
  );
}

function SessionInspector({ view, selected, onBack, onCommand, onInspect }: {
  view: SessionView;
  selected?: Block;
  onBack: () => void;
  onCommand: (value: string) => void;
  onInspect: (block: Block) => void;
}): ReactElement {
  const openAsk = view.asks.order.map((id) => view.asks.byId[id]).find((ask): ask is Ask => ask?.state === "open");
  const selectedTaskId = selected?.ref?.taskId;
  return (
    <>
      {selected ? (
        <section className="rw1-inspector-section">
          <button type="button" className="rw1-back" onClick={onBack}>← Session overview</button>
          <p className="rw1-section-label">Selected {selected.kind}</p>
          <h3>{selected.summary || selected.id}</h3>
          {selected.body ? <pre>{selected.body}</pre> : null}
          <code>{selected.id}</code>
        </section>
      ) : null}
      {selectedTaskId ? (
        <section className="rw1-inspector-section">
          <p className="rw1-section-label">Child task thread · {selectedTaskId}</p>
          <R4ChatRuntime messages={taskToThreadMessages(view, selectedTaskId)} onNew={async () => onCommand("task.message · not executed")}>
            <Transcript compact onInspect={onInspect} />
          </R4ChatRuntime>
        </section>
      ) : null}
      {openAsk ? <AskInspector ask={openAsk} onCommand={onCommand} /> : null}
      {!selected ? (
        <section className="rw1-inspector-section">
          <p className="rw1-section-label">Provenance thread</p>
          <h3>{view.session.title}</h3>
          <dl className="rw1-facts">
            <div><dt>Model</dt><dd>{view.session.model}</dd></div>
            <div><dt>Detail</dt><dd>{view.session.detail}</dd></div>
            <div><dt>Tasks</dt><dd>{view.tasks.order.length}</dd></div>
            <div><dt>Context</dt><dd>{view.session.ctxPct}%</dd></div>
          </dl>
        </section>
      ) : null}
      {!selectedTaskId ? (
        <section className="rw1-inspector-section">
          <p className="rw1-section-label">Artifacts · canonical registry</p>
          <div className="rw1-artifact-list">
            {view.artifacts.order.map((id) => {
              const artifact = view.artifacts.byId[id];
              return <button type="button" key={id} onClick={() => onCommand(`artifact.open · ${id} · intercepted only`)}>{artifact.title}<span>{artifact.kind} ↗</span></button>;
            })}
          </div>
        </section>
      ) : null}
    </>
  );
}

function ChatPage({ view, inspector, onInspect, onCommand, lastCommand }: {
  view: SessionView;
  inspector: boolean;
  onInspect: (block?: Block) => void;
  onCommand: (value: string) => void;
  lastCommand: string;
}): ReactElement {
  const [selected, setSelected] = useState<Block | undefined>();
  const inspect = useCallback((block: Block) => {
    setSelected(block);
    onInspect(block);
  }, [onInspect]);
  const messages = useMemo(() => sessionToThreadMessages(view), [view]);
  return (
    <R4ChatRuntime messages={messages} onNew={async () => onCommand("turn.queue · intercepted only; nothing executed")}>
      <div className="rw1-chat-grid" data-inspector={inspector ? "open" : "closed"}>
        <section className="rw1-transcript-section" aria-label="R4 contract transcript">
          <header className="rw1-content-heading">
            <div><p className="rw1-section-label">Conversation</p><h1>{view.session.title}</h1></div>
            <span className="rw1-status rw1-status-waiting">? 1 needs you</span>
          </header>
          <Transcript onInspect={inspect} />
          <ProofComposer lastCommand={lastCommand} />
        </section>
        {inspector ? (
          <aside className="rw1-inspector" aria-label="Conversation inspector">
            <SessionInspector view={view} selected={selected} onBack={() => setSelected(undefined)} onCommand={onCommand} onInspect={inspect} />
          </aside>
        ) : null}
      </div>
    </R4ChatRuntime>
  );
}

function ModelsPage(): ReactElement {
  return (
    <section className="rw1-page" aria-labelledby="rw1-models-heading">
      <header className="rw1-content-heading">
        <div><p className="rw1-section-label">Model Services</p><h1 id="rw1-models-heading">Capability before model names</h1></div>
        <span className="rw1-status">7 contract rows</span>
      </header>
      <p className="rw1-page-intro">A chat box is not a universal model API. These are contract fixtures, not health or live-inventory claims.</p>
      <div className="rw1-model-table" role="table" aria-label="Model service capability fixture">
        <div className="rw1-model-row rw1-model-header" role="row"><span role="columnheader">Role</span><span role="columnheader">Kind</span><span role="columnheader">Authorized interaction</span><span role="columnheader">Contract</span></div>
        {MODEL_FIXTURES.map((model) => (
          <div className="rw1-model-row" role="row" key={model.role}>
            <strong role="cell">{model.role}</strong><code role="cell">{model.type}</code><span role="cell">{model.route}</span><em role="cell">{model.status}</em>
          </div>
        ))}
      </div>
    </section>
  );
}

function WorkflowPage(): ReactElement {
  return (
    <section className="rw1-page" aria-labelledby="rw1-workflow-heading">
      <header className="rw1-content-heading">
        <div><p className="rw1-section-label">Workflow Workbench</p><h1 id="rw1-workflow-heading">residuals@1.4.0</h1></div>
        <span className="rw1-status">SemVer + digest pinned</span>
      </header>
      <p className="rw1-page-intro">Fixture preview, not a valid signed plan or execution receipt. Release acceptance requires a real bounded run and actual outputs.</p>
      <div className="rw1-workflow-layout">
        <div>
          <div className="rw1-version-line"><code>sha256: 9f42…a81c</code><span>scope: project/fixture-space</span></div>
          <div className="rw1-dag" aria-label="Workflow step preview">
            {WORKFLOW_STEPS.map((step, index) => (
              <div className="rw1-step" data-state={step.state} key={step.name}>
                <span className="rw1-step-number">{index + 1}</span>
                <strong>{step.name}</strong><span>{step.state}</span><small>{step.detail}</small>
              </div>
            ))}
          </div>
          <section className="rw1-run-history">
            <h2>Selected execution · fixture only</h2>
            <dl className="rw1-facts">
              <div><dt>Run</dt><dd>fxwf-run-0004</dd></div>
              <div><dt>Monitor</dt><dd>detail poll + terminal cursor</dd></div>
              <div><dt>Intervention</dt><dd>gate / cancel / named reproduce only when supported</dd></div>
              <div><dt>Results</dt><dd>partial until declared and durable</dd></div>
            </dl>
          </section>
        </div>
        <aside className="rw1-plan" aria-label="Plan and launch preview">
          <p className="rw1-section-label">Plan before commit</p>
          <label>stations<input value="24" readOnly aria-label="stations fixture" /></label>
          <label>velocity model<select value="1-D ak135" disabled aria-label="velocity model fixture"><option>1-D ak135</option></select></label>
          <dl className="rw1-facts"><div><dt>Lane</dt><dd>compose</dd></div><div><dt>GPU hours</dt><dd>0.04</dd></div><div><dt>Expiry</dt><dd>not a live signature</dd></div></dl>
          <button type="button" disabled>Commit requires real plan</button>
        </aside>
      </div>
    </section>
  );
}

export function R4WorkspaceProof(): ReactElement {
  const [page, setPage] = useState<Page>("chat");
  const [inspector, setInspector] = useState(true);
  const [light, setLight] = useState(false);
  const [lastCommand, setLastCommand] = useState("No command sent. R4 state is read-only in this fixture.");
  const command = useCallback((value: string) => setLastCommand(value), []);
  const choose = (next: Page) => {
    setPage(next);
    setInspector(true);
  };
  return (
    <div className="rw1" data-theme={light ? "light" : "dark"}>
      <header className="rw1-topbar">
        <a className="rw1-brand" href="/app/next/rw1" aria-label="R4 Workspace design proof">R4 <span>Workspace</span></a>
        <div className="rw1-context"><span>fixture site</span><strong>fixture-space</strong><span>RW-1 · synthetic contract fixture</span></div>
        <div className="rw1-top-actions">
          <span className="rw1-status rw1-status-waiting">? 1 needs you</span>
          <button type="button" onClick={() => setInspector(!inspector)} aria-pressed={inspector}>Inspector</button>
          <button type="button" onClick={() => setLight(!light)} aria-label={`Switch to ${light ? "dark" : "light"} theme`}>{light ? "Dark" : "Light"}</button>
        </div>
      </header>
      <div className="rw1-shell">
        <nav className="rw1-nav" aria-label="Workspace">
          <button type="button" className="rw1-new" onClick={() => command("session.create · intercepted only; no new session")}>＋ New session</button>
          <div className="rw1-nav-group">
            <p>Research</p>
            <button type="button" aria-current={page === "chat" ? "page" : undefined} onClick={() => choose("chat")}>Conversation <span>1</span></button>
            <button type="button" aria-current={page === "workflow" ? "page" : undefined} onClick={() => choose("workflow")}>Workflows <span>1</span></button>
            <button type="button" aria-current={page === "models" ? "page" : undefined} onClick={() => choose("models")}>Model Services <span>7</span></button>
          </div>
          <div className="rw1-nav-group">
            <p>Needs you / Working / Recent</p>
            <button type="button" className="rw1-session" onClick={() => choose("chat")}><span className="rw1-presence">?</span><span>{proofView.session.title}<small>1 decision · fixture</small></span></button>
          </div>
          <p className="rw1-nav-note">No live account, token, model call, scheduler or durable store exists in this proof.</p>
        </nav>
        <main className="rw1-main">
          {page === "chat" ? <ChatPage view={proofView} inspector={inspector} onInspect={() => setInspector(true)} onCommand={command} lastCommand={lastCommand} /> : null}
          {page === "models" ? <ModelsPage /> : null}
          {page === "workflow" ? <WorkflowPage /> : null}
        </main>
      </div>
    </div>
  );
}
