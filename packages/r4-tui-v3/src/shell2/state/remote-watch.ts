/**
 * The watch of a remote (frontend-venue) session (ADR-046 A2, ADR-099 D-8;
 * shell2 parity 2026-12-04, gaps C1–C3). A remote turn does not stream on
 * the bridge's wire: the console polls, and every reply goes through the
 * runtime's `request`, so the core projection folds it (core
 * `project/remote.ts`).
 *
 * One tick, while a remote turn is open or the worker waits on this
 * console:
 * - `session.venue_sync` while a turn is open (its text, its end);
 * - `session.venue_questions` while the worker's phase is `awaiting_user`;
 * - `session.venue_approvals` while it is `awaiting_approval`.
 *
 * A failed read is not drawn: the next tick asks again (the classic watcher
 * ended the turn on a failed sync; here Esc Esc stops watching instead).
 * Never two ticks at once; nothing after `stop()`.
 */

type Rec = Record<string, unknown>;

/** Poll cadence while a remote turn runs (classic `REMOTE_POLL_MS`). */
export const REMOTE_POLL_MS = 1_500;
/** While no turn runs and the worker waits on a question or an approval. */
export const REMOTE_IDLE_POLL_MS = 3_000;
const SYNC_TIMEOUT_MS = 30_000;
const ASKS_TIMEOUT_MS = 15_000;

export interface RemotePorts {
  request(method: string, params: Rec, timeoutMs: number): Promise<unknown>;
  /** The bridge is up and the session on screen is a remote one. */
  live(): boolean;
  /** A remote turn of that session is open. */
  turnOpen(): boolean;
  /** The worker's last known phase (`awaiting_user`, …). */
  phase(): string;
}

export interface RemoteTiming {
  turnMs?: number;
  idleMs?: number;
}

const WAITING = new Set(["awaiting_user", "awaiting_approval"]);

export class RemoteWatch {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private running = false;
  private stopped = false;
  private turnWasOpen = false;
  private readonly turnMs: number;
  private readonly idleMs: number;

  constructor(
    private readonly ports: RemotePorts,
    timing: RemoteTiming = {},
  ) {
    this.turnMs = timing.turnMs ?? REMOTE_POLL_MS;
    this.idleMs = timing.idleMs ?? REMOTE_IDLE_POLL_MS;
  }

  /** Something changed: start ticking when there is something to watch. */
  arm(): void {
    const turnOpen = this.ports.turnOpen();
    if (!turnOpen) this.turnWasOpen = false;
    if (this.stopped || this.timer !== null || this.running || !this.wanted()) return;
    const firstTurnTick = turnOpen && !this.turnWasOpen;
    this.turnWasOpen = turnOpen;
    const ms = firstTurnTick ? 0 : turnOpen ? this.turnMs : this.idleMs;
    this.timer = setTimeout(() => void this.tick(), ms);
    (this.timer as { unref?: () => void }).unref?.();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }

  /** One tick now (tests, and the first tick after a queued turn). */
  async tick(): Promise<void> {
    this.timer = null;
    if (this.running || !this.wanted()) return;
    this.running = true;
    try {
      await this.once();
    } finally {
      this.running = false;
      this.arm();
    }
  }

  private wanted(): boolean {
    return this.ports.live() && (this.ports.turnOpen() || WAITING.has(this.ports.phase()));
  }

  private async once(): Promise<void> {
    if (this.ports.turnOpen()) await this.quiet("session.venue_sync", SYNC_TIMEOUT_MS);
    const phase = this.ports.phase();
    if (phase === "awaiting_user") await this.quiet("session.venue_questions", ASKS_TIMEOUT_MS);
    if (phase === "awaiting_approval") await this.quiet("session.venue_approvals", ASKS_TIMEOUT_MS);
  }

  private async quiet(method: string, timeoutMs: number): Promise<void> {
    try {
      await this.ports.request(method, {}, timeoutMs);
    } catch {
      // the next tick asks again
    }
  }
}
