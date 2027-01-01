import { useState } from "react";

import type { WorkflowListState } from "../hooks/useWorkflowList";
import type { WorkflowListRow } from "../types";
import { WorkflowErrorDetails } from "./WorkflowErrorAlert";

export interface WorkflowPickerProps {
  list: WorkflowListState;
  /** The reference now in the field, to mark the chosen row. */
  selected: string;
  busy: boolean;
  onRetry(): void;
  onChoose(reference: string): void;
}

/** A filter box is only worth its row once the list is longer than a glance. */
const FILTER_FROM = 6;

function matches(row: WorkflowListRow, filter: string): boolean {
  const wanted = filter.trim().toLowerCase();
  return wanted === "" || `${row.name} ${row.description}`.toLowerCase().includes(wanted);
}

interface PickerRowProps {
  row: WorkflowListRow;
  selected: string;
  busy: boolean;
  onChoose(reference: string): void;
}

function VersionChoice({ row, value, busy, onChange }: {
  row: WorkflowListRow;
  value: string;
  busy: boolean;
  onChange(version: string): void;
}): React.JSX.Element {
  if (row.versions.length < 2) return <span className="r4-workflow-picker-version">version {value}</span>;
  return (
    <select
      className="r4-workflow-picker-version"
      aria-label={`Version of ${row.name}`}
      value={value}
      disabled={busy}
      onChange={(event) => onChange(event.target.value)}
    >
      {row.versions.map((version) => <option key={version} value={version}>version {version}</option>)}
    </select>
  );
}

function PickerRow({ row, selected, busy, onChoose }: PickerRowProps): React.JSX.Element {
  const [version, setVersion] = useState(row.version);
  const reference = `${row.name}@${version}`;
  const chosen = selected.trim() === reference;
  return (
    <li className="r4-workflow-picker-row" data-chosen={chosen ? "true" : "false"}>
      <div className="r4-workflow-picker-text">
        <strong>{row.name}</strong>
        {row.shared ? <span className="r4-workflow-picker-shared"> (shared with you)</span> : null}
        <span className="r4-workflow-picker-description">{row.description || "No description"}</span>
      </div>
      <VersionChoice row={row} value={version} busy={busy} onChange={setVersion} />
      <button
        className="r4-workflow-picker-choose"
        type="button"
        disabled={busy}
        aria-pressed={chosen}
        aria-label={`Use ${row.name} version ${version}`}
        onClick={() => onChoose(reference)}
      >
        {chosen ? "Chosen" : "Use"}
      </button>
    </li>
  );
}

function PickerRows({ rows, selected, busy, onChoose }: Omit<WorkflowPickerProps, "list" | "onRetry"> & {
  rows: readonly WorkflowListRow[];
}): React.JSX.Element {
  const [filter, setFilter] = useState("");
  const shown = rows.filter((row) => matches(row, filter));
  return (
    <>
      {rows.length >= FILTER_FROM ? (
        <>
          <label htmlFor="r4-workflow-picker-filter">Filter the list</label>
          <input id="r4-workflow-picker-filter" type="search" value={filter} onChange={(event) => setFilter(event.target.value)} />
        </>
      ) : null}
      <ul className="r4-workflow-picker-list" aria-label="Workflows you can run">
        {shown.map((row) => <PickerRow key={row.name} row={row} selected={selected} busy={busy} onChoose={onChoose} />)}
      </ul>
      {shown.length === 0 ? <p role="status">No workflow in the list matches “{filter.trim()}”.</p> : null}
    </>
  );
}

function PickerFailed({ error, onRetry }: { error: unknown; onRetry(): void }): React.JSX.Element {
  return (
    <div className="r4-workflow-picker-failed">
      <p role="status"><strong>The list of workflows could not be loaded.</strong> You can still type a workflow below.</p>
      <button className="r4-workflow-picker-retry" type="button" onClick={onRetry}>Retry</button>
      <WorkflowErrorDetails error={error} open={false} />
    </div>
  );
}

function PickerBody(props: WorkflowPickerProps): React.JSX.Element {
  const { list } = props;
  if (list.phase === "loading") return <p role="status">Loading the workflows you can run…</p>;
  if (list.phase === "failed") return <PickerFailed error={list.error} onRetry={props.onRetry} />;
  if (list.rows.length === 0) return <p role="status">No workflow is available to you in this project yet.</p>;
  return <PickerRows rows={list.rows} selected={props.selected} busy={props.busy} onChoose={props.onChoose} />;
}

/** The workflows the user may run: nothing has to be remembered from another screen. */
export function WorkflowPicker(props: WorkflowPickerProps): React.JSX.Element {
  return (
    <div className="r4-workflow-picker" data-list={props.list.phase}>
      <h3 id="r4-workflow-picker-title">Workflows you can run</h3>
      <PickerBody {...props} />
    </div>
  );
}
