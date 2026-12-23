/**
 * Display-safe text. Model replies, tool arguments and tool output are
 * untrusted, and a client paints a span's characters as they are: an ESC in
 * one reaches a terminal as a live control sequence (an OSC 52 reply wrote
 * the user's clipboard in the classic shell, 2026-10-21). Ops that arrive
 * over SSE pass no reviver, so the renderer cleans what it draws itself.
 *
 * The rules are those of the classic shell's `terminal-safe.ts`: SGR colour
 * codes are dropped, every other C0 or C1 control becomes its visible
 * Control Picture (␛ ␇ ␈ …), CR and CRLF become newlines. Beyond them a tab
 * becomes four blanks, so the width of a row is the width that is painted,
 * and a newline stays only in the fields that are drawn as several rows.
 *
 * `makeCtx` cleans the view and the UI state once; every builder reads them
 * from the context, so no span holds a control character.
 */

/** Any C0 control, DEL, or the C1 range. */
const CONTROL = /[\x00-\x1f\x7f-\x9f]/;
/** The same without tab and newline: what is shown as a picture. */
const PICTURED_ALL = /[\x00-\x08\x0b-\x1f\x7f-\x9f]/g;
/** SGR (colour, weight) only: ESC [ params m. */
const SGR_ALL = /\x1b\[[0-9;:]*m/g;
const TAB = "    ";

/** The visible stand-in for one control character. */
function picture(ch: string): string {
  const code = ch.charCodeAt(0);
  if (code < 0x20) return String.fromCharCode(0x2400 + code);
  return code === 0x7f ? "␡" : "�";
}

/** `text` with nothing a terminal would execute. A newline is kept when
 * `multiline`; else the text is one line (a trailing newline is dropped, an
 * inner one is a blank). */
export function safeText(text: string, multiline = false): string {
  if (!CONTROL.test(text)) return text;
  const clean = text.replace(/\r\n?/g, "\n").replace(SGR_ALL, "").replaceAll("\t", TAB).replace(PICTURED_ALL, picture);
  return multiline ? clean : clean.replace(/\n+$/, "").replace(/\n+/g, " ");
}

/** The fields drawn as several rows: a block's `body`, an Ask's `preview`,
 * a turn's `user` text, and the composer's `input` and `queued` messages. */
const MULTILINE_KEYS = new Set(["body", "args", "preview", "user", "input", "queued"]);

/** Cleaned objects by source object, one map per line mode: the reducer
 * replaces only what changed, so a new render cleans only the new parts. */
const CACHES = [new WeakMap<object, unknown>(), new WeakMap<object, unknown>()] as const;

function safeList(list: readonly unknown[], multiline: boolean): unknown {
  const out = list.map((item) => safeValue(item, multiline));
  return out.every((item, index) => item === list[index]) ? list : out;
}

/** Keys are cleaned too: ids come off the wire and are printed (a Task with
 * no title shows its id). `fromEntries` defines own keys, so an id such as
 * `__proto__` stays a row. */
function safeRecord(record: Record<string, unknown>): unknown {
  const source = Object.entries(record);
  const entries = source.map(([key, value]): [string, unknown] => [
    safeText(key),
    safeValue(value, MULTILINE_KEYS.has(key)),
  ]);
  const same = source.every(([key, value], index) => {
    const entry = entries[index] as [string, unknown];
    return entry[0] === key && entry[1] === value;
  });
  return same ? record : Object.fromEntries(entries);
}

function safeValue(value: unknown, multiline: boolean): unknown {
  if (typeof value === "string") return safeText(value, multiline);
  if (typeof value !== "object" || value === null) return value;
  const cache = CACHES[multiline ? 1 : 0];
  if (cache.has(value)) return cache.get(value);
  const out = Array.isArray(value) ? safeList(value, multiline) : safeRecord(value as Record<string, unknown>);
  cache.set(value, out);
  return out;
}

/** JSON-shaped data with every string display-safe. Nothing is mutated; a
 * value with nothing to clean is returned as it is. */
export function safeData<T>(value: T): T {
  return safeValue(value, false) as T;
}
