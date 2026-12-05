import { describe, expect, test } from "bun:test";
import { startHeartbeat } from "./heartbeat.ts";

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("startHeartbeat", () => {
  test("writes at once and then on every interval until stopped", async () => {
    const writes: Array<[string, string]> = [];
    const stop = startHeartbeat({
      path: "/tmp/hb",
      intervalMs: 10,
      now: () => 42,
      write: async (path, content) => {
        writes.push([path, content]);
      },
    });
    expect(writes).toEqual([["/tmp/hb", "42"]]);
    await wait(55);
    stop();
    const count = writes.length;
    expect(count).toBeGreaterThanOrEqual(3);
    await wait(40);
    expect(writes.length).toBe(count);
  });

  test("reports a failed write and keeps beating", async () => {
    const errors: unknown[] = [];
    let calls = 0;
    const stop = startHeartbeat({
      path: "/nope",
      intervalMs: 10,
      write: async () => {
        calls += 1;
        if (calls === 1) throw new Error("disk full");
      },
      onError: (error) => errors.push(error),
    });
    await wait(45);
    stop();
    expect(errors).toHaveLength(1);
    expect(calls).toBeGreaterThanOrEqual(3);
  });

  test("really touches the file", async () => {
    const path = `${process.env.TMPDIR ?? "/tmp"}/stego-heartbeat-${crypto.randomUUID()}`;
    const stop = startHeartbeat({ path, intervalMs: 1_000 });
    await wait(50);
    stop();
    expect(Number(await Bun.file(path).text())).toBeGreaterThan(0);
    await Bun.file(path).delete();
  });
});
