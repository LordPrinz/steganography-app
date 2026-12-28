import { describe, expect, mock, spyOn, test } from "bun:test";
import { STEGO_KEY } from "@/testing/api.ts";
import { installDom } from "@/testing/dom.ts";

installDom();
const { render, screen } = await import("@testing-library/react");
const { default: userEvent } = await import("@testing-library/user-event");
const { KeyReveal } = await import("./key-reveal.tsx");

function open() {
  // Before the spies: `setup` installs its own clipboard.
  const user = userEvent.setup();
  const onDone = mock(() => undefined);
  const issued = {
    key: STEGO_KEY,
    fingerprint: "0a1b2c3d",
    createdAt: "2026-01-01T00:00:00.000Z",
  };
  const view = render(<KeyReveal issued={issued} heading="Your new key" onDone={onDone} />);
  return { user, onDone, ...view };
}
const leave = () => {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
};

describe("one-time key reveal", () => {
  test("FE-38 cannot be closed before the user confirms saving the key", async () => {
    const { user, onDone } = open();
    const done = screen.getByRole("button", { name: "Done" });
    await user.click(done);
    expect(onDone).not.toHaveBeenCalled();
    await user.click(screen.getByRole("checkbox", { name: "I have saved this key" }));
    await user.click(done);
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  test("FE-39 copies the whole key", async () => {
    const { user } = open();
    const write = spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    await user.click(screen.getByRole("button", { name: "Copy key" }));
    expect(write.mock.calls).toEqual([[STEGO_KEY]]);
    expect(await screen.findByRole("button", { name: "Copied" })).toBeTruthy();
  });

  test("FE-40 a blocked clipboard selects the key instead", async () => {
    const { user } = open();
    spyOn(navigator.clipboard, "writeText").mockRejectedValue(new Error("blocked"));
    await user.click(screen.getByRole("button", { name: "Copy key" }));
    expect(await screen.findByText(/^Could not copy\./)).toBeTruthy();
    expect(window.getSelection()?.toString()).toBe(STEGO_KEY);
  });

  test("FE-41 warns before the tab closes, only while the key is on screen", () => {
    const { unmount } = open();
    expect(leave()).toBe(true);
    unmount();
    expect(leave()).toBe(false);
  });
});
