import { describe, expect, test } from "bun:test";
import { createDegradationLog } from "./degradation.ts";

function setup() {
  let t = 0;
  const lines: string[] = [];
  const log = createDegradationLog({ now: () => t, warn: (line) => lines.push(line) });
  return {
    log,
    lines,
    advance: (ms: number) => {
      t += ms;
    },
  };
}

describe("degradation log", () => {
  test("warns once per kind per minute and counts what it swallowed", () => {
    const { log, lines, advance } = setup();
    log.report("denylist");
    log.report("denylist");
    advance(59_999);
    log.report("denylist");
    expect(lines).toHaveLength(1);

    advance(1);
    log.report("denylist");
    expect(lines).toHaveLength(2);
    expect(JSON.parse(lines[1] as string)).toEqual({
      level: "warn",
      event: "auth_fail_open",
      kind: "denylist",
      suppressed: 2,
    });
  });

  test("each kind has its own window", () => {
    const { log, lines } = setup();
    log.report("denylist");
    log.report("revoked-before");
    log.report("rate-limit");
    expect(lines.map((l) => JSON.parse(l).kind)).toEqual([
      "denylist",
      "revoked-before",
      "rate-limit",
    ]);
  });
});
