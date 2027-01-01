/**
 * What the Help overlay says (review 2026-12-30, D8 and D9): help that is
 * reachable from the stuck state covers that state, names the program that
 * runs the chat, and says only what is true on that program. Pure: the
 * overlay renders these rows, the unit test reads them.
 */

import { composerHelpRows } from './composer-help';
import { agentLabel } from './status-text';

export interface HelpRow {
  label: string;
  text: string;
  /** A control the row offers, run by the overlay. */
  action?: 'restart' | 'reload' | 'backendSetting';
}

export interface HelpSection {
  area: string;
  rows: HelpRow[];
}

/** Where the cause of a stopped agent can be read. Session logs are kept by
 * the bridge program only: on acp, Help does not send the reader there. */
function causeText(backend: string): string {
  const here = 'The status line and the line above the message box give the reason.';
  return backend === 'bridge' ? `${here} Session events are in System, under Session logs.` : here;
}

function agentSection(backend: string, status: string): HelpSection {
  const down = status === 'disconnected';
  const state = down
    ? 'The agent is not running: the program that answers your messages stopped or did not start. Your chats and your text are kept.'
    : 'The status line at the bottom says whether the agent is running. If it says "not running", the program that answers your messages stopped or did not start; your chats and your text are kept.';
  return {
    area: down ? 'The agent is not running: what to do' : 'If it says the agent is not running',
    rows: [
      { label: 'What it means', text: state },
      { label: 'Restart agent', text: 'Starts the program again. Also in the status line, under More (⋯), and as "R4: Restart Agent" in the Command Palette.', action: 'restart' },
      { label: 'Reload', text: 'Reads the chats and the models again without restarting (⟳, or More).', action: 'reload' },
      { label: 'The cause', text: causeText(backend) },
      {
        label: `${agentLabel(backend)}`,
        text: backendText(backend),
        action: 'backendSetting',
      },
      { label: 'Platform', text: 'The other half of the status line: whether R4 is signed in and how many models are ready. "Sign in" is beside it when it is needed. It is separate from the agent: one can work without the other.' },
    ],
  };
}

function backendText(backend: string): string {
  if (backend === 'bridge') {
    return 'The chat runs on the bridge program, the same engine as the R4 console. The other choice, acp, is older and has fewer commands. Setting: r4.agent.backend ("R4: Choose Agent Backend"). Chat tabs in the editor always use bridge; the setting changes the side bar\'s Agent view.';
  }
  return 'The chat runs on the older r4 acp program. The other choice, bridge, is the same engine as the R4 console and runs every slash command here. Setting: r4.agent.backend ("R4: Choose Agent Backend"). Chat tabs in the editor always use bridge.';
}

const APPROVAL_ROWS_BRIDGE: HelpRow[] = [
  { label: 'Stop', text: 'Stops the reply that is running (Esc does the same). What was written so far stays, marked as stopped.' },
  { label: 'Approval cards', text: 'When the agent wants to run a tool, a card shows the command and waits. y or Enter allows it once, n or Esc rejects; allowing for the whole session is its own labelled choice. The card names its keys.' },
];

const APPROVAL_ROWS_ACP: HelpRow[] = [
  { label: 'Stop', text: 'Stops the reply that is running (Esc does the same).' },
  { label: 'Approvals', text: 'When the agent wants to run a tool, VS Code asks in a dialog.' },
];

function chatSection(backend: string): HelpSection {
  return {
    area: 'Chat',
    rows: [
      { label: 'New chat', text: 'Starts a new conversation. Earlier ones stay in the list on the left.' },
      { label: 'Ask / Plan / Auto', text: 'How much the agent may do on its own. Ask: it asks before each tool. Plan: it proposes a plan first and waits. Auto: it runs tools without asking.' },
      { label: 'Chat model', text: 'The model that answers this chat, under the message box. The list shows the models that are ready now.' },
      ...(backend === 'bridge' ? APPROVAL_ROWS_BRIDGE : APPROVAL_ROWS_ACP),
      { label: 'Knowledge graph button (◇)', text: 'Opens the project\'s knowledge graph. It pulses while knowledge is being built.' },
      { label: 'LOOP', text: 'Shown while a research loop runs. Opens its panel.' },
    ],
  };
}

const STUDIO: HelpSection = {
  area: 'Studio',
  rows: [
    { label: 'Workflows', text: 'Choose a workflow to see its steps before running it. Run workflow starts it; each step shows its state as it goes.' },
    { label: 'A step', text: 'Click it to see its details, cancel the run, or approve or reject a step that waits for you.' },
    { label: 'Knowledge', text: 'Add files or search terms to the project\'s knowledge. + and − choose which knowledge graphs the agent may use.' },
    { label: 'Research loop', text: 'Start one with a goal and where it runs. Stop halts it; pressing Stop twice does no harm.' },
  ],
};

const SESSION_LOGS: HelpRow = { label: 'Session logs', text: 'What the agent did in this session, newest last.' };

/** System, as it is on this backend: the acp program keeps no session log. */
function systemSection(backend: string): HelpSection {
  return {
    area: 'System',
    rows: [
      { label: 'Skills', text: 'Which skills are loaded into this chat; load or unload them.' },
      { label: 'MCP servers', text: 'The tool servers that are registered, their tools, and a health check.' },
      ...(backend === 'bridge' ? [SESSION_LOGS] : []),
    ],
  };
}

/** The overlay's sections for this backend and agent status. With the agent
 * down, what to do about it comes first. */
export function helpSections(backend: string, status: string): HelpSection[] {
  const agent = agentSection(backend, status);
  const box: HelpSection = {
    area: 'Message box',
    rows: composerHelpRows(backend).map(([label, text]) => ({ label, text })),
  };
  const rest = [chatSection(backend), box, STUDIO, systemSection(backend)];
  return status === 'disconnected' ? [agent, ...rest] : [...rest, agent];
}

/** The heading over the command list, true for the backend. */
export function commandListHeading(backend: string): string {
  return backend === 'bridge'
    ? 'Slash commands: type / in the message box; they run here'
    : 'Slash commands of the R4 console (most do not run in this view on acp: see Message box above)';
}
