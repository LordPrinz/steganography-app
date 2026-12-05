export interface HeartbeatOptions {
  /** File whose modification time is the signal; the container healthcheck reads its age. */
  path: string;
  intervalMs: number;
  /** Replaceable in tests. */
  write?: (path: string, content: string) => Promise<unknown>;
  now?: () => number;
  onError?: (error: unknown) => void;
}

/**
 * Rewrites a file on a timer so a healthcheck can tell a live worker from a hung one. The timer runs on the same
 * event loop as the job loop: a blocked loop stops the heartbeat, and the file goes stale. Returns a stop function.
 */
export function startHeartbeat(options: HeartbeatOptions): () => void {
  const write = options.write ?? ((path, content) => Bun.write(path, content));
  const now = options.now ?? Date.now;
  const onError = options.onError ?? ((error) => console.error("Heartbeat write failed", error));
  const beat = async () => {
    try {
      await write(options.path, String(now()));
    } catch (error) {
      onError(error);
    }
  };
  void beat();
  const timer = setInterval(() => void beat(), options.intervalMs);
  return () => clearInterval(timer);
}
