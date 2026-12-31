/** The most jobs that run at once. */
export const widest = 10;

/** Run jobs in order with up to `limit` at once. Overlap grows with each reply and ends at the first provider error. */
export function overlap<A extends unknown[], R>(
  provide: (...args: A) => Promise<R>,
  limit = widest,
) {
  let width = 1;
  let active = 0;
  const waiting: (() => void)[] = [];
  const running = new Set<Promise<unknown>>();
  return {
    async provide(...args: A) {
      try {
        const reply = await provide(...args);
        if (width) width = Math.min(width + 1, limit);
        return reply;
      } catch (error) {
        width = 0;
        throw error;
      }
    },
    // Queue before reserving budget and wait until prior usage has been accounted for.
    async dispatch<T>(read: () => Promise<T>) {
      // Running jobs can still request arbitration after another provider call fails.
      if (!width && active) await new Promise<void>((resume) => waiting.push(resume));
      else active++;
      try {
        return await read();
      } finally {
        if (--active === 0 && waiting.length) {
          active++;
          waiting.shift()!();
        }
      }
    },
    /** Wait for room. A job that is not `ready` starts only once nothing else is running. */
    async turn(ready = () => true) {
      while (running.size && (running.size >= width || !ready())) await Promise.race(running);
    },
    run<T>(job: () => Promise<T>) {
      const done = job().finally(() => running.delete(done));
      running.add(done);
      return done;
    },
  };
}
