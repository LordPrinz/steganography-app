import { describe, expect, test } from "bun:test";
import { JobError } from "@stego/db";
import { type ConfiguredMethod, CoverUnsuitableError, type RgbaImage } from "@stego/engine";
import { hideAll } from "./layers.ts";

const cover: RgbaImage = { width: 32, height: 32, data: new Uint8ClampedArray(32 * 32 * 4) };

/** A method whose cover cannot hold a bit, whatever the message. */
const unsuitable: ConfiguredMethod = {
  id: 1,
  capacityBits: () => 10_000,
  embed: () => {
    throw new CoverUnsuitableError(3, 40);
  },
  extract: (_image, count) => new Uint8Array(count),
};

function thrownBy(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
}

describe("hideAll", () => {
  test("maps an unsuitable cover to cover_unsuitable with the layer of the request", () => {
    const error = thrownBy(() => hideAll(cover, [unsuitable], ["hi"]));
    expect(error).toBeInstanceOf(JobError);
    expect(error).toMatchObject({ code: "cover_unsuitable", layer: 0 });
  });

  test("leaves the layer out when the request has no layers", () => {
    const error = thrownBy(() => hideAll(cover, [unsuitable], ["hi"], { reportLayer: false }));
    expect(error).toBeInstanceOf(JobError);
    expect(error).toMatchObject({ code: "cover_unsuitable", layer: undefined });
  });
});
