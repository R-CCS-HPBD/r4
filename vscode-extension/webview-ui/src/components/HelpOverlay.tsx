/**
 * Help overlay: what this view can do, in the words of the screen, and what
 * to do when the agent is not running (review 2026-12-30, D8). Its rows come
 * from `lib/help-content` (true for the backend in use); the command list
 * under them is the one that runs here.
 */

import { useEffect, useMemo, type ReactElement } from 'react';
import { openSetting, refresh, refreshSystem, restartAgent } from '@/lib/actions';
import { commandListHeading, helpSections, type HelpRow } from '@/lib/help-content';
import { useApp, useAppDispatch, type AppState } from '@/state/store';

type Dispatch = ReturnType<typeof useAppDispatch>;

const ROW_ACTIONS: Record<NonNullable<HelpRow['action']>, { label: string; run: (dispatch: Dispatch) => void }> = {
  restart: { label: 'Restart agent', run: (dispatch) => restartAgent(dispatch) },
  reload: { label: 'Reload', run: () => refresh() },
  backendSetting: { label: 'Open the setting', run: () => openSetting('r4.agent.backend') },
};

function RowAction({ action, onClose }: { action: HelpRow['action']; onClose: () => void }): ReactElement | null {
  const dispatch = useAppDispatch();
  if (!action) return null;
  const { label, run } = ROW_ACTIONS[action];
  const click = (): void => {
    run(dispatch);
    onClose();
  };
  return (
    <button type="button" className="r4-btn r4-help-row-action" onClick={click}>
      {label}
    </button>
  );
}

interface CommandRow {
  name: string;
  help: string;
}

/** The commands to list: on the bridge backend the live catalog (they run
 * here); otherwise the console's catalog as the System tab has it. */
export function helpCommandRows(state: Pick<AppState, 'extras' | 'system'>): CommandRow[] {
  const { extras, system } = state;
  if (extras.backend === 'bridge' && extras.slashCatalog.length > 0) {
    return extras.slashCatalog.map((command) => ({ name: command.name, help: command.hint }));
  }
  return system.commands.map((command) => ({ name: command.name, help: command.help }));
}

/** Esc closes the overlay wherever the focus is (review 2026-12-30, D8). */
function useEscToClose(onClose: () => void): void {
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      onClose();
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [onClose]);
}

function CommandList({ rows, heading }: { rows: CommandRow[]; heading: string }): ReactElement | null {
  if (rows.length === 0) return null;
  return (
    <div className="r4-system-command-group">
      <div className="r4-help-heading">{heading}</div>
      <ul className="r4-system-tool-list">
        {rows.map((command) => (
          <li key={command.name}>
            <code>/{command.name}</code>
            <span className="r4-studio-hint"> — {command.help}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export default function HelpOverlay(props: { onClose: () => void }): ReactElement {
  const { system, extras, status } = useApp();
  const sections = useMemo(() => helpSections(extras.backend, status), [extras.backend, status]);
  const commands = helpCommandRows({ extras, system });
  const needsCatalog = extras.backend !== 'bridge' && !system.loadedOnce && status === 'ready';

  // On acp the console's catalog comes with the System list: fetch it once,
  // and only from an agent that is running (Help must open without an error).
  useEffect(() => {
    if (needsCatalog) refreshSystem();
  }, [needsCatalog]);

  useEscToClose(props.onClose);

  return (
    <div className="r4-help-backdrop" role="presentation" onClick={props.onClose}>
      <div
        className="r4-help-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Help — what can I do here?"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="r4-help-head">
          <strong>What can I do here?</strong>
          <button type="button" className="r4-btn" onClick={props.onClose} title="Close help (Esc)" aria-label="Close help">
            ✕
          </button>
        </div>
        <div className="r4-help-body" tabIndex={0}>
          {sections.map((section) => (
            <div key={section.area} className="r4-system-command-group">
              <div className="r4-help-heading">{section.area}</div>
              <ul className="r4-system-tool-list">
                {section.rows.map((row) => (
                  <li key={row.label}>
                    <strong>{row.label}</strong>
                    <span className="r4-studio-hint"> — {row.text}</span>
                    <RowAction action={row.action} onClose={props.onClose} />
                  </li>
                ))}
              </ul>
            </div>
          ))}
          <CommandList rows={commands} heading={commandListHeading(extras.backend)} />
        </div>
      </div>
    </div>
  );
}
