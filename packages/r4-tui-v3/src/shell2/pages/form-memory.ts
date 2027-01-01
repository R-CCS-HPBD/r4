/**
 * What was typed into a run form, kept while the console is open (UX
 * review 2026-12-30, finding persona-11, decision D3: nothing the user
 * typed is lost). Framework-free.
 *
 * One Esc left the form, and opening it again showed the defaults: a typed
 * path was gone. The values of the fields the user edited are kept per
 * workflow and version; a form of that workflow opened again has them
 * back and says so on its prompt row. A run that started forgets them (the
 * next run begins from the defaults); a run that failed to start keeps
 * them. Nothing is written to disk.
 */

import type { RunField, RunForm } from "./types";

function keyOf(form: Pick<RunForm, "workflow" | "version">): string {
  return `${form.workflow}@${form.version}`;
}

function touchedValues(form: RunForm): Map<string, string> {
  const touched = new Set(form.touched ?? []);
  return new Map(form.fields.filter((field) => touched.has(field.name)).map((field) => [field.name, field.value]));
}

export class FormMemory {
  private readonly kept = new Map<string, Map<string, string>>();

  /** Keep the edited fields of `form`; a form with none keeps nothing. */
  keep(form: RunForm): void {
    const values = touchedValues(form);
    if (values.size === 0) this.kept.delete(keyOf(form));
    else this.kept.set(keyOf(form), values);
  }

  /** Something is kept for this form. */
  has(form: Pick<RunForm, "workflow" | "version">): boolean {
    return this.kept.has(keyOf(form));
  }

  forget(form: Pick<RunForm, "workflow" | "version">): void {
    this.kept.delete(keyOf(form));
  }

  /** `form` with the kept values in the fields the user has not edited in
   * it; the same object when there is nothing to bring back. Applying it
   * twice changes nothing more (fields may join the form later). */
  restore(form: RunForm): RunForm {
    const values = this.kept.get(keyOf(form));
    if (values === undefined) return form;
    const touched = new Set(form.touched ?? []);
    const back = (field: RunField): boolean => values.has(field.name) && !touched.has(field.name);
    const names = form.fields.filter(back).map((field) => field.name);
    if (names.length === 0) return form;
    const fields = form.fields.map((field) => (back(field) ? { ...field, value: values.get(field.name) ?? "" } : field));
    return { ...form, fields, touched: [...touched, ...names], restored: true };
  }
}
