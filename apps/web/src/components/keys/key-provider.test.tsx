import { expect, test } from "bun:test";
import { useQueryClient } from "@tanstack/react-query";
import { replaceSession } from "@/hooks/use-session.ts";
import { fakeApi, STEGO_KEY, sessionRoutes, USER } from "@/testing/api.ts";
import { installDom } from "@/testing/dom.ts";

installDom();
const { screen } = await import("@testing-library/react");
const { renderPage } = await import("@/testing/render.tsx");
const { useStegoKey } = await import("./key-provider.tsx");

function Probe() {
  const { key, setKey } = useStegoKey();
  const queryClient = useQueryClient();
  return (
    <>
      <output>{key ?? "no key"}</output>
      <button type="button" onClick={() => setKey(STEGO_KEY)}>
        remember
      </button>
      <button type="button" onClick={() => replaceSession(queryClient, null)}>
        sign out
      </button>
    </>
  );
}

test("FE-42 the remembered key is forgotten on sign-out and never reaches browser storage", async () => {
  fakeApi(sessionRoutes(USER));
  const { user } = renderPage(<Probe />);
  await user.click(screen.getByRole("button", { name: "remember" }));
  expect(screen.getByRole("status").textContent).toBe(STEGO_KEY);
  const stored = JSON.stringify([{ ...localStorage }, { ...sessionStorage }, document.cookie]);
  expect(stored).not.toContain(STEGO_KEY);

  await user.click(screen.getByRole("button", { name: "sign out" }));
  expect(await screen.findByText("no key")).toBeTruthy();
});
