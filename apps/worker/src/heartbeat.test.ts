import { describe, expect, test } from "bun:test";
import { mkdtempSync, statSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHeartbeat } from "./heartbeat.ts";

async function until(condition: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !condition(); i++) await Bun.sleep(5);
  expect(condition()).toBe(true);
}

describe("createHeartbeat", () => {
  test("writes the current time on every beat", async () => {
    const writes: Array<[string, string]> = [];
    let clock = 42;
    const beat = createHeartbeat({
      path: "/tmp/hb",
      now: () => clock,
      write: async (path, content) => {
        writes.push([path, content]);
      },
    });
    beat();
    await until(() => writes.length === 1);
    clock = 43;
    beat();
    await until(() => writes.length === 2);
    expect(writes).toEqual([
      ["/tmp/hb", "42"],
      ["/tmp/hb", "43"],
    ]);
  });

  test("reports a failed write, does not throw and keeps working", async () => {
    const errors: unknown[] = [];
    let calls = 0;
    const beat = createHeartbeat({
      path: "/nope",
      write: async () => {
        calls += 1;
        if (calls === 1) throw new Error("disk full");
      },
      onError: (error) => errors.push(error),
    });
    beat();
    await until(() => errors.length === 1);
    beat();
    await until(() => calls === 2);
    expect(errors).toHaveLength(1);
  });

  test("does not stack a write on one still in flight", async () => {
    let calls = 0;
    let release: () => void = () => {};
    const beat = createHeartbeat({
      path: "/slow",
      write: () => {
        calls += 1;
        return new Promise<void>((resolve) => {
          release = resolve;
        });
      },
    });
    beat();
    beat();
    beat();
    expect(calls).toBe(1);
    release();
    await Bun.sleep(0);
    beat();
    expect(calls).toBe(2);
    release();
  });

  test("really writes the file", async () => {
    const path = join(mkdtempSync(join(tmpdir(), "stego-hb-")), "hb");
    createHeartbeat({ path })();
    await until(() => Bun.file(path).size > 0);
    expect(Number(await Bun.file(path).text())).toBeGreaterThan(0);
  });
});

describe("worker healthcheck command", () => {
  const dockerfile = Bun.file(new URL("../../../infra/Dockerfile.server", import.meta.url));
  const run = async (file: string) => {
    const command = /HEALTHCHECK[^\n]*\\\n\s*CMD (test -n .*? \|\| exit 1)/.exec(
      await dockerfile.text(),
    )?.[1];
    expect(command).toBeDefined();
    const proc = Bun.spawn(["sh", "-c", command as string], {
      env: { ...process.env, WORKER_HEARTBEAT_FILE: file },
      stdout: "ignore",
      stderr: "ignore",
    });
    return proc.exited;
  };

  test("passes for a fresh file and fails for an old, a missing and a stale one", async () => {
    const dir = mkdtempSync(join(tmpdir(), "stego-hc-"));
    const file = join(dir, "hb");
    expect(await run(file)).not.toBe(0);
    await Bun.write(file, "1");
    expect(await run(file)).toBe(0);
    const old = new Date(Date.now() - 10 * 60_000);
    utimesSync(file, old, old);
    expect(statSync(file).mtimeMs).toBeLessThan(Date.now() - 9 * 60_000);
    expect(await run(file)).not.toBe(0);
  });
});
