import { describe, expect, test } from "bun:test";
import type { MethodSelection } from "@stego/contracts";
import { useState } from "react";
import { defaultSelection, METHOD_IDS } from "@/lib/methods.ts";
import { installDom } from "@/testing/dom.ts";

installDom();
const { render, screen } = await import("@testing-library/react");
const { default: userEvent } = await import("@testing-library/user-event");
const { MethodFields } = await import("./method-fields.tsx");

function Host({ current }: { current: { value: MethodSelection } }) {
  const [value, setValue] = useState(current.value);
  return (
    <MethodFields
      value={value}
      methods={METHOD_IDS}
      onChange={(next) => {
        current.value = next;
        setValue(next);
      }}
    />
  );
}

function open(value: MethodSelection) {
  const current = { value };
  render(<Host current={current} />);
  return { current, user: userEvent.setup() };
}

describe("method parameters", () => {
  test.each([
    ["lsb", "Bits per channel", "0", false],
    ["lsb", "Bits per channel", "1", true],
    ["lsb", "Bits per channel", "8", true],
    ["lsb", "Bits per channel", "9", false],
    ["dct-koch-zhao", "Strength", "0", false],
    ["dct-koch-zhao", "Strength", "1024", true],
    ["dct-koch-zhao", "Strength", "1025", false],
    ["dwt-qim", "Step", "255", true],
    ["dwt-qim", "Step", "256", false],
  ] as const)("FE-35 %s: %s = %s, valid: %p", async (method, label, value, valid) => {
    const { user } = open(defaultSelection(method));
    const field = screen.getByLabelText(label);
    await user.clear(field);
    await user.type(field, value);
    expect(screen.queryByRole("alert") === null).toBe(valid);
  });

  test("FE-36 an emptied field is an error, not a zero", async () => {
    const { user } = open(defaultSelection("lsb"));
    await user.clear(screen.getByLabelText("Bits per channel"));
    expect(screen.getByRole("alert")).toBeTruthy();
  });

  test("FE-37 switching the method resets its parameters and keeps the error correction", async () => {
    const { current, user } = open(defaultSelection("lsb"));
    await user.selectOptions(screen.getByLabelText("Error correction"), "repetition-3");
    await user.selectOptions(screen.getByLabelText("Method"), "dwt-qim");
    expect(current.value).toEqual({
      ...defaultSelection("dwt-qim"),
      ecc: { code: "repetition", factor: 3 },
    });
    expect(screen.queryByLabelText("Bits per channel")).toBeNull();
  });
});
