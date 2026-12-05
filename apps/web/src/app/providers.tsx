"use client";

// First, so zod is configured before any contracts schema is built.
import "@/lib/zod-jitless.ts";
import { QueryCache, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ThemeProvider } from "next-themes";
import { type ReactNode, useState } from "react";
import { KeyProvider } from "@/components/keys/key-provider.tsx";
import { replaceSession } from "@/hooks/use-session.ts";
import { ApiRequestError } from "@/lib/api.ts";

export function Providers({ children, nonce }: { children: ReactNode; nonce?: string }) {
  // react-remove-scroll (dialogs, sheets, menus) injects a <style> element and reads its nonce from this global.
  if (nonce && typeof document !== "undefined") {
    (globalThis as { __webpack_nonce__?: string }).__webpack_nonce__ = nonce;
  }
  const [queryClient] = useState(
    () =>
      new QueryClient({
        queryCache: new QueryCache({
          // A 401 that survived the refresh means the session is gone; route guards react to that.
          onError: (error) => {
            if (error instanceof ApiRequestError && error.status === 401) {
              replaceSession(queryClient, null);
            }
          },
        }),
      }),
  );
  return (
    <ThemeProvider
      attribute="class"
      defaultTheme="system"
      enableSystem
      disableTransitionOnChange
      nonce={nonce}
    >
      <QueryClientProvider client={queryClient}>
        <KeyProvider>{children}</KeyProvider>
      </QueryClientProvider>
    </ThemeProvider>
  );
}
