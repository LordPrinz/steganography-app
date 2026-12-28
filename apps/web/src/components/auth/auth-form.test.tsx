import { describe, expect, test } from "bun:test";
import { apiError, fakeApi, json, STEGO_KEY, sessionRoutes, USER } from "@/testing/api.ts";
import { installDom } from "@/testing/dom.ts";

installDom();
const { screen, waitFor } = await import("@testing-library/react");
const { renderPage } = await import("@/testing/render.tsx");
const { AuthForm } = await import("./auth-form.tsx");

const LOGIN = "POST /api/v1/auth/login";
const REGISTER = "POST /api/v1/auth/register";
const VERIFY = "POST /api/v1/keys/verify";
const credentials = { email: USER.email, password: "correct horse" };

type Page = ReturnType<typeof renderPage>;

async function fill({ user }: Page, input = credentials) {
  await user.type(screen.getByLabelText("E-mail"), input.email);
  await user.type(screen.getByLabelText("Password"), input.password);
}
const submit = ({ user }: Page, name: string) => user.click(screen.getByRole("button", { name }));

describe("sign-in form", () => {
  test("FE-01 signs in and returns to the page the user came from", async () => {
    const api = fakeApi({ ...sessionRoutes(null), [LOGIN]: () => json({ user: USER }) });
    const page = renderPage(<AuthForm action="sign-in" next="/encode" />, "/sign-in");
    await fill(page);
    await submit(page, "Sign in");

    await waitFor(() => expect(page.navigations).toEqual(["/encode"]));
    expect(api.sent(LOGIN).map((r) => r.body)).toEqual([credentials]);
  });

  test("FE-02 never redirects to another site", async () => {
    fakeApi({ ...sessionRoutes(null), [LOGIN]: () => json({ user: USER }) });
    const page = renderPage(<AuthForm action="sign-in" next="//evil.example" />, "/sign-in");
    await fill(page);
    await submit(page, "Sign in");

    await waitFor(() => expect(page.navigations).toEqual(["/"]));
  });

  test("FE-03 an invalid e-mail is marked, focused and never sent", async () => {
    const api = fakeApi(sessionRoutes(null));
    const page = renderPage(<AuthForm action="sign-in" />, "/sign-in");
    await fill(page, { ...credentials, email: "not-an-email" });
    await submit(page, "Sign in");

    const email = screen.getByLabelText("E-mail");
    expect(screen.getByText("Enter a valid e-mail address.")).toBeTruthy();
    expect(email.getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement).toBe(email);
    expect(api.sent(LOGIN)).toHaveLength(0);
  });

  test("FE-04 refused credentials do not say which one was wrong", async () => {
    fakeApi({ ...sessionRoutes(null), [LOGIN]: () => apiError(401, "unauthorized") });
    const page = renderPage(<AuthForm action="sign-in" />, "/sign-in");
    await fill(page);
    await submit(page, "Sign in");

    expect((await screen.findByRole("alert")).textContent).toBe("Invalid e-mail or password.");
    expect(page.navigations).toEqual([]);
  });

  test("FE-05 a rate limit blocks the form for the time the API asked for", async () => {
    const api = fakeApi({
      ...sessionRoutes(null),
      [LOGIN]: () => apiError(429, "rate_limited", { retryAfter: 90 }),
    });
    const page = renderPage(<AuthForm action="sign-in" />, "/sign-in");
    await fill(page);
    await submit(page, "Sign in");

    const blocked = await screen.findByRole("button", { name: /^Try again in 1:\d\d$/ });
    await page.user.click(blocked);
    expect(api.sent(LOGIN)).toHaveLength(1);
  });

  test("FE-06 a refused stego key keeps the user signed in and lets them go on without it", async () => {
    const api = fakeApi({
      ...sessionRoutes(null),
      [LOGIN]: () => json({ user: USER }),
      [VERIFY]: () => apiError(403, "key_invalid"),
    });
    const page = renderPage(<AuthForm action="sign-in" next="/decode" />, "/sign-in");
    await fill(page);
    await page.user.type(screen.getByLabelText(/Stego key/), STEGO_KEY);
    await submit(page, "Sign in");

    expect(await screen.findByRole("heading", { name: "Check your key" })).toBeTruthy();
    expect(api.sent(VERIFY).map((r) => r.body)).toEqual([{ key: STEGO_KEY }]);
    expect(page.navigations).toEqual([]);

    await submit(page, "Continue without a key");
    expect(page.navigations).toEqual(["/decode"]);
  });

  test("FE-07 a malformed stego key is caught before anything is sent", async () => {
    const api = fakeApi(sessionRoutes(null));
    const page = renderPage(<AuthForm action="sign-in" />, "/sign-in");
    await fill(page);
    await page.user.type(screen.getByLabelText(/Stego key/), "sk_short");
    await submit(page, "Sign in");

    expect(screen.getByText(/^That is not a stego key\./)).toBeTruthy();
    expect(api.sent(LOGIN)).toHaveLength(0);
  });

  test("FE-08 the password is masked until the user asks to see it", async () => {
    fakeApi(sessionRoutes(null));
    const page = renderPage(<AuthForm action="sign-in" />, "/sign-in");
    const password = screen.getByLabelText("Password");
    expect(password.getAttribute("type")).toBe("password");
    await submit(page, "Show password");
    expect(password.getAttribute("type")).toBe("text");
    await submit(page, "Hide password");
    expect(password.getAttribute("type")).toBe("password");
  });
});

describe("sign-up form", () => {
  test("FE-09 registers, then signs in", async () => {
    const api = fakeApi({
      ...sessionRoutes(null),
      [REGISTER]: () => new Response(null, { status: 202 }),
      [LOGIN]: () => json({ user: USER }),
    });
    const page = renderPage(<AuthForm action="sign-up" />, "/sign-up");
    await fill(page);
    await submit(page, "Create account");

    await waitFor(() => expect(page.navigations).toEqual(["/"]));
    const posts = api.requests.filter((r) => /login|register/.test(r.path));
    expect(posts.map((r) => r.path)).toEqual(["/api/v1/auth/register", "/api/v1/auth/login"]);
  });

  test.each([
    { length: 7, accepted: false },
    { length: 8, accepted: true },
    { length: 128, accepted: true },
    { length: 129, accepted: false },
  ])("FE-10 password of $length characters, accepted: $accepted", async ({ length, accepted }) => {
    const api = fakeApi({
      ...sessionRoutes(null),
      [REGISTER]: () => new Response(null, { status: 202 }),
      [LOGIN]: () => json({ user: USER }),
    });
    const page = renderPage(<AuthForm action="sign-up" />, "/sign-up");
    await page.user.type(screen.getByLabelText("E-mail"), USER.email);
    await page.user.click(screen.getByLabelText("Password"));
    await page.user.paste("x".repeat(length));
    await submit(page, "Create account");

    if (accepted) await waitFor(() => expect(api.sent(REGISTER)).toHaveLength(1));
    else {
      expect(screen.getByText("Use 8 to 128 characters.")).toBeTruthy();
      expect(api.sent(REGISTER)).toHaveLength(0);
    }
  });
});
