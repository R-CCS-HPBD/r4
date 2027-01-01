/**
 * The words of the status line (review 2026-12-30, D4): two connections,
 * each named. "Agent" is the local program that answers the chat, with the
 * backend that runs it; "Platform" is the R4 sign-in and its ready models.
 * Unknown, loading, failed and empty read differently. Pure.
 */

/** "Agent (bridge)" / "Agent (acp)"; "Agent" until the host has said which. */
export function agentLabel(backend: string): string {
  return backend ? `Agent (${backend})` : 'Agent';
}

const AGENT_STATE: Record<string, string> = {
  connecting: 'starting…',
  ready: 'ready',
  disconnected: 'not running',
};

export interface AgentStatusInput {
  status: string;
  backend: string;
  /** A reply is streaming in the chat on screen. */
  streaming: boolean;
  /** Starts that ended in "not running" since the agent was last ready. */
  failedStarts?: number;
}

/** The left segment in its parts: a short side-bar footer shows the state
 * alone (the whole text is the control's title). */
export interface AgentStatusParts {
  label: string;
  state: string;
  /** "(start failed)", "(2 starts failed)": only while not running. */
  detail: string;
}

function failedStartsWord(status: string, failed: number): string {
  if (status !== 'disconnected' || failed <= 0) return '';
  return failed === 1 ? '(start failed)' : `(${failed} starts failed)`;
}

export function agentStatusParts(input: AgentStatusInput): AgentStatusParts {
  const label = agentLabel(input.backend);
  if (input.streaming && input.status === 'ready') return { label, state: 'replying…', detail: '' };
  return { label, state: AGENT_STATE[input.status] ?? input.status, detail: failedStartsWord(input.status, input.failedStarts ?? 0) };
}

/** The left segment: the agent, its backend and its state. A Restart that
 * fails at once is still answered: the count of failed starts changes. */
export function agentStatusText(input: AgentStatusInput): string {
  const { label, state, detail } = agentStatusParts(input);
  return `${label}: ${state}${detail ? ` ${detail}` : ''}`;
}

export interface PlatformStatusInput {
  /** The first model inventory has arrived. */
  loaded: boolean;
  /** A platform answered (the older flag; `state` says more when given). */
  connected: boolean;
  models: number;
  /** What the platform answered: signed-out, expired, unreachable, no-model
   * or ready. Empty: read from `connected` and `models`. */
  state?: string;
  /** Sources that refused the saved sign-in while another one answered. */
  reauth?: number;
}

export interface PlatformStatus {
  text: string;
  /** Offer "Sign in". */
  signIn: boolean;
  /** Offer "Reload" (ask the platform again). */
  reload: boolean;
  title: string;
}

function modelsWord(models: number): string {
  if (models === 0) return 'no model';
  return models === 1 ? '1 model' : `${models} models`;
}

/** The state to say: the host's when it gave one. */
export function platformStateOf(input: { connected: boolean; models: number; state?: string }): string {
  if (input.state) return input.state;
  if (!input.connected) return 'signed-out';
  return input.models > 0 ? 'ready' : 'no-model';
}

/** Signed out, a refused sign-in and a platform that did not answer are
 * three displays with three next steps (D4, D6): only the first two are
 * mended by signing in. */
const NOT_ANSWERED: Record<string, PlatformStatus> = {
  'signed-out': {
    text: 'Platform: not signed in',
    signIn: true,
    reload: false,
    title: 'R4 is not signed in, so there is no model list. The agent is a separate program and has its own state on the left.',
  },
  expired: {
    text: 'Platform: sign in again',
    signIn: true,
    reload: false,
    title: 'R4 refused the saved sign-in (it expired or was withdrawn): sign in again.',
  },
  unreachable: {
    text: 'Platform: not reachable',
    signIn: false,
    reload: true,
    title: 'You are signed in, but R4 did not answer when asked for the models: check the network or VPN, then Reload. Signing in again does not help.',
  },
};

/** The right segment: the R4 platform (sign-in and models). */
export function platformStatus(input: PlatformStatusInput): PlatformStatus {
  if (!input.loaded) {
    return { text: 'Platform: checking…', signIn: false, reload: false, title: 'Asking R4 which models are ready' };
  }
  const state = platformStateOf(input);
  const notAnswered = NOT_ANSWERED[state];
  if (notAnswered) return notAnswered;
  const models = state === 'no-model' ? 0 : input.models;
  const answered = {
    text: `Platform: ${modelsWord(models)}`,
    signIn: false,
    reload: false,
    title: models === 0
      ? 'Signed in to R4, and no model endpoint is ready: start one (R4: Provision Endpoint)'
      : 'Signed in to R4; this many models are ready (they are in the Chat model list)',
  };
  return withReauth(answered, input.reauth ?? 0);
}

function sourcesWord(count: number): string {
  return count === 1 ? '1 source' : `${count} sources`;
}

/** One source answered and another refused the saved sign-in: the models
 * are counted and the refused sign-in is still said, with its button. */
function withReauth(status: PlatformStatus, reauth: number): PlatformStatus {
  if (reauth <= 0) return status;
  const sources = sourcesWord(reauth);
  return {
    text: `${status.text} · ${sources}: sign in again`,
    signIn: true,
    reload: false,
    title: `${status.title}. ${sources} refused the saved sign-in (it expired or was withdrawn), so its models are not listed: sign in again.`,
  };
}

const EMPTY_MODEL_REASON: Record<string, string> = {
  'signed-out': 'No model: sign in to R4 (status line below)',
  expired: 'No model: sign in to R4 again (status line below)',
  unreachable: 'No model: R4 did not answer (Reload, in the status line below)',
};

/** The Chat model list when it has no model: why (D4: loading ≠ empty). */
export function emptyModelReason(loaded: boolean, connected: boolean, state = '', reauth = 0): string {
  if (!loaded) return 'Loading models…';
  const reason = EMPTY_MODEL_REASON[platformStateOf({ connected, models: 0, state })];
  if (reason) return reason;
  return reauth > 0 ? 'No model is ready: sign in to R4 again (status line below), or start an endpoint' : 'No model is ready: start an endpoint';
}
