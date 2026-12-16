import type { HostMessage, PrototypeMessage } from './sandboxBridge';
import type { SelectorPoints } from './pinSelector';

export interface FrameCapture {
  readonly selector: string | null;
  readonly x: number | null;
  readonly y: number | null;
}

interface Pending {
  readonly resolveReply: (reply: PrototypeMessage) => void;
  readonly resolveFallback: () => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

const EMPTY_CAPTURE: FrameCapture = { selector: null, x: null, y: null };

/**
 * Correlates host -> frame selector requests with the frame's replies. The frame is
 * untrusted and may never answer (a diagnostic frame, a legacy document without the
 * selector script), so every request carries a timeout and falls back cleanly to
 * coordinate-only behaviour.
 */
export class FrameSelectorClient {
  private readonly pending = new Map<string, Pending>();
  private seq = 0;

  constructor(
    private readonly post: (message: HostMessage) => boolean,
    private readonly timeoutMs = 1200,
  ) {}

  /** Consumes a selector reply; returns true when the message was one of ours. */
  handleReply(message: PrototypeMessage): boolean {
    if (message.type !== 'kiln.selector.captured' && message.type !== 'kiln.selector.rects') {
      return false;
    }
    const waiter = this.pending.get(message.requestId);
    if (waiter === undefined) return true;
    this.pending.delete(message.requestId);
    clearTimeout(waiter.timer);
    waiter.resolveReply(message);
    return true;
  }

  captureAt(x: number, y: number): Promise<FrameCapture> {
    const requestId = this.nextId();
    return this.send<FrameCapture>(
      { type: 'kiln.selector.at', requestId, x, y },
      requestId,
      EMPTY_CAPTURE,
      (reply) =>
        reply.type === 'kiln.selector.captured'
          ? { selector: reply.selector, x: reply.x, y: reply.y }
          : EMPTY_CAPTURE,
    );
  }

  resolve(selectors: readonly string[]): Promise<SelectorPoints> {
    const unique = [...new Set(selectors.filter((selector) => selector.length > 0))];
    if (unique.length === 0) return Promise.resolve({});
    const requestId = this.nextId();
    return this.send<SelectorPoints>(
      { type: 'kiln.selector.resolve', requestId, selectors: unique },
      requestId,
      {},
      (reply) => (reply.type === 'kiln.selector.rects' ? reply.rects : {}),
    );
  }

  dispose(): void {
    for (const waiter of this.pending.values()) {
      clearTimeout(waiter.timer);
      waiter.resolveFallback();
    }
    this.pending.clear();
  }

  private nextId(): string {
    this.seq += 1;
    return `sel_${this.seq}`;
  }

  private send<T>(
    message: HostMessage,
    requestId: string,
    fallback: T,
    decode: (reply: PrototypeMessage) => T,
  ): Promise<T> {
    return new Promise<T>((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        resolve(fallback);
      }, this.timeoutMs);
      this.pending.set(requestId, {
        resolveReply: (reply) => resolve(decode(reply)),
        resolveFallback: () => resolve(fallback),
        timer,
      });
      if (!this.post(message)) {
        clearTimeout(timer);
        this.pending.delete(requestId);
        resolve(fallback);
      }
    });
  }
}
