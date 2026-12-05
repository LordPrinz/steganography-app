/**
 * Loads libstego once, on first use, and refuses a library built for another ABI version.
 *
 * Internal to the package: callers use the typed wrappers in the other modules.
 */

import { dlopen, suffix } from "bun:ffi";
import { join } from "node:path";

/** Must equal STEGO_ABI_VERSION in c/stego.h. */
export const ABI_VERSION = 1;

/**
 * A binary made by `bun build --compile` has no source tree to resolve against, so the container image
 * sets STEGO_NATIVE_LIB to the path of the shared library it ships (ADR 11).
 */
const LIBRARY_PATH =
  process.env.STEGO_NATIVE_LIB || join(import.meta.dir, "..", "build", `libstego.${suffix}`);

const symbols = {
  stego_abi_version: { args: [], returns: "i32" },
  stego_rgba_to_ycbcr: {
    args: [
      "buffer",
      "buffer_length",
      "u32",
      "u32",
      "buffer",
      "buffer_length",
      "buffer",
      "buffer_length",
      "buffer",
      "buffer_length",
      "buffer",
      "buffer_length",
    ],
    returns: "i32",
  },
  stego_ycbcr_to_rgba: {
    args: [
      "buffer",
      "buffer_length",
      "buffer",
      "buffer_length",
      "buffer",
      "buffer_length",
      "buffer",
      "buffer_length",
      "u32",
      "u32",
      "buffer",
      "buffer_length",
    ],
    returns: "i32",
  },
  stego_png_unfilter: {
    args: ["buffer", "buffer_length", "u32", "u32", "u32", "buffer", "buffer_length"],
    returns: "i32",
  },
  stego_png_filter: {
    args: ["buffer", "buffer_length", "u32", "u32", "u32", "buffer", "buffer_length"],
    returns: "i32",
  },
  stego_lsb_embed: {
    args: [
      "buffer",
      "buffer_length",
      "u32",
      "u32",
      "u32",
      "buffer",
      "buffer_length",
      "buffer",
      "buffer_length",
    ],
    returns: "i32",
  },
  stego_lsb_extract: {
    args: ["buffer", "buffer_length", "u32", "u32", "u32", "buffer", "buffer_length"],
    returns: "i32",
  },
  stego_dct_embed: {
    args: [
      "buffer",
      "buffer_length",
      "u32",
      "u32",
      "u32",
      "u32",
      "u32",
      "u32",
      "f64",
      "buffer",
      "buffer_length",
      "buffer",
      "buffer_length",
      "buffer",
      "buffer_length",
    ],
    returns: "i32",
  },
  stego_dct_extract: {
    args: [
      "buffer",
      "buffer_length",
      "u32",
      "u32",
      "u32",
      "u32",
      "u32",
      "u32",
      "buffer",
      "buffer_length",
      "buffer",
      "buffer_length",
    ],
    returns: "i32",
  },
  stego_blur_separable: {
    args: [
      "buffer",
      "buffer_length",
      "u32",
      "u32",
      "buffer",
      "buffer_length",
      "buffer",
      "buffer_length",
      "buffer",
      "buffer_length",
    ],
    returns: "i32",
  },
  stego_luma_mse: {
    args: [
      "buffer",
      "buffer_length",
      "buffer",
      "buffer_length",
      "u32",
      "u32",
      "buffer",
      "buffer_length",
    ],
    returns: "i32",
  },
  stego_luma_ssim: {
    args: [
      "buffer",
      "buffer_length",
      "buffer",
      "buffer_length",
      "u32",
      "u32",
      "buffer",
      "buffer_length",
      "buffer",
      "buffer_length",
    ],
    returns: "i32",
  },
  stego_bit_errors: {
    args: ["buffer", "buffer_length", "buffer", "buffer_length", "buffer", "buffer_length"],
    returns: "i32",
  },
  stego_dwt_qim_embed: {
    args: [
      "buffer",
      "buffer_length",
      "u32",
      "u32",
      "u32",
      "u32",
      "f64",
      "buffer",
      "buffer_length",
      "buffer",
      "buffer_length",
      "buffer",
      "buffer_length",
      "buffer",
      "buffer_length",
      "buffer",
      "buffer_length",
    ],
    returns: "i32",
  },
  stego_dwt_qim_extract: {
    args: [
      "buffer",
      "buffer_length",
      "u32",
      "u32",
      "u32",
      "u32",
      "f64",
      "buffer",
      "buffer_length",
      "buffer",
      "buffer_length",
      "buffer",
      "buffer_length",
    ],
    returns: "i32",
  },
} as const;

type NativeSymbols = ReturnType<typeof dlopen<typeof symbols>>["symbols"];

export class NativeLibraryError extends Error {
  override readonly name = "NativeLibraryError";
}

let loaded: NativeSymbols | undefined;

export function native(): NativeSymbols {
  loaded ??= openLibrary(LIBRARY_PATH);
  return loaded;
}

export function openLibrary(path: string): NativeSymbols {
  let library: ReturnType<typeof dlopen<typeof symbols>>;
  try {
    library = dlopen(path, symbols);
  } catch (cause) {
    throw new NativeLibraryError(
      `Cannot load ${path}. Set STEGO_NATIVE_LIB to a built libstego, or build it with \`bun run native:build\` (needs a C compiler).`,
      { cause },
    );
  }
  const version = library.symbols.stego_abi_version();
  if (version !== ABI_VERSION) {
    library.close();
    throw new NativeLibraryError(
      `${path} has ABI version ${version}, expected ${ABI_VERSION}. Rebuild it with \`bun run native:build\`.`,
    );
  }
  return library.symbols;
}
