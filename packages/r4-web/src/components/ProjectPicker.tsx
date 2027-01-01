/**
 * The project the pages show, in the title bar of every page: chosen from
 * the person's projects. When the list cannot be read the project is typed
 * instead, and taken on Enter or on leaving the field, never per keystroke.
 * Every change is said in a line under the field ("Showing project …"),
 * a change made by a link (`/graph?project=…`) included.
 */

import { useEffect, useState, type KeyboardEvent } from "react";
import { getSelectedProject, setSelectedProject } from "../companion/project";
import { lastProjects, listMyProjects, type ProjectChoice, type ProjectsOutcome } from "../companion/projects";
import { useProjectChange, useSelectedProject } from "./useSelectedProject";

export const PROJECT_FIELD_ID = "project-selector";

export type Offer =
  | { status: "loading" }
  | { status: "ready"; projects: ProjectChoice[] }
  | { status: "unavailable" };

interface Note {
  text: string;
  error: boolean;
}
const NO_NOTE: Note = { text: "", error: false };

export interface ProjectOption {
  id: string;
  label: string;
}

function optionLabel(choice: ProjectChoice): string {
  return choice.name && choice.name !== choice.id ? `${choice.name} (${choice.id})` : choice.id;
}

/**
 * What the list offers: the person's projects, and the selected project even
 * when it is not one of them, marked. `null`: the list is not here yet.
 */
export function projectOptions(projects: ProjectChoice[] | null, selected: string): ProjectOption[] {
  if (projects === null) return [{ id: selected, label: selected }];
  const options = projects.map((choice) => ({ id: choice.id, label: optionLabel(choice) }));
  if (projects.some((choice) => choice.id === selected)) return options;
  return [{ id: selected, label: `${selected} (not in your projects)` }, ...options];
}

export type Typed = { kind: "empty" } | { kind: "same" } | { kind: "change"; id: string };

/** What a typed project means once the field is left or Enter is pressed. */
export function typedProject(draft: string, selected: string): Typed {
  const id = draft.trim();
  if (!id) return { kind: "empty" };
  return id === selected ? { kind: "same" } : { kind: "change", id };
}

/** The control a page starts with: what the last request found, until this one ends. */
export function firstOffer(last: ProjectsOutcome): Offer {
  if (last === null) return { status: "loading" };
  return last === "unavailable" ? { status: "unavailable" } : { status: "ready", projects: last };
}

function useProjectOffer(): Offer {
  const [offer, setOffer] = useState<Offer>(() => firstOffer(lastProjects()));
  useEffect(() => {
    let shown = true;
    listMyProjects().then(
      (projects) => { if (shown) setOffer({ status: "ready", projects }); },
      () => { if (shown) setOffer({ status: "unavailable" }); },
    );
    return () => { shown = false; };
  }, []);
  return offer;
}

function ProjectSelect({ offer, selected, onChoose }: {
  offer: Exclude<Offer, { status: "unavailable" }>;
  selected: string;
  onChoose: (id: string) => void;
}) {
  const options = projectOptions(offer.status === "ready" ? offer.projects : null, selected);
  return (
    <select
      id={PROJECT_FIELD_ID}
      className="r4-project-input"
      value={selected}
      aria-busy={offer.status === "loading" || undefined}
      onChange={(event) => onChoose(event.target.value)}
    >
      {options.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
    </select>
  );
}

/** The list is unavailable: the project is typed. */
function ProjectTyped({ selected, onChoose, onNote }: {
  selected: string;
  onChoose: (id: string) => void;
  onNote: (note: Note) => void;
}) {
  const [draft, setDraft] = useState(selected);
  useEffect(() => setDraft(selected), [selected]);

  const take = () => {
    const typed = typedProject(draft, selected);
    setDraft(selected);
    if (typed.kind === "change") onChoose(typed.id);
    if (typed.kind === "empty") {
      onNote({ text: `Project cannot be empty: still showing project ${selected}.`, error: true });
    }
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") take();
    if (event.key === "Escape") setDraft(selected);
  };
  return (
    <input
      id={PROJECT_FIELD_ID}
      className="r4-project-input"
      value={draft}
      autoComplete="off"
      aria-describedby="project-selector-hint"
      onChange={(event) => setDraft(event.target.value)}
      onKeyDown={onKeyDown}
      onBlur={take}
    />
  );
}

export function ProjectPicker() {
  const selected = useSelectedProject();
  const offer = useProjectOffer();
  const [note, setNote] = useState<Note>(NO_NOTE);
  // Said for every change of the selection, whoever made it (a link too).
  useProjectChange(() => setNote({ text: `Showing project ${getSelectedProject()}.`, error: false }));
  const choose = (id: string) => setSelectedProject(id);
  return (
    <div className="r4-project">
      <div className="r4-project-field">
        <label htmlFor={PROJECT_FIELD_ID}>Project</label>
        {offer.status === "unavailable"
          ? <ProjectTyped selected={selected} onChoose={choose} onNote={setNote} />
          : <ProjectSelect offer={offer} selected={selected} onChoose={choose} />}
      </div>
      {offer.status === "unavailable" && (
        <p id="project-selector-hint" className="r4-project-note">
          Project list unavailable: type a project id, then press Enter.
        </p>
      )}
      <p role="status" className="r4-project-note">{note.error ? "" : note.text}</p>
      {note.error && <p role="alert" className="r4-project-note r4-field-error">{note.text}</p>}
    </div>
  );
}
