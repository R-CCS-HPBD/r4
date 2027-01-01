/**
 * The tour keeps its place after a command it offered (UX review
 * 2026-12-30, persona-15). Enter on a tour step closes the tour and puts
 * the step's command in the composer; nothing said that `/tour` comes back
 * where it was. The tour itself is the classic component
 * (`components/tour-wizard.tsx`); its notice passes shell2's sinks, so the
 * place is said there: once when the command is handed over, and once more
 * when that command has run.
 */

/** Where the tour is: the step on screen (from 0) and how many there are. */
export interface TourPlace {
  index: number;
  total: number;
}

export interface TourFollow {
  /** A draft a classic action put in the composer. */
  drafted(text: string): void;
  /** A notice of the classic store: the toast for the tour's hand-over,
   * undefined for any other notice. */
  offered(notice: string): string | undefined;
  /** A line ran: what to say when it is the command the tour offered and
   * the first line run since. */
  ran(line: string): string | undefined;
  /** Where the tour is read from (the classic store, once it is loaded). */
  bind(place: (() => TourPlace) | null): void;
}

const OFFER = /^tour: command "(.*)" is in the composer/u;

/** `step 3 of 43`; "" when the place is not known. */
function stepWords(step: number, place: TourPlace | undefined): string {
  return place === undefined ? "" : `step ${Math.min(step, place.total)} of ${place.total}`;
}

export function createTourFollow(): TourFollow {
  let draft = "";
  let pending: string | null = null;
  let place: (() => TourPlace) | null = null;
  return {
    drafted(text) {
      draft = text;
    },
    offered(notice) {
      const shown = OFFER.exec(notice)?.[1];
      if (shown === undefined) return undefined;
      pending = draft.trim() || shown;
      // The notice comes before the tour moves on: it comes back one step later.
      const at = place?.();
      const step = stepWords((at?.index ?? 0) + 2, at);
      return `tour: "${shown}" is in the composer · enter runs it · /tour comes back${step === "" ? "" : ` at ${step}`}`;
    },
    ran(line) {
      if (pending === null) return undefined;
      // The remark follows the hand-over or it is not made: the first line
      // run after the offer ends it, whatever it is (`/tour` too: the tour
      // is back). Left pending, it was said of a `/mode` typed much later.
      const offered = pending;
      pending = null;
      if (line.trim() !== offered) return undefined;
      const at = place?.();
      const step = stepWords((at?.index ?? 0) + 1, at);
      return `/tour continues the tour${step === "" ? "" : ` (${step})`}`;
    },
    bind(next) {
      place = next;
    },
  };
}

/** The one of this process: the classic store is one per process too. */
export const TOUR_FOLLOW: TourFollow = createTourFollow();
