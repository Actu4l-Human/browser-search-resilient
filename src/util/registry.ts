interface PendingTask {
  promise: Promise<unknown>;
  cancel?: () => Promise<void> | void;
}

class InFlightRegistry {
  private readonly tasks = new Set<PendingTask>();
  private readonly onEmpty = new Set<() => void>();

  register<T>(promise: Promise<T>, cancel?: () => Promise<void> | void): Promise<T> {
    const task: PendingTask = { promise };
    if (cancel) task.cancel = cancel;
    this.tasks.add(task);
    const cleanup = (): void => {
      this.tasks.delete(task);
      if (this.tasks.size === 0) {
        for (const resolve of this.onEmpty) resolve();
        this.onEmpty.clear();
      }
    };
    void promise.then(cleanup, cleanup);
    return promise;
  }

  get size(): number {
    return this.tasks.size;
  }

  async drain(timeoutMs: number): Promise<void> {
    if (this.tasks.size === 0) return;
    return new Promise<void>((resolve) => {
      const finish = (): void => {
        clearTimeout(timer);
        this.onEmpty.delete(finish);
        resolve();
      };
      const timer = setTimeout(finish, timeoutMs);
      this.onEmpty.add(finish);

      // Install the deadline and empty listener before cancellation can settle
      // any task. One slow or rejected callback must not hold up the others.
      for (const task of this.tasks) {
        const cancel = task.cancel;
        if (!cancel) continue;
        delete task.cancel;
        void Promise.resolve()
          .then(cancel)
          .catch(() => undefined);
      }
    });
  }
}

export const inFlight = new InFlightRegistry();
