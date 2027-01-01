import { footerErrorText } from '@/lib/ask-text';
import { useApp, useAppDispatch } from '@/state/store';

import { post } from '@/lib/acp-bridge';
import { openSetting, refresh, restartAgent } from '@/lib/actions';
import { agentStatusParts, agentStatusText, platformStatus } from '@/lib/status-text';
import { footerModeWord } from '@/lib/topbar-layout';
import { sourceStaleBadgeModel } from './source-stale-badge';
import WorkflowBadge from './WorkflowBadge';

const PERMISSION_MODES = new Set(['ask_always', 'auto_safe', 'deny', 'trust']);

function PermissionMode() {
  const { extras, currentId } = useApp();
  const value = currentId ? extras.permissionMode?.[currentId] : undefined;
  const mode = value && PERMISSION_MODES.has(value) ? value : 'unknown';
  return <span className="r4-status-permission" title="Session permission mode">perm:{mode}</span>;
}

function classifyContext(pct: number): string {
  if (pct >= 95) return '  ⚠';
  if (pct >= 80) return '  •';
  return '';
}

function BudgetBadge() {
  const { budgets, currentId } = useApp();
  if (!currentId) return null;
  const budget = budgets[currentId];
  if (!budget) return null;
  const { context_used_tokens: used, context_limit_tokens: limit } = budget;
  const pct = limit > 0 ? Math.round((used / limit) * 100) : 0;
  const title =
    `LLM calls: ${budget.llm_calls_used}` +
    (budget.llm_calls_limit != null ? `/${budget.llm_calls_limit}` : '') +
    ` · rounds: ${budget.tool_rounds_used}/${budget.tool_rounds_limit}` +
    ` · context: ${used}/${limit} tokens (${pct}%)`;
  return (
    <span className="r4-budget-badge" title={title} data-testid="budget-badge" data-hard={pct >= 95}>
      ctx {pct}%{classifyContext(pct)} · {budget.tool_rounds_used}/{budget.tool_rounds_limit}r
    </span>
  );
}

/** VP-4b: `team:on · …` while `/teamup on` has armed the next message. */
function TeamArmedChip() {
  const { extras, currentId } = useApp();
  const label = currentId ? extras.teamArmed[currentId] : '';
  if (!label) return null;
  return (
    <span className="r4-status-chip" data-state="warn" title="Your next message starts a team (/teamup off cancels)">
      {label}
    </span>
  );
}

/** VP-3b: `remote:running · lease 47m` for a session on the server (/venue). */
function VenueChip() {
  const { extras, currentId } = useApp();
  const venue = currentId ? extras.venue[currentId] : undefined;
  if (!venue?.chip) return null;
  return (
    <span className="r4-status-chip" data-state={venue.state} title="This session runs on the server (/venue)">
      {venue.chip}
    </span>
  );
}

/** VP-3a: the session's sandbox chip (`sbx:on|off|n/a`, local sessions) and
 * web access (ADR-101, ADR-099); /sandbox and /web change them. */
function PolicyChips() {
  const { extras, currentId } = useApp();
  const policy = currentId ? extras.policy[currentId] : undefined;
  if (!policy) {
    return (
      <>
        <TeamArmedChip />
        <VenueChip />
      </>
    );
  }
  return (
    <>
      <TeamArmedChip />
      <VenueChip />
      {policy.sandboxChip ? (
        <span className="r4-status-chip" title="Local tool sandbox (/sandbox)">
          {policy.sandboxChip}
        </span>
      ) : null}
      {policy.web ? (
        <span className="r4-status-chip" title="The agent's web access in this session (/web)">
          web: {policy.web}
        </span>
      ) : null}
    </>
  );
}

/** The interaction mode in words. Shown only where the bar has no room for
 * the mode buttons (a pane under 200 px high, see index.css): which mode is
 * on must be readable at every size (Auto approves every tool call). */
function ModeWord() {
  const { status, currentId, modes } = useApp();
  const word = footerModeWord(status, currentId ? modes[currentId] ?? 'ask' : undefined);
  if (!word) return null;
  return (
    <span className="r4-status-mode" title="Interaction mode. Change it under More (⋯) at the top: Project and mode.">
      {word}
    </span>
  );
}

/** The next step when the agent process is gone, where the state is said
 * (review 2026-12-30: at side-bar widths the advice was cut off and its
 * button was inside a menu). */
function RestartAgentButton() {
  const { status } = useApp();
  const dispatch = useAppDispatch();
  if (status !== 'disconnected') return null;
  // A short side-bar pane shows `data-short` in place of the words
  // (index.css); the control's name stays "Restart agent".
  return (
    <button
      type="button"
      className="r4-status-restart"
      data-short="Restart"
      aria-label="Restart agent"
      title="Restart agent: start the agent process again"
      onClick={(event) => {
        // This button leaves the footer while the agent starts: the
        // keyboard's place moves to the state beside it, not to nowhere.
        const state = event.currentTarget.previousElementSibling;
        restartAgent(dispatch);
        if (state instanceof HTMLElement) state.focus();
      }}
    >
      Restart agent
    </button>
  );
}

/** The agent: which program runs the chat and its state. A click opens the
 * setting that chooses the program (review 2026-12-30: nothing in the view
 * named the backend or pointed to its setting). */
function AgentState() {
  const { status, streaming, currentId, extras, failedStarts } = useApp();
  const input = { status, backend: extras.backend, streaming: Boolean(currentId && streaming[currentId]), failedStarts };
  const text = agentStatusText(input);
  // A short side-bar pane shows the state word alone, from `data-state`
  // (index.css); the title and the accessible name carry the whole text.
  return (
    <button
      type="button"
      className="r4-status-agent"
      data-testid="status-live"
      data-state={agentStatusParts(input).state}
      aria-label={text}
      title={`${text}. The program that answers this chat. Click to change it in Settings: r4.agent.backend`}
      onClick={() => openSetting('r4.agent.backend')}
    >
      {text}
    </button>
  );
}

/** The R4 platform: signed in or not, and the models that are ready. It is
 * a second connection, named so (the agent can be ready while this is not). */
function PlatformState() {
  const { connected, endpoints, extras } = useApp();
  const platform = platformStatus({ loaded: extras.inventoryLoaded, connected, models: endpoints.length, state: extras.platform, reauth: extras.reauth });
  return (
    <>
      <span className="r4-status-meta" title={platform.title}>
        {platform.text}
      </span>
      {platform.signIn ? (
        <button type="button" className="r4-sign-in-btn" onClick={() => post({ type: 'login' })}>
          Sign in
        </button>
      ) : null}
      {platform.reload ? (
        <button type="button" className="r4-sign-in-btn" title="Ask R4 for the models again" onClick={() => refresh()}>
          Reload
        </button>
      ) : null}
    </>
  );
}

export default function StatusBar() {
  const { status, lastError, lastErrorSession, lastErrorTurn, currentId, sourceStaleWarned } = useApp();
  const staleSourceBadge = sourceStaleBadgeModel(sourceStaleWarned);
  // An error written out in the chat on screen is only pointed at here (D6),
  // as a failed turn only when it was one (D4).
  const errorShown = footerErrorText({ lastError, lastErrorSession, lastErrorTurn }, currentId);

  return (
    <footer className="r4-statusbar" data-agent={status}>
      <span className={`r4-dot r4-dot-${status}`} />
      <AgentState />
      {/* Restart comes straight after the state: nothing before it can push
          it off a narrow or short footer (verified 2027-01-01). */}
      <RestartAgentButton />
      <ModeWord />
      <PermissionMode />
      <span className="r4-statusbar-spacer" />
      <PolicyChips />
      <BudgetBadge />
      <WorkflowBadge />
      {staleSourceBadge ? (
        <span
          className="r4-status-chip r4-source-stale-badge"
          data-state="warn"
          data-testid="source-stale-badge"
          role="status"
          aria-label={staleSourceBadge.accessibleText}
          title={staleSourceBadge.accessibleText}
        >
          {staleSourceBadge.label}
        </span>
      ) : null}
      {/* The platform's state and its Sign in / Reload stay beside an error:
          that is when they are needed (review 2026-12-30, D4 and D6). */}
      <PlatformState />
      {lastError ? (
        <span className="r4-status-error" title={lastError}>
          {errorShown}
        </span>
      ) : null}
    </footer>
  );
}
