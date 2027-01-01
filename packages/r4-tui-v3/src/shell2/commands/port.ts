/**
 * shell2's slash port (lane UX-S6c): the composer's `SlashPort` over the
 * frozen `commands/slash.ts`.
 *
 * Enter on a `/line`:
 * 1. A navigation verb (`routes.ts`) is a route: Tasks, Sessions, help,
 *    the palette, quit, a page or a toast naming the replacement. The
 *    frozen dispatcher is not called, so no row is written anywhere. A page
 *    that is not mounted yet (lane UX-S6a) lets the line through to 2.
 * 2. Every other line goes to the frozen dispatcher, as typed, through the
 *    classic chat entry (`actions.dispatchSlashFromChat`: pickers first,
 *    then `dispatchSlashCommand`). What it prints is gathered by the
 *    output collector while it runs and shown when it answers (`output.ts`).
 *
 * Completion rows and the exact-name test are the composer's adapter's
 * (`composer/slash-adapter.ts`) on the same backend; the route verbs count
 * as exact even before the catalog has loaded.
 *
 * 2026-12-30 (UX review, rubric-10): once the catalog has loaded, a name
 * that is no command is not forwarded. The line goes back into the
 * composer and a toast names the nearest command (`/hlep` → `/help`,
 * `/auth` → `/login`) or where the list is. Before the catalog has loaded
 * nothing can be called unknown: the port waits for it, then judges the
 * name the same way (2026-12-31; it forwarded the line, which was lost);
 * only when the load failed is the line forwarded, and the dispatcher says
 * why. The
 * dispatcher's `Command not handled: <line>` is said in words (`settle`).
 */

import { type SlashBackend, createSlashAdapter } from "../composer/slash-adapter";
import { unknownCommandText } from "../composer/slash-order";
import type { SlashOutcome, SlashPort } from "../composer/types";
import type { OutputCollector } from "./output";
import { redactSlashSecrets, scrubSecrets, secretValues } from "../../lib/secret-redact";
import { failedMark } from "../settings/active";
import { type Route, VERB_ROUTES, canonicalCommand, canonicalLine, resolveRoute, splitCommand } from "./routes";

export interface RouteHost {
  /** Show the route; false when it cannot be shown here (a page that is
   * not mounted), and the line goes to the frozen dispatcher. */
  route(route: Route): boolean;
  /** A line that starts with `/` but is not a command (`/home/me/x.csv has
   * what columns?`): a message. True: the shell took it. */
  prose(line: string): boolean;
}

export interface CommandPortOptions {
  host: RouteHost;
  output: OutputCollector;
  /** The frozen backend, loaded on first use (`classic.ts`). */
  load: () => Promise<SlashBackend>;
}

const HANDLED: SlashOutcome = { kind: "handled" };

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The credentials of a typed line: the words its masked form dropped
 * (`/login <token>`) and the flag values `secretValues` finds. An error
 * that repeats one (`refused <token>`) is scrubbed with them. */
function maskedWords(typed: string, masked: string): string[] {
  const dropped = typed.split(/\s+/u).filter((word) => word.length >= 4 && !masked.includes(word));
  return [...secretValues(typed), ...dropped];
}

/** What the frozen dispatcher answers when the companion took a command
 * and neither ran it nor printed anything (`commands/slash.ts`). */
const NOT_HANDLED = "Command not handled:";

/** `✗ /endpoint stop x was not run: …`: what happened and one next step
 * (2026-12-30: it said `Command not handled: <line>` and no more). */
export function notRunText(title: string): string {
  const name = splitCommand(title)?.name ?? "";
  const next = name === "" ? "/help lists the commands" : `/help ${name} shows its forms`;
  return `${failedMark()} ${title} was not run: the backend did not accept it · ${next}`;
}

/** An error the dispatcher already printed is not toasted a second time;
 * `Command not handled` is said in words, where it was printed too. */
function settle(result: void | SlashOutcome, output: OutputCollector, title: string): void | SlashOutcome {
  if (result?.kind !== "error") return result;
  const said = result.message.startsWith(NOT_HANDLED) ? notRunText(title) : result.message;
  if (said !== result.message && output.reword(result.message, said)) return HANDLED;
  if (output.held().includes(result.message)) return HANDLED;
  return said === result.message ? result : { kind: "error", message: said };
}

export function createCommandPort(opts: CommandPortOptions): SlashPort {
  const frozen = createSlashAdapter(opts.load);

  /** `typed` titles the output (a credential masked); `line`, the typed
   * line under its canonical name, goes to the frozen dispatcher. */
  const forward = async (line: string, typed: string): Promise<void | SlashOutcome> => {
    const output = opts.output;
    const title = redactSlashSecrets(typed.trim());
    output.begin(title);
    try {
      const result = await frozen.dispatch(line);
      return settle(result, output, title);
    } catch (error) {
      output.add(scrubSecrets(`${failedMark()} ${title}: ${errorText(error)}`, maskedWords(typed, title)));
      return HANDLED;
    } finally {
      output.end();
    }
  };

  // The catalog loads when the user first types `/` (or runs a command),
  // not when the composer mounts: a console that never types a command
  // never loads the classic store. `prime` answers once it has loaded.
  let loaded: (() => void) | null = null;
  const primed = new Promise<void>((resolve) => (loaded = resolve));
  let started = false;
  const start = (): void => {
    if (started) return;
    started = true;
    const done = (): void => loaded?.();
    void (frozen.prime?.() ?? Promise.resolve()).then(done, done);
  };

  /** A name that is no command, once the catalog can say so. */
  const unknown = (name: string): boolean => frozen.loaded() && !Object.hasOwn(VERB_ROUTES, name) && !frozen.isExact(name);

  /** Nothing runs: the toast names the nearest command and the line goes
   * back into the composer. The toast is a failure: it stays until a key. */
  const refuse = (line: string, name: string): SlashOutcome => {
    opts.host.route({ kind: "toast", text: `${failedMark()} ${unknownCommandText(name, frozen.nearest?.(name))}` });
    return { kind: "insert", text: line };
  };

  /** A name that is no command is refused; any other line is forwarded.
   * An alias runs as its command: `/model x` is `/models x`. */
  const judged = (line: string, typed: string, name: string): SlashOutcome | Promise<void | SlashOutcome> =>
    unknown(name) ? refuse(line, typed) : forward(canonicalLine(line), line);

  return {
    prime: () => primed,
    suggest: (line) => {
      start();
      return frozen.suggest(line);
    },
    isExact: (name) => Object.hasOwn(VERB_ROUTES, name.toLowerCase()) || frozen.isExact(name),
    hint: (line, rows) => frozen.hint?.(line, rows) ?? null,
    nearest: (name) => frozen.nearest?.(name),
    dispatch: (line) => {
      // A route first: `/?` is help although it is no `/name`.
      const route = resolveRoute(line);
      if (route && opts.host.route(route)) return HANDLED;
      // A path is prose; refused, it goes back into the composer.
      const parsed = splitCommand(line);
      if (!parsed) return opts.host.prose(line) ? HANDLED : { kind: "insert", text: line };
      if (frozen.loaded()) return judged(line, parsed.name, canonicalCommand(parsed).name);
      // Nothing can be called unknown before the catalog is in: wait for
      // it, then judge the name the same way (2026-12-31: a mistyped first
      // command was forwarded and its line lost). A load that failed
      // forwards, and the dispatcher says why.
      start();
      return primed.then(() => judged(line, parsed.name, canonicalCommand(parsed).name));
    },
  };
}
