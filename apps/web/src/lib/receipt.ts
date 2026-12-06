import { Receipt } from "@stego/contracts";

/** File name of a downloaded receipt, tied to the operation that produced it. */
export function receiptFilename(operationId: string): string {
  return `receipt-${operationId}.txt`;
}

/** The text of a downloaded receipt file: the receipt on its own line. */
export function receiptFileContent(receipt: string): string {
  return `${receipt}\n`;
}

export const MALFORMED_RECEIPT_MESSAGE =
  "This is not a receipt. It starts with rc_ and has 47 characters.";

export type ReceiptInput =
  | { status: "empty" }
  | { status: "valid"; receipt: Receipt }
  | { status: "malformed" };

/** Reads what the user typed or pasted into the receipt field; surrounding whitespace is ignored. */
export function parseReceiptInput(raw: string): ReceiptInput {
  const trimmed = raw.trim();
  if (trimmed === "") return { status: "empty" };
  const parsed = Receipt.safeParse(trimmed);
  return parsed.success ? { status: "valid", receipt: parsed.data } : { status: "malformed" };
}
