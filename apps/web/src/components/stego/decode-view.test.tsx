import { describe, expect, test } from "bun:test";
import type { DecodeResult } from "@stego/contracts";
import {
  apiError,
  fakeApi,
  IMAGE_ID,
  image,
  json,
  OPERATION_ID,
  operation,
  RECIPE,
  sessionRoutes,
  USER,
} from "@/testing/api.ts";
import { installDom } from "@/testing/dom.ts";

installDom();
const { screen, waitFor, within } = await import("@testing-library/react");
const { renderPage } = await import("@/testing/render.tsx");
const { POLL_INTERVAL_MS } = await import("@/hooks/use-operation.ts");
const { DecodeView } = await import("./decode-view.tsx");

const DECODE = "POST /api/v1/operations/decode";
const POLL = `GET /api/v1/operations/${OPERATION_ID}`;
const base = {
  ...sessionRoutes(USER),
  [`GET /api/v1/images/${IMAGE_ID}`]: () => json(image({ kind: "stego" })),
};
const accepted = () => json({ id: OPERATION_ID, status: "queued" }, 202);

const attempt = (over: Partial<DecodeResult["attempts"][number]> = {}) => ({
  method: "lsb" as const,
  outcome: "found" as const,
  messageBytes: 13,
  bitsRead: 200,
  capacityBytes: 1524,
  decodeMs: 4,
  ...over,
});

/** Opens the form with the image already chosen, as the gallery links to it. */
async function openForm(routes: Parameters<typeof fakeApi>[0]) {
  const api = fakeApi({ ...base, ...routes });
  const page = renderPage(<DecodeView />, `/decode?image=${IMAGE_ID}`);
  await screen.findByText("64 × 64 px");
  return { api, ...page };
}
const currentStep = () => document.querySelector("[aria-current=true]")?.textContent;
const reveal = () => screen.getByRole<HTMLButtonElement>("button", { name: "Reveal message" });

describe("decode form", () => {
  test("FE-14 submits, follows the job and shows the revealed message", async () => {
    const { api, user, navigations } = await openForm({
      [DECODE]: accepted,
      [POLL]: (_request, call) =>
        json(
          call === 1
            ? operation({ status: "running" })
            : operation({
                status: "succeeded",
                result: {
                  kind: "decode",
                  attempts: [attempt()],
                  detected: "lsb",
                  found: ["lsb"],
                },
                revealed: { lsb: "zażółć gęślą" },
              }),
        ),
    });
    await user.click(reveal());

    await waitFor(() => expect(currentStep()).toBe("Running"));
    expect(screen.queryByText("zażółć gęślą")).toBeNull();
    expect(await screen.findByText("zażółć gęślą", {}, { timeout: 3000 })).toBeTruthy();
    expect(screen.getByText("Message found")).toBeTruthy();
    expect(api.sent(DECODE).map((r) => r.body)).toEqual([{ imageId: IMAGE_ID, method: "auto" }]);
    expect(navigations).toEqual([`/decode?operation=${OPERATION_ID}`]);
  });

  test("FE-15 cannot be submitted without an image", async () => {
    fakeApi({
      ...base,
      "GET /api/v1/images?limit=12": () => json({ images: [], nextCursor: null }),
    });
    renderPage(<DecodeView />, "/decode");
    expect(await screen.findByText("No stored images yet.")).toBeTruthy();
    expect(screen.getByText("Choose an image first.")).toBeTruthy();
    expect(reveal().disabled).toBe(true);
  });

  test("FE-16 manual mode needs a method and sends its parameters", async () => {
    const { api, user } = await openForm({ [DECODE]: accepted, [POLL]: () => json(operation()) });
    await user.click(screen.getByRole("radio", { name: /Choose methods/ }));
    expect(screen.getByText("Pick at least one method.")).toBeTruthy();
    expect(reveal().disabled).toBe(true);

    await user.click(screen.getByRole("checkbox", { name: /^LSB/ }));
    const bits = screen.getByLabelText("Bits per channel");
    await user.clear(bits);
    await user.type(bits, "3");
    await user.selectOptions(screen.getByLabelText("Error correction"), "hamming74");
    await user.click(reveal());

    await waitFor(() => expect(api.sent(DECODE)).toHaveLength(1));
    expect(api.sent(DECODE)[0]?.body).toEqual({
      imageId: IMAGE_ID,
      method: { id: "lsb", params: { bitsPerChannel: 3 }, ecc: { code: "hamming74" } },
    });
  });

  test("FE-17 a malformed recipe blocks the form, a valid one is sent without its whitespace", async () => {
    const { api, user } = await openForm({ [DECODE]: accepted, [POLL]: () => json(operation()) });
    const field = screen.getByLabelText(/Recipe/);
    await user.type(field, "rp_short");
    expect(screen.getByText(/^This is not a recipe\./)).toBeTruthy();
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(reveal().disabled).toBe(true);

    await user.clear(field);
    await user.type(field, `  ${RECIPE} `);
    await user.click(reveal());
    await waitFor(() => expect(api.sent(DECODE)).toHaveLength(1));
    expect(api.sent(DECODE)[0]?.body).toMatchObject({ recipe: RECIPE });
  });

  test("FE-18 a revoked recipe is explained at the field", async () => {
    const { user, navigations } = await openForm({
      [DECODE]: () => apiError(403, "key_revoked"),
    });
    await user.type(screen.getByLabelText(/Recipe/), RECIPE);
    await user.click(reveal());

    expect(await screen.findByText(/^The owner revoked the key/)).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(navigations).toEqual([]);
  });

  test("FE-19 a rate limit counts down and then lets the user submit again", async () => {
    const { user } = await openForm({
      [DECODE]: () => apiError(429, "rate_limited", { retryAfter: 1 }),
    });
    await user.click(reveal());

    const waiting = await screen.findByRole<HTMLButtonElement>("button", {
      name: "Try again in 1s",
    });
    expect(waiting.disabled).toBe(true);
    await waitFor(() => expect(reveal().disabled).toBe(false), { timeout: 3000 });
  });
});

describe("decode result", () => {
  const open = (result: Parameters<typeof operation>[0]) => {
    fakeApi({ ...base, [POLL]: () => json(operation(result)) });
    renderPage(<DecodeView />, `/decode?operation=${OPERATION_ID}`);
  };

  test.each([
    ["no-message", "No message"],
    ["corrupted", "Corrupted"],
    ["method-mismatch", "Other method"],
  ] as const)("FE-20 outcome %s is reported as “%s”, not as a message", async (outcome, label) => {
    open({
      status: "succeeded",
      result: {
        kind: "decode",
        attempts: [attempt({ outcome, messageBytes: null })],
        detected: null,
        found: [],
      },
    });
    expect(await screen.findByText("No message found")).toBeTruthy();
    expect(within(screen.getByRole("table")).getByText(label)).toBeTruthy();
  });

  test("FE-21 shows every layer that was found", async () => {
    open({
      status: "succeeded",
      result: {
        kind: "decode",
        attempts: [attempt(), attempt({ method: "dwt-qim" })],
        detected: "lsb",
        found: ["lsb", "dwt-qim"],
      },
      revealed: { lsb: "first", "dwt-qim": "second" },
    });
    expect(await screen.findByText("2 messages found")).toBeTruthy();
    expect(screen.getByText("first")).toBeTruthy();
    expect(screen.getByText("second")).toBeTruthy();
  });

  test("FE-22 a message is shown as text, never as markup", async () => {
    const hostile = '<img src=x onerror="alert(1)">';
    open({
      status: "succeeded",
      result: { kind: "decode", attempts: [attempt()], detected: "lsb", found: ["lsb"] },
      revealed: { lsb: hostile },
    });
    expect((await screen.findByText(hostile)).tagName).toBe("PRE");
    expect(document.querySelector("img[src=x]")).toBeNull();
  });

  test("FE-23 a job is polled until it fails, then says why and is left alone", async () => {
    const api = fakeApi({
      ...base,
      [POLL]: (_request, call) =>
        json(operation(call === 1 ? {} : { status: "failed", error: "message_expired" })),
    });
    renderPage(<DecodeView />, `/decode?operation=${OPERATION_ID}`);
    expect((await screen.findByRole("alert", {}, { timeout: 3000 })).textContent).toBe(
      "The message expired before the job ran. Submit it again.",
    );
    await Bun.sleep(POLL_INTERVAL_MS + 200);
    expect(api.sent(POLL)).toHaveLength(2);
  });
});
