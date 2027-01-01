/**
 * The reads a page makes beside its own (`/status`'s rows, the endpoints,
 * the snapshot; 2026-12-25). A beat asks every five seconds and a read may
 * take thirty: without a guard six of each were on their way at once, and
 * an old answer that came last put the rows back.
 *
 * One read per key is out at a time, and an answer older than one already
 * used is dropped. The caller puts the session in the key.
 */
export class Reads {
  private readonly out = new Map<string, number>();
  private readonly used = new Map<string, number>();
  private issued = 0;

  /** The number of a read that starts now; for a read the caller sends itself. */
  stamp(): number {
    this.issued += 1;
    return this.issued;
  }

  /** The answer of read `at` may be used: no later read of `key` answered
   * before it. It counts as used from here on. */
  take(key: string, at: number): boolean {
    if (at < (this.used.get(key) ?? 0)) return false;
    this.used.set(key, at);
    return true;
  }

  /** Send a read of `key` unless one is out; `again` sends it all the same
   * (an action changed what the one on its way will say). */
  run(key: string, ask: () => Promise<unknown>, done: (reply: unknown) => void, failed: (err: unknown) => void = () => undefined, again = false): void {
    if (!again && (this.out.get(key) ?? 0) > 0) return;
    const at = this.stamp();
    this.out.set(key, (this.out.get(key) ?? 0) + 1);
    const ended = (): void => void this.out.set(key, (this.out.get(key) ?? 1) - 1);
    ask().then(
      (reply) => {
        ended();
        if (this.take(key, at)) done(reply);
      },
      (err: unknown) => {
        ended();
        // A failure is not an answer: an older read may still give one.
        if (at >= (this.used.get(key) ?? 0)) failed(err);
      },
    );
  }
}
