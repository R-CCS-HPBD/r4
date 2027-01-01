import { useEffect, useRef, useState, type ReactElement } from 'react';
import { newSession, refresh, restartAgent, setMode } from '@/lib/actions';
import { sendBlock } from '@/lib/send-gate';
import { useApp, useAppDispatch, type SessionMode, type ToolCallCard, type ViewTab } from '@/state/store';
import { TOPBAR_ACTIONS, topbarActionSpec, type TopBarActionSpec, type TopBarLayout } from '@/lib/topbar-layout';
import Mascot from './Mascot';
import HelpOverlay from './HelpOverlay';
import ProjectFailure, { useProjectAsks } from './ProjectFailure';
import TopBarMore, { TopBarActionButton, useTopBarLayout } from './TopBarMore';

const MODE_CHOICES: Array<{ id: SessionMode; label: string; title: string }> = [
  { id: 'agent', label: 'Auto', title: 'Agent mode — auto-approve every tool call' },
  { id: 'plan', label: 'Plan', title: 'Plan mode — the agent proposes a plan first' },
  { id: 'ask', label: 'Ask', title: 'Ask mode — approve each tool call individually' },
];

const TAB_CHOICES: Array<{ id: ViewTab; label: string }> = [
  { id: 'chat', label: 'Chat' },
  { id: 'studio', label: 'Studio' },
  { id: 'system', label: 'System' },
];

/** The "new project" row's state. It lives in the bar, not in the picker:
 * the picker moves between the bar's two lines when the view is resized, and
 * a project id being typed must survive the move (D3). */
interface ProjectDraft {
  creating: boolean;
  setCreating: (creating: boolean) => void;
  draft: string;
  setDraft: (draft: string) => void;
}

function useProjectDraft(): ProjectDraft {
  const [creating, setCreating] = useState(false);
  const [draft, setDraft] = useState('');
  return { creating, setCreating, draft, setDraft };
}

/** Chat-side project picker: switch active project or create one in place. */
function ProjectPicker({ creating, setCreating, draft, setDraft }: ProjectDraft): ReactElement {
  const { studio, status } = useApp();
  // D4: creating a project needs the agent; say so instead of doing nothing.
  const blocked = sendBlock(status)?.reason;
  const active = studio.currentProjectId ?? '';
  const known = studio.projects.some((project) => project.project_id === active);
  // D3: a project that was not created comes back into the form, with the
  // reason beside it (it used to be said only in the Studio pane).
  const asks = useProjectAsks('bar', (projectId) => {
    setDraft(projectId);
    setCreating(true);
  });

  const onSelect = (value: string): void => {
    if (value === '__create__') {
      setCreating(true);
      return;
    }
    if (value && value !== active) asks.switchTo(value);
  };

  const closeCreate = (): void => {
    setDraft('');
    setCreating(false);
    asks.seen();
  };

  const submitCreate = (): void => {
    const projectId = draft.trim();
    if (!projectId || blocked) return;
    asks.create(projectId);
    setDraft('');
    setCreating(false);
  };

  const onDraft = (value: string): void => {
    setDraft(value);
    asks.seen();
  };

  return (
    <div className="r4-project-picker">
      <select
        className="r4-select r4-project-select"
        value={active}
        onChange={(event) => onSelect(event.target.value)}
        title={
          active
            ? `Active project: ${active} — knowledge from chat lands here`
            : 'No research project — chat will offer to create one'
        }
        aria-label="Active research project"
      >
        {!active && <option value="">No project</option>}
        {studio.projects.map((project) => (
          <option key={project.project_id} value={project.project_id}>
            {project.name || project.project_id}
          </option>
        ))}
        {active && !known && <option value={active}>{active}</option>}
        <option value="__create__">＋ New project…</option>
      </select>
      {creating && (
        <span className="r4-project-create">
          <input
            className="r4-input r4-project-input"
            placeholder="new project id"
            value={draft}
            autoFocus
            onChange={(event) => onDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') submitCreate();
              if (event.key === 'Escape') closeCreate();
            }}
          />
          <button
            type="button"
            className="r4-btn r4-btn-primary"
            onClick={submitCreate}
            disabled={!draft.trim() || Boolean(blocked)}
            title={blocked ?? 'Create project and make it active'}
          >
            Create
          </button>
          <button type="button" className="r4-btn" title="Cancel" onClick={closeCreate}>
            ✕
          </button>
        </span>
      )}
      <ProjectFailure failure={asks.failure} />
    </div>
  );
}

/** Count of knowledge/research tool calls still running (chip pulse driver). */
function pendingKnowledgeCalls(calls: ToolCallCard[] | undefined): number {
  return (calls ?? []).filter(
    (call) => call.status === 'pending' && /^(knowledge|research)/.test(call.name),
  ).length;
}

/** Chip tooltip: running knowledge tools call out the live update. */
function knowledgeChipTitle(pendingCalls: number): string {
  if (pendingCalls <= 0) return 'Open knowledge graph (Studio → Knowledge & Loops)';
  const plural = pendingCalls === 1 ? '' : 's';
  return `Knowledge graph updating (${pendingCalls} tool${plural} running) — click to open`;
}

/** Growth + pulse state driven by node-count increases (auto-resets). */
function usePulseGrowth(nodeCount: number): { growth: number; pulsing: boolean } {
  const prevCountRef = useRef(nodeCount);
  const [growth, setGrowth] = useState(0);
  const [pulseAt, setPulseAt] = useState(0);

  // knowledgeState lands mid-turn after every knowledge tool call, so the
  // counter ticks live; each increase re-arms the pulse and accumulates the
  // growth delta so ingest bursts read as e.g. "+12".
  useEffect(() => {
    const prev = prevCountRef.current;
    prevCountRef.current = nodeCount;
    if (nodeCount <= prev) return undefined;
    setGrowth((acc) => acc + (nodeCount - prev));
    setPulseAt(Date.now());
    const timer = setTimeout(() => {
      setPulseAt(0);
      setGrowth(0);
    }, 2600);
    return () => clearTimeout(timer);
  }, [nodeCount]);

  return { growth, pulsing: pulseAt > 0 };
}

/** Chip button: spinner while knowledge tools run, +Δ badge while growing. */
function GraphChipButton(props: {
  nodeCount: number;
  pendingCalls: number;
  growth: number;
  pulsing: boolean;
  onOpen: () => void;
}): ReactElement {
  const { nodeCount, pendingCalls, growth, pulsing, onOpen } = props;
  return (
    <button
      type="button"
      className={`r4-btn r4-kg-chip${pulsing ? ' r4-kg-chip-pulse' : ''}`}
      title={knowledgeChipTitle(pendingCalls)}
      onClick={onOpen}
    >
      {pendingCalls > 0 && <span className="r4-spinner r4-kg-spinner" aria-hidden="true" />}
      ◇ KG {nodeCount}
      {pulsing && growth > 0 && <span className="r4-kg-growth">+{growth}</span>}
    </button>
  );
}

/** Topbar knowledge chip: live node count, pulses + shows +Δ while growing. */
function KnowledgeGraphChip(): ReactElement | null {
  const { studio, toolCalls, currentId } = useApp();
  const dispatch = useAppDispatch();
  const nodeCount = studio.knowledgeGraph?.nodes?.length ?? 0;
  const pendingCalls = pendingKnowledgeCalls(currentId ? toolCalls[currentId] : undefined);
  const { growth, pulsing } = usePulseGrowth(nodeCount);

  if (nodeCount === 0 && pendingCalls === 0) return null;
  return (
    <GraphChipButton
      nodeCount={nodeCount}
      pendingCalls={pendingCalls}
      growth={growth}
      pulsing={pulsing}
      onOpen={() => {
        dispatch({ type: 'ui/studioPanel', panel: 'knowledge' });
        dispatch({ type: 'ui/tab', tab: 'studio' });
      }}
    />
  );
}

/** Interaction mode (Auto | Plan | Ask): the chosen one is `aria-pressed`
 * and carries a mark, not only a colour. */
function ModeSegment(): ReactElement {
  const { currentId, modes } = useApp();
  const dispatch = useAppDispatch();
  const currentMode: SessionMode = (currentId && modes[currentId]) || 'ask';
  const pick = (mode: SessionMode): void => {
    if (!currentId) return;
    dispatch({ type: 'ui/mode', sessionId: currentId, mode });
    setMode(currentId, mode);
  };
  return (
    <div
      className="r4-mode-segment"
      role="group"
      aria-label="Interaction mode"
      title={
        currentId
          ? 'Interaction mode: pick how agent tool calls get approved'
          : 'Start a chat to choose an interaction mode'
      }
    >
      {MODE_CHOICES.map((choice) => (
        <button
          key={choice.id}
          type="button"
          className={`r4-mode-btn${currentMode === choice.id ? ' r4-mode-btn-active' : ''}`}
          disabled={!currentId}
          aria-pressed={currentMode === choice.id}
          title={choice.title}
          onClick={() => pick(choice.id)}
        >
          {choice.label}
        </button>
      ))}
    </div>
  );
}

/** "LOOP ×n": research loops that are running; opens Knowledge & Loops. */
function LoopChip(): ReactElement | null {
  const { studio } = useApp();
  const dispatch = useAppDispatch();
  const activeLoops = (studio.researchLoops ?? []).filter((l) =>
    ['running', 'paused', 'pending'].includes(String(l.status ?? '').toLowerCase()),
  );
  if (activeLoops.length === 0) return null;
  const newestLoop = activeLoops[activeLoops.length - 1];
  return (
    <button
      type="button"
      className="r4-btn r4-loop-chip"
      title={
        newestLoop?.research_goal
          ? `Loop: ${newestLoop.research_goal} — click to open Knowledge & Loops`
          : 'A research loop is running — click to open Knowledge & Loops'
      }
      onClick={() => {
        dispatch({ type: 'ui/studioPanel', panel: 'knowledge' });
        dispatch({ type: 'ui/tab', tab: 'studio' });
      }}
    >
      <span className="r4-loop-pulse" aria-hidden="true" />
      LOOP ×{activeLoops.length}
    </button>
  );
}

/** Completion celebration: a brief ✓ sweep when a run goes running → idle. */
function useCelebration(runState: string | undefined): boolean {
  const [doneAt, setDoneAt] = useState(0);
  const prevRunRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    const prev = prevRunRef.current;
    prevRunRef.current = runState;
    if (prev === 'running' && runState === 'idle') {
      setDoneAt(Date.now());
      const timer = setTimeout(() => setDoneAt(0), 1200);
      return () => clearTimeout(timer);
    }
    return undefined;
  }, [runState]);
  return doneAt > 0;
}

function mascotStateFor(celebrating: boolean, status: string): 'done' | 'thinking' | 'error' | 'idle' {
  if (celebrating) return 'done';
  if (status === 'connecting') return 'thinking';
  return status === 'error' ? 'error' : 'idle';
}

/** Help, Reload, Restart agent: on the bar with their words when there is
 * room, in one labelled "More" menu when there is not (D7). In a pane too
 * short for the bar's second line the menu also lists "Project and mode". */
function SecondaryActions({ layout, onHelp, onContext }: { layout: TopBarLayout; onHelp: () => void; onContext: () => void }): ReactElement {
  const dispatch = useAppDispatch();
  const run = (spec: TopBarActionSpec): void => {
    if (spec.id === 'help') onHelp();
    else if (spec.id === 'context') onContext();
    else if (spec.id === 'reload') refresh();
    else restartAgent(dispatch);
  };
  if (layout.compact) return <TopBarMore actions={layout.overflow.map(topbarActionSpec)} word={layout.moreWord} onRun={run} />;
  return (
    <>
      {TOPBAR_ACTIONS.map((spec) => (
        <TopBarActionButton key={spec.id} spec={spec} onRun={() => run(spec)} />
      ))}
    </>
  );
}

function topbarClass(celebrating: boolean, stacked: boolean, compact: boolean): string {
  return ['r4-topbar', celebrating && 'r4-topbar-celebrate', stacked && 'r4-topbar-stacked', compact && 'r4-topbar-compact']
    .filter(Boolean)
    .join(' ');
}

/** What the chat works on and how: project, mode, live chips. V4: chat is
 * primal — picker + mode controls stay visible even with a pane open. */
function TopBarContext({ busy, project }: { busy: boolean; project: ProjectDraft }): ReactElement {
  return (
    <div className="r4-topbar-context">
      <ProjectPicker {...project} />
      <ModeSegment />
      {busy && (
        <span
          className="r4-thinking-shimmer"
          title="Connecting to the agent…"
          style={{ width: 56, height: 10, display: 'inline-block' }}
        />
      )}
      <LoopChip />
      <KnowledgeGraphChip />
    </div>
  );
}

/** "Project and mode" from the More menu, in a pane too short for the bar's
 * second line: the same controls, laid over the view under the bar until
 * Escape, Close or a click elsewhere. */
function ContextPopover({ top, onClose, children }: { top: number; onClose: () => void; children: ReactElement }): ReactElement {
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    root.current?.querySelector<HTMLElement>('select, button')?.focus();
    const onOutside = (event: Event): void => {
      if (!root.current?.contains(event.target as Node)) onClose();
    };
    // A click or the focus going elsewhere (Cmd+Escape puts the caret in
    // the composer, which is under this) closes it.
    document.addEventListener('mousedown', onOutside);
    document.addEventListener('focusin', onOutside);
    return () => {
      document.removeEventListener('mousedown', onOutside);
      document.removeEventListener('focusin', onOutside);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <div
      ref={root}
      className="r4-topbar-context-popover"
      role="dialog"
      aria-label="Project and mode"
      style={{ top }}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || event.defaultPrevented) return;
        event.stopPropagation();
        onClose();
      }}
    >
      {children}
      <button type="button" className="r4-btn r4-topbar-context-close" onClick={onClose}>
        Close
      </button>
    </div>
  );
}

/** Project and mode when they are not part of line 1: the bar's second
 * line, or (short pane) nothing until "Project and mode" is chosen. */
function StackedContext(props: { layout: TopBarLayout; open: boolean; top: number; onClose: () => void; children: ReactElement }): ReactElement | null {
  const { layout, open, top, onClose, children } = props;
  if (!layout.stacked) return null;
  if (!layout.contextInMenu) return children;
  return open ? (
    <ContextPopover top={top} onClose={onClose}>
      {children}
    </ContextPopover>
  ) : null;
}

function ViewTabs(): ReactElement {
  const { tab } = useApp();
  const dispatch = useAppDispatch();
  return (
    <div className="r4-tabbar" role="tablist" aria-label="View">
      {TAB_CHOICES.map((choice) => (
        <button
          key={choice.id}
          type="button"
          role="tab"
          aria-selected={tab === choice.id}
          className={`r4-tab${tab === choice.id ? ' r4-tab-active' : ''}`}
          onClick={() => dispatch({ type: 'ui/tab', tab: choice.id })}
        >
          {choice.label}
        </button>
      ))}
    </div>
  );
}

/** Help is open: the "?" action, or "R4: Show Help" from the palette. */
function useHelpOpen(): [boolean, (open: boolean) => void] {
  const { extras } = useApp();
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (extras.helpAsk > 0) setOpen(true);
  }, [extras.helpAsk]);
  return [open, setOpen];
}

export default function TopBar() {
  const { status, runStates, currentId, tab } = useApp();
  const busy = status === 'connecting';
  const celebrating = useCelebration(currentId ? runStates[currentId] : undefined);
  const [helpOpen, setHelpOpen] = useHelpOpen();
  const [contextOpen, setContextOpen] = useState(false);
  const header = useRef<HTMLElement>(null);
  const layout = useTopBarLayout();
  const project = useProjectDraft();
  // The context group is written where it is seen, so Tab and a screen reader
  // follow the visual order: between the tabs and New chat on one line, after
  // line 1 when stacked.
  const context = <TopBarContext busy={busy} project={project} />;

  return (
    <header ref={header} className={topbarClass(celebrating, layout.stacked, layout.compact)}>
      {/* Line 1: where you are and the main action. "New chat" is here at
          every width; the bar wraps, it never clips (D7). */}
      <div className="r4-topbar-main">
        <Mascot state={mascotStateFor(celebrating, status)} size={20} />
        <ViewTabs />
        {layout.stacked ? null : context}
        <span className="r4-topbar-spacer" />
        {tab === 'chat' && (
          <button
            type="button"
            className="r4-btn r4-btn-primary r4-topbar-new"
            onClick={() => newSession()}
            disabled={busy}
            title="Start a new chat"
          >
            New chat
          </button>
        )}
        <SecondaryActions layout={layout} onHelp={() => setHelpOpen(true)} onContext={() => setContextOpen((was) => !was)} />
      </div>
      <StackedContext
        layout={layout}
        open={contextOpen}
        top={header.current?.getBoundingClientRect().bottom ?? 0}
        onClose={() => setContextOpen(false)}
      >
        {context}
      </StackedContext>
      {helpOpen && <HelpOverlay onClose={() => setHelpOpen(false)} />}
    </header>
  );
}
