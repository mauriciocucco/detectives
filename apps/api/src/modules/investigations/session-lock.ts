/**
 * Per-session mutex that serializes write operations on the same session
 * to prevent lost-update race conditions from concurrent requests.
 *
 * Uses a promise-chain pattern: each new operation on a session waits for
 * the previous one to complete before starting. Different sessions run
 * independently with no contention.
 */
export class SessionLock {
  private readonly locks = new Map<string, Promise<void>>();

  async acquire<T>(sessionId: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.locks.get(sessionId) ?? Promise.resolve();
    let release: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });

    this.locks.set(sessionId, current);

    await previous;

    try {
      return await operation();
    } finally {
      release!();

      if (this.locks.get(sessionId) === current) {
        this.locks.delete(sessionId);
      }
    }
  }
}
