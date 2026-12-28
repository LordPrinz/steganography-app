import { describe, expect, mock, test } from "bun:test";
import { type ImageMeta, MAX_UPLOAD_BYTES } from "@stego/contracts";
import { apiError, fakeApi, image, json, sessionRoutes, USER } from "@/testing/api.ts";
import { installDom } from "@/testing/dom.ts";

installDom();
const { screen, waitFor } = await import("@testing-library/react");
const { renderPage } = await import("@/testing/render.tsx");
const { ImagePicker } = await import("./image-picker.tsx");

const UPLOAD = "POST /api/v1/images";

async function open(routes: Parameters<typeof fakeApi>[0] = {}, images: ImageMeta[] = []) {
  const api = fakeApi({
    ...sessionRoutes(USER),
    "GET /api/v1/images?limit=12": () => json({ images, nextCursor: null }),
    ...routes,
  });
  const onChange = mock((_image: ImageMeta | null) => undefined);
  const page = renderPage(<ImagePicker value={null} onChange={onChange} />);
  const input = screen.getByLabelText<HTMLInputElement>(/Drop an image here/);
  return { api, onChange, input, ...page };
}
const png = (size: number) => new File([new Uint8Array(size)], "cat.png", { type: "image/png" });

describe("image picker", () => {
  test("FE-31 uploads the chosen file and selects the stored image", async () => {
    const { api, onChange, input, user } = await open({ [UPLOAD]: () => json(image(), 201) });
    await user.upload(input, png(100));

    await waitFor(() => expect(onChange).toHaveBeenCalledTimes(1));
    expect(onChange.mock.calls[0]?.[0]?.id).toBe(image().id);
    const file = (api.sent(UPLOAD).at(0)?.body as FormData | undefined)?.get("file") as File;
    expect([file.name, file.size]).toEqual(["cat.png", 100]);
  });

  test.each([
    { over: 0, sent: 1 },
    { over: 1, sent: 0 },
  ])("FE-32 a file $over bytes over the 10 MiB limit: $sent uploads", async ({ over, sent }) => {
    const { api, input, user } = await open({ [UPLOAD]: () => json(image(), 201) });
    await user.upload(input, png(MAX_UPLOAD_BYTES + over));

    if (sent) await waitFor(() => expect(api.sent(UPLOAD)).toHaveLength(1));
    else {
      expect((await screen.findByRole("alert")).textContent).toMatch(/^The file is larger than/);
      expect(api.sent(UPLOAD)).toHaveLength(0);
    }
  });

  test("FE-33 shows why the API refused a file", async () => {
    const { onChange, input, user } = await open({
      [UPLOAD]: () => apiError(415, "unsupported", { message: "Not a PNG, JPEG or WebP image" }),
    });
    await user.upload(input, png(10));
    expect((await screen.findByRole("alert")).textContent).toBe("Not a PNG, JPEG or WebP image");
    expect(onChange).not.toHaveBeenCalled();
  });

  test("FE-34 picks one of the stored images", async () => {
    const { url: _url, urlExpiresAt: _expires, ...stored } = image({ width: 320, height: 200 });
    const { onChange, user } = await open({}, [stored]);
    await user.click(await screen.findByRole("button", { name: /320 × 200/ }));
    expect(onChange.mock.calls).toEqual([[stored]]);
  });
});
