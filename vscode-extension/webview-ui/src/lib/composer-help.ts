/**
 * The Help overlay's "Chat composer" rows (review 2026-12-30, D8: help is
 * true for the screen it is on). Slash commands run in this view on the
 * bridge backend and are plain text to the agent on the other one, so the
 * rows are chosen by backend and never say both.
 */

const ESC_ROW: [string, string] = [
  'Esc',
  'Closes an open list or this help; stops a running reply. Esc Esc on an empty composer asks whether to rewind (Enter confirms)',
];

const ESC_ROW_ACP: [string, string] = ['Esc', 'Closes an open list or this help; stops a running reply'];

export function composerHelpRows(backend: string): Array<[string, string]> {
  if (backend === 'bridge') {
    return [
      ['/… text', 'Slash commands run here. Type / for the list'],
      ['Enter', 'Sends the message. With the / list open: runs an exact command, or completes the one you chose with ↑↓ (Tab always completes)'],
      ESC_ROW,
    ];
  }
  return [
    ['/… text', '/workflow, /loop, /session, /knowledge, /graph, /undo and /compact are answered here; any other / line is sent to the agent as plain text (the other slash commands run in the companion terminal, r4 chat)'],
    ['Enter', 'Sends the message. With the / list open: sends a name typed in full, or completes the one you chose with ↑↓ (Tab always completes)'],
    ESC_ROW_ACP,
  ];
}
