import type { MethodSelection } from "@stego/contracts";

/*
 * The web app never imports the engine (DESIGN.md), so these mirror its capacity rules for the live
 * indicator: `capacityBits` of each method in `packages/native`, the ECC rate of `withErrorCorrection`
 * and the frame overhead and message cap of the codec. The API still has the last word (422).
 */

/** magic (2) + version (1) + method (1) + length (4) + CRC32 (4). */
export const FRAME_OVERHEAD_BYTES = 12;
/** The codec's cap on one message, whatever the image holds. */
export const MAX_MESSAGE_BYTES = 64 * 1024;

const DCT_BLOCK = 8;
const HAMMING_DATA_BITS = 4;
const HAMMING_BLOCK_BITS = 7;

function rawCapacityBits(width: number, height: number, selection: MethodSelection): number {
  switch (selection.id) {
    case "lsb":
      return width * height * 3 * selection.params.bitsPerChannel;
    case "dct-koch-zhao":
      return Math.floor(width / DCT_BLOCK) * Math.floor(height / DCT_BLOCK);
    case "dwt-qim":
      return (width >> selection.params.level) * (height >> selection.params.level);
  }
}

function dataBits(codeBits: number, selection: MethodSelection): number {
  const ecc = selection.ecc;
  if (!ecc) return codeBits;
  if (ecc.code === "repetition") return Math.floor(codeBits / ecc.factor);
  return Math.floor(codeBits / HAMMING_BLOCK_BITS) * HAMMING_DATA_BITS;
}

/** UTF-8 message bytes `selection` can hide in an image of this size, after ECC, frame and cap. */
export function capacityBytes(width: number, height: number, selection: MethodSelection): number {
  const bits = dataBits(rawCapacityBits(width, height, selection), selection);
  const bytes = Math.floor(bits / 8) - FRAME_OVERHEAD_BYTES;
  return Math.max(0, Math.min(bytes, MAX_MESSAGE_BYTES));
}

const encoder = new TextEncoder();

/** What the API counts against capacity: the message's UTF-8 length. */
export function messageBytes(message: string): number {
  return encoder.encode(message).length;
}
