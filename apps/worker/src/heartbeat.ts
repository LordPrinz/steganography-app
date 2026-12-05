export interface HeartbeatOptions {
  /** File whose modification time is the signal; the container healthcheck reads its age. */
  path: string;
  /** Replaceable in tests. */
  write?: (path: string, content: string) => Promise<unknown>;
  now?: () => number;
  onError?: (error: unknown) => void;
}

/**
 * Returns a `beat` function that rewrites a file. The worker calls it from its poll loop (once per iteration) and
 * while a job runs, so the file goes stale only when the loop stops progressing; the healthcheck reads its age.
 * A failed write is reported and never thrown, and a write still in flight is not stacked on.
 */
export function createHeartbeat(options: HeartbeatOptions): () => void {
  const write = options.write ?? ((path, content) => Bun.write(path, content));
  const now = options.now ?? Date.now;
  const onError = options.onError ?? ((error) => console.error("Heartbeat write failed", error));
  let writing = false;
  return () => {
    if (writing) return;
    writing = true;
    void (async () => {
      try {
        await write(options.path, String(now()));
      } catch (error) {
        onError(error);
      } finally {
        writing = false;
      }
    })();
  };
}
