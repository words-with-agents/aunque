/** Run jobs in order with up to ten at once. Overlap grows with each reply and ends at the first provider error. */
export function overlap<A extends unknown[], R>(provide: (...args: A) => Promise<R>) {
  let width = 1;
  const running = new Set<Promise<unknown>>();
  return {
    async provide(...args: A) {
      try {
        const reply = await provide(...args);
        if (width) width = Math.min(width + 1, 10);
        return reply;
      } catch (error) {
        width = 0;
        throw error;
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
