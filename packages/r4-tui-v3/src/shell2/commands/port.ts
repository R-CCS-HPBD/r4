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
 */

import { type SlashBackend, createSlashAdapter } from "../composer/slash-adapter";
import type { SlashOutcome, SlashPort } from "../composer/types";
import type { OutputCollector } from "./output";
import { failedMark } from "../settings/active";
import { type Route, VERB_ROUTES, resolveRoute, splitCommand } from "./routes";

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

/** An error the dispatcher already printed is not toasted a second time. */
function settle(result: void | SlashOutcome, shown: readonly string[]): void | SlashOutcome {
  if (result?.kind === "error" && shown.includes(result.message)) return HANDLED;
  return result;
}

export function createCommandPort(opts: CommandPortOptions): SlashPort {
  const frozen = createSlashAdapter(opts.load);

  const forward = async (line: string): Promise<void | SlashOutcome> => {
    const output = opts.output;
    output.begin(line.trim());
    try {
      const result = await frozen.dispatch(line);
      return settle(result, output.held());
    } catch (error) {
      output.add(`${failedMark()} ${line.trim()}: ${errorText(error)}`);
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

  return {
    prime: () => primed,
    suggest: (line) => {
      start();
      return frozen.suggest(line);
    },
    isExact: (name) => Object.hasOwn(VERB_ROUTES, name.toLowerCase()) || frozen.isExact(name),
    dispatch: (line) => {
      // A path is prose; refused, it goes back into the composer.
      if (!splitCommand(line)) return opts.host.prose(line) ? HANDLED : { kind: "insert", text: line };
      const route = resolveRoute(line);
      if (route && opts.host.route(route)) return HANDLED;
      start();
      return forward(line);
    },
  };
}
