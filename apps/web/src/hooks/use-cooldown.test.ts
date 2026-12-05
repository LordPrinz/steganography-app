import { expect, test } from "bun:test";
import { formatCountdown } from "./use-cooldown.ts";

test("formatCountdown", () => {
  expect(formatCountdown(0)).toBe("0s");
  expect(formatCountdown(59)).toBe("59s");
  expect(formatCountdown(60)).toBe("1:00");
  expect(formatCountdown(125)).toBe("2:05");
  expect(formatCountdown(900)).toBe("15:00");
});
