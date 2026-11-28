/**
 * Typed field picking for wire payloads (reducer rule 9).
 *
 * A payload comes off a wire, so the reducer trusts no field of it. Every
 * field a handler stores has a parser here: it returns the value as the
 * contract types it, or `undefined` when the value does not fit. `pick`
 * keeps the fields that parse and drops the rest, so a string stays a
 * string all the way to the renderer and an unnamed key never enters the
 * state. Nested objects (`usage`, `tool`, `error`, ...) are picked by name
 * the same way.
 */

export type Rec = Record<string, unknown>;

/** The wire value as the contract types it, or undefined when it does not fit. */
export type Parse = (value: unknown) => unknown;
export type Spec = Readonly<Record<string, Parse>>;

export function isRecord(value: unknown): value is Rec {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

export const str: Parse = (value) => (typeof value === "string" ? value : undefined);

/** A non-empty string: an id, or an open kind name. */
export const id: Parse = (value) => (isId(value) ? value : undefined);

/** A finite number: NaN and the infinities do not survive JSON. */
export const num: Parse = (value) => (typeof value === "number" && Number.isFinite(value) ? value : undefined);

export const bool: Parse = (value) => (typeof value === "boolean" ? value : undefined);

/** A positive safe integer, as an op's `seq` is. */
export const seqNo: Parse = (value) => (Number.isSafeInteger(value) && (value as number) > 0 ? value : undefined);

export function oneOf(values: readonly string[]): Parse {
  return (value) => (values.includes(value as string) ? value : undefined);
}

/** An array whose every item parses; one bad item rejects the whole list. */
export function list(item: Parse): Parse {
  return (value) => {
    if (!Array.isArray(value)) return undefined;
    const items = value.map(item);
    return items.includes(undefined) ? undefined : items;
  };
}

/** An object picked by name. It is rejected when a `required` field is
 * missing or of the wrong type; a wrong `optional` field is left out. */
export function shape(required: Spec, optional: Spec = {}): Parse {
  const needed = Object.keys(required).length;
  return (value) => {
    if (!isRecord(value)) return undefined;
    const need = pick(value, required);
    if (Object.keys(need).length < needed) return undefined;
    return { ...need, ...pick(value, optional) };
  };
}

/** The fields of `source` that `spec` names and that parse. `null` is kept
 * only for the keys in `clearable`, where it means "remove this field";
 * any other null, a missing key and a value of the wrong type are dropped. */
export function pick(source: Rec, spec: Spec, clearable: readonly string[] = []): Rec {
  const out: Rec = {};
  for (const key of Object.keys(spec)) {
    if (!Object.hasOwn(source, key)) continue;
    const raw = source[key];
    const value = raw === null && clearable.includes(key) ? null : (spec[key] as Parse)(raw);
    if (value !== undefined) out[key] = value;
  }
  return out;
}

/** `base` with `fields` laid over it; a null field is removed. */
export function merge<T extends object>(base: T, fields: Rec): T {
  const out = { ...base } as Rec;
  for (const [key, value] of Object.entries(fields)) {
    if (value === null) delete out[key];
    else out[key] = value;
  }
  return out as T;
}
