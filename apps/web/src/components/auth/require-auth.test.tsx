import { describe, expect, test } from "bun:test";
import { apiError, fakeApi, json, sessionRoutes, USER } from "@/testing/api.ts";
import { installDom } from "@/testing/dom.ts";

installDom();
const { screen, waitFor } = await import("@testing-library/react");
const { renderPage } = await import("@/testing/render.tsx");
const { RequireAuth } = await import("./require-auth.tsx");

const page = (path: string) => renderPage(<RequireAuth>secret page</RequireAuth>, path);

describe("route guard", () => {
  test("FE-11 shows the page to a signed-in user", async () => {
    fakeApi(sessionRoutes(USER));
    const { navigations } = page("/gallery");
    expect(screen.getByRole("status", { name: "Loading" })).toBeTruthy();
    expect(screen.queryByText("secret page")).toBeNull();
    expect(await screen.findByText("secret page")).toBeTruthy();
    expect(navigations).toEqual([]);
  });

  test("FE-12 sends a visitor to sign-in, with the way back", async () => {
    fakeApi(sessionRoutes(null));
    const { navigations } = page("/gallery");
    await waitFor(() => expect(navigations).toEqual(["/sign-in?next=%2Fgallery"]));
    expect(screen.queryByText("secret page")).toBeNull();
  });

  test("FE-13 a server error is not a sign-out: the user can try again", async () => {
    fakeApi({
      "GET /api/v1/auth/me": (_request, call) =>
        call === 1 ? apiError(500, "internal") : json({ user: USER }),
    });
    const { navigations, user } = page("/gallery");
    expect((await screen.findByRole("alert")).textContent).toContain("Could not check");
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("secret page")).toBeTruthy();
    expect(navigations).toEqual([]);
  });
});
