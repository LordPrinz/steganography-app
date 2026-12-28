import { describe, expect, test } from "bun:test";
import {
  apiError,
  fakeApi,
  IMAGE_ID,
  image,
  json,
  OPERATION_ID,
  operation,
  sessionRoutes,
  USER,
} from "@/testing/api.ts";
import { installDom } from "@/testing/dom.ts";

installDom();
const { screen, waitFor } = await import("@testing-library/react");
const { renderPage } = await import("@/testing/render.tsx");
const { EncodeView } = await import("./encode-view.tsx");

const ENCODE = "POST /api/v1/operations/encode";
const KEYS = "GET /api/v1/keys";
const LSB = { id: "lsb", params: { bitsPerChannel: 1 } };
/** 64 × 64 px × 3 channels × 1 bit, less the 12-byte frame. */
const CAPACITY = (64 * 64 * 3) / 8 - 12;

const activeKey = {
  id: "44444444-4444-4444-8444-444444444444",
  fingerprint: "0a1b2c3d",
  status: "active",
  sealed: true,
  createdAt: "2026-01-01T00:00:00.000Z",
  lastUsedAt: null,
  rotatedFrom: null,
};

async function openForm(routes: Parameters<typeof fakeApi>[0] = {}, versions: unknown[] = []) {
  const api = fakeApi({
    ...sessionRoutes(USER),
    [`GET /api/v1/images/${IMAGE_ID}`]: () => json(image()),
    [`GET /api/v1/operations/${OPERATION_ID}`]: () => json(operation({ type: "encode" })),
    [KEYS]: () => json({ versions }),
    [ENCODE]: () => json({ id: OPERATION_ID, status: "queued" }, 202),
    ...routes,
  });
  const page = renderPage(<EncodeView />, `/encode?image=${IMAGE_ID}`);
  await screen.findByText("64 × 64 px");
  await screen.findByRole("checkbox", { name: /Hide with my key/ });

  /** Pasted, because typing thousands of characters one by one is slow. */
  const write = async (text: string, index = 0) => {
    const field = screen.getAllByLabelText("Message")[index] as HTMLTextAreaElement;
    await page.user.clear(field);
    await page.user.click(field);
    await page.user.paste(text);
  };
  return { api, write, ...page };
}
const hide = () => screen.getByRole<HTMLButtonElement>("button", { name: "Hide message" });

describe("encode form", () => {
  test("FE-24 sends the message and opens the operation", async () => {
    const { api, user, write, navigations } = await openForm();
    expect(hide().disabled).toBe(true);
    await write("secret");
    await user.click(hide());

    await waitFor(() => expect(navigations).toEqual([`/encode?operation=${OPERATION_ID}`]));
    expect(api.sent(ENCODE).map((r) => r.body)).toEqual([
      { imageId: IMAGE_ID, layers: [{ method: LSB, message: "secret" }], keyed: false },
    ]);
  });

  test("FE-25 accepts a message that fills the image exactly, refuses one byte more", async () => {
    const { write } = await openForm();
    await write("x".repeat(CAPACITY));
    expect(screen.getByText("0 left")).toBeTruthy();
    expect(hide().disabled).toBe(false);

    await write("x".repeat(CAPACITY + 1));
    expect(screen.getByText("1 bytes too long")).toBeTruthy();
    expect(hide().disabled).toBe(true);
  });

  test("FE-26 counts UTF-8 bytes, not characters", async () => {
    const { write } = await openForm();
    await write("żółw🐢");
    expect(screen.getByText(`${(CAPACITY - 11).toLocaleString()} left`)).toBeTruthy();
  });

  test("FE-27 layers use different methods, at most three", async () => {
    const { api, user, write } = await openForm();
    const add = screen.getByRole<HTMLButtonElement>("button", { name: "Add layer" });
    await user.click(add);
    await user.click(add);
    expect(add.disabled).toBe(true);
    await user.click(screen.getByRole("button", { name: "Remove layer 3" }));

    // One bit per 8 × 8 block: 64 bits cannot even hold the frame, so this layer blocks the form.
    await write("first", 0);
    await write("second", 1);
    expect(screen.getByText("6 bytes too long")).toBeTruthy();
    expect(hide().disabled).toBe(true);

    await user.click(screen.getByRole("button", { name: "Remove layer 2" }));
    await user.click(hide());
    await waitFor(() => expect(api.sent(ENCODE)).toHaveLength(1));
  });

  test("FE-28 hides with the account key by default, without it when unticked", async () => {
    const { api, user, write } = await openForm({ [ENCODE]: () => apiError(500, "internal") }, [
      activeKey,
    ]);
    const box = await screen.findByRole<HTMLInputElement>("checkbox", { name: /Hide with my key/ });
    expect(box.checked).toBe(true);
    await write("secret");
    await user.click(hide());
    await screen.findByRole("alert");
    await user.click(box);
    await user.click(hide());

    await waitFor(() => expect(api.sent(ENCODE)).toHaveLength(2));
    expect(api.sent(ENCODE).map((r) => (r.body as { keyed: boolean }).keyed)).toEqual([
      true,
      false,
    ]);
  });

  test("FE-29 without an account key the option is off and leads to the key page", async () => {
    await openForm();
    const box = screen.getByRole<HTMLInputElement>("checkbox", { name: /Hide with my key/ });
    expect(box.checked).toBe(false);
    expect(box.disabled).toBe(true);
    expect(screen.getByRole("link", { name: "Create a key" }).getAttribute("href")).toBe("/key");
  });

  test("FE-30 a capacity refusal from the API is explained with its sizes", async () => {
    const { user, write } = await openForm({
      [ENCODE]: () =>
        apiError(422, "message_too_large", {
          details: { needed: 900, available: 400, method: "lsb", layer: 0 },
        }),
    });
    await write("secret");
    await user.click(hide());
    expect((await screen.findByRole("alert")).textContent).toBe(
      "The message is too long for LSB: 900 bytes, but the image holds 400.",
    );
    expect(screen.getByLabelText("Message").getAttribute("aria-invalid")).toBe("true");
  });
});
