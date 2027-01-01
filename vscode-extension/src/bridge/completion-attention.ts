/** Completion attention for a bridge host, using the console's threshold. */

import {
  COMPLETION_ATTENTION_MIN_MS,
  shouldSignalCompletion,
} from "../../../packages/r4-tui-v3/src/lib/completion-attention";

export { COMPLETION_ATTENTION_MIN_MS };

export interface CompletionAttentionHooks {
  /** Read the setting at completion time, so an opt-out takes effect at once. */
  enabled(): boolean;
  /** Raise the editor's attention signal; failures are best-effort. */
  notify(): void | Promise<void>;
}

export interface CompletionAttentionClock {
  now(): number;
}

/**
 * Track one turn at a time. Only start → successful finish can notify; an
 * error or an idle notification without a start leaves no signal behind.
 */
export class CompletionAttention {
  private startedAt: number | null = null;

  constructor(
    private readonly hooks: CompletionAttentionHooks,
    private readonly clock: CompletionAttentionClock,
  ) {}

  start(): void {
    this.startedAt = this.clock.now();
  }

  finish(success = true): void {
    if (!success) {
      this.fail();
      return;
    }
    if (this.startedAt === null) return;
    const startedAt = this.startedAt;
    this.startedAt = null;
    try {
      const elapsedMs = this.clock.now() - startedAt;
      if (!shouldSignalCompletion(elapsedMs, this.hooks.enabled())) return;
      void Promise.resolve(this.hooks.notify()).catch(() => undefined);
    } catch {
      // Attention is best-effort and must never fail a completed turn.
    }
  }

  fail(): void {
    this.startedAt = null;
  }
}
