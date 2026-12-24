const QUEUE_IDLE_MS = 30_000;
const QUEUE_DEADLINE_MS = 90_000;

type WaitingQuery = {
  start: () => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};

/** Bound relay history bursts and queued work on each authenticated connection. */
export class RelayQueryQueue {
  private active = 0;
  private readonly waiting: WaitingQuery[] = [];
  private closed: Error | null = null;
  private lastProgressAt = 0;

  // A history page can keep both slots occupied longer than the idle limit.
  // Record progress once per connection, without rearming every waiter's timer.
  noteProgress(): void {
    if (this.waiting.length > 0) this.lastProgressAt = Date.now();
  }

  run<T>(work: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      if (this.closed) {
        reject(this.closed);
        return;
      }
      if (this.waiting.length >= 512) {
        reject(new Error("Relay query queue is full; retry shortly"));
        return;
      }
      const start = () => {
        this.active++;
        void Promise.resolve()
          .then(work)
          .then(resolve, reject)
          .finally(() => {
            this.active--;
            const next = this.waiting.shift();
            if (next) {
              this.noteProgress();
              clearTimeout(next.timer);
              next.start();
            }
          });
      };
      if (this.active < 2) {
        start();
        return;
      }
      const deadline = Date.now() + QUEUE_DEADLINE_MS;
      const checkTimeout = () => {
        const expiresAt = Math.min(
          deadline,
          this.lastProgressAt + QUEUE_IDLE_MS,
        );
        const remaining = expiresAt - Date.now();
        if (remaining > 0) {
          entry.timer = setTimeout(checkTimeout, remaining);
          return;
        }
        const index = this.waiting.indexOf(entry);
        if (index !== -1) this.waiting.splice(index, 1);
        reject(new Error("Relay query queue timed out"));
      };
      const entry: WaitingQuery = {
        start,
        reject,
        timer: setTimeout(checkTimeout, QUEUE_IDLE_MS),
      };
      this.waiting.push(entry);
    });
  }

  close(error: Error): void {
    this.closed = error;
    for (const entry of this.waiting.splice(0)) {
      clearTimeout(entry.timer);
      entry.reject(error);
    }
  }
}
