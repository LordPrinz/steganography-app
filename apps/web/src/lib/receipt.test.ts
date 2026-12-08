import { expect, test } from "bun:test";
import { parseReceiptInput, receiptFileContent, receiptFilename } from "./receipt.ts";

const RECEIPT = `rc_${"A".repeat(44)}`;

test("names and fills the receipt file", () => {
  expect(receiptFilename("op-1")).toBe("receipt-op-1.txt");
  expect(receiptFileContent(RECEIPT)).toBe(`${RECEIPT}\n`);
});

test("parses the receipt field", () => {
  expect(parseReceiptInput("  \n")).toEqual({ status: "empty" });
  expect(parseReceiptInput(` ${RECEIPT}\n`)).toEqual({ status: "valid", receipt: RECEIPT });
  expect(parseReceiptInput("rc_short")).toEqual({ status: "malformed" });
  expect(parseReceiptInput(`sk_${"A".repeat(44)}`)).toEqual({ status: "malformed" });
});
