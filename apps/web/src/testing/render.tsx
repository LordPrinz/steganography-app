import { environmentManager } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  AppRouterContext,
  type AppRouterInstance,
} from "next/dist/shared/lib/app-router-context.shared-runtime";
import {
  PathnameContext,
  SearchParamsContext,
} from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { type ReactNode, useMemo, useState } from "react";
import { Providers } from "@/app/providers.tsx";

// TanStack Query decides once, while loading, whether it runs on a server, and a server never polls. An
// earlier test file may have loaded it without a DOM, so ask on every use instead.
environmentManager.setIsServer(() => typeof window === "undefined");

function Page({ ui, path, navigations }: { ui: ReactNode; path: string; navigations: string[] }) {
  const [url, setUrl] = useState(() => new URL(path, "http://localhost:3000"));
  const router = useMemo(() => {
    const go = (href: string) => {
      navigations.push(href);
      setUrl((current) => new URL(href, current));
    };
    return { push: go, replace: go, prefetch: () => undefined } as unknown as AppRouterInstance;
  }, [navigations]);
  const search = useMemo(() => new URLSearchParams(url.search), [url]);
  // As in the app, leaving for another path takes the page off the screen.
  const left = url.pathname !== new URL(path, url).pathname;

  return (
    <AppRouterContext value={router}>
      <PathnameContext value={url.pathname}>
        <SearchParamsContext value={search}>
          <Providers>{left ? null : ui}</Providers>
        </SearchParamsContext>
      </PathnameContext>
    </AppRouterContext>
  );
}

/**
 * Renders `ui` as a page at `path`, with the app's own providers. Navigation goes through the contexts Next
 * itself fills, not a module mock, so `router.replace` really changes what `useSearchParams` returns.
 */
export function renderPage(ui: ReactNode, path = "/") {
  const navigations: string[] = [];
  const view = render(<Page ui={ui} path={path} navigations={navigations} />);
  return { ...view, user: userEvent.setup(), navigations };
}
