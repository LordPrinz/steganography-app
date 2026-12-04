import { describe, expect, test } from "bun:test";
import type { MethodSelection } from "@stego/contracts";
import {
  defaultSelection,
  ECC_OPTIONS,
  eccFromOption,
  eccOption,
  switchMethod,
} from "./methods.ts";

describe("ecc options", () => {
  test("every option round-trips through the selection", () => {
    for (const option of ECC_OPTIONS) expect(eccOption(eccFromOption(option))).toBe(option);
  });
});

describe("switchMethod", () => {
  test("keeps the error-correcting code and resets the parameters", () => {
    const current: MethodSelection = {
      id: "lsb",
      params: { bitsPerChannel: 4 },
      ecc: { code: "repetition", factor: 5 },
    };
    const next = switchMethod(current, "dwt-qim");
    expect(next).toEqual({ ...defaultSelection("dwt-qim"), ecc: current.ecc });
  });
  test("without a code the result is the plain defaults", () => {
    expect(switchMethod(defaultSelection("lsb"), "dct-koch-zhao")).toEqual(
      defaultSelection("dct-koch-zhao"),
    );
  });
});
